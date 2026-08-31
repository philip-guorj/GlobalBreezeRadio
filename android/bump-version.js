/**
 * 寰宇听风 APK 版本号自动递增脚本
 * 用法：node bump-version.js [--major|--minor|--patch]
 * 默认：--patch (补丁版本 +1，如 2.0 → 2.1)
 * --minor: 次版本 +1 (如 2.0 → 3.0)
 * --major: 主版本 +1 (如 2.0 → 3.0)
 *
 * versionCode 每次自动 +1
 */

const fs = require('fs');
const path = require('path');

const versionFile = path.join(__dirname, 'version.properties');

if (!fs.existsSync(versionFile)) {
    console.error('❌ version.properties 不存在！');
    process.exit(1);
}

const content = fs.readFileSync(versionFile, 'utf-8');
const lines = content.split('\n');

let versionCode = 1;
let versionName = '1.0';

lines.forEach(line => {
    if (line.startsWith('versionCode=')) {
        versionCode = parseInt(line.split('=')[1]);
    }
    if (line.startsWith('versionName=')) {
        versionName = line.split('=')[1];
    }
});

// 解析 versionName (假设格式为 x.y 或 x.y.z)
const parts = versionName.split('.').map(Number);
while (parts.length < 3) parts.push(0); // 补齐到3位

const args = process.argv.slice(2);
let bumpType = 'patch';

if (args.includes('--major')) bumpType = 'major';
else if (args.includes('--minor')) bumpType = 'minor';
else if (args.includes('--patch')) bumpType = 'patch';

// 递增 versionName
switch (bumpType) {
    case 'major':
        parts[0] += 1;
        parts[1] = 0;
        parts[2] = 0;
        break;
    case 'minor':
        parts[1] += 1;
        parts[2] = 0;
        break;
    case 'patch':
    default:
        parts[2] += 1;
        break;
}

const newVersionName = parts.slice(0, 3).join('.');
const newVersionCode = versionCode + 1;

// 写回文件
const newContent = content
    .replace(/versionCode=\d+/, `versionCode=${newVersionCode}`)
    .replace(/versionName=.*/, `versionName=${newVersionName}`);

fs.writeFileSync(versionFile, newContent);

console.log(`✅ 版本号已更新：
  versionCode: ${versionCode} → ${newVersionCode}
  versionName: ${versionName} → ${newVersionName}
  递增类型: ${bumpType}`);

// 同步 package.json 中的 version 字段
const packageJsonPath = path.join(__dirname, '..', 'package.json');
if (fs.existsSync(packageJsonPath)) {
    const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
    pkg.version = newVersionName;
    fs.writeFileSync(packageJsonPath, JSON.stringify(pkg, null, 2) + '\n');
    console.log(`📦 package.json version 已同步为 ${newVersionName}`);
} else {
    console.log(`⚠️  未找到 package.json，跳过同步`);
}

// 同步 www/index.html 中的 meta 版本标签（version / app-version-code）
const indexHtmlPath = path.join(__dirname, '..', 'www', 'index.html');
if (fs.existsSync(indexHtmlPath)) {
    let html = fs.readFileSync(indexHtmlPath, 'utf-8');
    let changed = false;
    const newHtml = html
        .replace(/<meta name="version" content="[^"]*"/, `<meta name="version" content="${newVersionName}"`)
        .replace(/<meta name="app-version-code" content="\d+"/, `<meta name="app-version-code" content="${newVersionCode}"`);
    if (newHtml !== html) {
        html = newHtml;
        changed = true;
        console.log(`🌐 www/index.html meta 版本已同步为 ${newVersionName} (${newVersionCode})`);
    } else {
        console.log(`⚠️  www/index.html 中未找到 version meta 标签，请手动检查`);
    }
    // 同步 JS/CSS 的 ?v=x.y.z 缓存版本参数 → 强制浏览器/SW 缓存失效（只匹配版本号形式，不影响 manifest?v=20260822、sw.js?v=20260831n 等日期参数）
    const finalHtml = html.replace(/\?v=\d+\.\d+(\.\d+)?/g, `?v=${newVersionName}`);
    if (finalHtml !== html) {
        html = finalHtml;
        changed = true;
        console.log(`🔧 www/index.html 缓存版本参数已统一为 ?v=${newVersionName}`);
    }
    if (changed) fs.writeFileSync(indexHtmlPath, html);
} else {
    console.log(`⚠️  未找到 www/index.html，跳过 meta 同步`);
}
