#!/usr/bin/env python3
"""
breezeradio 播放成功率测试脚本
测试维度：连接性、代理有效性、HLS 分片重写、CORS
"""

import asyncio
import json
import sys
import re
from urllib.parse import urlparse, quote
from datetime import datetime

# 添加 server 目录到路径以便导入
sys.path.insert(0, r'd:/Working/Claw/radio-pwa/server')
import httpx

# 测试配置
BASE_URL = "https://breezeradio.com.cn"
PROXY_URL = f"{BASE_URL}/proxy/audio"

# 备用电台样本 (覆盖不同来源和协议)
TEST_STATIONS = [
    # 国内电台 (应直连或走代理取决于具体实现)
    {"name": "CRI Radio", "url": "https://news.cri.cn/cri_radio_mp3/chinese.mp3", "expected_proxy": False},
    {"name": "凤凰卫视", "url": "https://live.ifeng.com/livebuf.m3u8", "expected_proxy": False},  # HLS
    {"name": "中国之声", "url": "https://liveh5k.cnr.cn/zgszkllive/zgszkllive.m3u8", "expected_proxy": False},  # HLS
    {"name": "上海电台", "url": "https://sh02cx.126.net/sh02cx/index.m3u8", "expected_proxy": False},  # HLS
    
    # 国外电台 (应走代理)
    {"name": "BBC World Service", "url": "https://stream.live.vc.bbcmedia.co.uk/bbc_world_service", "expected_proxy": True},
    {"name": "NPR News", "url": "https://npr-ice.streamguys1.com/live.mp3", "expected_proxy": True},
    {"name": "Kexp.org", "url": "https://kexp-mp3-128.streamguys1.com/kexp.mp3", "expected_proxy": True},
    {"name": "SomaFM Groove", "url": "https://ice1.somafm.com/groove-128-mp3", "expected_proxy": True},
    
    # HLS 流 (需测试分片重写)
    {"name": "Classic FM HLS", "url": "https://media-ssl.musicradio.com/ClassicFM.m3u8", "expected_proxy": True},
    {"name": "Radio France HLS", "url": "https://icecast.radiofrance.fr/franceinfo-midfi.mp3", "expected_proxy": True},
]

