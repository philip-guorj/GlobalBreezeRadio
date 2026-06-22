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
  BR_AI_NVIDIA_API_KEY            NVIDIA (build.nvidia.com) API Key
  BR_AI_AGNES_API_KEY             Agnes (apihub.agnes-ai.com) API Key
  BR_AI_{NAME}_API_KEY            任意自定义 Provider 的 API Key
  BR_AI_{NAME}_BASE_URL           任意自定义 Provider 的 Base URL（可选）
  BR_AI_{NAME}_MODEL              任意自定义 Provider 的模型（可选）

默认 Groq (gemma2-9b-it):
  BR_AI_BASE_URL=https://api.groq.com/openai/v1
  BR_AI_MODEL=gemma2-9b-it

DeepSeek 示例:
  BR_AI_DEEPSEEK_API_KEY=sk-xxx
  # 默认 base_url=https://api.deepseek.com/v1, model=deepseek-chat

NVIDIA 场景模型（可按需覆盖）:
  BR_AI_NVIDIA_API_KEY=nvapi-xxx
  BR_AI_NVIDIA_SEARCH_MODEL=deepseek-ai/deepseek-v4-flash     # 语义搜索
  BR_AI_NVIDIA_RECOMMEND_MODEL=deepseek-ai/deepseek-v4-pro    # 智能推荐
  BR_AI_NVIDIA_DESCRIBE_MODEL=deepseek-ai/deepseek-v4-flash   # 电台简介
  BR_AI_NVIDIA_INTENT_MODEL=qwen/qwen3-coder-480b-a35b-instruct  # 意图解析
