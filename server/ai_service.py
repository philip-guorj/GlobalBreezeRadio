"""
BR AI Service -- AI 模型调用封装
支持任意 OpenAI 兼容 API（Groq / SiliconFlow / Gemini / Ollama / OpenAI 等）
支持同时配置多个 Provider，自动故障切换。

环境变量:
  BR_AI_API_KEY                   默认 Provider 的 API Key
  BR_AI_BASE_URL                  默认 Provider 的 Base URL（可选）
  BR_AI_MODEL                     默认 Provider 的模型（可选）

  BR_AI_GROQ_API_KEY              Groq API Key
  BR_AI_AGNES_API_KEY             Agnes (apihub.agnes-ai.com) API Key
  BR_AI_{NAME}_API_KEY            任意自定义 Provider 的 API Key
  BR_AI_{NAME}_BASE_URL           任意自定义 Provider 的 Base URL（可选）
  BR_AI_{NAME}_MODEL              任意自定义 Provider 的模型（可选）

默认 Groq (gemma2-9b-it):
  BR_AI_BASE_URL=https://api.groq.com/openai/v1
  BR_AI_MODEL=gemma2-9b-it


场景模型（通用机制，可按需覆盖；历史上曾由 NVIDIA 使用，其账号已因模型 EOL 于 2026-10 移除）:
  BR_AI_{NAME}_SEARCH_MODEL       语义搜索场景专用模型
  BR_AI_{NAME}_RECOMMEND_MODEL    智能推荐场景专用模型
  BR_AI_{NAME}_DESCRIBE_MODEL     电台简介场景专用模型
  BR_AI_{NAME}_INTENT_MODEL       意图解析场景专用模型
"""
from __future__ import annotations
import json
import os
import re
import time
import logging
from dataclasses import dataclass
from typing import Optional
from concurrent.futures import ThreadPoolExecutor

logger = logging.getLogger("ai_service")

# Ollama 原生 /api/chat 直连：本地 Ollama 在 /v1 兼容端点里 `think` 参数不生效，
# Qwen3 思考无法关闭 → 又慢又烧 token。识别到本地 Ollama 的 base_url 时，
# 绕过 OpenAI SDK 走原生端点，请求体带 `think: false` + `stream: false` 真正关思考。
import urllib.request


def _is_ollama_local(base_url: str) -> bool:
    u = (base_url or "").lower()
    return "/v1" in u and ("127.0.0.1" in u or "localhost" in u or "10.0.2.2" in u)


def _chat_ollama_native(base_url: str, model: str, messages, temperature: float,
                        max_tokens: int, timeout: float) -> str:
    """本地 Ollama 原生 /api/chat：think=false 关思考、stream=false 非流式，返回正文。"""
    host = base_url.split("/v1")[0].rstrip("/")
    url = host + "/api/chat"
    payload = {
        "model": model,
        "messages": messages,
        "stream": False,
        "think": False,
        "options": {"temperature": temperature, "num_predict": max_tokens},
    }
    req = urllib.request.Request(
        url, data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = json.loads(r.read().decode("utf-8"))
    return data.get("message", {}).get("content") or ""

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
    "no sections", "no bullet points", "no emojis", "flowing paragraph",
    "tune in", "enthusiast", "natural description",
    "一段连贯", "不要分段", "不要用序号", "不要用emoji",
    "不要出现", "标题词汇", "广播爱好者",
)

# 简介正文开头的"废话前缀"特征：AI 复读提示词指令（"然后简介："）或字段罗列（"名称是X，国家Y"）
# 交替分支按优先级排列：先匹配完整的"然后…简介…"指令句，再匹配"简介部分，要自然"引导词，
# 再匹配"要自然/融入信息/比如/要写得像"等零散引导词，最后匹配"名称是X，国家Y"字段罗列
#（字段罗列允许"国家德国，"这种无"是"字的简写，因此 (?:是|:：)? 可省略）。
_DESCRIBE_NOISE_SEGMENT_RE = re.compile(
    r"^[\s，。、,；;：:]+"  # 杂散标点/空白
    r"|^然后(?:第三行开始是|简介部分|正文部分)?(?:简介|描述|介绍|正文)?[，：:]?"
    r"|^第三行开始(?:是|写|的)?(?:简介|正文)?[，：:]?"
    r"|^[，。、\s]*(?:简介|描述|介绍|电台简介|字幕|正文|内容|部分)(?:部分|内容)?[，：:]{0,2}\s*(?:要自然|自然地|尽量自然|融入信息)?[，：:]?"
    r"|^要自然(?:地)?[，：:]?"
    r"|^还要自然(?:地)?[，：:]?"
    r"|^自然(?:[。．!！;；]|[，：:]\s*(?:比如|例如)?|比如|例如)[，：:.\s]*"
    r"|^(?:要|请)?融入信息[，：:]?"
    r"|^融入(?:名称|名字|电台名|国家|地区|语言|标签|编码)[^，。；;]+[，。；;]"
    r"|^所在地[^，。；;]+[，。；;]"
    r"|^不要引导词[，。；;：:]?"
    r"|^等下[^，。；;：:]{0,24}[，。；;：:]?"
    r"|^要写得像[^。；;]{0,40}[。；;]?"
    r"|^(?:要像|像|模仿)爱好者(?:介绍|推荐)?的?[，。；;]?"
    r"|^比如[，：:]?"
    r"|^首先(?=[，：:])"
    r"|^首先开头直接说[，：:]?"
    r"|^首先说(?:这是|来自)[，：:]?"
    r"|^先说这是[，：:]?"
    r"|^这些[，。；;]?"
    r"|^(?:名称|名字|电台名)(?:是|:：)?\s*[^，。；;]+[，。；;]"
    r"|^(?:国家|地区|语言|编码|标签|延迟)(?:是|:：)?\s*[^，。；;]+[，。；;]"
)

