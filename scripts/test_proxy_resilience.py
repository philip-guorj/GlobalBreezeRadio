#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""音频代理容错逻辑单元测试。

覆盖 2026-09-14 为提升备用电台成功率所做的三处改动：
  1) 上游状态分流（不再把 403/404 统一伪装成 502）
  2) 瞬时失败重试（建连失败 / 429 / 5xx 重试一次；4xx 不重试）
  3) 每源站并发额度（超时才放行，不阻塞）

直接导入 server/api_server.py 的真实实现进行验证，不做任何复制改写。
用法：python scripts/test_proxy_resilience.py
"""
import asyncio
import importlib.util
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load_api_server():
    path = os.path.join(ROOT, "server", "api_server.py")
    # 用可导入的模块名加载，避免相对导入问题
    sys.path.insert(0, os.path.join(ROOT, "server"))
    spec = importlib.util.spec_from_file_location("api_server", path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules["api_server"] = mod
    spec.loader.exec_module(mod)
    return mod


class FakeResp:
    def __init__(self, status):
        self.status_code = status
        self.closed = False

    async def aclose(self):
        self.closed = True


class FakeClient:
    """按脚本依次返回状态码或抛异常。"""

    def __init__(self, script):
        self.script = script
        self.calls = 0

    def build_request(self, method, url, headers=None):
        return {"method": method, "url": url, "headers": headers}

    async def send(self, req, stream=False):
        item = self.script[min(self.calls, len(self.script) - 1)]
        self.calls += 1
        if isinstance(item, Exception):
            raise item
        return FakeResp(item)


PASS, FAIL = [], []


def check(name, cond, extra=""):
    (PASS if cond else FAIL).append(name)
    print(f"  [{'PASS' if cond else 'FAIL'}] {name}{('  ' + extra) if extra else ''}")


async def main():
    m = load_api_server()

    print("\n== 1. 上游状态分流 ==")
    cases = {401: 403, 403: 403, 404: 404, 410: 404, 429: 429, 400: 400,
             500: 503, 502: 503, 503: 503, 504: 503}
    for up, want in cases.items():
        got = m._upstream_status_to_http(up)
        check(f"上游 {up} -> 客户端 {want}", got == want, f"(实际 {got})")

    print("\n== 2. 瞬时失败重试 ==")
    c = FakeClient([ConnectionError("boom"), 200])
    resp, _ = await m._proxy_send_with_retry(c, "GET", "http://h/a", {})
    check("建连失败后重试成功", resp.status_code == 200 and c.calls == 2, f"(calls={c.calls})")

    c = FakeClient([503, 200])
    resp, _ = await m._proxy_send_with_retry(c, "GET", "http://h/a", {})
    check("上游 503 后重试成功", resp.status_code == 200 and c.calls == 2, f"(calls={c.calls})")

    c = FakeClient([404])
    resp, _ = await m._proxy_send_with_retry(c, "GET", "http://h/a", {})
    check("上游 404 不重试（确定性结果）", resp.status_code == 404 and c.calls == 1,
          f"(calls={c.calls})")

    c = FakeClient([403])
    resp, _ = await m._proxy_send_with_retry(c, "GET", "http://h/a", {})
    check("上游 403 不重试", resp.status_code == 403 and c.calls == 1, f"(calls={c.calls})")

    c = FakeClient([503, 503])
    resp, _ = await m._proxy_send_with_retry(c, "GET", "http://h/a", {})
    check("持续 503 最终返回 503 而非无限重试",
          resp.status_code == 503 and c.calls == 2, f"(calls={c.calls})")

    c = FakeClient([ConnectionError("x"), ConnectionError("y")])
    raised = False
    try:
        await m._proxy_send_with_retry(c, "GET", "http://h/a", {})
    except ConnectionError:
        raised = True
    check("重试仍失败时向上抛异常", raised and c.calls == 2, f"(calls={c.calls})")

    print("\n== 3. 每源站并发额度 ==")
    m._host_sems.clear()
    sem1 = await m._acquire_host_slot("example.com")
    check("首次获取额度成功", sem1 is not None)
    # 连续占用直到额度耗尽
    held = [sem1]
    for _ in range(m._PROXY_PER_HOST_LIMIT - 1):
        s = await m._acquire_host_slot("example.com")
        if s is not None:
            held.append(s)
    check(f"额度上限为 {m._PROXY_PER_HOST_LIMIT}",
          len(held) <= m._PROXY_PER_HOST_LIMIT, f"(已占 {len(held)})")
    # 额度耗尽时不应无限等待，超时后返回 None 放行
    t0 = asyncio.get_event_loop().time()
    extra = await m._acquire_host_slot("example.com")
    waited = asyncio.get_event_loop().time() - t0
    check("额度耗尽时有限等待后放行(不阻塞)",
          extra is None and waited < m._HOST_SLOT_WAIT + 0.5, f"(等待 {waited:.2f}s)")
    for s in held:
        m._release_host_slot(s)
    again = await m._acquire_host_slot("example.com")
    check("释放后可重新获取", again is not None)
    m._release_host_slot(again)
    check("不同 host 互不影响", (await m._acquire_host_slot("other.com")) is not None)

    print(f"\n结果：通过 {len(PASS)} / 共 {len(PASS) + len(FAIL)}")
    if FAIL:
        print("失败项：", FAIL)
        return 1
    print("全部通过")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