class PlaybackTester:
    def __init__(self, timeout=10):
        self.client = httpx.AsyncClient(
            timeout=timeout,
            follow_redirects=True,
            headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
        )
        self.results = []
    
    async def test_station(self, station):
        """测试单个电台的连接性和代理有效性"""
        result = {
            "name": station["name"],
            "original_url": station["url"],
            "expected_proxy": station["expected_proxy"],
            "direct_test": None,
            "proxy_test": None,
            "is_hls": False,
            "hls_segments_test": None,
            "errors": []
        }
        
        try:
            # 1. 测试原始 URL 直接连接
            direct_resp = await self.client.head(station["url"], follow_redirects=True)
            result["direct_test"] = {
                "status": direct_resp.status_code,
                "content_type": direct_resp.headers.get("content-type", ""),
                "headers": dict(direct_resp.headers)
            }
            
            # 检测是否为 HLS 流
            if "m3u8" in direct_resp.headers.get("content-type", "") or ".m3u8" in station["url"]:
                result["is_hls"] = True
            
            # 2. 如果预期走代理，测试代理功能
            if station["expected_proxy"]:
                proxy_url = f"{PROXY_URL}?url={quote(station['url'], safe='')}"
                proxy_resp = await self.client.get(proxy_url, follow_redirects=True)
                
                result["proxy_test"] = {
                    "status": proxy_resp.status_code,
                    "content_type": proxy_resp.headers.get("content-type", ""),
                    "headers": dict(proxy_resp.headers),
                    "url": proxy_resp.url
                }
                
                # 检查 CORS 头
                if "Access-Control-Allow-Origin" not in proxy_resp.headers:
                    result["errors"].append("缺少 CORS 头 (Access-Control-Allow-Origin)")
                
                # 如果是 HLS 流，测试分片重写
                if result["is_hls"]:
                    result["hls_segments_test"] = await self.test_hls_segments(proxy_url)
            
            # 3. 尝试拉取少量数据验证播放性
            play_test = await self.client.get(station["url"], follow_redirects=True)
            if play_test.status_code == 200:
                result["play_test"] = {
                    "bytes_received": len(play_test.content),
                    "first_bytes": play_test.content[:100].hex()
                }
                
        except httpx.HTTPStatusError as e:
            result["errors"].append(f"HTTP错误: {e.response.status_code}")
        except httpx.TimeoutException:
            result["errors"].append("连接超时")
        except Exception as e:
            result["errors"].append(f"未知错误: {str(e)}")
        
        return result
    
    async def test_hls_segments(self, proxy_url):
        """测试 HLS 分片是否可正确重写"""
        result = {"m3u8_fetched": False, "segments_tested": 0, "errors": []}
        
        try:
            # 获取 m3u8 内容
            m3u8_resp = await self.client.get(proxy_url)
            if m3u8_resp.status_code == 200:
                result["m3u8_fetched"] = True
                
                # 解析 m3u8
                lines = m3u8_resp.text.split('\n')
                segment_urls = []
                
                for line in lines:
                    if line.startswith('#'):
                        continue
                    if line.strip() and not line.startswith('#'):
                        segment_urls.append(line.strip())
                
                # 测试前 3 个分片
                for i, seg_url in enumerate(segment_urls[:3]):
                    if seg_url.startswith('http'):
                        seg_resp = await self.client.get(seg_url)
                        if seg_resp.status_code == 200:
                            result["segments_tested"] += 1
                        else:
                            result["errors"].append(f"分片 {i} 返回 {seg_resp.status_code}")
                    else:
                        # 相对路径，测试是否能被代理处理
                        full_url = f"{BASE_URL}/proxy/audio?url={quote(seg_url, safe='')}"
                        seg_resp = await self.client.get(full_url)
                        if seg_resp.status_code == 200:
                            result["segments_tested"] += 1
                        else:
                            result["errors"].append(f"相对分片 {seg_url} 返回 {seg_resp.status_code}")
        
        except Exception as e:
            result["errors"].append(f"HLS 测试异常: {str(e)}")
        
        return result
    
    async def run_tests(self):
        """运行所有测试"""
        print(f"[TEST] 开始播放成功率测试 - {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
        print(f"[INFO] 测试目标: {len(TEST_STATIONS)} 个电台\n")
        
        for i, station in enumerate(TEST_STATIONS, 1):
            print(f"[{i}/{len(TEST_STATIONS)}] 测试: {station['name']}")
            result = await self.test_station(station)
            self.results.append(result)
            
            # 打印简要结果
            if result["direct_test"]:
                print(f"  [DIRECT] HTTP {result['direct_test']['status']}")
            if result["proxy_test"]:
                cors_ok = "✅" if 'Access-Control-Allow-Origin' in result['proxy_test']['headers'] else "❌"
                print(f"  [PROXY] HTTP {result['proxy_test']['status']}, CORS: {cors_ok}")
            if result["is_hls"]:
                print(f"  [HLS] Detected")
            if result["errors"]:
                print(f"  [ERROR] {', '.join(result['errors'])}")
            print()
        
        self.generate_report()
    
    def generate_report(self):
        """生成测试报告"""
        report = {
            "timestamp": datetime.now().isoformat(),
            "total_stations": len(self.results),
            "summary": {},
            "details": self.results
        }
        
        # 统计
        total_direct = sum(1 for r in self.results if r["direct_test"] and r["direct_test"]["status"] == 200)
        total_proxy = sum(1 for r in self.results if r["proxy_test"] and r["proxy_test"]["status"] == 200)
        total_hls = sum(1 for r in self.results if r["is_hls"])
        total_errors = sum(1 for r in self.results if r["errors"])
        
        report["summary"] = {
            "direct_connect_success": total_direct,
            "proxy_success": total_proxy,
            "hls_streams": total_hls,
            "stations_with_errors": total_errors,
            "success_rate": f"{(total_direct + total_proxy) / len(self.results) * 100:.1f}%"
        }
        
        # 输出报告
        print("=" * 60)
        print("[REPORT] 测试报告摘要")
        print("=" * 60)
        print(f"Total stations tested: {report['summary']['total_stations']}")
        print(f"Direct connection success: {report['summary']['direct_connect_success']}")
        print(f"Proxy forwarding success: {report['summary']['proxy_success']}")
        print(f"HLS streams detected: {report['summary']['hls_streams']}")
        print(f"Stations with errors: {report['summary']['stations_with_errors']}")
        print(f"Overall success rate: {report['summary']['success_rate']}")
        print("=" * 60)
        
        # 详细错误分析
        error_stations = [r for r in self.results if r["errors"]]
        if error_stations:
            print("\n[ERRORS] Details:")
            for r in error_stations:
                print(f"  - {r['name']}: {', '.join(r['errors'])}")
        
        # 保存报告
        report_path = r'd:/Working/Claw/radio-pwa/reports/playback_test_report.json'
        with open(report_path, 'w', encoding='utf-8') as f:
            json.dump(report, f, indent=2, ensure_ascii=False)
        
        print(f"\n[SAVE] Report saved to: {report_path}")
        
        return report


async def main():
    tester = PlaybackTester()
    await tester.run_tests()


if __name__ == "__main__":
    asyncio.run(main())