# 正文中间/尾部的"思考·修订尾巴"特征词：模型在写完正文后又开始自我检查
# （"等下数下字数"）、逐字计数（"我数下：1摩2洛..."）、自言自语（"哦对"）、
# 复述指令（"还要自然""不要引导词"）。一旦出现，其后内容均为废话。
_MID_NOISE_RE = re.compile(
    r"等下[^，。；;：:]{0,12}"
    r"|(?:我)?数下(?:字数)?[，。；;：:]?"
    r"|再润色|润色一下|组织语言|调整下|重新写|再来一遍"
    r"|哦对|哦再|哦可以|哦第一行|哦数下|哦调整|哦改|哦超了|哦多了|哦差不多|哦这样|哦那"
    r"|哦，要|哦：|哦。"
    r"|要8-15字|80-120字|80到120字"
    r"|还要自然|不要引导词|不能有引导词|避免引导词"
    r"|(?:要)?像爱好者(?:介绍|推荐)?的?[，。；;：:]?"
    r"|首先第一行|第一行是8|第二行|第三行|最后一行"
)

# 引号正文前的"废话引导词"：若引号前存在这些词，说明引号内才是模型最终给出的正文
_QUOTE_LEAD_RE = re.compile(
    r"比如|例如|如下|这样|调整后|最终|改为|改成|组织语言|重新写|再写|再来|最后写成|"
    r"直接说|开头直接说|首先开头直接说|说这样|写成这样|我写[：:]"
)

# 引号正文块：中文引号包裹的一段 >=15 字内容
_QUOTED_BLOCK_RE = re.compile(r"([“\"\u201c])([^”\"\u201d]{15,}?)([”\"\u201d])")


def _extract_quoted_final(desc: str) -> str | None:
    """从"废话引导词 + 引号正文"结构中提取引号内的最终正文。

    思考模型输出常形如：
    '…要自然，比如“来自德国的Dance Wave!是一档主打俄语播报的电子舞曲电台…千万别错过。”等下数下字数？'
    引号内才是最终正文，引号外全是废话。仅当引号前存在引导词（比如/例如/最终/改为）时提取，
    避免误伤正常含引号的简介（如引述台词、口号）。
    """
    if not desc:
        return None
    best = None
    for m in _QUOTED_BLOCK_RE.finditer(desc):
        content = m.group(2).strip()
        # 短标语/格言（<30 字且无逗号顿号）不视为正文，避免把模型的"备选标语"当简介提取
        if len(content) < 30 and not re.search(r"[，。、；;：:]", content):
            continue
        head = desc[max(0, m.start() - 60):m.start()]
        if _QUOTE_LEAD_RE.search(head):
            best = content
    return best


# 分隔符残留：模型偶发连续输出两行分隔符（"---sep---\nsep---\n正文"），
# 按第一个分隔符切分后，"sep---" 会残留粘在正文开头，需先剥离再走后续清洗。
# 兼容变体：---sep--- / sep--- / ---sep / 「SEP」两侧横线数量 0~5 个。
_SEP_RESIDUE_RE = re.compile(r"^(?:\s*[-—–－]{0,5}\s*sep\s*[-—–－]{0,5}\s*)+", re.I)


