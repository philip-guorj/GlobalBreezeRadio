#!/usr/bin/env python3
"""相似度分布形状分析：绝对阈值不够用，看看"衰减形状"能不能区分。

上一轮实测发现：无关查询的 Top1 相似度（最高 0.538）反而高过
相关查询的 Top1（最低 0.511），两组重叠 —— 说明单看绝对分数不可靠。

本脚本改用三个相对指标衡量"命中是否尖锐"：
    top1          最高相似度
    gap_1_5       top1 - top5 均值   （真正命中时，头部应明显领先）
    gap_1_10      top1 - top10 均值
    flatness      top10 的标准差      （全都不相关时，分数挤在一起）
"""
import os
import sys
import statistics

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import psycopg2
import psycopg2.extras
from embedding_service import embed_query

TABLE = "proto_bge_m3"

IRRELEVANT = [
    "今天天气怎么样", "帮我写一段 Python 代码", "红烧肉怎么做才好吃",
    "我想买一台笔记本电脑", "明天股市会涨吗", "推荐一部好看的科幻电影",
    "附近有什么好吃的餐厅", "量子力学的波函数坍缩", "英语四六级怎么备考",
    "翻译一下这段合同条款",
]

RELEVANT = [
    "半夜一个人听不吵、能睡着的台", "早上开车听实时路况", "英国深度谈话广播",
    "慢节奏爵士乐", "全球突发新闻", "相声评书",
    "适合跑步健身的动感音乐", "写代码时的纯音乐背景音", "粤语广播电台",
    "欧洲的古典音乐电台",
]


def get_db():
    return psycopg2.connect(
        host=os.getenv("BR_DB_HOST", "127.0.0.1"),
        port=int(os.getenv("BR_DB_PORT", "5432")),
        dbname=os.getenv("BR_DB_NAME", "radiobreeze"),
        user=os.getenv("BR_DB_USER", "br_admin"),
        password=os.getenv("BR_DB_PASSWORD", "Br@dio2026!"),
    )


def profile(q: str) -> dict:
    vec = embed_query(q)
    lit = "[" + ",".join(f"{x:.6f}" for x in vec) + "]"
    conn = get_db()
    try:
        with conn.cursor() as cur:
            cur.execute(
                f"SELECT 1 - (embedding <=> %s::vector) AS sim FROM {TABLE} "
                f"ORDER BY embedding <=> %s::vector LIMIT 10",
                (lit, lit),
            )
            sims = [r[0] for r in cur.fetchall()]
    finally:
        conn.close()
    top1 = sims[0]
    m5 = statistics.mean(sims[:5])
    m10 = statistics.mean(sims[:10])
    return {
        "top1": top1,
        "gap_1_5": top1 - m5,
        "gap_1_10": top1 - m10,
        "std10": statistics.pstdev(sims[:10]),
        "sims": sims,
    }


def run(title: str, queries: list[str]) -> list[dict]:
    print("\n" + "=" * 88)
    print(title)
    print("=" * 88)
    print(f"{'查询':<26}{'top1':>7}{'gap1-5':>9}{'gap1-10':>9}{'std10':>8}")
    print("-" * 88)
    out = []
    for q in queries:
        p = profile(q)
        out.append(p)
        print(f"{q[:24]:<26}{p['top1']:>7.3f}{p['gap_1_5']:>9.3f}{p['gap_1_10']:>9.3f}{p['std10']:>8.3f}")
    return out


irr = run("A. 无关查询", IRRELEVANT)
rel = run("B. 相关查询", RELEVANT)

print("\n" + "=" * 88)
print("C. 指标可分性（关键看两组有没有重叠区间）")
print("=" * 88)
for key, label in [("top1", "top1 绝对分数"), ("gap_1_5", "top1 - top5 均值"),
                   ("gap_1_10", "top1 - top10 均值"), ("std10", "top10 标准差")]:
    iv = [p[key] for p in irr]
    rv = [p[key] for p in rel]
    sep = min(rv) - max(iv)
    mark = "✅ 可分离" if sep > 0 else "❌ 有重叠"
    print(f"{label:<20} 无关[{min(iv):.3f}~{max(iv):.3f}]  相关[{min(rv):.3f}~{max(rv):.3f}]  "
          f"间隔 {sep:+.3f}  {mark}")
print("=" * 88)
