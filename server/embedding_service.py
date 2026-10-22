"""
BR Embedding Service —— 向量化统一入口（建库与查询必须同模型）

为什么需要这一层：
    语义检索的准确性，完全建立在"入库向量"与"查询向量"来自同一模型、同一维度"之上。
    一旦两边不一致，余弦距离会退化成一堆噪声，而且很难从检索结果里看出问题。
    所以把"模型选择 + 维度校验 + 重试 + 限流退避"全部收口到这里，业务代码只调 embed()。

支持的后端（BR_EMBED_PROVIDER 切换）：
    siliconflow   硅基流动 BAAI/bge-m3（推荐：1024 维 / 100+ 语言 / 免费）
                  不占服务器内存，查询 ~100-370ms
    gemini        Gemini text-embedding-004（768 维），需网关支持 /v1/embeddings
    local         本地 ONNX（fastembed），**仅限离线跑批**——常驻占 1.5~2GB 内存

环境变量：
    BR_EMBED_PROVIDER   siliconflow | gemini | local   默认 siliconflow
    BR_EMBED_MODEL      覆盖模型名
    BR_EMBED_DIM        覆盖维度（用于校验，不参与计算）
    BR_EMBED_BASE_URL   embedding 服务地址
    BR_EMBED_API_KEY    通用 Key（优先）
    BR_SILICONFLOW_API_KEY  硅基流动 Key
    （gemini 后端在 BR_EMBED_* 缺失时自动回落到 BR_AI_BASE_URL / BR_AI_API_KEY）

用法：
    from embedding_service import embed_documents, embed_query, get_meta

    vecs = embed_documents([desc1, desc2])   # 建库
    qv   = embed_query("半夜听不吵的台")       # 查询
    model, dim = get_meta()                   # 建表/校验用

    对比不同模型时可以显式指定，不必改环境变量：
    qv = embed_query("...", provider="local", model="Qwen/Qwen3-Embedding-0.6B-Q", dim=1024)
"""
import json
import os
import threading
import time
import logging
from dataclasses import dataclass
from typing import Iterable

logger = logging.getLogger("embedding_service")

try:
    from dotenv import load_dotenv

    for _p in ("/home/ubuntu/.env", ".env"):
        try:
            load_dotenv(_p, override=False)
        except Exception:
            pass
except Exception:
    pass


# 各后端默认模型与维度
PROVIDER_DEFAULTS = {
    "siliconflow": {"model": "BAAI/bge-m3", "dim": 1024},
    "gemini": {"model": "text-embedding-004", "dim": 768},
    "local": {"model": "Qwen/Qwen3-Embedding-0.6B-Q", "dim": 1024},
}

# 单次请求条数上限（硅基流动文档明确 32；Gemini 保守 100；本地随意）
BATCH_LIMIT = {"siliconflow": 32, "gemini": 100, "local": 32}


@dataclass(frozen=True)
class EmbedConfig:
    provider: str
    model: str
    dim: int

    @property
    def tag(self) -> str:
        return f"{self.provider}:{self.model}"


def resolve(provider: str | None = None, model: str | None = None, dim: int | None = None) -> EmbedConfig:
    p = (provider or os.getenv("BR_EMBED_PROVIDER") or "siliconflow").strip().lower()
    if p not in PROVIDER_DEFAULTS:
        logger.warning(f"未知 BR_EMBED_PROVIDER={p}，回落到 siliconflow")
        p = "siliconflow"
    defaults = PROVIDER_DEFAULTS[p]
    m = (model or os.getenv("BR_EMBED_MODEL") or defaults["model"]).strip()
    # 维度：显式参数 > 环境变量 > 后端默认
    if dim:
        d = int(dim)
    elif model or os.getenv("BR_EMBED_MODEL"):
        # 只覆盖了模型名没给维度时，仍用后端默认维度（避免误用别的后端的维度）
        d = int(os.getenv("BR_EMBED_DIM") or defaults["dim"])
    else:
        d = int(os.getenv("BR_EMBED_DIM") or defaults["dim"])
    return EmbedConfig(p, m, d)


def get_meta() -> tuple[str, int]:
    """返回 (模型标识, 维度)。建表/写库前用它校验，避免两边维度不一致。"""
    cfg = resolve()
    return cfg.tag, cfg.dim


_TLS = threading.local()


class _HttpError(Exception):
    """上游返回 4xx/5xx。caller 按状态码决定是否重试。"""

    def __init__(self, status: int, body: str):
        self.status = status
        self.body = body
        super().__init__(f"HTTP {status}: {body[:300]}")


