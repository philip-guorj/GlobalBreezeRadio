"""
BR AI Service -- AI 模型调用封装
支持任意 OpenAI 兼容 API（Groq / DeepSeek / Gemini / Ollama / OpenAI 等）
支持同时配置多个 Provider，自动故障切换。

环境变量:
  BR_AI_API_KEY                   默认 Provider 的 API Key
  BR_AI_BASE_URL                  默认 Provider 的 Base URL（可选）
  BR_AI_MODEL                     默认 Provider 的模型（可选）

  BR_AI_GROQ_API_KEY              Groq API Key
  BR_AI_DEEPSEEK_API_KEY          DeepSeek API Key
  BR_AI_{NAME}_API_KEY            任意自定义 Provider 的 API Key
  BR_AI_{NAME}_BASE_URL           任意自定义 Provider 的 Base URL（可选）
  BR_AI_{NAME}_MODEL              任意自定义 Provider 的模型（可选）

默认 Groq (gemma2-9b-it):
  BR_AI_BASE_URL=https://api.groq.com/openai/v1
  BR_AI_MODEL=gemma2-9b-it

DeepSeek 示例:
  BR_AI_DEEPSEEK_API_KEY=sk-xxx
  # 默认 base_url=https://api.deepseek.com/v1, model=deepseek-chat
"""
import json
import os
import logging
from dataclasses import dataclass
from typing import Optional

logger = logging.getLogger("ai_service")


# ============================================================
# 内置 Provider 默认配置
# ============================================================
BUILTIN_PROVIDERS = {
    "groq": {
        "base_url": "https://api.groq.com/openai/v1",
        "model": "gemma2-9b-it",
    },
    "deepseek": {
        "base_url": "https://api.deepseek.com/v1",
        "model": "deepseek-chat",
    },
    "google": {
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai/",
        "model": "gemini-2.0-flash",
    },
    "togetherai": {
        "base_url": "https://api.together.xyz/v1",
        "model": "google/gemma-4-31B-it",
    },
    "openai": {
        "base_url": "https://api.openai.com/v1",
        "model": "whisper-1",
    },
}


@dataclass
class Provider:
    name: str
    api_key: str
    base_url: str
    model: str
    client: Optional[object] = None


