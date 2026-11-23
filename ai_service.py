"""
BR AI Service -- AI 模型调用封装
支持任意 OpenAI 兼容 API（Groq / Gemini / Ollama / OpenAI 等）
配置环境变量: BR_AI_API_KEY, BR_AI_BASE_URL (可选), BR_AI_MODEL (可选)

默认推荐 Groq 免费节点 (gemma2-9b-it):
  BR_AI_BASE_URL=https://api.groq.com/openai/v1
  BR_AI_MODEL=gemma2-9b-it
"""
import os
import json
import logging
import urllib.request

logger = logging.getLogger("ai_service")


class AiService:
    def __init__(self):
        self.client = None
        self.model = os.getenv("BR_AI_MODEL", "gemma2-9b-it")
        api_key = os.getenv("BR_AI_API_KEY", "")
        base_url = os.getenv("BR_AI_BASE_URL", "")

        # 本地 Ollama（原生 /api/chat 端点）：think=false 能真正关闭 Qwen3 思考模式；
        # 走 OpenAI 兼容 /v1 时 think 参数不生效，故本地 Ollama 单独走原生路径。
        self._ollama = False
        self._ollama_url = None

        if base_url and ("11434" in base_url or "ollama" in base_url.lower()):
            # 剥离 /v1 之类路径，Ollama 原生端点是 {host}/api/chat
            self._ollama = True
            host = base_url.split("/v1")[0] if "/v1" in base_url else base_url.rstrip("/")
            self._ollama_url = host + "/api/chat"
            logger.info(f"AI Service 走本地 Ollama 原生: model={self.model}, url={self._ollama_url}")
        elif api_key:
            try:
                from openai import OpenAI
            except ImportError:
                logger.error("openai 包未安装，AI 服务不可用")
                return

            kwargs = {"api_key": api_key}
            if base_url:
                kwargs["base_url"] = base_url
            self.client = OpenAI(**kwargs)
            logger.info(f"AI Service 就绪(OpenAI SDK): model={self.model}, base_url={base_url or 'default'}")

    def available(self) -> bool:
        return self.client is not None or self._ollama

    def _chat_ollama(self, messages, temperature, max_tokens, timeout):
        """本地 Ollama：原生 /api/chat + think=false 关思考，避免 Qwen3 烧思考 token。"""
        body = json.dumps({
            "model": self.model,
            "messages": messages,
            "stream": False,
            "think": False,
            "options": {"temperature": temperature, "num_predict": max_tokens},
        }).encode("utf-8")
        req = urllib.request.Request(
            self._ollama_url,
            data=body,
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=timeout) as r:
            d = json.loads(r.read().decode("utf-8"))
        return d.get("message", {}).get("content")

    def chat(self, messages, temperature=0.3, max_tokens=500, timeout=30.0):
        """发送聊天请求，失败返回 None"""
        try:
            if self._ollama:
                # 本地 Qwen3 思考较重，放宽默认超时（Ollama 14B 关思考后约 3~5s）
                return self._chat_ollama(messages, temperature, max_tokens, timeout)
            if not self.client:
                return None
            # 云端 OpenAI 兼容（Agnes/DeepSeek/Groq）：thinking/think 字段对其无害，
            # 仅对本地 Qwen 有意义；此处不带，保持兼容。
            resp = self.client.chat.completions.create(
                model=self.model,
                messages=messages,
                temperature=temperature,
                max_tokens=max_tokens,
                timeout=timeout,
            )
            return resp.choices[0].message.content
        except Exception as e:
            logger.error(f"AI 调用失败: {e}")
            return None

    def search_query(self, user_query: str, stations_json: str) -> str | None:
        """
        语义搜索：根据用户自然语言查询，从电台列表中匹配最相关的电台
        返回: JSON 数组 [{station_id, name, reason}]
        """
        if not self.client:
            return None
        prompt = f"""你是一个电台搜索助手。用户说："{user_query}"。

以下是电台数据库中的部分电台（JSON 格式）：
{stations_json}

请找出与用户需求最匹配的电台，最多返回 5 个，按相关性排序。
如果找不到相关电台，返回空数组。

只返回 JSON 数组，不要其他文字。每个元素包含：
- station_id: 电台的 id
- name: 电台名称
- reason: 推荐理由（中文，10字以内）
"""
        return self.chat([
            {"role": "system", "content": "你是一个精确、简洁的电台搜索引擎。只返回 JSON，不返回其他内容。"},
            {"role": "user", "content": prompt},
        ], temperature=0.1, max_tokens=600)

    def recommend(self, user_tags: list[str], stations_json: str, user_likes: str = "") -> str | None:
        """
        AI 推荐：基于用户喜欢的标签，从候选电台中推荐
        返回: JSON 数组 [{station_id, name, reason}]
        """
        if not self.client:
            return None
        tags_str = ", ".join(user_tags[:10])
        prompt = f"""你是一个电台推荐助手。

用户常听的电台标签: {tags_str}
用户正在播放的电台: {user_likes or "未知"}

候选电台（JSON）：
{stations_json}

请从中推荐最多 5 个用户可能喜欢的电台，按推荐优先级排序。
推荐标准：标签相似度 > 内容风格 > 收听热度。

只返回 JSON 数组，不要其他文字。每个元素：
- station_id: 电台的 id
- name: 电台名称
- reason: 推荐理由（中文，15字以内）
"""
        return self.chat([
            {"role": "system", "content": "你是一个精准的电台推荐引擎。只返回 JSON。"},
            {"role": "user", "content": prompt},
        ], temperature=0.3, max_tokens=600)

    def describe(self, station_info: str, lang: str = "zh") -> str | None:
        """生成电台简介和字幕，lang='zh' 输出中文，'en' 输出英文
        AI 返回纯文本格式：
        第一行：字幕（标语）
        第二行：分隔符 ---sep---
        第三行起：详细简介（涵盖内容特色、音频质量、连通性三个方面）
        返回完整文本或 None
        """
        if not self.client:
            return None
        if lang == "en":
            prompt = f"""Describe this radio station:

{station_info}

First line: a short catchy subtitle (8-15 words), like a tagline.
Then a line with exactly: ---sep---
Then a concise description (80-120 words) covering three aspects:

1. Content Features: What kind of programs, music genres, or talk shows does it offer? Who is the target audience?
2. Audio Quality: Based on the codec and bitrate info, describe the sound quality (e.g., "MP3 128kbps provides clear stereo sound").
3. Connectivity: Based on the delay info, describe how reliable the stream is (e.g., "Low latency, stable connection").

Format as three short paragraphs with emojis:
🎵 Content: ...
🎧 Quality: ...
📡 Connectivity: ...

Keep each paragraph 1-2 sentences. Do not add any other text."""
        else:
            prompt = f"""为以下电台生成简介和字幕：

{station_info}

第一行：一句简短字幕（8-15字），像标语或格言。
第二行：只写 ---sep---
第三行开始：一段详细简介（80-120字），涵盖三个方面：

1. 内容特色：播放什么类型的节目、音乐或谈话内容？面向什么受众？
2. 音频质量：根据编码和码率信息，描述音质（如"MP3 128kbps 提供清晰立体声"）。
3. 连通性：根据延迟信息，描述流媒体连接的稳定性（如"低延迟，连接稳定"）。

请用三个简短段落回复，每段以 emoji 开头：
🎵 内容：...
🎧 音质：...
📡 连通：...

每段 1-2 句话。不要添加其他文字。"""
        return self.chat([
            {"role": "system", "content": "你是一个电台编辑。用简洁优雅的语言描述电台，涵盖内容、音质、连通性三个方面。"},
            {"role": "user", "content": prompt},
        ], temperature=0.5, max_tokens=300)


# 模块级单例
ai_service = AiService()
