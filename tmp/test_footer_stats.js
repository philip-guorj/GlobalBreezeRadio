// 模拟 i18n t() 函数 + 统计 HTML 生成逻辑，验证多占位符替换
function t(key) {
    var lang = 'zh';
    var translations = {
        zh: {
            footerStatsAvailable: '当前可用电台{0}个，今日新增电台{1}个',
            footerStatsChecks: '已完成{0}个电台的连通性测试、{1}个电台的响度检测、{2}个电台的内容鉴定'
        },
        en: {
            footerStatsAvailable: '{0} stations available, {1} added today',
            footerStatsChecks: 'Connectivity tested: {0} stations, Loudness measured: {1} stations, Content analyzed: {2} stations'
        }
    };
    var text = (translations[lang] && translations[lang][key]) || key;
    for (var i = 1; i < arguments.length; i++) {
        text = text.replace('{' + (i-1) + '}', arguments[i]);
    }
    return text;
}

// 模拟 stats 数据（来自 /api/v1/stats）
var stats = { active_stations: 37562, new_today: 5, connectivity_tested: 37562, loudness_tested: 36597, content_analyzed: 37200 };

function n(v) { return (typeof v === 'number') ? v.toLocaleString() : (v || 0); }

// 生成两行
var line1 = t('footerStatsAvailable', n(stats.active_stations), n(stats.new_today));
var line2 = t('footerStatsChecks', n(stats.connectivity_tested), n(stats.loudness_tested), n(stats.content_analyzed));

console.log('行1:', line1);
console.log('行2:', line2);

// 断言
var ok = true;
if (line1 !== '当前可用电台37,562个，今日新增电台5个') { console.error('FAIL 行1'); ok = false; }
if (line2 !== '已完成37,562个电台的连通性测试、36,597个电台的响度检测、37,200个电台的内容鉴定') { console.error('FAIL 行2: ' + line2); ok = false; }
console.log(ok ? 'PASS: 中文两行统计生成正确' : 'FAIL');

// 英文验证
t.__proto__ = null; // reset not needed
// 单独测试英文
function t2(key) {
    var lang = 'en';
    var translations = {
        en: {
            footerStatsAvailable: '{0} stations available, {1} added today',
            footerStatsChecks: 'Connectivity tested: {0} stations, Loudness measured: {1} stations, Content analyzed: {2} stations'
        }
    };
    var text = (translations[lang] && translations[lang][key]) || key;
    for (var i = 1; i < arguments.length; i++) {
        text = text.replace('{' + (i-1) + '}', arguments[i]);
    }
    return text;
}
var e1 = t2('footerStatsAvailable', n(stats.active_stations), n(stats.new_today));
var e2 = t2('footerStatsChecks', n(stats.connectivity_tested), n(stats.loudness_tested), n(stats.content_analyzed));
console.log('EN行1:', e1);
console.log('EN行2:', e2);
if (e1 === '37,562 stations available, 5 added today' && e2 === 'Connectivity tested: 37,562 stations, Loudness measured: 36,597 stations, Content analyzed: 37,200 stations') {
    console.log('PASS: 英文两行统计生成正确');
} else {
    console.error('FAIL 英文');
}