def _strip_describe_noise(desc: str) -> str:
    """清洗模型输出的电台简介，剥离三类废话：
    1. 开头的"废话前缀"（AI 复读提示词 / 字段罗列）；
    2. 引号包裹的最终正文（"…比如“来自德国的X是…。”等下数下字数" → 取引号内）；
    3. 正文中间/尾部的"思考·修订尾巴"（等下数下字数/哦对/还要自然…）。

    例：
    "。然后第三行开始是简介，要自然，融入信息：名称是Dance Wave!，国家德国，..." 
      → "Dance Wave!，国家德国，..."
    "，然后简介：来自美国的102.7 KIIS FM是..." → "来自美国的102.7 KIIS FM是..."
    "要自然，比如“来自德国的Dance Wave!是一档…千万别错过。”等下数下字数？" → "来自德国的Dance Wave!是一档…千万别错过。"
    """
    if not desc:
        return desc
    # 0.1 剥离残留分隔符（"sep---"）：模型连续输出两行分隔符时，
    #     切分后第二行残留会粘在正文开头，不剥离会变成 "sep---来自英国…" 泄漏给用户。
    desc = _SEP_RESIDUE_RE.sub("", desc)
    if not desc:
        return desc
    # 0. 整段为思考链泄露（无有效正文）：模型把"用户现在需要…做简介"或"首先第一行…"的
    #    思维过程直接输出，此时返回空串由调用方判 None 走兜底。
    #    注：不加"首先说这是"——它也可能是"引导词+有效正文"（剥掉引导词后正文可救，
    #    如"首先说这是来自罗马尼亚的…，主打…"），由 _DESCRIBE_NOISE_SEGMENT_RE 剥离。
    if re.match(r"^(用户现在需要|首先第一行|第一行是8到15)", desc):
        return ""
    # 0.5 整段为字段罗列（无自然语言正文）：模型直接复述数据字段
    #    （"融入名称X，所在地Y，语言Z，标签是A这些。"），剥前缀后残余仍是
    #    字段罗列，判空走兜底重试，避免把数据表格当简介给用户。
    if re.match(
        r"^(?:名称|名字|电台名|融入名称|所在地|国家|地区|语言|编码|标签|延迟)"
        r"(?:是|:：)?\s*[^，。；;]+[，、][^，。；;]*"
        r"(?:名称|所在地|国家|地区|语言|编码|标签|延迟)",
        desc,
    ):
        return ""
    # 1. 优先提取引号内的最终正文（若存在废话引导词 + 引号正文结构）
    quoted = _extract_quoted_final(desc)
    if quoted:
        return quoted.strip()
    # 2. 循环剥离开头废话前缀
    for _ in range(12):
        m = _DESCRIBE_NOISE_SEGMENT_RE.match(desc)
        if not m:
            break
        desc = desc[m.end():]
        desc = desc.lstrip("，。、,；; \t\n\r\"'“”‘’〔【《〈（")
    # 3. 剥离正文中间/尾部的"思考·修订尾巴"：从第一个信号词处截断
    m = _MID_NOISE_RE.search(desc)
    if m:
        # 向前取最近一个句子结束符之后的内容，保证不把半句话切给用户
        cut = m.start()
        last_end = max(
            desc.rfind("。", 0, cut), desc.rfind("！", 0, cut),
            desc.rfind("？", 0, cut), desc.rfind("…", 0, cut),
        )
        desc = desc[:last_end + 1] if last_end > 0 else desc[:cut]
    # 只清理首尾的杂散字符，保留句尾句号（。！？）
    return desc.strip("，、,；; \t\n\r\"'“”‘’〔【《〈（").rstrip()


def _extract_station_name(station_info: str) -> str:
    """从 station_info 中提取电台名称，用于字幕复述检测。

    station_info 格式：名称: xxx\n国家: xxx\n语言: xxx\n标签: xxx...
    """
    if not station_info:
        return ""
    m = re.search(r"名称[:：]\s*([^\n]+)", station_info)
    return m.group(1).strip() if m else ""


def _clean_subtitle(ls: str) -> str:
    """清洗模型输出的字幕行，返回可展示的字幕，无效时返回空串。

    模型常见毛病：
    - 把"字幕："标题："slogan:"等前缀标签整行输出；
    - 没想好字幕时用"—"、"-"、空串占位。
    处理：剥前缀标签；剥完后若为空/纯破折号/纯标点，判为无效返回空串
    （调用方据此当作"无字幕"，不再展示"字幕：—"这类占位）。
    """
    if not ls:
        return ""
    t = ls.strip()
    # 1. 剥离前缀标签（字幕/标题/标语/slogan/subtitle/tagline + 冒号）
    t = re.sub(
        r"^(?:字幕|标题|标语|slogan|subtitle|tagline)\s*[：:]?\s*",
        "", t, flags=re.IGNORECASE,
    ).strip()
    # 2. 无效占位：空串或纯破折号/标点/空白
    if not t:
        return ""
    if re.fullmatch(r"[-—–－_—。、，,;；:：·\s.。!！?？…]+", t):
        return ""
    return t


