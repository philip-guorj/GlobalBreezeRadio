"""
BR AI Service -- AI 模型调用封装
支持任意 OpenAI 兼容 API（Groq / Gemini / Ollama / OpenAI 等）
配置环境变量: BR_AI_API_KEY, BR_AI_BASE_URL (可选), BR_AI_MODEL (可选)

默认推荐 Groq 免费节点 (gemma2-9b-it):
  BR_AI_BASE_URL=https://api.groq.com/openai/v1
  BR_AI_MODEL=gemma2-9b-it
"""
import os
import logging

logger = logging.getLogger("ai_service")


class AiService:
    def __init__(self):
        self.client = None
        self.model = os.getenv("BR_AI_MODEL", "gemma2-9b-it")
        api_key = os.getenv("BR_AI_API_KEY", "")
        base_url = os.getenv("BR_AI_BASE_URL", "")

        if api_key:
            try:
                from openai import OpenAI
            except ImportError:
                logger.error("openai 包未安装，AI 服务不可用")
                return

            kwargs = {"api_key": api_key}
            if base_url:
                kwargs["base_url"] = base_url
            self.client = OpenAI(**kwargs)
            logger.info(f"AI Service 就绪: model={self.model}, base_url={base_url or 'default'}")

    def available(self) -> bool:
        return self.client is not None

    def chat(self, messages, temperature=0.3, max_tokens=500):
        """发送聊天请求，失败返回 None"""
        if not self.client:
            return None
        try:
            resp = self.client.chat.completions.create(
                model=self.model,
                messages=messages,
                temperature=temperature,
                max_tokens=max_tokens,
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

    def describe(self, station_info: str) -> str | None:
        """
        生成电台中文简介
        返回: 50-80 字的中文描述
        """
        if not self.client:
            return None
        prompt = f"""请为以下电台写一段简洁的中文简介（50-80字），介绍其内容风格、目标受众和特色：

{station_info}

只返回简介文本，不要其他内容。"""
        return self.chat([
            {"role": "system", "content": "你是一个电台编辑。用简洁优雅的中文描述电台。"},
            {"role": "user", "content": prompt},
        ], temperature=0.5, max_tokens=200)


# 模块级单例
ai_service = AiService()
