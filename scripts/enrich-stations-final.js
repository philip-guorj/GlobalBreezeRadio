/**
 * enrich-stations-final.js
 * 策略：用 url_resolved 精确匹配 API 数据，补上 delay_ms 等字段
 * 用法：node enrich-stations-final.js
 */
const fs   = require('fs');
const path = require('path');

const STATIONS_FILE = path.join(__dirname, '..', 'www', 'stations_data.js');
const API_BASE = 'https://breezeradio.com.cn/api/v1';

function loadBuiltin() {
    const src = fs.readFileSync(STATIONS_FILE, 'utf8');
    // 提取数组字符串并用 JSON.parse 解析
    const m = src.match(/const BUILTIN_STATIONS = (\[[\s\S]*?\]);/);
    if (!m) throw new Error('无法解析 BUILTIN_STATIONS');
    // 把所有字段键的双引号确保一致（已经是标准 JSON）
    return { raw: src, data: JSON.parse(m[1]) };
}

function saveBuiltin(data) {
    const entries = data.map(s => {
        const json = JSON.stringify(s, null, 4);
        // 每行缩进 8 空格（匹配原始格式）
        return '    ' + json.replace(/\n/g, '\n    ');
    });
    const out = `const BUILTIN_STATIONS = [\n${entries.join(',\n')}\n];\n`;
    fs.writeFileSync(STATIONS_FILE, out, 'utf8');
    console.log('✓ 已写入：' + STATIONS_FILE);
}

async function fetchJSON(url) {
    const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.json();
}

async function main() {
    const { data } = loadBuiltin();
    console.log(`共 ${data.length} 个内置电台，开始匹配 API 数据...`);

    let updated = 0;
    let failed  = 0;

    for (let i = 0; i < data.length; i++) {
        const s = data[i];
        let match = null;

        // 策略 1：用 url_resolved 搜 API（contains 匹配）
        if (s.url_resolved) {
            try {
                const list = await fetchJSON(
                    `${API_BASE}/stations/search?url=${encodeURIComponent(s.url_resolved)}&limit=10`
                );
                // 精确匹配 url_resolved
                match = list.find(x => (x.url_resolved || x.url) === s.url_resolved);
            } catch (e) { /* ignore */ }
        }

        // 策略 2：用 name + country 搜 API
        if (!match) {
            try {
                const list = await fetchJSON(
                    `${API_BASE}/stations/search?name=${encodeURIComponent(s.name)}&country=${encodeURIComponent(s.country)}&limit=10`
                );
                match = list.find(x => x.name.toLowerCase() === s.name.toLowerCase());
            } catch (e) { /* ignore */ }
        }

        if (match) {
            // 补字段（只补内置数据里没有的）
            const fieldsToUpdate = [
                'station_uuid', 'id', 'delay_ms', 'lastcheckok',
                'lastchecktime', 'codec', 'bitrate', 'hls', 'votes',
                'homepage', 'state', 'languagecodes'
            ];
            fieldsToUpdate.forEach(f => {
                if (match[f] !== undefined) {
                    s[f] = match[f];
                }
            });
            updated++;
            console.log(`[${i + 1}/${data.length}] ✓ ${s.name}`);
        } else {
            failed++;
            console.log(`[${i + 1}/${data.length}] ✗ ${s.name} (无匹配)`);
        }

        // 限速：避免把服务端打挂
        await new Promise(r => setTimeout(r, 120));
    }

    console.log(`\n完成：更新 ${updated} 条，失败 ${failed} 条`);
    saveBuiltin(data);
}

main().catch(e => { console.error('脚本执行失败：', e); process.exit(1); });