def _is_fluff_subtitle(ls: str, station_name: str = "") -> bool:
    """废话字幕检测：超长罗列或直接复述电台名。

    合格标语是对电台特色的提炼短句（prompt 要求 8-15 字，
    如"爱琴海畔的民谣之声"），而废话字幕是模型把 station_info
    字段直接拼成一句，例如：
      "流行音乐的魅力尽在Pop Radio Hits，俄罗斯之声，为你带来最热的流行曲风。"
      "ROCKTRESSRADIO，摇滚力量，金属之声"
    这类字幕既不符合长度要求，又复述了电台名/标签，用户不应看到。
    """
    # 1. 超长：prompt 要求 8-15 字，超过 20 字基本是字段罗列/复读
    if len(ls) > 20:
        return True
    # 2. 完整复述电台名（名称长度 >= 3 才有意义，避免误伤"音乐""电台"类短名）
    if station_name and len(station_name) >= 3 and station_name in ls:
        return True
    return False


# 允许出现在简介最末尾的闭合括号/引号：检测截断时剥掉后再看句末标点
_CLOSING_PUNCT = "）】》」』\"'”’"


def _is_truncated_ending(text: str) -> bool:
    """检测正文是否以未闭合的句子结尾（provider 在句中截断）。

    现象：模型输出在句子中间戛然而止（如"明快的鼓"后面本该有"点"），
    结尾没有句末标点。完整简介的最后一句应以 。！？…!?. 收尾。
    结尾若带闭合括号/引号（如"……（值得一听）"），先剥掉再判断。
    """
    if not text:
        return True
    t = text.rstrip(" \t\n\r")
    while t and t[-1] in _CLOSING_PUNCT:
        t = t[:-1]
    return bool(t) and t[-1] not in "。！？…!?."


def _clean_describe(raw: str | None, station_name: str = "") -> str | None:
    """清洗电台简介，剔除模型偶发输出的"思考/推理过程"。

    简介格式：字幕（可选）\n---sep---\n自然段落描述
    （分隔符兼容 ---sep--- 及独立成行的 ---）

    清洗策略：
    1. 去掉 <think>…</think> 块；
    2. 以最后一个分隔符为界，前面取字幕，后面取正文；
    3. 字幕必须是单行短句、不含思考特征词、不超长、不复述电台名，否则丢弃；
    4. 正文校验长度（>=40字）、思考链疑问句、未闭合结尾句、prompt 残留，
       不合格则丢弃走兜底重试。
    """
    if not raw:
        return None
    # 1. 去掉 <think>…</think>（多行、大小写不敏感）
    raw = re.sub(r"<think>.*?</think>", "", raw, flags=re.S | re.I)
    raw = raw.strip()
    if not raw:
        return None

    # 2. 取最后一个分隔符分割字幕与正文（兼容模型输出的变体分隔符：
    #    如 ---sep---、——sep---、--sep--、--- SEP ---，以及独立成行的
    #    markdown 分隔线 ---；避免 sep / --- 泄漏到正文）
    _SEP_RE = re.compile(
        r"[-—–－]{1,5}\s*sep\s*[-—–－]{1,5}"
        r"|(?:^|\n)\s*[-—–－]{3,}\s*(?=\n|$)",
        re.IGNORECASE,
    )
    segs = _SEP_RE.split(raw)
    description = None
    subtitle = ""

    if len(segs) >= 2:
        # 有分隔符 → 正文取最后一段之后的内容
        description = _strip_describe_noise(segs[-1])
        # 字幕取最后一段分隔符之前的内容的最后一行
        head = segs[-2].strip()
        head_lines = [ln.strip() for ln in re.split(r"[\n\r]+", head) if ln.strip()]
        if head_lines:
            ls = _clean_subtitle(head_lines[-1])
            if (
                ls
                and len(ls) <= 50
                and not any(kw in ls for kw in _THINK_KEYWORDS)
                and not _is_fluff_subtitle(ls, station_name)
            ):
                subtitle = ls
    else:
        # 无分隔符 → 整段视为正文
        description = _strip_describe_noise(raw)

    if not description:
        return None

    # 3. 简单校验：正文长度不小于 40 字（prompt 要求 80-120 字，
    #    低于 40 基本是模型把标语/字幕当正文交了，拒绝触发兜底重试）
    if len(description) < 40:
        return None

    # 3.5 思考链泄露检测：模型"自言自语怎么写"时输出大量疑问句
    #    （如"标签没给，语言也没给？哦用户给的语言是空的？那可以说来自比利时…？"）。
    #    正常口语简介几乎不会出现 >= 2 个问号，判为思考痕迹丢弃走兜底。
    if description.count("？") >= 2:
        return None

    # 3.7 未闭合结尾句检测：provider 常在句中截断输出
    #    （如"…专攻桑巴与pagode曲风，明快的鼓"戛然而止），结尾无句末标点
    #    判为截断，丢弃走兜底重试，避免给用户看半句话。
    if _is_truncated_ending(description):
        return None

    # 4. 检测 prompt 残留
    desc_lower = description.lower()
    prompt_leak_count = sum(1 for marker in _PROMPT_LEAK_MARKERS if marker.lower() in desc_lower)
    if prompt_leak_count >= 2:
        return None

    return (subtitle + "\n---sep---\n" + description) if subtitle else ("---sep---\n" + description)


