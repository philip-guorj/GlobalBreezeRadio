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
import time
import logging
from dataclasses import dataclass
from typing import Optional
from concurrent.futures import ThreadPoolExecutor

logger = logging.getLogger("ai_service")

# 从 .env 文件加载 AI 配置。
# 原因：服务器 br-api 由 systemd 启动，实测 systemd 的 Environment= 与
# ExecStart 内 bash export 均未注入到真正 bind 端口的进程（/proc/<pid>/environ 为空），
# 导致 ai_service.available() 恒为 False、AI 简介永远失败。
# 改为由 Python 直接读取 .env 文件，确保无论 systemd 环境如何都能拿到 key。
try:
    from dotenv import load_dotenv

    for _dotenv_path in ("/home/ubuntu/.env", ".env"):
        try:
            load_dotenv(_dotenv_path, override=False)
        except Exception:
            pass
except Exception:
    pass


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


# 线程池：为模型调用提供"与 SDK 无关的硬超时"兜底，
# 避免个别 Provider 不响应 timeout 参数时请求无限挂起（导致网关 504 → 前端"加载失败"）。
_HARD_TIMEOUT_EXECUTOR = ThreadPoolExecutor(max_workers=8)


# 熔断器（仅作用于 describe 实时场景）：
# 当 AI Provider 连续失败（如 NVIDIA 免费接口 503 限流）时，短时间内直接降级为基础简介，
# 避免每次打开浮动播放页都要干等几十秒才拿到兜底结果。
_DESCRIBE_CB_UNTIL = 0.0   # epoch 秒；在此之前直接降级，不调用 AI
_DESCRIBE_CB_FAILS = 0       # 连续失败计数


def _with_hard_timeout(func, timeout: float, default=None):
    """在线程中执行 func，超过 timeout 秒则返回 default（不等 SDK 自身的 timeout）。"""
    fut = _HARD_TIMEOUT_EXECUTOR.submit(func)
    try:
        return fut.result(timeout=timeout)
    except Exception:
        # 超时或任何异常都视为失败，交由调用方降级
        return default


# 思考/推理过程常见特征词（用于识别模型"自言自语"的废话）
_THINK_KEYWORDS = (
    "我们", "要求", "注意", "首先", "分析", "我需要", "可以", "用户", "任务",
    "输出格式", "根据", "思考", "推理", "让我想", "第一行", "第二行", "第三行",
    "字幕", "格式", "例如", "比如", "如下", "好的，", "好的。", "当然，", "作为",
    "接下来", "下面", "现在", "避免", "不要", "需要", "确保",
)

# Prompt 残留特征（AI 把 prompt 指令本身当作输出返回）
_PROMPT_LEAK_MARKERS = (
    "Each paragraph", "Output ONLY", "Deconstruct Constraints", "Plan Content",
    "Cover three aspects", "Content features", "Audio quality",
    "Connectivity/Stability", "based on encoding", "based on delay",
    "No thinking, analysis", "final result", "1-2 sentences",
    "8-15 chars", "8-15 words", "tagline",
)


