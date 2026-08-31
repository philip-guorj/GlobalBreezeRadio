// 验证缓存修复：版本参数统一 + SW 配置
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'www');

function check(title, cond, extra) {
    console.log((cond ? 'PASS' : 'FAIL') + ' | ' + title + (extra ? ' | ' + extra : ''));
}

// 1. index.html
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf-8');
const metaVer = (html.match(/<meta name="version" content="([^"]+)"/) || [])[1];
const metaCode = (html.match(/<meta name="app-version-code" content="(\d+)"/) || [])[1];
check('index.html meta version', metaVer === '5.19.1', 'meta=' + metaVer);
check('index.html app-version-code', metaCode === '680', 'code=' + metaCode);
const leftover = (html.match(/\?v=5\.17\.0/g) || []).length;
check('index.html 无残留 5.17.0 参数', leftover === 0, '残留=' + leftover);
const allParams = (html.match(/\?v=[\d.]+[a-z]*/g) || []);
const bad = allParams.filter(p => p !== '?v=5.19.1');
check('index.html 所有版本参数统一 5.19.1', bad.length === 0, '异常=' + JSON.stringify(bad));
check('index.html SW 注册参数为版本号', html.includes("register('sw.js?v=5.19.1'"), '');
const hasDb = html.includes('similar');
console.log('  (index.html 引用 /stations/similar 相关: ' + hasDb + ')');

// 2. sw.js
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf-8');
const cv = (sw.match(/CACHE_VERSION = (\d+)/) || [])[1];
check('sw.js CACHE_VERSION=47', cv === '47', 'cv=' + cv);

// 3. station-manager.js 包含数据库推荐逻辑
const sm = fs.readFileSync(path.join(root, 'station-manager.js'), 'utf-8');
check('station-manager.js 含 _fetchDbRecommendations', sm.includes('_fetchDbRecommendations'));
check('station-manager.js 含 _renderRecommendations', sm.includes('_renderRecommendations'));
check('station-manager.js 含 data-rec-source', sm.includes("data-rec-source"));

// 4. bump-version.js 含缓存参数同步逻辑
const bump = fs.readFileSync(path.join(__dirname, '..', 'android', 'bump-version.js'), 'utf-8');
check('bump-version.js 含版本参数同步', bump.includes('缓存版本参数已统一'));

// 5. 服务器接口可用性（远程）
console.log('---');
console.log('以上为本地静态验证。');