def _zh_ratio(s: str) -> float:
    """计算字符串中中文字符占比（0.0~1.0），用于校验输出语言。"""
    if not s:
        return 0.0
    zh = len(re.findall(r'[\u4e00-\u9fff]', s))
    return zh / max(len(s), 1)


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
        "base_url": "https://apihub.agnes-ai.cn/v1",
        "model": "agnes-3.0-flash",
        "vision": True,   # 支付截图 OCR 的主力
    },
    # DeepSeek 官方（付费）—— 作为 agnes 的兜底。
    # 2026-11 恢复：此前因收费被移除（见 a1258963），现按用户要求重新启用为 fallback，
    # 仅在主 Provider 失败时才会被调用，成本可控。
    "deepseek": {
        "base_url": "https://api.deepseek.com/v1",
        # 2026-11-24：deepseek-chat 已退役（旧别名由 V4.1-Flash 承接）。
        # 官方模型名是 deepseek-flash（deepseek-v4-flash 仍被接受但已退役）。
        "model": "deepseek-flash",
        # V4 系列**默认开启 thinking 且 effort=high**：翻译这类简单任务若不管，
        # 每次请求都会先生成一长段思维链，token 与延迟成倍上升。
        # 这里对 DeepSeek 显式关闭 thinking（走 extra_body 透传）。
        "extra_body": {"thinking": {"type": "disabled"}},
        "vision": True,   # deepseek-flash 支持 image_url（已实测可识别截图文字）
    },
    "groq": {
        "base_url": "https://api.groq.com/openai/v1",
        "model": "gemma2-9b-it",
        "vision": False,
    },
    "google": {
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai/",
        "model": "gemini-3.5-flash",
        "vision": True,
    },
    "togetherai": {
        "base_url": "https://api.together.xyz/v1",
        "model": "google/gemma-4-31B-it",
        "vision": False,
    },
    # 腾讯混元 翻译专用模型（经硅基流动托管，官方标价「免费」）。
    # 字幕翻译首选：实测译文自然、延迟 500~1000ms，成本 0。
    # key_from=siliconflow：同一平台，复用其 API Key，无需单独配置。
    "hunyuanmt": {
        "base_url": "https://api.siliconflow.cn/v1",
        "model": "tencent/Hunyuan-MT-7B",
        "vision": False,          # 纯翻译模型，不能做截图 OCR
        "key_from": "siliconflow",
    },
    # 硅基流动（SiliconFlow）：免费档大量 0 元模型（Qwen/GLM/DeepSeek 系），中文友好
    "siliconflow": {
        "base_url": "https://api.siliconflow.cn/v1",
        "model": "Qwen/Qwen2.5-14B-Instruct",
        "vision": False,   # 纯文本模型，不能用于截图 OCR
    },
}


