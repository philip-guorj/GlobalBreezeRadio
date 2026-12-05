"""
Gemini Proxy - 本地运行，过滤 CodeBuddy 的不兼容参数后转发到 Google API
自动使用系统代理（HTTP_PROXY/HTTPS_PROXY 环境变量）
"""
import json
import os
import logging
import argparse
import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse, JSONResponse
import httpx

logging.basicConfig(level=logging.INFO, format="[GeminiProxy] %(message)s")
logger = logging.getLogger(__name__)

app = FastAPI()

PORT = 8081
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
API_KEY = os.environ.get("BR_GEMINI_API_KEY", "")

# 自动检测系统代理
SYSTEM_PROXY = os.environ.get("HTTPS_PROXY") or os.environ.get("HTTP_PROXY") or None
if SYSTEM_PROXY:
    logger.info(f"检测到系统代理: {SYSTEM_PROXY}")

UNSUPPORTED_PARAMS = {
    "frequency_penalty", "presence_penalty", "logprobs", "top_logprobs",
    "logit_bias", "seed", "n", "best_of", "echo", "suffix",
}


def filter_body(body: dict) -> dict:
    filtered = {k: v for k, v in body.items() if k not in UNSUPPORTED_PARAMS}
    removed = set(body.keys()) - set(filtered.keys())
    if removed:
        logger.info(f"已过滤不支持的参数: {removed}")
    return filtered


def get_client():
    proxy = {"https://": SYSTEM_PROXY, "http://": SYSTEM_PROXY} if SYSTEM_PROXY else None
    return httpx.AsyncClient(timeout=120, proxies=proxy)


@app.post("/v1/chat/completions")
async def chat_completions(request: Request):
    body = await request.json()
    filtered = filter_body(body)
    is_stream = filtered.get("stream", False)
    auth = request.headers.get("authorization", f"Bearer {API_KEY}")

    headers = {"Content-Type": "application/json", "Authorization": auth}
    logger.info(f"请求: model={filtered.get('model')}, stream={is_stream}")

    async with get_client() as client:
        if is_stream:
            req = client.build_request("POST", GEMINI_URL, headers=headers, json=filtered)
            resp = await client.send(req, stream=True)
            if resp.status_code != 200:
                err = await resp.aread()
                logger.error(f"Gemini {resp.status_code}: {err.decode()[:200]}")
                return JSONResponse(status_code=resp.status_code, content=json.loads(err))

            async def gen():
                async for line in resp.aiter_lines():
                    if line:
                        yield line + "\n\n"
            return StreamingResponse(gen(), media_type="text/event-stream",
                                     headers={"Cache-Control": "no-cache"})
        else:
            resp = await client.post(GEMINI_URL, headers=headers, json=filtered)
            if resp.status_code != 200:
                logger.error(f"Gemini {resp.status_code}: {resp.text[:200]}")
            return JSONResponse(status_code=resp.status_code, content=resp.json())


@app.get("/health")
async def health():
    return {"status": "ok", "mode": "gemini_proxy"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=PORT)
    args = parser.parse_args()

    print("=" * 50)
    print(f" Gemini Proxy 已启动")
    print(f" 监听: http://{args.host}:{args.port}")
    if SYSTEM_PROXY:
        print(f" 转发: Gemini API (通过代理 {SYSTEM_PROXY})")
    else:
        print(f" 转发: Gemini API (直连)")
    print(f" 过滤: frequency_penalty, presence_penalty 等")
    print("=" * 50)
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")