def _clean_describe(raw: str | None) -> str | None:
    """清洗电台简介，剔除模型偶发输出的"思考/推理过程"。

    现象：deepseek-v4-flash 等模型在 describe 场景下，偶尔会把内心独白
    （"我们要求为XX生成简介…注意每段1-2句话…我可以用中文写…"）或
    把格式模板带着 emoji 复读一遍（
    "🎵 内容，🎧 音质，📡 连通。每段1-2句话…然后简介：🎵 内容：…"）
    当作字幕/正文返回，导致前端把思考过程显示给用户。

    清洗策略（简介格式固定为：字幕\\n---sep---\\n🎵内容…🎧音质…📡连通…）：
    1. 去掉 <think>…</think> 块；
    2. 真正的简介必以"最后一组 🎵🎧📡"开头——模型若把模板带 emoji 复读，
       真实内容总是最后一组，故定位最后一个满足"其后同时存在 🎧 与 📡"的 🎵；
    3. 该位置起到文末作为"正文"；
    4. 字幕只保留"最后一个 ---sep--- 之前、且为单行短句、不含思考特征词"的内容，
       其余（多行推理、含特征词）一律丢弃，避免把思考当字幕。
    若完全找不到有效标记，视为整段都是思考 → 返回 None（交由上层降级）。
    """
    if not raw:
        return None
    # 1. 去掉 <think>…</think>（多行、大小写不敏感）
    raw = re.sub(r"<think>.*?</think>", "", raw, flags=re.S | re.I)
    raw = raw.strip()
    if not raw:
        return None

    emojis = "🎵🎧📡"
    # 2. 定位"最后一组 🎵🎧📡"的起点：
    #    遍历所有 🎵，取最后一个"其后仍存在 🎧 与 📡"的位置；找不到则退化为首个 emoji
    last_start = -1
    for mm in re.finditer(r"[🎵]", raw):
        i = mm.start()
        if "🎧" in raw[i:] and "📡" in raw[i:]:
            last_start = i
    if last_start < 0:
        fm = re.search(r"[" + emojis + "]", raw)
        if not fm:
            return None
        last_start = fm.start()

    # 3. 正文：从定位点取到文末
    description = raw[last_start:].strip()
    if not description:
        return None

    # 守卫：若正文去掉 emoji 与"内容/音质/连通"标签后所剩实质内容过短，
    # 说明模型只输出了格式骨架/思考碎片（如"🎵 内容…"）而非真实简介 → 视为思考，降级
    body = re.sub(r"[" + emojis + "]\s*", "", description)
    body = re.sub(r"(内容|音质|连通)[：:]\s*", "", body)
    if len(body) < 15:
        return None

    # 守卫2：检测 prompt 残留——AI 把 prompt 指令本身当作输出返回
    # 特征：正文包含 prompt 中的英文指令片段（如 "Each paragraph"、"Output ONLY" 等）
    body_lower = body.lower()
    prompt_leak_count = sum(1 for marker in _PROMPT_LEAK_MARKERS if marker.lower() in body_lower)
    if prompt_leak_count >= 2:
        return None

    # 4. 字幕：取最后一个 ---sep--- 之前的那个片段；若该片段只有一行、
    #    且不含思考特征词与 emoji，则采用为字幕，否则丢弃（避免把思考当字幕）
    segs = raw.split("---sep---")
    subtitle = ""
    if len(segs) >= 2:
        head = segs[-2].strip()
        head_lines = [ln.strip() for ln in re.split(r"[\n\r]+", head) if ln.strip()]
        if len(head_lines) == 1:
            ls = head_lines[0]
            if (
                len(ls) <= 50
                and not any(kw in ls for kw in _THINK_KEYWORDS)
                and not re.search(r"[" + emojis + "]", ls)
            ):
                subtitle = ls
    return (subtitle + "\n---sep---\n" + description) if subtitle else ("---sep---\n" + description)