@dataclass
class Provider:
    name: str
    api_key: str
    base_url: str
    model: str
    client: Optional[object] = None
    # 按场景使用的模型映射（由 BR_AI_{NAME}_{SCENE}_MODEL 环境变量填充，可选）
    scene_models: Optional[dict[str, str]] = None
    # 供应商特有参数，原样透传给 chat.completions.create（可选）。
    # 例：DeepSeek V4 默认开 thinking，传 {"thinking": {"type": "disabled"}} 关闭。
    extra_body: Optional[dict] = None
    # 是否支持视觉输入（image_url）。支付截图 OCR 只能在这类 provider 间降级，
    # 否则会把图片丢给纯文本模型，必然报错或返回垃圾。
    supports_vision: bool = False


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
            base_url = os.getenv("BR_AI_BASE_URL", "") or BUILTIN_PROVIDERS["agnes"]["base_url"]
            model = os.getenv("BR_AI_MODEL", "") or BUILTIN_PROVIDERS["agnes"]["model"]
            self._add_provider(OpenAI, "default", default_key, base_url, model)

        # 2) 按名称扫描内置 provider：BR_AI_GROQ_API_KEY, BR_AI_SILICONFLOW_API_KEY, ...
        for name, cfg in BUILTIN_PROVIDERS.items():
            key = os.getenv(f"BR_AI_{name.upper()}_API_KEY", "")
            # key_from：同一平台的不同模型可共用 Key（如 hunyuanmt 复用 siliconflow）
            if not key and cfg.get("key_from"):
                key = os.getenv(f"BR_AI_{cfg['key_from'].upper()}_API_KEY", "")
            if not key:
                continue
            base_url = os.getenv(f"BR_AI_{name.upper()}_BASE_URL", "") or cfg["base_url"]
            model = os.getenv(f"BR_AI_{name.upper()}_MODEL", "") or cfg["model"]
            # 视觉能力：内置标记，可用 BR_AI_{NAME}_VISION=0/1 覆盖
            # （换了模型但没改内置配置时，用这个环境变量纠正）
            vision_env = os.getenv(f"BR_AI_{name.upper()}_VISION", "")
            vision = cfg.get("vision", False) if vision_env == "" else vision_env == "1"
            # 供应商特有参数（如 DeepSeek 关 thinking）随配置一起下发
            self._add_provider(OpenAI, name, key, base_url, model,
                               extra_body=cfg.get("extra_body"),
                               supports_vision=bool(vision))

        if not self.providers:
            logger.warning("未配置任何 AI Provider（设置 BR_AI_API_KEY 或 BR_AI_GROQ_API_KEY 等）")
        else:
            # 3) 若配置了 BR_AI_PROVIDER_ORDER，按用户指定顺序重排（如 "agnes,siliconflow"）
            order_env = os.getenv("BR_AI_PROVIDER_ORDER", "")
            if order_env:
                custom_order = [x.strip().lower() for x in order_env.split(",") if x.strip()]
                new_ordered = []
                for n in custom_order:
                    for existing in self._ordered_names:
                        if existing.lower() == n and existing not in new_ordered:
                            new_ordered.append(existing)
                for existing in self._ordered_names:
                    if existing not in new_ordered:
                        new_ordered.append(existing)
                self._ordered_names = new_ordered

            names = ", ".join(self._ordered_names)
            logger.info(f"AI Service 就绪: providers=[{names}]")

    def _add_provider(self, OpenAI_cls, name: str, api_key: str, base_url: str, model: str,
                      extra_body: Optional[dict] = None, supports_vision: bool = False):
        """创建并注册一个 Provider。

        extra_body: 供应商特有参数（原样透传给 chat.completions.create）。
                    例：DeepSeek V4 默认开 thinking，传 {"thinking":{"type":"disabled"}}。
        """
        try:
            # max_retries=0：关闭 OpenAI SDK 自带的退避重试。
            # 否则 nvidia 503 会触发 SDK 内部重试（0.46s→0.9s→…），
            # 把 describe() 等实时场景的超时预算全吃掉，导致链尾的
            # 兜底 Provider（如 siliconflow）永远轮不到，最终降级成拼凑文案。
            # 我们自己的 chat() 已按 Provider 顺序做切换与重试，不需要 SDK 再重试。
            client = OpenAI_cls(api_key=api_key, base_url=base_url, max_retries=0)
            scene_models = None
            # 支持通过环境变量覆盖场景模型
            for scene in ("search", "recommend", "describe", "intent"):
                env_model = os.getenv(f"BR_AI_{name.upper()}_{scene.upper()}_MODEL", "")
                if env_model:
                    if scene_models is None:
                        scene_models = {}
                    scene_models[scene] = env_model
            p = Provider(name=name, api_key=api_key[:8] + "...", base_url=base_url,
                         model=model, client=client, scene_models=scene_models,
                         extra_body=extra_body, supports_vision=supports_vision)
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

    def vision_providers(self) -> list[str]:
        """支持视觉输入（image_url）的 provider，按当前优先级顺序。

        截图 OCR 只能在这些之间降级 —— 把图片丢给纯文本模型必然失败。
        """
        return [n for n in self._ordered_names
                if getattr(self.providers.get(n), "supports_vision", False)]

    def chat(self, messages, temperature=0.3, max_tokens=500, provider: str = "",
             validator=None, scene: str = "", timeout: int = 45, retries: int = 1):
        """
        发送聊天请求，失败时自动切换到下一个可用 Provider
        provider 可选: 'default', 'groq', 'siliconflow', 'nvidia' 等，为空则按注册顺序尝试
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
            # 本地 Ollama：/v1 兼容端点 think 参数不生效，走原生 /api/chat + think:false 关思考
            if _is_ollama_local(p.base_url):
                model = p.model
                if scene and p.scene_models and scene in p.scene_models:
                    model = p.scene_models[scene]
                try:
                    content = _chat_ollama_native(p.base_url, model, messages, temperature,
                                                   max_tokens, timeout)
                    if not content or not content.strip():
                        logger.warning(f"Ollama 原生 [{name}] 返回空内容（model={model}）")
                        break
                    if not validator or validator(content, name):
                        logger.info(f"AI 调用成功: provider={name}(ollama), model={model}, scene={scene}")
                        return content, name
                    logger.warning(f"Ollama 原生 [{name}] 验证失败（model={model}）")
                except Exception as e:
                    logger.warning(f"Ollama 原生 [{name}] 调用失败（model={model}）: {e}")
                break  # 本地 Ollama 无其他兜底 Provider，失败即返回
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
                    # 供应商特有参数（如 DeepSeek 的 thinking 开关）。
                    # openai SDK 用 extra_body 透传非标准字段。
                    if p.extra_body:
                        create_kwargs["extra_body"] = p.extra_body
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
                    if not validator or validator(content, name):
                        logger.info(f"AI 调用成功: provider={name}, model={model}, scene={scene}")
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
- reason: 一句话推荐理由（中文，14~28字），要向用户解释「这个电台为什么契合他的预期」——
  结合该电台实际收听的内容类型/语言/地区/氛围来对应他的需求点（比如下班通勤、睡前助眠、想听俄语新闻），像朋友讲解，不要套话（不要"内容丰富""值得收听"这类空话）。如果不契合硬凑的话理由会露馅，不相关的不要硬推。"""
        content, pname = self.chat([
            {"role": "system", "content": "你是一个精确、简洁的电台搜索引擎。只返回 JSON 数组，不返回其他内容。紧凑 JSON 格式，不要换行和缩进。"},
            {"role": "user", "content": prompt},
        ], temperature=0.1, max_tokens=1400, provider=provider, validator=_validate, scene="search")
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
用户偏好上下文（语言/最近收听/常听等）: {user_likes or "未知"}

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
            system_prompt = "You are an English radio editor. Regardless of the language of the station's name, country, language, or tags, your subtitle and description MUST be written in English only, never in any other language. Output only the final result, never output any thinking, analysis, reasoning, or explanation process. Do NOT self-check, repeat instructions, count characters, or use filler words like \"wait\", \"hmm\", \"let me check\". Produce the final polished output directly."
            user_prompt = f"""Describe this radio station:

{station_info}

First line: a short catchy subtitle (8-15 words), like a tagline.
Then a line with exactly: ---sep---
Then a natural paragraph describing the station (80-120 words).

Requirements:
- Output MUST be written in English only, regardless of the language of the station info
- The paragraph must start directly with the description of the station. Never output prefixes or repeated instructions like "Description:", "Here is", "Then", "The third line is", etc.
- Write like a radio enthusiast who knows this station well
- Capture its character and vibe - make people want to tune in
- Naturally incorporate its name, location, language, and tags
- One flowing paragraph only - no section headers, no bullet points, no emojis
- Do NOT use headers like "Content", "Quality", "Connectivity\""""
        else:
            system_prompt = "你是一名中文电台编辑。无论电台的名称、国家、语言、标签等信息用什么语言书写，你的字幕和简介都必须使用简体中文输出，绝对不要使用英文或其他语言。只输出最终结果，绝对不要输出任何思考、分析或推理过程，不要有任何自我检查、复述指令、字数复核或语气词（如“哦”、“等下”、“再润色”、“我数下”）。直接一次性给出最终成品。"
            user_prompt = f"""为以下电台生成简介和字幕：

{station_info}

第一行：一句简短字幕（8-15字），像标语或格言。
第二行：只写 ---sep---
第三行开始：一段电台简介（80-120字）。

要求：
- 必须使用简体中文输出（电台名称等专有名词可保留原文）
- 第三行直接以电台介绍开场，禁止输出"简介："、"描述："、"这是简介"、"然后"、"以下是"等任何引导前缀或指令复读
- 写得像电台爱好者自然地介绍这家电台，让人听了想打开听听
- 自然地融入电台名称、所在地、语言、标签等信息
- 只写一段连贯文字，不要分段、不要用序号、不要用emoji
- 不要出现"内容特色""音频质量""连通性"这类标题词汇
- 直接给出最终成品，禁止任何自我检查、字数复核、逐字计数（如"我数下：1、2、3…"）、复述指令或修订过程，禁止出现"哦"、"等下"、"再润色"、"组织语言"、"调整下"这类语气词
- 风格示例（模仿这种自然语气，不要照抄内容）："来自中国大陆的AsiaFM HD音乐台，是我常听的一家华语电台。它专注播送华语音乐，从经典老歌到流行新作都能满足你，高清音质配合稳定传输，听起来相当舒服。通勤路上、深夜加班，随手打开就能被旋律治愈，喜欢华语音乐的朋友强烈建议收藏。"""
        _station_name = _extract_station_name(station_info)
        def _describe_validator(content: str, pname: str) -> bool:
            """describe 场景校验：清洗后非空 + 中文场景要求中文占比 >= 30%。

            防止不合格输出提前终结兜底链：NVIDIA 免费接口常返回 493 字思考过程
            （"用户现在需要…首先第一行是…等下数下字…"），它非空但清洗后
            中文占比不足。若不校验，chat() 拿到"非空"就立即返回，链尾的
            siliconflow 兜底永远轮不到，最终 describe() 因语言校验失败返回 None。
            """
            cleaned = _clean_describe(content, station_name=_station_name)
            if not cleaned:
                logger.warning(f"Provider [{pname}] describe 输出清洗后为空，切换 Provider")
                return False
            if lang == "zh" and _zh_ratio(cleaned) < 0.30:
                logger.warning(
                    f"Provider [{pname}] describe 中文占比不足 ({_zh_ratio(cleaned):.2f})，切换 Provider"
                )
                return False
            return True

        content, _ = _with_hard_timeout(
            lambda: self.chat([
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ], temperature=0.7, max_tokens=1500, provider=provider, scene="describe",
               timeout=12, retries=0, validator=_describe_validator),
            timeout=35,
            default=(None, ""),
        )
        result = _clean_describe(content, station_name=_station_name)
        # 语言校验：lang='zh' 时要求中文字符占比 >= 30%。
        # 部分 Provider（如 NVIDIA 免费接口）不服从 prompt 的中文约束直接输出英文，
        # 若不加校验会把英文内容写入 zh 缓存，前端语言校验会静默丢弃导致"没有简介"。
        if result and lang == "zh" and _zh_ratio(result) < 0.30:
            result = None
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