def _pooled_post(url: str, payload: dict, headers: dict, timeout: int = 60) -> dict:
    """带连接复用的 POST。

    为什么要自己管连接：
        每条查询都要转向量，urllib 每次新建 TLS 握手实测多花 200~250ms，
        在整体 1s 级的搜索预算里占比太高。用 thread-local 连接池复用后
        可压到 100ms 量级。uvicorn 是多线程/多 worker，所以连接必须按线程隔离。
    """
    import http.client
    import ssl
    from urllib.parse import urlparse

    u = urlparse(url)
    key = (u.hostname, u.port or 443)
    conns = getattr(_TLS, "conns", None)
    if conns is None:
        conns = {}
        _TLS.conns = conns

    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    path = u.path or "/"
    if u.query:
        path += "?" + u.query

    for attempt in (0, 1):
        conn = conns.get(key)
        reused = conn is not None
        try:
            if conn is None:
                conn = http.client.HTTPSConnection(
                    u.hostname, u.port or 443, timeout=timeout, context=ssl.create_default_context()
                )
                conns[key] = conn
            conn.request("POST", path, body=body, headers=headers)
            resp = conn.getresponse()
            raw = resp.read()
            if resp.status >= 400:
                raise _HttpError(resp.status, raw.decode("utf-8", "replace"))
            return json.loads(raw.decode("utf-8"))
        except _HttpError:
            raise
        except Exception:
            # 连接被上游关掉（keep-alive 超时）→ 丢掉重连一次
            try:
                conn.close()
            except Exception:
                pass
            conns.pop(key, None)
            if attempt == 1:
                raise
            logger.debug(f"连接复用失效({u.hostname})，重连一次" + ("（复用连接）" if reused else ""))


# ---------------------------------------------------------------- SiliconFlow
def _embed_siliconflow(texts: list[str], cfg: EmbedConfig, is_query: bool) -> list[list[float]]:
    """硅基流动 BGE-M3。

    选它的理由（2026-10 实测）：
      1. BAAI/bge-m3 在该平台**免费**，5 万条描述全量建库不产生费用；
      2. 1024 维、100+ 语言，中英跨语言语义对齐质量好；
      3. 不占服务器内存 —— 本地 ONNX 跑同级模型常驻要 1.5~2GB，这台 3.7G 的机器扛不住。

    限制：单次最多 32 条输入；单条最长 8192 tokens（远大于电台描述长度）。
    """
    base = (os.getenv("BR_EMBED_BASE_URL") or "https://api.siliconflow.cn/v1").rstrip("/")
    key = os.getenv("BR_EMBED_API_KEY") or os.getenv("BR_SILICONFLOW_API_KEY") or ""
    if not key:
        raise RuntimeError("硅基流动 embedding 缺少 BR_SILICONFLOW_API_KEY")

    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {key}",
        "User-Agent": "OpenAI/Python 1.40.0",
    }

    out: list[list[float]] = []
    for i in range(0, len(texts), BATCH_LIMIT["siliconflow"]):
        chunk = texts[i : i + BATCH_LIMIT["siliconflow"]]
        payload = {"model": cfg.model, "input": chunk, "encoding_format": "float"}

        last_err = None
        for attempt in range(4):
            try:
                data = _pooled_post(base + "/embeddings", payload, headers, timeout=60)
                items = sorted(data.get("data", []), key=lambda d: d.get("index", 0))
                got = [it["embedding"] for it in items]
                if len(got) != len(chunk):
                    raise RuntimeError(f"embedding 数量不匹配: 期望 {len(chunk)}, 实际 {len(got)}")
                out.extend(got)
                break
            except _HttpError as e:
                last_err = str(e)
                # 429 限流 / 503 过载 / 504 超时 值得重试；其余 4xx 直接失败
                if e.status not in (429, 503, 504):
                    raise RuntimeError(f"硅基流动 embedding 失败 {last_err}")
            except Exception as e:
                last_err = str(e)
            time.sleep(2 * (attempt + 1))
        else:
            raise RuntimeError(f"硅基流动 embedding 重试仍失败: {last_err}")
    return out


# ------------------------------------------------------------------- Gemini
def _embed_gemini(texts: list[str], cfg: EmbedConfig, is_query: bool) -> list[list[float]]:
    """Gemini OpenAI 兼容 /v1/embeddings。

    注意：cf-worker 网关默认没有代理这个端点，需要 cf-worker/index.js 里的
    handleEmbeddings() 上线后才能用（该路由已补齐）。
    """
    import json
    import urllib.request
    import urllib.error

    base = (os.getenv("BR_EMBED_BASE_URL") or os.getenv("BR_AI_BASE_URL") or "").rstrip("/")
    key = os.getenv("BR_EMBED_API_KEY") or os.getenv("BR_AI_API_KEY") or ""
    if not base or not key:
        raise RuntimeError("Gemini embedding 缺少 BR_EMBED_BASE_URL/BR_EMBED_API_KEY（或 BR_AI_*）")

    out: list[list[float]] = []
    for i in range(0, len(texts), BATCH_LIMIT["gemini"]):
        chunk = texts[i : i + BATCH_LIMIT["gemini"]]
        req = urllib.request.Request(
            base + "/embeddings",
            data=json.dumps({"model": cfg.model, "input": chunk}, ensure_ascii=False).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {key}",
                # 网关在 Cloudflare 后面，默认 python-urllib UA 会被 WAF 拦成 403(1010)
                "User-Agent": "OpenAI/Python 1.40.0",
            },
        )
        last_err = None
        for attempt in range(3):
            try:
                with urllib.request.urlopen(req, timeout=30) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                items = sorted(data.get("data", []), key=lambda d: d.get("index", 0))
                got = [it["embedding"] for it in items]
                if len(got) != len(chunk):
                    raise RuntimeError(f"embedding 数量不匹配: 期望 {len(chunk)}, 实际 {len(got)}")
                out.extend(got)
                break
            except urllib.error.HTTPError as e:
                body = ""
                try:
                    body = e.read().decode("utf-8", "replace")[:300]
                except Exception:
                    pass
                last_err = f"HTTP {e.code}: {body}"
                if 400 <= e.code < 500 and e.code != 429:
                    raise RuntimeError(f"Gemini embedding 失败 {last_err}")
            except Exception as e:
                last_err = str(e)
            time.sleep(1.5 * (attempt + 1))
        else:
            raise RuntimeError(f"Gemini embedding 重试仍失败: {last_err}")
    return out


