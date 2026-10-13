#!/usr/bin/env python3
"""
部署 Phase 1 AzuraCast 代码到服务器并验证
1) 上传 api_server.py
2) 重启 br-api
3) 查询数据库找到潜在 AzuraCast 电台
4) 测试 /api/v1/stream-now 端点
"""
import sys, os, json, time

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PROJECT_ROOT)

from scripts.ssh_client import get_ssh_client, run_print, run
from dotenv import load_dotenv

load_dotenv()


def deploy(client):
    """上传 api_server.py 并重启服务"""
    password = os.getenv("BR_SSH_PASSWORD", "")

    print("\n" + "=" * 60)
    print("  Phase 1: 部署 AzuraCast 代码")
    print("=" * 60)

    # 上传 api_server.py
    print("\n[1/3] 上传 api_server.py 到 /home/ubuntu/")
    sftp = client.open_sftp()
    local_path = os.path.join(PROJECT_ROOT, "server", "api_server.py")
    remote_path = "/home/ubuntu/api_server.py"
    sftp.put(local_path, remote_path)
    # 验证大小
    local_size = os.path.getsize(local_path)
    remote_size = sftp.stat(remote_path).st_size
    sftp.close()
    if local_size != remote_size:
        print(f"  [X] 文件大小不匹配: 本地 {local_size} vs 远程 {remote_size}")
        sys.exit(1)
    print(f"  [OK] 上传完成 ({local_size} bytes)")

    # 重启服务
    print("\n[2/3] 重启 br-api 服务")
    stdin, stdout, stderr = client.exec_command("sudo -S systemctl restart br-api")
    stdin.write(password + "\n")
    stdin.flush()
    exit_status = stdout.channel.recv_exit_status()
    if exit_status == 0:
        print("  [OK] 服务重启成功")
    else:
        print(f"  [X] 重启返回码: {exit_status}")
        sys.exit(1)

    # 等待服务就绪
    time.sleep(3)
    run_print(client, "systemctl status br-api --no-pager -l | head -15", "[3/3] 服务状态")
    print("\n[OK] 部署完成！")


def find_azuracast_stations(client):
    """在数据库中查找潜在 AzuraCast 电台（端口 8xxx）"""
    print("\n" + "=" * 60)
    print("  查找潜在 AzuraCast 电台")
    print("=" * 60)

    # 使用 psql 查询 url_resolved 包含典型 AzuraCast 端口的电台
    sql = """
    SELECT station_uuid, name, url_resolved as url, country
    FROM stations
    WHERE url_resolved ~ ':(80[0-9][0-9])/'
      AND lastcheckok = true
    ORDER BY clickcount DESC
    LIMIT 20;
    """
    cmd = f'psql -U br_admin -d radiobreeze -c "{sql}" -t -A -F $\\t 2>/dev/null'
    out, err = run(client, cmd, timeout=15)

    stations = []
    if out:
        for line in out.strip().split("\n"):
            parts = line.strip().split("\t")
            if len(parts) >= 3 and parts[0] and parts[1]:
                stations.append({
                    "uuid": parts[0],
                    "name": parts[1],
                    "url": parts[2],
                    "country": parts[3] if len(parts) > 3 else ""
                })

    if not stations:
        print("  [X] 未找到符合条件电台")
        return []

    print(f"\n  找到 {len(stations)} 个潜在 AzuraCast 电台:")
    for i, s in enumerate(stations, 1):
        print(f"  {i:2d}. {s['name'][:35]:35s} | {s['url'][:50]}")
    return stations


def verify_azuracast(client, stations):
    """对选定的电台调用 API 测试 AzuraCast 检测"""
    print("\n" + "=" * 60)
    print("  验证 AzuraCast 检测")
    print("=" * 60)

    # 取前 5 个电台测试
    test_stations = stations[:5]
    results = {"ok": 0, "fail": 0, "details": []}

    for s in test_stations:
        encoded_url = s["url"].replace("&", "%26")
        api_url = f"http://localhost:8100/api/v1/stream-now?url={encoded_url}&station={s['name']}"
        curl_cmd = f'curl -s --max-time 8 "{api_url}" 2>/dev/null'
        out, err = run(client, curl_cmd, timeout=15)

        if out:
            try:
                data = json.loads(out)
                source = data.get("source", "none")
                title = data.get("title", "")
                if title and source == "azuracast":
                    print(f"  [OK] {s['name'][:30]:30s} | source={source:10s} | {title[:40]}")
                    results["ok"] += 1
                    results["details"].append({"station": s["name"], "source": source, "title": title, "status": "ok"})
                elif title and source != "none":
                    print(f"  [OK] {s['name'][:30]:30s} | source={source:10s} | {title[:40]}")
                    results["ok"] += 1
                    results["details"].append({"station": s["name"], "source": source, "title": title, "status": "ok"})
                else:
                    print(f"  [--] {s['name'][:30]:30s} | source={source:10s} | 无数据")
                    results["fail"] += 1
                    results["details"].append({"station": s["name"], "source": source, "title": "", "status": "no_data"})
            except json.JSONDecodeError:
                print(f"  [X]  {s['name'][:30]:30s} | JSON 解析失败: {out[:80]}")
                results["fail"] += 1
        else:
            print(f"  [X]  {s['name'][:30]:30s} | 无响应")
            results["fail"] += 1

    print(f"\n  结果: {results['ok']} OK, {results['fail']} 未检测到")
    return results


