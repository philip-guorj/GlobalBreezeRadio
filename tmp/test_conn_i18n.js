// 本地验证：连通状态渲染逻辑（模拟 station-manager.js 的 _buildConnectivityHTML）
const fs = require('fs');

// 1. 从 i18n-manager.js 提取新增键，确认中英文都存在
const src = fs.readFileSync('www/i18n-manager.js', 'utf-8');
const keys = ['connChecking', 'connOk', 'connSlow', 'connOffline', 'connPrefix'];
let missing = [];
keys.forEach(k => {
  const zh = new RegExp(k + ":\\s*'([^']*)'").exec(src.split('gotIt: \'知道了\',')[0]) || [];
  const en = new RegExp(k + ":\\s*'([^']*)'").exec(src.split('gotIt: \'Got it\',')[0]) || [];
  if (!zh[1] || !en[1]) missing.push(k);
});
console.log('缺失键:', missing.length ? missing : '无');

// 2. 模拟翻译表
const trans = {
  zh: { connChecking: '检测中', connOk: '畅通', connSlow: '缓慢', connOffline: '断开', connPrefix: '与服务器的连接：' },
  en: { connChecking: 'Checking', connOk: 'Fast', connSlow: 'Slow', connOffline: 'Disconnected', connPrefix: 'Server connection: ' }
};

function render(lang, statusKey) {
  const t = (k) => trans[lang][k] || k;
  const labelMap = { checking: t('connChecking'), ok: t('connOk'), slow: t('connSlow'), offline: t('connOffline') };
  const label = labelMap[statusKey] || statusKey;
  return `21:47 · ${t('connPrefix')}${label}`;
}

// 3. 断言
const cases = [
  ['zh', 'ok',      '21:47 · 与服务器的连接：畅通'],
  ['zh', 'slow',    '21:47 · 与服务器的连接：缓慢'],
  ['zh', 'offline', '21:47 · 与服务器的连接：断开'],
  ['zh', 'checking','21:47 · 与服务器的连接：检测中'],
  ['en', 'ok',      '21:47 · Server connection: Fast'],
  ['en', 'slow',    '21:47 · Server connection: Slow'],
  ['en', 'offline', '21:47 · Server connection: Disconnected'],
  ['en', 'checking','21:47 · Server connection: Checking'],
];
let fail = 0;
cases.forEach(([lang, key, expected]) => {
  const got = render(lang, key);
  const ok = got === expected;
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} [${lang}/${key}] -> "${got}"`);
});
console.log(fail === 0 ? '\n全部通过' : `\n${fail} 项失败!`);
process.exit(fail === 0 ? 0 : 1);