# -------------------------------------------------------------------- Local
_LOCAL_MODELS: dict[str, object] = {}


def _embed_local(texts: list[str], cfg: EmbedConfig, is_query: bool) -> list[list[float]]:
    """本地 ONNX 推理。进程常驻会占用 1.5~2GB 内存，只适合离线跑批，线上不要用。"""
    mdl = _LOCAL_MODELS.get(cfg.model)
    if mdl is None:
        os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
        from fastembed import TextEmbedding

        logger.info(f"加载本地向量模型 {cfg.model} ...")
        mdl = TextEmbedding(model_name=cfg.model)
        _LOCAL_MODELS[cfg.model] = mdl
    return [list(v) for v in mdl.embed(texts)]


_BACKENDS = {
    "siliconflow": _embed_siliconflow,
    "gemini": _embed_gemini,
    "local": _embed_local,
}


def embed(
    texts: Iterable[str],
    is_query: bool = False,
    provider: str | None = None,
    model: str | None = None,
    dim: int | None = None,
) -> list[list[float]]:
    """把文本批量转向量。建库传 is_query=False，查询传 is_query=True。

    is_query 目前只影响少数需要区分文档/查询编码的模型，
    保留它是为了将来换模型时调用方不用改。
    """
    items = [t if isinstance(t, str) else str(t) for t in texts]
    items = [t.strip() or " " for t in items]
    if not items:
        return []

    cfg = resolve(provider, model, dim)
    fn = _BACKENDS[cfg.provider]
    t0 = time.time()
    vecs = fn(items, cfg, is_query)
    dt = (time.time() - t0) * 1000

    # 维度防线：模型名与维度一旦对不上，宁可报错也不要写进库里变成噪声
    if vecs and len(vecs[0]) != cfg.dim:
        actual = len(vecs[0])
        raise RuntimeError(
            f"向量维度不一致：{cfg.tag} 实际返回 {actual} 维，但配置维度是 {cfg.dim}。"
            f"请修正 BR_EMBED_DIM —— 否则已入库的向量会全部作废。"
        )
    logger.debug(
        f"embed[{cfg.tag}] {len(items)} 条 / {dt:.0f}ms "
        f"({dt / max(len(items), 1):.1f}ms/条) dim={cfg.dim} is_query={is_query}"
    )
    return vecs


def embed_documents(texts: Iterable[str], **kw) -> list[list[float]]:
    return embed(texts, is_query=False, **kw)


def embed_query(text: str, **kw) -> list[float]:
    return embed([text], is_query=True, **kw)[0]


def available(provider: str | None = None) -> bool:
    """快速判断当前配置的后端是否具备调用条件（不发起真实请求）。"""
    cfg = resolve(provider)
    if cfg.provider == "siliconflow":
        return bool(os.getenv("BR_EMBED_API_KEY") or os.getenv("BR_SILICONFLOW_API_KEY"))
    if cfg.provider == "gemini":
        if not (os.getenv("BR_EMBED_API_KEY") or os.getenv("BR_AI_API_KEY")):
            return False
        return bool(os.getenv("BR_EMBED_BASE_URL") or os.getenv("BR_AI_BASE_URL"))
    return True  # local：缺库要到真正加载时才报错


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    tag, dim = get_meta()
    print(f"provider/model = {tag}, dim = {dim}, available = {available()}")

    import math

    t0 = time.time()
    vs = embed_documents(["湖南交通广播，全天播报路况与轻松音乐，适合通勤收听。"])
    t_doc = (time.time() - t0) * 1000
    t0 = time.time()
    qv = embed_query("早上开车听路况")
    t_q = (time.time() - t0) * 1000

    def cos(a, b):
        dot = sum(x * y for x, y in zip(a, b))
        return dot / (math.sqrt(sum(x * x for x in a)) * math.sqrt(sum(y * y for y in b)))

    print(f"文档 {len(vs[0])} 维 / {t_doc:.0f}ms，查询 {len(qv)} 维 / {t_q:.0f}ms，相似度 {cos(vs[0], qv):.4f}")