def api_health_check(client):
    """验证 API 服务基本健康"""
    print("\n" + "=" * 60)
    print("  API 健康检查")
    print("=" * 60)
    out, err = run(client, 'curl -s --max-time 5 "http://localhost:8100/health" 2>/dev/null', timeout=10)
    if out:
        print(f"  [OK] {out[:100]}")
        return True
    else:
        # 可能没有 /health 端点，检查根路由
        out2, err2 = run(client, 'curl -s --max-time 5 "http://localhost:8100/" 2>/dev/null', timeout=10)
        if out2:
            print(f"  [OK] 根路由响应: {out2[:100]}")
            return True
        else:
            print("  [X] API 无响应")
            return False


def test_known_azuracast_stations(client):
    """测试几个已知的 AzuraCast 电台（硬编码 URL）"""
    print("\n" + "=" * 60)
    print("  测试已知 AzuraCast 电台")
    print("=" * 60)

    # 从之前的探索中已知的 AzuraCast 电台
    known_urls = [
        ("Orange Music", "https://azuracast.vibesounds.in:8010/radio.mp3"),
    ]

    results = {"ok": 0, "fail": 0}
    for name, url in known_urls:
        encoded_url = url.replace("&", "%26")
        api_url = f"http://localhost:8100/api/v1/stream-now?url={encoded_url}&station={name}"
        curl_cmd = f'curl -s --max-time 8 "{api_url}" 2>/dev/null'
        out, err = run(client, curl_cmd, timeout=15)

        if out:
            try:
                data = json.loads(out)
                source = data.get("source", "none")
                title = data.get("title", "")
                if title and source == "azuracast":
                    print(f"  [OK] {name:30s} | source={source:10s} | {title[:50]}")
                    results["ok"] += 1
                elif title:
                    print(f"  [OK] {name:30s} | source={source:10s} | {title[:50]}")
                    results["ok"] += 1
                else:
                    print(f"  [--] {name:30s} | source={source:10s} | 无数据")
                    results["fail"] += 1
            except json.JSONDecodeError:
                print(f"  [X]  {name:30s} | JSON 解析失败")
                results["fail"] += 1
        else:
            print(f"  [X]  {name:30s} | 无响应")
            results["fail"] += 1

    return results


def main():
    print("=" * 60)
    print("  BreezeRadio - AzuraCast Phase 1 部署 & 验证")
    print("=" * 60)

    client = get_ssh_client()

    # 第一步：部署
    deploy(client)

    # 第二步：健康检查
    healthy = api_health_check(client)
    if not healthy:
        print("\n[X] API 未就绪，终止验证")
        client.close()
        sys.exit(1)

    # 第三步：查找潜在 AzuraCast 电台
    stations = find_azuracast_stations(client)

    # 第四步：验证检测
    all_results = {"db_stations": None, "known_stations": None}
    if stations:
        all_results["db_stations"] = verify_azuracast(client, stations)

    # 第五步：测试已知 AzuraCast 电台
    all_results["known_stations"] = test_known_azuracast_stations(client)

    # 汇总
    print("\n" + "=" * 60)
    print("  验证汇总")
    print("=" * 60)
    for key, res in all_results.items():
        if res:
            print(f"  {key}: {res['ok']} OK / {res['fail']} 无数据")
    print("")

    # 保存结果供后续对比
    result_file = os.path.join(PROJECT_ROOT, "scripts", "azuracast_verify_result.json")
    with open(result_file, "w", encoding="utf-8") as f:
        json.dump(all_results, f, ensure_ascii=False, indent=2)
    print(f"  详细结果已保存到: {result_file}")

    client.close()
    print("\n[OK] 部署 & 验证完成！")


if __name__ == "__main__":
    main()