def extract_payment_proof(image_bytes: bytes, timeout: int = 45) -> dict | None:
    """从微信/支付宝等支付截图（bytes）提取结构化字段，使用 Agnes 视觉模型。

    返回 dict: {"status","amount","payee","transfer_no","method","provider"} 或 None（识别失败）。
    调用方需自行做业务校验（单号唯一、金额匹配、状态=支付成功）。
    """
    if not image_bytes:
        return None
    try:
        from io import BytesIO
        from PIL import Image
        im = Image.open(BytesIO(image_bytes))
        im.thumbnail((1024, 1024))
        buf = BytesIO()
        im.save(buf, format="JPEG", quality=85)
        image_bytes = buf.getvalue()
    except Exception:
        pass
    import base64
    b64 = base64.b64encode(image_bytes).decode("ascii")
    messages = [
        {"role": "system", "content": (
            "你是支付凭证识别器。从图片提取字段，只返回紧凑 JSON（不要 markdown 代码块、不要其他文字）："
            '{"status":"支付状态，如 支付成功/待支付/已退款",'
            '"amount":金额数字(如28.00),'
            '"payee":"收款人姓名或商户名",'
            '"transfer_no":"转账单号/交易单号",'
            '"method":"支付方式，如 零钱/招商银行储蓄卡(3267)"}'
        )},
        {"role": "user", "content": [
            {"type": "text", "text": "识别这张支付截图"},
            {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + b64}},
        ]},
    ]
    # 视觉 provider 降级链（2026-11-24 修）：
    # 原先写死 provider="agnes"，agnes 一旦 429 限流（实测会频繁触发
    # "reached the API rate limit for free users"），整个 OCR 直接失败，
    # 用户付了钱却开不通 —— 付费通道被单点卡死。
    # 现改为按 vision_providers() 顺序逐个尝试，全部失败才返回 None。
    content, name = None, ""
    vision_order = ai_service.vision_providers()
    if not vision_order:
        logger.error("[ocr] 没有任何支持视觉的 Provider 可用，支付截图无法核验")
        return None
    for _prov in vision_order:
        content, name = ai_service.chat(
            messages, max_tokens=400, provider=_prov, retries=0, timeout=timeout)
        if content:
            if _prov != vision_order[0]:
                logger.warning(f"[ocr] 主 Provider 不可用，已降级到 {_prov}")
            break
        logger.warning(f"[ocr] Provider[{_prov}] 识别失败，尝试下一个")
    if not content:
        logger.error(f"[ocr] 所有视觉 Provider 均失败: {vision_order}")
        return None
    raw = content.strip()
    if raw.startswith("```"):
        raw = raw.strip("`")
        if raw.lower().startswith("json"):
            raw = raw[4:]
    try:
        import json
        import re
        data = json.loads(raw)
    except Exception:
        m = re.search(r"\{.*\}", raw, re.DOTALL)
        if not m:
            return None
        try:
            data = json.loads(m.group(0))
        except Exception:
            return None
    return {
        "status": str(data.get("status", "")),
        "amount": _to_float(data.get("amount")),
        "payee": str(data.get("payee", "")),
        "transfer_no": str(data.get("transfer_no", "")),
        "method": str(data.get("method", "")),
        "provider": name,
    }


def _to_float(v):
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).replace(",", "").replace("￥", "").replace("¥", "").strip()
    try:
        return float(s)
    except Exception:
        return None