"""
import json
import os
import re
import logging
from dataclasses import dataclass
from typing import Optional

logger = logging.getLogger("ai_service")


def _robust_json_loads(t: str | None):
    """尝试修复并解析可能被截断的 JSON 字符串"""
    if not t:
        return None
    cleaned = t.strip()
    # 清理 markdown 代码块包裹
    if cleaned.startswith("```"):
        cleaned = cleaned.split("\n", 1)[-1]
        cleaned = cleaned.rsplit("```", 1)[0].strip()
    # 先尝试直接解析
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        pass
    # 确定内容类型
    starts_with_brace = cleaned.startswith("{")
    starts_with_bracket = cleaned.startswith("[")
    # 对象或数组截断：优先使用后缀修复（避免 regex 提前匹配内部数组）
    if starts_with_brace:
        suffixes = [
            '}',
            '":null}',
            '":[]}',
            '"}',
            '"]}',
            '":"}',
            '"]}]',
        ]
        for suffix in suffixes:
            try:
                return json.loads(cleaned + suffix)
            except json.JSONDecodeError:
                continue
    elif starts_with_bracket:
        suffixes = [
            ']',
            '"]',
            '}]',
            '"]}',
            ']}]',
            '"]}]',
            '":"}]',
            '":null}]',
        ]
        for suffix in suffixes:
            try:
                return json.loads(cleaned + suffix)
            except json.JSONDecodeError:
                continue
    # 纯文本（不以 { 或 [ 开头）兜底：尝试用 regex 提取 JSON 数组
    if not starts_with_brace and not starts_with_bracket:
        # 先贪心匹配（完整 JSON 数组），不匹配再试懒惰匹配
        array_match = re.search(r'\[[\s\S]*\]', cleaned)
        if not array_match:
            array_match = re.search(r'\[[\s\S]*?\]', cleaned)
        if array_match:
            try:
                return json.loads(array_match.group())
            except json.JSONDecodeError:
                pass
    return None


# ============================================================
# 内置 Provider 默认配置
# ============================================================
BUILTIN_PROVIDERS = {
    "agnes": {
        "base_url": "https://apihub.agnes-ai.com/v1",
        "model": "agnes-2.0-flash",
    },
    "nvidia": {
        "base_url": "https://integrate.api.nvidia.com/v1",
        "model": "deepseek-ai/deepseek-v4-flash",
    },
    "groq": {
        "base_url": "https://api.groq.com/openai/v1",
        "model": "gemma2-9b-it",
    },
    "google": {
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai/",
        "model": "gemini-3.5-flash",
    },
    "togetherai": {
        "base_url": "https://api.together.xyz/v1",
        "model": "google/gemma-4-31B-it",
    },
}


@dataclass
class Provider:
    name: str
    api_key: str
    base_url: str
    model: str
    client: Optional[object] = None
    # 按场景使用的模型映射（仅 NVIDIA 等支持多模型的 Provider 使用）
    scene_models: Optional[dict[str, str]] = None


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
            scene_models = None
            if name == "nvidia":
                scene_models = {
                    "search": "deepseek-ai/deepseek-v4-flash",
                    "recommend": "deepseek-ai/deepseek-v4-pro",
                    "describe": "deepseek-ai/deepseek-v4-flash",
                    "intent": "qwen/qwen3-coder-480b-a35b-instruct",
                }
                # 支持通过环境变量覆盖 NVIDIA 场景模型
                for scene in ("search", "recommend", "describe", "intent"):
                    env_model = os.getenv(f"BR_AI_NVIDIA_{scene.upper()}_MODEL", "")
                    if env_model:
                        scene_models[scene] = env_model
            p = Provider(name=name, api_key=api_key[:8] + "...", base_url=base_url,
                         model=model, client=client, scene_models=scene_models)
            self.providers[name] = p
            self._ordered_names.append(name)
            model_info = f"{model}" + (f" + {len(scene_models)} 场景模型" if scene_models else "")
            logger.info(f"  Provider [{name}]: model={model_info}, base_url={base_url}")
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

    def chat(self, messages, temperature=0.3, max_tokens=500, provider: str = "",
             validator=None, scene: str = ""):
        """
        发送聊天请求，失败时自动切换到下一个可用 Provider
        provider 可选: 'default', 'groq', 'deepseek', 'nvidia' 等，为空则按注册顺序尝试
        scene: 业务场景，如 'search', 'recommend', 'describe', 'intent'，
               支持场景模型的 Provider（如 NVIDIA）会使用对应场景的专用模型
        validator: 可选回调函数，接收 (content, provider_name) 返回 True/False，
                   False 时触发 Provider 切换（用于检测截断/无效响应）
        返回: (content, provider_name) 或 (None, "")
        """
        candidates = [provider] if provider else self._ordered_names[:]
        for name in candidates:
            p = self.providers.get(name)
            if not p or not p.client:
                continue
            # 选择模型：有 scene_models 且 scene 匹配时使用场景专用模型
            model = p.model
            if scene and p.scene_models and scene in p.scene_models:
                model = p.scene_models[scene]
            # 每个 Provider 最多尝试 2 次：第一次用 max_tokens，第二次翻倍（应对 Gemini 截断）
            for attempt in range(2):
                tokens = max_tokens if attempt == 0 else max_tokens * 2
                try:
                    resp = p.client.chat.completions.create(
                        model=model,
                        messages=messages,
                        temperature=temperature,
                        max_tokens=tokens,
                    )
                    content = resp.choices[0].message.content
                    if not validator:
                        return content, name
                    if validator(content, name):
                        return content, name
                    # 验证失败：第一次重试，第二次放弃该 Provider
                    if attempt == 0:
                        logger.warning(
                            f"Provider [{name}] 验证失败（model={model}, max_tokens={tokens})，"
                            f"重试（max_tokens={tokens * 2})..."
                        )
                    else:
                        logger.warning(
                            f"Provider [{name}] 重试后仍然验证失败，放弃"
                        )
                except Exception as e:
                    if attempt == 0:
                        logger.warning(
                            f"Provider [{name}] 调用失败（model={model}）: {e}，重试一次..."
                        )
                    else:
                        logger.warning(
                            f"Provider [{name}] 重试后仍然失败: {e}，放弃"
                        )
        return None, ""

    # ----------------------------------------------------------
    # 业务方法（保持原有签名兼容）
    # ----------------------------------------------------------
    def search_query(self, user_query: str, stations_json: str, provider: str = "") -> str | None:
        """语义搜索，返回 JSON 字符串或 None"""
        if not self.available():
            return None

        def _validate(content: str, pname: str) -> bool:
            """验证返回内容能否解析为 JSON 数组"""
            if not content or not content.strip():
                logger.warning(f"Provider [{pname}] search_query 返回空内容")
                return False
            result = _robust_json_loads(content)
            if result is None:
                logger.warning(f"Provider [{pname}] search_query 结果无法解析（可能被截断）: {content[:150]}")
                return False
            if isinstance(result, list) and len(result) == 0:
                # 空数组是有效结果，不需要回退
                pass
            return True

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
        content, pname = self.chat([
            {"role": "system", "content": "你是一个精确、简洁的电台搜索引擎。只返回 JSON 数组，不返回其他内容。紧凑 JSON 格式，不要换行和缩进。"},
            {"role": "user", "content": prompt},
        ], temperature=0.1, max_tokens=1024, provider=provider, validator=_validate, scene="search")
        return content

    def parse_search_intent(self, user_query: str, provider: str = "") -> dict | None:
        """解析用户自然语言查询，提取搜索意图（标签、国家、语言关键词）
        返回: {"tags": [...], "country": [...], "language": [...], "name": [...]}
              或 None（AI 不可用时）
        """
        if not self.available():
            return None

        def _validate(content: str, pname: str) -> bool:
            """验证返回内容能否解析为有效的搜索意图 JSON"""
            result = _robust_json_loads(content)
            if result is None:
                logger.warning(f"Provider [{pname}] parse_search_intent 结果无法解析（可能被截断）: {content[:150]}")
                return False
            return True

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
        content, pname = self.chat([
            {"role": "system", "content": "你是一个精确的搜索意图解析器，将自然语言翻译为结构化的搜索关键词。只返回 JSON，紧凑格式，不要换行和缩进。"},
            {"role": "user", "content": prompt},
        ], temperature=0.1, max_tokens=1024, provider=provider, validator=_validate, scene="intent")
        if not content:
            return None
        result = _robust_json_loads(content)
        if result is None:
            logger.warning(f"parse_search_intent 全部 Provider 均失败")
            return None
        return result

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
        ], temperature=0.3, max_tokens=600, provider=provider, scene="recommend")
        return content

    def describe(self, station_info: str, lang: str = "zh", provider: str = "") -> str | None:
        """生成电台简介和字幕，lang='zh' 输出中文，'en' 输出英文
        AI 返回纯文本格式：
        第一行：字幕（标语）
        第二行：分隔符 ---sep---
        第三行起：详细简介（涵盖内容特色、音频质量、连通性三个方面）
        返回完整文本或 None
        """
        if not self.available():
            return None
        if lang == "en":
            system_prompt = "You are a radio editor."
            user_prompt = f"""Describe this radio station:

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
            system_prompt = "你是一个电台编辑。"
            user_prompt = f"""为以下电台生成简介和字幕：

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
        content, _ = self.chat([
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ], temperature=0.5, max_tokens=300, provider=provider, scene="describe")
        return content





# 模块级单例
ai_service = AiService()