def _clean_reasoning_output(raw: str) -> str | None:
    """清洗思考模型（如 stepfun-ai/step-3.7-flash）reasoning_output 中的草稿痕迹。

    思考模型的 reasoning_content 常包含多轮自我对话修订：
    - 英文："Wait, that's good.", "Hmm let me check...", "Actually the codec...", "OK that works"
    - 中文："等一下检查字数", "哦不对", "让我调整一下", "对了还要..."

    策略：
    1. 从最后一个完整的 🎵 开始，截取到最后一个 📡 段落结尾；
    2. 按 🎵/🎧/📡 表情分割成三个段落；
    3. 每个段落内识别并移除思考痕迹句子/短语；
    4. 重新组合为干净的简介。
    """
    import re

    if not raw:
        return None

    # ---------- 思考痕迹特征词（用于识别草稿句子） ----------
    _EN_DRAFT_MARKERS = [
        r'(?i)\bwait\b',
        r'(?i)\bh+m+\b',   # hmm, hmmm, hmmmm
        r"(?i)\blet'?s?\s+(?:me\s+)?(?:see|check|think|try|look)",
        r'(?i)\bi\s+think\b',
        r'(?i)\bactually\b',
        r'(?i)\bperhaps\b',
        r'(?i)\bmaybe\b',
        r'(?i)\b(?:oh|ok|okay)\b',
        r'(?i)\bso\b',
        r'(?i)\bthen\b',
        r'(?i)\bhere\s+(?:we|is|are)\b',
        r'(?i)\bperfect\b',
        r'(?i)\bgreat\b',
        r'(?i)\blooks?\s+good\b',
        r'(?i)\bsounds?\s+good\b',
        r'(?i)\b(?:yep|yeah|yup)\b',
        r"(?i)\bthat'?s?\s+(?:right|it|all|good|fine|correct)\b",
        r"(?i)\bthere\s+(?:you\s+go|we\s+go|it\s+is)\b",
        r'(?i)\b(?:nice|good|right)\s*(?:,|!)?\s*(?:that|this|now)\b',
    ]
    # ZH: 直接匹配关键词（这些词出现在简介正文中一定是草稿痕迹）
    _ZH_DRAFT_KEYWORDS = {
        '等下', '让我', '我想', '也许', '哦', '对了', '嗯', '调整', '检查',
        '字数', '刚好', '不错', '可以', '这样', '重新', '修改', '更正',
        '看看', '注意', '要求', '考虑', '尝试', '试试', '先',
    }

    # ---------- 辅助：判断一段文字是否为草稿 ----------
    def _is_draft_sentence(text: str) -> bool:
        """判断一句/一行文字是否为思考模型的草稿痕迹"""
        t = text.strip().lstrip('•-*#,， \t')
        if not t:
            return True
        # 单/双字符的纯语气词
        if t.lower() in ('wait', 'hmm', 'oh', 'ok', 'okay', 'so', 'then', '嗯', '哦', '哎'):
            return True
        # 英文特征词匹配（句子级）
        for pat in _EN_DRAFT_MARKERS:
            if re.match(pat + r'\b', t.strip()):
                return True
        # 中文特征词匹配（开头或独立出现）
        for kw in _ZH_DRAFT_KEYWORDS:
            if t.startswith(kw) or t == kw:
                return True
        return False

    # ---------- 行内草稿痕迹特征词（谨慎添加，截断位置之前的文本会被保留） ----------
    _INLINE_DRAFT_MARKERS = [
        r'(?i)\bwait\b',
        r'(?i)\bh+m+\b',
        r"(?i)\blet'?s?",
        r'(?i)\bi\s+think\b',
        r'(?i)\bactually\b',
        r'(?i)\b(?:ok|okay)\b',
        r'(?i)\b(?:perfect|great)\b',
        r'(?i)\bhere\s+(?:we|is|are)\b',
        r'(?i)\blooks?\s+good\b',
        r'(?i)\bsounds?\s+good\b',
        r'(?i)\b(?:yep|yeah|yup)\b',
        r"(?i)\bthat'?s?\s+(?:right|it|all)\b",
        r"(?i)\bthere\s+(?:you\s+go|we\s+go)\b",
        '等下', '让我', '我想', '对了', '调整', '检查', '字数', '刚好',
    ]

    def _trim_at_inline_draft(text: str) -> str:
        """行内草稿截断：找到第一个嵌入的草稿标记位置，截断之前的文本。

        如 "Codec is AAC, wait wait the user wrote AAC 0kbps"
        → 找到 ", wait" → 截断为 "Codec is AAC"
        """
        earliest = len(text)
        for pat in _INLINE_DRAFT_MARKERS:
            m = re.search(pat, text)
            if m and m.start() < earliest:
                earliest = m.start()
        if earliest < len(text):
            # 截断到草稿标记之前，但保留前置标点前的内容
            head = text[:earliest].strip()
            # 去掉末尾的逗号/顿号/空格
            head = head.rstrip(' ,，、;；')
            if head:
                head += '.'
            return head
        return text

    # ---------- 辅助：按句号拆分并过滤草稿句子 ----------
    def _filter_draft(text: str) -> str:
        """拆句子，过滤草稿句，对残留句子进行行内草稿截断"""
        # 按中英文句号/感叹号/问号/换行分句
        sentences = re.split(r'(?<=[。.！!？?])\s*', text)
        clean = []
        for s in sentences:
            s = s.strip()
            if not s:
                continue
            if _is_draft_sentence(s):
                continue
            # 对残留句子做行内草稿截断
            s = _trim_at_inline_draft(s)
            if s.strip():
                clean.append(s.strip())
        return ' '.join(clean).strip()

    # ---------- 1. 定位最后一个 🎵 ----------
    last_music = raw.rfind('🎵')
    if last_music < 0:
        # 完全没有表情结构 → 说明模型只输出了推理草稿，没有有效简介
        return None

    tail = raw[last_music:]

    # ---------- 2. 定位最后一个 📡 段落结尾 ----------
    ends = [m.end() for m in re.finditer(r'📡[^🎵🎧。.！!？?\n]{5,200}[。.！!？?\n]', tail)]
    if ends:
        tail = tail[:ends[-1]]
    else:
        # 没有找到 📡 段落结尾，尝试简单截断到最后一个句号
        last_dot = max(tail.rfind('。'), tail.rfind('.'), tail.rfind('!'), tail.rfind('！'))
        if last_dot > tail.rfind('🎧'):  # 确保在 🎧 之后
            tail = tail[:last_dot + 1]

    # ---------- 3. 按 🎵/🎧/📡 分割成段落 ----------
    sections = re.split(r'(🎵|🎧|📡)', tail)

    result = {}
    current_key = None
    for part in sections:
        if part in ('🎵', '🎧', '📡'):
            current_key = part
            result[current_key] = ''
        elif current_key:
            result[current_key] += part

    # ---------- 4. 逐段落清洗 ----------
    for emoji in result:
        text = result[emoji]
        # 4a. 过滤草稿句子
        text = _filter_draft(text)
        # 4b. 清理多余空白
        text = re.sub(r'\s+', ' ', text).strip()
        # 4c. 清理连续重复标点
        text = re.sub(r'[，,]{2,}', '，', text)
        text = re.sub(r'[。.]{2,}', '。', text)
        text = text.strip(' ,.。！!？?\t\n')
        result[emoji] = text

    # ---------- 5. 重组 ----------
    # 如果丢失了某个段落但前后段落完整，仍保持完整性
    clean_parts = []
    for emoji in ('🎵', '🎧', '📡'):
        if emoji in result and result[emoji]:
            clean_parts.append(f"{emoji} {result[emoji]}")

    if clean_parts:
        return '\n'.join(clean_parts)

    # 降级：返回原始截断后的内容
    return tail.strip() if tail.strip() else None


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
    # GLM-4.7-Flash（智谱）：免费 + 不限量，中文友好，作为最终兜底（链尾）
    "glm": {
        "base_url": "https://open.bigmodel.cn/api/paas/v4",
        "model": "glm-4.7-flash",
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
    # 是否关闭思考（推理模型如 GLM-4.7-Flash 默认开思考，会把回答塞进
    # reasoning_content 而 content 为空，导致 chat() 误判为空响应并跳过）
    disable_thinking: bool = False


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
            # max_retries=0：关闭 OpenAI SDK 自带的退避重试。
            # 否则 nvidia 503 会触发 SDK 内部重试（0.46s→0.9s→…），
            # 把 describe() 等实时场景的超时预算全吃掉，导致链尾的
            # 兜底 Provider（如 glm）永远轮不到，最终降级成拼凑文案。
            # 我们自己的 chat() 已按 Provider 顺序做切换与重试，不需要 SDK 再重试。
            client = OpenAI_cls(api_key=api_key, base_url=base_url, max_retries=0)
            scene_models = None
            if name == "nvidia":
                scene_models = {
                    "search": "deepseek-ai/deepseek-v4-flash",
                    "recommend": "deepseek-ai/deepseek-v4-pro",
                    "describe": "deepseek-ai/deepseek-v4-flash",
                    "intent": "deepseek-ai/deepseek-v4-flash",
                }
                # 支持通过环境变量覆盖 NVIDIA 场景模型
                for scene in ("search", "recommend", "describe", "intent"):
                    env_model = os.getenv(f"BR_AI_NVIDIA_{scene.upper()}_MODEL", "")
                    if env_model:
                        scene_models[scene] = env_model
            p = Provider(name=name, api_key=api_key[:8] + "...", base_url=base_url,
                         model=model, client=client, scene_models=scene_models,
                         disable_thinking=(name == "glm"))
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
             validator=None, scene: str = "", timeout: int = 45, retries: int = 1):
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
            # 每个 Provider 最多尝试 retries+1 次：第一次用 max_tokens，第二次翻倍（应对 Gemini 截断）。
            # describe 等实时场景传 retries=0，避免重试把延迟翻倍。
            for attempt in range(retries + 1):
                tokens = max_tokens if attempt == 0 else max_tokens * 2
                try:
                    create_kwargs = dict(
                        model=model,
                        messages=messages,
                        temperature=temperature,
                        max_tokens=tokens,
                        timeout=timeout,
                    )
                    # 推理/思考模型（GLM-4.7-Flash 等）默认开启思考，
                    # 会把回答塞进 reasoning_content 而 content 为空，
                    # 导致 chat() 误判为"空响应"而跳过该 Provider。
                    # 关闭思考后 content 正常产出且延迟更低，适合做兜底。
                    if p.disable_thinking:
                        create_kwargs["extra_body"] = {"thinking": {"type": "disabled"}}
                    resp = p.client.chat.completions.create(**create_kwargs)
                    content = resp.choices[0].message.content
                    # 思考模型（如 stepfun-ai/step-3.7-flash）可能把回答放在
                    # reasoning_content 或 reasoning 中而 content 为 null
                    if not content:
                        msg = resp.choices[0].message
                        content = getattr(msg, 'reasoning_content', None) or getattr(msg, 'reasoning', None)
                        # 思考模型的 reasoning 常掺杂多轮修订草稿和自我对话
                        # （如 "Wait", "Hmm", "Actually", "等下", "让我检查" 等），
                        # 策略：取最后一个 🎵 → 📡 结构后，逐段清洗草稿痕迹
                        if content:
                            content = _clean_reasoning_output(content)
                    # 空内容视为失败（某些 Provider 偶发返回空串，如 agnes），
                    # 不能当成"成功"返回，否则调用方拿到 '' 会误判。
                    # 这里直接跳出 attempt 循环，让外层继续尝试下一个 Provider。
                    if not content or not content.strip():
                        if attempt == 0:
                            logger.warning(
                                f"Provider [{name}] 返回空内容（model={model}），重试一次..."
                            )
                        else:
                            logger.warning(
                                f"Provider [{name}] 重试后仍返回空内容，放弃"
                            )
                        break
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
        global _DESCRIBE_CB_UNTIL, _DESCRIBE_CB_FAILS
        # 熔断：Provider 连续失败期间直接降级，避免每次打开浮动页都干等几十秒
        if time.time() < _DESCRIBE_CB_UNTIL:
            return None
        if not self.available():
            return None
        if lang == "en":
            system_prompt = "You are a radio editor. Output only the final result, never output any thinking, analysis, reasoning, or explanation process."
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

Keep each paragraph 1-2 sentences. Do not add any other text. Do not output any thinking, analysis, or reasoning process."""
        else:
            system_prompt = "你是一个电台编辑。只输出最终结果，绝对不要输出任何思考、分析或推理过程。"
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

每段 1-2 句话。不要添加其他文字，也不要输出任何思考、分析或推理过程。"""
        content, _ = _with_hard_timeout(
            lambda: self.chat([
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ], temperature=0.5, max_tokens=300, provider=provider, scene="describe", timeout=15, retries=0),
            timeout=35,
            default=(None, ""),
        )
        result = _clean_describe(content)
        # 更新熔断状态：成功则清零，失败达到阈值则进入冷却
        if result:
            _DESCRIBE_CB_FAILS = 0
            _DESCRIBE_CB_UNTIL = 0.0
        else:
            _DESCRIBE_CB_FAILS += 1
            if _DESCRIBE_CB_FAILS >= 3:
                _DESCRIBE_CB_UNTIL = time.time() + 30  # 3 次连续失败后冷却 30 秒
        return result





# 模块级单例
ai_service = AiService()
