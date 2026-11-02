/**
 * 搜索词 zh→en 本地翻译（"同时按英文再搜一遍"的补充搜索词来源）
 *
 * 设计护栏（与产品约定一致）：
 *   1. 只使用本地词典，搜索词绝不出网（无在线翻译 API）
 *   2. 仅中文界面（zh）+ 含 CJK 的查询词才触发；英文界面/纯英文词直接跳过
 *   3. fail-safe：任一中文词查不到词典 → 不翻译（返回 null），行为退回原样
 *   4. 翻译映射缓存 localStorage（br_qe_cache）；总开关 localStorage.br_qe_off='1' 关闭
 *
 * 用法：window.queryToEn('美国爵士') => 'usa jazz'；window.queryToEn('中央人民') => null
 */
(function () {
  'use strict';

  var DICT = {
    // ── 音乐类型 ──
    '爵士乐': 'jazz', '爵士': 'jazz', '蓝调': 'blues', '古典': 'classical', '交响乐': 'symphony', '交响': 'symphony',
    '管弦乐': 'orchestra', '管弦': 'orchestra', '流行': 'pop', '摇滚': 'rock', '乡村音乐': 'country', '乡村': 'country',
    '电子音乐': 'electronic', '电子': 'electronic', '拉丁': 'latin', '嘻哈': 'hip hop', '说唱': 'rap', '灵魂': 'soul',
    '放克': 'funk', '迪斯科': 'disco', '民谣': 'folk', '独立': 'indie', '舞曲': 'dance', '浩室': 'house',
    '迷幻': 'psychedelic', '重金属': 'heavy metal', '金属': 'metal', '朋克': 'punk', '雷鬼': 'reggae', '萨尔萨': 'salsa',
    '梅伦格': 'merengue', '波萨诺瓦': 'bossa nova', '福音': 'gospel', '纯音乐': 'instrumental', '原声音乐': 'acoustic',
    '原声': 'acoustic', '轻音乐': 'soft', '老歌': 'oldies', '金曲': 'classic hits', '经典老歌': 'classic hits',
    '经典': 'classic', '怀旧': 'retro', '排行榜': 'top 40', '热门': 'top', '榜单': 'charts', '音乐': 'music',
    '钢琴': 'piano', '吉他': 'guitar', '小提琴': 'violin', '大提琴': 'cello', '弦乐': 'strings', '现场': 'live',
    '动漫': 'anime', '动画': 'anime', '游戏': 'gaming',
    // ── 场景/情绪 ──
    '新闻': 'news', '体育': 'sports', '交通': 'traffic', '财经': 'business', '商业': 'business',
    '冥想': 'meditation', '助眠': 'sleep', '睡前': 'sleep', '学习': 'study', '健身': 'workout', '运动': 'exercise',
    '跑步': 'running', '瑜伽': 'yoga', '专注': 'focus', '放松': 'relaxing', '减压': 'relaxation',
    '白噪音': 'white noise', '雨声': 'rain sounds', '自然': 'nature', '海浪': 'ocean waves', '海洋': 'ocean', '篝火': 'campfire',
    '晨间': 'morning', '早间': 'morning', '清晨': 'morning', '晚间': 'evening', '深夜': 'late night', '夜间': 'night',
    '午夜': 'midnight', '午后': 'afternoon', '婚礼': 'wedding', '派对': 'party', '圣诞': 'christmas',
    '情人节': 'valentine', '儿童': 'kids', '少儿': 'kids', '教育': 'educational', '有声书': 'audiobook',
    '脱口秀': 'talk show', '谈话': 'talk', '播客': 'podcast', '综艺': 'variety', '情歌': 'love songs',
    '佛教': 'buddhist', '基督教': 'christian', '戏曲': 'xiqu', '评书': 'storytelling', '相声': 'crosstalk',
    '广播': 'broadcast', '电台': 'radio',
    // ── 语言（筛电台语言用）──
    '国语': 'mandarin', '普通话': 'mandarin chinese', '粤语': 'cantonese', '闽南语': 'hokkien',
    '藏语': 'tibetan', '维吾尔语': 'uyghur', '蒙古语': 'mongolian', '华语': 'mandarin',
    // ── 国家/城市（高频）──
    '美国': 'usa', '英国': 'uk', '日本': 'japan', '韩国': 'korea', '德国': 'germany', '法国': 'france',
    '加拿大': 'canada', '澳大利亚': 'australia', '印度': 'india', '巴西': 'brazil', '俄罗斯': 'russia',
    '西班牙': 'spain', '意大利': 'italy', '墨西哥': 'mexico', '菲律宾': 'philippines', '泰国': 'thailand',
    '越南': 'vietnam', '印尼': 'indonesia', '印度尼西亚': 'indonesia', '马来西亚': 'malaysia', '新加坡': 'singapore',
    '中国': 'china', '台湾': 'taiwan', '香港': 'hong kong', '澳门': 'macau',
    '北京': 'beijing', '上海': 'shanghai', '广东': 'guangdong', '广州': 'guangzhou', '深圳': 'shenzhen',
    '杭州': 'hangzhou', '成都': 'chengdu', '重庆': 'chongqing', '武汉': 'wuhan', '南京': 'nanjing',
    '苏州': 'suzhou', '天津': 'tianjin'
  };

  // 最长匹配优先：key 按长度降序
  var KEYS = Object.keys(DICT).sort(function (a, b) { return b.length - a.length; });
  var CJK = /[\u4e00-\u9fff]/;
  var CACHE_KEY = 'br_qe_cache', OFF_KEY = 'br_qe_off', CACHE_MAX = 200;

  /** 纯翻译逻辑（无缓存/开关，供单测） */
  function translateQuery(q) {
    var s = String(q || '').trim();
    if (!s) return null;
    var i = 0, n = s.length, out = [];
    while (i < n) {
      var matched = null;
      for (var k = 0; k < KEYS.length; k++) {
        var key = KEYS[k];
        if (s.substr(i, key.length) === key) { matched = key; break; }
      }
      if (matched) { out.push(DICT[matched]); i += matched.length; continue; }
      var ch = s.charAt(i);
      if (CJK.test(ch)) return null; // 未知中文 → 放弃翻译（fail-safe）
      // 连续字母/数字整块保留（BBC / jazz / 106.7）
      var j = i;
      while (j < n && /[A-Za-z0-9.]/.test(s.charAt(j))) j++;
      if (j === i) { out.push(ch); i++; } else { out.push(s.slice(i, j)); i = j; }
    }
    // 去重（保序，忽略大小写）
    var tokens = out.join(' ').trim().split(/\s+/).filter(Boolean);
    var seen = {}, res = [];
    tokens.forEach(function (t) {
      var k2 = t.toLowerCase();
      if (!seen[k2]) { seen[k2] = 1; res.push(t); }
    });
    return res.join(' ').trim() || null;
  }

  function loadCache() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveCache(q, en) {
    try {
      var c = loadCache();
      c[q] = en;
      var keys = Object.keys(c);
      if (keys.length > CACHE_MAX) {
        var next = {};
        keys.slice(keys.length - CACHE_MAX / 2).forEach(function (k) { next[k] = c[k]; });
        c = next;
      }
      localStorage.setItem(CACHE_KEY, JSON.stringify(c));
    } catch (e) { /* 忽略存储失败 */ }
  }

  var G = typeof window !== 'undefined' ? window : globalThis;

  /** 对外入口：按需翻译；不满足条件一律返回 null */
  G.queryToEn = function (q) {
    try {
      if (localStorage.getItem(OFF_KEY) === '1') return null;
      var lang = (typeof window.getLanguage === 'function') ? window.getLanguage() : 'zh';
      if (lang !== 'zh') return null;
      var s = String(q || '').trim();
      if (!s || !CJK.test(s)) return null;
      var cached = loadCache()[s];
      if (cached) return cached;
      var en = translateQuery(s);
      if (en) saveCache(s, en);
      return en;
    } catch (e) { return null; }
  };

  // 单测钩子
  G._queryEnTranslate = translateQuery;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { translateQuery: translateQuery };
  }
})();