class AiService:
    def __init__(self):
        self.providers: dict[str, Provider] = {}
        self._ordered_names: list[str] = []
        self._init_providers()

    # ----------------------------------------------------------
    # Provider 初始化
    # ----------------------------------------------------------
    def _init_providers(self):
        try:
            from openai import OpenAI
        except ImportError:
            logger.error("openai 包未安装，AI 服务不可用")
            return

        # 1) 兼容旧配置：BR_AI_API_KEY 作为默认 provider
        default_key = os.getenv("BR_AI_API_KEY", "")
        if default_key:
            base_url = os.getenv("BR_AI_BASE_URL", "") or BUILTIN_PROVIDERS["groq"]["base_url"]
            model = os.getenv("BR_AI_MODEL", "") or BUILTIN_PROVIDERS["groq"]["model"]
            self._add_provider(OpenAI, "default", default_key, base_url, model)

        # 2) 按名称扫描内置 provider：BR_AI_GROQ_API_KEY, BR_AI_DEEPSEEK_API_KEY, ...
        for name, cfg in BUILTIN_PROVIDERS.items():
            key = os.getenv(f"BR_AI_{name.upper()}_API_KEY", "")
            if not key:
                continue
            base_url = os.getenv(f"BR_AI_{name.upper()}_BASE_URL", "") or cfg["base_url"]
            model = os.getenv(f"BR_AI_{name.upper()}_MODEL", "") or cfg["model"]
            self._add_provider(OpenAI, name, key, base_url, model)

        if not self.providers:
            logger.warning("未配置任何 AI Provider（设置 BR_AI_API_KEY 或 BR_AI_GROQ_API_KEY 等）")
        else:
            names = ", ".join(self._ordered_names)
            logger.info(f"AI Service 就绪: providers=[{names}]")

    def _add_provider(self, OpenAI_cls, name: str, api_key: str, base_url: str, model: str):
        """创建并注册一个 Provider"""
        try:
            client = OpenAI_cls(api_key=api_key, base_url=base_url)
            p = Provider(name=name, api_key=api_key[:8] + "...", base_url=base_url, model=model, client=client)
            self.providers[name] = p
            self._ordered_names.append(name)
            logger.info(f"  Provider [{name}]: model={model}, base_url={base_url}")
        except Exception as e:
            logger.error(f"  Provider [{name}] 初始化失败: {e}")

    # ----------------------------------------------------------
    # 公共接口
    # ----------------------------------------------------------
    def available(self, provider: str = "") -> bool:
        """检查指定（或任意）Provider 是否可用"""
        if provider:
            return provider in self.providers and self.providers[provider].client is not None
        return len(self.providers) > 0

    def provider_names(self) -> list[str]:
        return list(self._ordered_names)

    def chat(self, messages, temperature=0.3, max_tokens=500, provider: str = ""):
        """
        发送聊天请求，失败时自动切换到下一个可用 Provider
        provider 可选: 'default', 'groq', 'deepseek' 等，为空则按注册顺序尝试
        返回: (content, provider_name) 或 (None, "")
        """
        candidates = [provider] if provider else self._ordered_names[:]
        for name in candidates:
            p = self.providers.get(name)
            if not p or not p.client:
                continue
            try:
                resp = p.client.chat.completions.create(
                    model=p.model,
                    messages=messages,
                    temperature=temperature,
                    max_tokens=max_tokens,
                )
                return resp.choices[0].message.content, name
            except Exception as e:
                logger.warning(f"Provider [{name}] 调用失败: {e}，尝试下一个...")
        return None, ""

    # ----------------------------------------------------------
    # 业务方法（保持原有签名兼容）
    # ----------------------------------------------------------
    def search_query(self, user_query: str, stations_json: str, provider: str = "") -> str | None:
        """语义搜索，返回 JSON 字符串或 None"""
        if not self.available():
            return None
        prompt = f"""你是一个电台搜索助手。用户说："{user_query}"。

以下是候选电台列表（JSON 格式），每个电台有 name（名称）、tags（标签）、country（国家）、language（语言）等字段：
{stations_json}

请从以上候选电台中，找出与用户需求最匹配的电台，最多返回 5 个，按相关性从高到低排序。
如果找不到相关电台，返回空数组。

匹配规则：
- 优先匹配 name、tags、language、country 字段
- 例如用户搜"美国新闻"→应匹配 country 含"United States"且 tags 含"news"的电台
- 例如用户搜"日语音乐"→应匹配 language 含"japanese"且 tags 含"music"的电台
- 如果 name 或 tags 字段直接包含用户查询词，优先返回
- 如果候选列表中没有任何相关电台，返回空数组

只返回 JSON 数组，不要其他文字。每个元素包含：
- station_id: 电台的 id
- name: 电台名称
- reason: 推荐理由（中文，10字以内）"""
        content, _ = self.chat([
            {"role": "system", "content": "你是一个精确、简洁的电台搜索引擎。只返回 JSON，不返回其他内容。"},
            {"role": "user", "content": prompt},
        ], temperature=0.1, max_tokens=600, provider=provider)
        return content

    def parse_search_intent(self, user_query: str, provider: str = "") -> dict | None:
        """解析用户自然语言查询，提取搜索意图（标签、国家、语言关键词）
        返回: {"tags": [...], "country": [...], "language": [...], "name": [...]}
              或 None（AI 不可用时）
        """
        if not self.available():
            return None
        prompt = f"""用户想搜索电台，以下是他的查询：
"{user_query}"

请将用户查询翻译成英文关键词，按以下分类输出。只返回 JSON，不要其他文字。

规则：
- tags: 音乐风格或内容类型关键词，如 ["rock","jazz","news","talk","classical","pop","electronic","ambient","folk","blues","hip hop","latin"]
- country: 国家/地区关键词，如 ["united states","china","united kingdom","japan","germany","france","australia","canada"]
- language: 语言关键词，如 ["english","chinese","japanese","korean","french","german","spanish"]
- name: 电台名称关键词，如 ["bbc","npr","nbc","cbs","cnn","cgtn","nhk"]（仅当用户明确提到特定品牌时）

如果某个分类没有匹配项，输出空数组。

示例：
输入："美国新闻" → {{"tags":["news"],"country":["united states"],"language":[],"name":[]}}
输入："日语摇滚" → {{"tags":["rock"],"country":[],"language":["japanese"],"name":[]}}
输入："BBC World Service" → {{"tags":[],"country":["united kingdom"],"language":["english"],"name":["bbc"]}}
输入："放松的轻音乐" → {{"tags":["ambient","chill","easy listening"],"country":[],"language":[],"name":[]}}

只返回 JSON 对象，不要其他文字。"""
        content, _ = self.chat([
            {"role": "system", "content": "你是一个精确的搜索意图解析器，将自然语言翻译为结构化的搜索关键词。只返回 JSON。"},
            {"role": "user", "content": prompt},
        ], temperature=0.1, max_tokens=300, provider=provider)
        if not content:
            return None
        try:
            # 清理可能的 markdown 代码块包裹
            cleaned = content.strip()
            if cleaned.startswith("```"):
                cleaned = cleaned.split("\n", 1)[-1]
                cleaned = cleaned.rsplit("```", 1)[0].strip()
            return json.loads(cleaned)
        except (json.JSONDecodeError, TypeError):
            logger.warning(f"parse_search_intent 解析失败: {content[:100]}")
            return None

    def recommend(self, user_tags: list[str], stations_json: str, user_likes: str = "", provider: str = "") -> str | None:
        """AI 推荐，返回 JSON 字符串或 None"""
        if not self.available():
            return None
        tags_str = ", ".join(user_tags[:10]) if user_tags else "无"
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
- reason: 推荐理由（中文，15字以内）"""
        content, _ = self.chat([
            {"role": "system", "content": "你是一个精准的电台推荐引擎。只返回 JSON。"},
            {"role": "user", "content": prompt},
        ], temperature=0.3, max_tokens=600, provider=provider)
        return content

    def describe(self, station_info: str, provider: str = "") -> str | None:
        """生成电台中文简介，返回简介文本或 None"""
        if not self.available():
            return None
        prompt = f"""请为以下电台写一段简洁的中文简介（50-80字），介绍其内容风格、目标受众和特色：

{station_info}

只返回简介文本，不要其他内容。"""
        content, _ = self.chat([
            {"role": "system", "content": "你是一个电台编辑。用简洁优雅的中文描述电台。"},
            {"role": "user", "content": prompt},
        ], temperature=0.5, max_tokens=200, provider=provider)
        return content


# 模块级单例
ai_service = AiService()
