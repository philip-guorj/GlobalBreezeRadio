/**
 * enrich-stations.js
 * 为 stations_data.js 中的内置电台批量补充 delay_ms / lastcheckok 等字段
 *
 * 用法：node scripts/enrich-stations.js
 */

const fs   = require('fs');
const path = require('path');
const https = require('https');

const STATIONS_FILE = path.join(__dirname, '..', 'www', 'stations_data.js');
const API_BASE      = 'https://breezeradio.com.cn/api/v1/stations';

// ── 从 stations_data.js 提取 BUILTIN_STATIONS 数组 ────────────────────
function loadBuiltinStations() {
    const code = fs.readFileSync(STATIONS_FILE, 'utf8');
    // 匹配 const BUILTIN_STATIONS = [ ... ];（支持 Unix/Windows 换行）
    const match = code.match(/const\s+BUILTIN_STATIONS\s*=\s*([\[][\s\S]*?[\]])\s*;/);
    if (!match) throw new Error('无法提取 BUILTIN_STATIONS 数组');
    // 用 Function 执行，避免直接 eval 的上下文问题
    const fn = new Function('return ' + match[1] + ';');
    const arr = fn();
    if (!Array.isArray(arr)) throw new Error('解析结果不是数组');
    return arr;
}

// ── 调用 API 搜索电台 ─────────────────────────────────────────────────
function apiSearch(keyword) {
    return new Promise((resolve, reject) => {
        const url = `${API_BASE}?keyword=${encodeURIComponent(keyword)}&limit=10`;
        const req = https.get(url, { timeout: 8000 }, (res) => {
            let data = '';
            res.on('data',  chunk => data += chunk);
            res.on('end', () => {
                try {
                    const json = JSON.parse(data);
                    resolve(json.data || []);
                } catch (e) {
                    reject(new Error('JSON 解析失败: ' + e.message));
                }
            });
        });
        req.on('error', reject);
        req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    });
}

// ── 在搜索结果中找最佳匹配 ───────────────────────────────────────────
function findBestMatch(station, results) {
    const sName = (station.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const sUrl  = (station.url_resolved || station.url || '').toLowerCase();

    // 1) 优先按 stationuuid 匹配（如果有）
    if (station.stationuuid) {
        const hit = results.find(r => (r.station_uuid || '') === station.stationuuid);
        if (hit) return hit;
    }

    // 2) 按名称归一化后精确匹配
    const exact = results.find(r => {
        const rName = (r.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        return rName === sName || rName.includes(sName) || sName.includes(rName);
    });
    if (exact) return exact;

    // 3) 按 url_resolved 匹配
    const byUrl = results.find(r => {
        const rUrl = (r.url_resolved || r.url || '').toLowerCase();
        return rUrl === sUrl || rUrl.includes(sUrl) || sUrl.includes(rUrl);
    });
    if (byUrl) return byUrl;

    // 4) 兜底：返回第一个结果
    return results[0] || null;
}

// ── 主流程 ─────────────────────────────────────────────────────────────
(async () => {
    const stations = loadBuiltinStations();
    console.log(`📦 共 ${stations.length} 个内置电台`);

    let matched = 0;
    let updated = 0;
    const failures = [];

    for (let i = 0; i < stations.length; i++) {
        const s = stations[i];
        const name = s.name || '';
        if (!name) continue;

        // 已有合理的 delay_ms 则跳过
        if (s.delay_ms && s.delay_ms > 0 && s.delay_ms < 100000) {
            process.stdout.write(`⏭️  [${i + 1}/${stations.length}] ${name} — 已有 delay_ms=${s.delay_ms}，跳过\n`);
            matched++;
            continue;
        }

        process.stdout.write(`🔍 [${i + 1}/${stations.length}] ${name} ... `);

        try {
            const results = await apiSearch(name);
            if (!results || results.length === 0) {
                process.stdout.write('未找到\n');
                failures.push({ name, reason: 'no results' });
                await sleep(200);
                continue;
            }

            const best = findBestMatch(s, results);
            if (!best) {
                process.stdout.write('无匹配结果\n');
                failures.push({ name, reason: 'no match' });
                await sleep(200);
                continue;
            }

            const newDelay     = best.delay_ms;
            const newLastCheck = best.lastcheckok;

            if (newDelay !== undefined) {
                s.delay_ms     = newDelay;
                s.lastcheckok  = newLastCheck;
                s.delay_source = 'api';
                process.stdout.write(`✅ delay_ms=${newDelay}  lastcheckok=${newLastCheck}\n`);
                updated++;
            } else {
                process.stdout.write('API 结果中无 delay_ms 字段\n');
            }
            matched++;
        } catch (e) {
            process.stdout.write(`❌ 错误: ${e.message}\n`);
            failures.push({ name, reason: e.message });
        }

        await sleep(150);   // 限速，避免刷爆 API
    }

    console.log(`\n📊 完成：匹配 ${matched}/${stations.length}，更新 ${updated}，失败 ${failures.length}`);
    if (failures.length) {
        console.log('❌ 失败列表:');
        failures.forEach(f => console.log(`  - ${f.name}: ${f.reason}`));
    }

    // ── 写回文件 ─────────────────────────────────────────────────────
    writeStationsFile(stations);
    console.log('✅ 已写回 stations_data.js');
})();

function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

// ── 将数组写回 stations_data.js（保持 JS 对象字面量格式） ─────────
function writeStationsFile(stations) {
    const indent = (obj, level = 1) => {
        const pad    = ' '.repeat(level * 4);
        const padInner = ' '.repeat((level + 1) * 4);
        const entries = [];
        for (const [k, v] of Object.entries(obj)) {
            let val;
            if (typeof v === 'string') {
                val = '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
            } else if (typeof v === 'number') {
                val = v;
            } else if (typeof v === 'boolean') {
                val = v;
            } else {
                val = JSON.stringify(v);
            }
            entries.push(`${padInner}${k}: ${val}`);
        }
        return `{\n${entries.join(',\n')}\n${pad}}`;
    };

    const arrStr = stations.map(s => indent(s, 1)).join(',\n\n');
    const now = new Date().toISOString().slice(0, 19);
    const content = `// 内置电台列表 — 由 enrich-stations.js 更新\n// 最后更新: ${now}\n\nconst BUILTIN_STATIONS = [\n${arrStr}\n];\n`;
    fs.writeFileSync(STATIONS_FILE, content, 'utf8');
}
