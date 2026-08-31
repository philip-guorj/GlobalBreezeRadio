// 模拟 _loadCachedLanguageStations 的恢复逻辑，验证新旧缓存格式
function restore(slim) {
    return slim.map(function(s) {
        return {
            name: s.n,
            url: s.u,
            url_resolved: s.u,
            countrycode: s.c,
            tags: s.t,
            language: s.l,
            favicon: s.f,
            state: s.st,
            clickcount: s.cl,
            delay_ms: s.d,
            lastcheckok: s.lc === 1,
            station_id: s.id,
            id: s.id,
            station_uuid: s.su || (typeof s.id === 'string' && /^[0-9a-f]{8}-/i.test(s.id) ? s.id : '') || '',
            is_active: true
        };
    });
}

// 模拟 _fetchDbRecommendations 的 uuid 提取
function extractUuid(station) {
    return station && (station.station_uuid || station.station_id || station.id || '');
}

// 场景1：旧缓存（无 su 字段）—— station_id 是数字
var oldSlim = [{ n: 'Dance Wave!', u: 'http://x', id: 11347, t: 'dance,electronic', l: 'english' }];
var oldStations = restore(oldSlim);
console.log('场景1 旧缓存(无su):');
console.log('  station_uuid =', JSON.stringify(oldStations[0].station_uuid));
console.log('  uuid 提取    =', extractUuid(oldStations[0]), '(数字id → 后端已兼容)');

// 场景2：新缓存（有 su 字段）
var newSlim = [{ n: 'Dance Wave!', u: 'http://x', id: 11347, t: 'dance', l: 'english', su: 'e6171dd0-fa39-47b4-80ee-a5ff26dc8d15' }];
var newStations = restore(newSlim);
console.log('\n场景2 新缓存(有su):');
console.log('  station_uuid =', JSON.stringify(newStations[0].station_uuid));
console.log('  uuid 提取    =', extractUuid(newStations[0]), '(真实uuid → 直接命中)');

// 场景3：旧缓存但 id 本身是 uuid 字符串
var oldSlim2 = [{ n: 'X', u: 'http://x', id: 'e6171dd0-fa39-47b4-80ee-a5ff26dc8d15', t: 'dance', l: 'english' }];
var oldStations2 = restore(oldSlim2);
console.log('\n场景3 旧缓存但id是uuid:');
console.log('  station_uuid =', JSON.stringify(oldStations2[0].station_uuid));
console.log('  uuid 提取    =', extractUuid(oldStations2[0]), '(兼容判断生效)');

var ok = extractUuid(oldStations[0]) !== '' && extractUuid(newStations[0]) === 'e6171dd0-fa39-47b4-80ee-a5ff26dc8d15' && extractUuid(oldStations2[0]) === 'e6171dd0-fa39-47b4-80ee-a5ff26dc8d15';
console.log('\n验证结果:', ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
