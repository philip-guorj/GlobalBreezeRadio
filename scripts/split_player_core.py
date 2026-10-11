#!/usr/bin/env python3
"""将 station-manager.js 中的播放核心函数拆分到 modules/player-core.js"""

import re
import os

sm_path = os.path.join(os.path.dirname(os.path.dirname(__file__)), 'www', 'station-manager.js')
pc_path = os.path.join(os.path.dirname(os.path.dirname(__file__)), 'www', 'modules', 'player-core.js')
idx_path = os.path.join(os.path.dirname(os.path.dirname(__file__)), 'www', 'index.html')

with open(sm_path, 'r', encoding='utf-8') as f:
    content = f.read()

lines = content.split('\n')
print(f"Total lines in station-manager.js: {len(lines)}")

# =============================================================
# 第1步：找到所有需要移除的函数起止行号
# =============================================================

# 函数列表：(函数名, 起始关键词)
functions_to_remove = [
    # r"^    function autoReportDuration\(",
    # r"^    function autoReportDelay\(",
    # r"^    function startAutoReport\(",
    # r"^    function startAutoDelayCheck\(",
    # r"^    function stopAutoDelayCheck\(",
    # r"^    function stopAutoReport\(",
    # r"^    function finalizeListenSession\(",
    # r"^    function startListenSession\(",
    # r"^    function stopPlayback\(",
    # r"^    function _tryAutoResume\(",
    # r"^    async function playStation\(",
    # r"^    function playNextStation\(",
    # r"^    function playPreviousStation\(",
    # r"^    function togglePlay\(",
    # r"^    function reportPlayback\(",
]

# Actually let's find all function starts by pattern matching
function_patterns = [
    (r'^    function autoReportDuration\(', None),
    (r'^    function autoReportDelay\(', None),
    (r'^    function startAutoReport\(', None),
    (r'^    function startAutoDelayCheck\(', None),
    (r'^    function stopAutoDelayCheck\(', None),
    (r'^    function stopAutoReport\(', None),
    (r'^    function finalizeListenSession\(', None),
    (r'^    function startListenSession\(', None),
    (r'^    function stopPlayback\(', None),
    (r'^    function _tryAutoResume\(', None),
    (r'^    async function playStation\(', None),
    (r'^    function playNextStation\(', None),
    (r'^    function playPreviousStation\(', None),
    (r'^    function togglePlay\(', None),
    (r'^    function reportPlayback\(', None),
]

# Also need to find _findCurrentInDisplayList, _findInStationsByDisplayIdx exports
# _startRecommendTimer, _stopRecommendTimer, _tryLocalRecommendFn exports

def find_function_line(pattern, start_from=0):
    for i in range(start_from, len(lines)):
        if re.match(pattern, lines[i]):
            return i
    return -1

# Find the end of a function (next function at same indent level, or non-whitespace line)
def find_function_end(start_line, indent='    '):
    brace_count = 0
    in_function = False
    for i in range(start_line, len(lines)):
        line = lines[i]
        # Count braces
        for ch in line:
            if ch == '{':
                brace_count += 1
                in_function = True
            elif ch == '}':
                brace_count -= 1
        if in_function and brace_count == 0:
            # Check if next line (if any) is not continuation
            # Return the current line
            return i + 1  # inclusive end
    return len(lines)

# Find and list all functions
function_ranges = []
for pattern, _ in function_patterns:
    start = find_function_line(pattern)
    if start >= 0:
        end = find_function_end(start)
        function_ranges.append((start, end, pattern))
        print(f"  Found: line {start+1}-{end} ({end-start} lines): {pattern[7:-2]}")
    else:
        print(f"  NOT FOUND: {pattern[7:-2]}")

# =============================================================
# 第2步：提取函数代码到 player-core.js
# =============================================================

# Collect all function code
extracted_functions = {}
for start, end, pattern in function_ranges:
    # Get function code
    func_code = '\n'.join(lines[start:end])
    # Store with function name as key
    m = re.search(r'function\s+(\w+)|async\s+function\s+(\w+)', func_code)
    if m:
        name = m.group(1) or m.group(2)
        extracted_functions[name] = func_code

print(f"\nExtracted {len(extracted_functions)} functions")

# =============================================================
# 第3步：生成 player-core.js
# =============================================================

# Build the new module
module_code = '''// ============================================================
// player-core.js — 播放核心控制模块
// 从 station-manager.js 自动拆分生成
// 必须在其之后加载
// ============================================================

(function() {
    'use strict';

    var AUTO_REPORT_INTERVAL = 300000; // 5分钟

'''

# Add each function
function_order = [
    'autoReportDuration',
    'autoReportDelay',
    'startAutoReport',
    'startAutoDelayCheck',
    'stopAutoDelayCheck',
    'stopAutoReport',
    'finalizeListenSession',
    'startListenSession',
    'stopPlayback',
    '_tryAutoResume',
    'playStation',
    'playNextStation',
    'playPreviousStation',
    'togglePlay',
    'reportPlayback',
]

# We need to rewrite the functions to use window.__BR for shared variables
# and window.xxx for helper functions
replacements = {
    # Shared state variables -> window.__BR
    'playStationLock': 'window.__BR.playStationLock',
    '_lpSkipClick': 'window.__BR._lpSkipClick',
    '_currentListenStation': 'window.__BR._currentListenStation',
    '_currentListenStartTime': 'window.__BR._currentListenStartTime',
    '_currentSessionId': 'window.__BR._currentSessionId',
    '_autoReportTimer': 'window.__BR._autoReportTimer',
    '_autoDelayTimer': 'window.__BR._autoDelayTimer',
    '_listenAccumulatedMs': 'window.__BR._listenAccumulatedMs',
    '_wasPlayingBeforeOffline': 'window.__BR._wasPlayingBeforeOffline',
    '_wasPlayingStationUrl': 'window.__BR._wasPlayingStationUrl',
    '_autoResumeRetries': 'window.__BR._autoResumeRetries',
    '_lastRecommendTime': 'window.__BR._lastRecommendTime',
    '_hasLocalRecommend': 'window.__BR._hasLocalRecommend',
    'hasShownError': 'window.__BR.hasShownError',
    'currentExoPlayerUrl': 'window.__BR.currentExoPlayerUrl',
    'isUsingExoPlayer': 'window.__BR.isUsingExoPlayer',
    '_currentPlayingStation': 'window.__BR._currentPlayingStation',
    'playbackStartTime': 'window.__BR.playbackStartTime',
    '_exoPlayingGen': 'window.__BR._exoPlayingGen',
    '_exoPlaybackTimer': 'window.__BR._exoPlaybackTimer',
    '_recommendCheckInterval': 'window.__BR._recommendCheckInterval',
    'savedVolume': 'window.__BR.savedVolume',
    '_sppState': 'window.__BR._sppState',
    '_currentDisplayList': 'window._currentDisplayList',
}

# Functions that are staying in station-manager and need window bridge
iife_funcs = {
    '_startRecommendTimer': 'window.__BR._startRecommendTimer',
    '_stopRecommendTimer': 'window.__BR._stopRecommendTimer',
    '_tryLocalRecommend': 'window.__BR._tryLocalRecommendFn',
    '_findCurrentInDisplayList': 'window.__BR._findCurrentInDisplayList',
    '_findInStationsByDisplayIdx': 'window.__BR._findInStationsByDisplayIdx',
}

# Also need to handle `stations`, `favorites`, `currentStationIndex` -> window.*
# These are already on window via Object.defineProperty getter/setter
# But in the IIFE they're accessed as bare names, which in the new file will
# resolve as window.xxx (since they're not in local scope)

# For _MAX_AUTO_RESUME_RETRIES and _NETWORK_STABLE_DELAY, we'll inline them
# as they're only used in _tryAutoResume

for name in function_order:
    if name in extracted_functions:
        code = extracted_functions[name]
        
        # Skip the first declaration lines for the new file
        # (keep the function signature)
        func_lines = code.split('\n')
        
        # For functions that have _MAX_AUTO_RESUME_RETRIES or _NETWORK_STABLE_DELAY
        # (These are in _tryAutoResume), keep the const declarations
        if name == '_tryAutoResume':
            # These consts were in the IIFE scope, need to be in function
            pass
        
        module_code += code + '\n\n'
    else:
        print(f"  WARNING: Function '{name}' not found in extracted set")

module_code += '''    // ======================== 导出 ========================

    window.playStation = playStation;
    window.stopPlayback = stopPlayback;
    window.togglePlay = togglePlay;
    window.playNextStation = playNextStation;
    window.playPreviousStation = playPreviousStation;
    window.reportPlayback = reportPlayback;
    window.startListenSession = startListenSession;
    window.finalizeListenSession = finalizeListenSession;
    window.startAutoReport = startAutoReport;
    window.stopAutoReport = stopAutoReport;
    window.startAutoDelayCheck = startAutoDelayCheck;
    window.stopAutoDelayCheck = stopAutoDelayCheck;
    window._tryAutoResume = _tryAutoResume;

    window.PlayerCore = {
        playStation: playStation,
        stopPlayback: stopPlayback,
        togglePlay: togglePlay,
        playNextStation: playNextStation,
        playPreviousStation: playPreviousStation,
        reportPlayback: reportPlayback,
        startListenSession: startListenSession,
        finalizeListenSession: finalizeListenSession,
        startAutoReport: startAutoReport,
        stopAutoReport: stopAutoReport,
        startAutoDelayCheck: startAutoDelayCheck,
        stopAutoDelayCheck: stopAutoDelayCheck,
        _tryAutoResume: _tryAutoResume
    };
})();
'''

os.makedirs(os.path.dirname(pc_path), exist_ok=True)
with open(pc_path, 'w', encoding='utf-8') as f:
    f.write(module_code)

print(f"\nWritten player-core.js ({len(module_code)} bytes)")

# =============================================================
# 第4步：从 station-manager.js 中移除函数
# =============================================================

# Remove functions in reverse order (to keep line numbers stable)
function_ranges.sort(key=lambda x: -x[0])

new_lines = list(lines)
for start, end, pattern in sorted(function_ranges, key=lambda x: -x[0]):
    # Replace with empty
    for i in range(start, end):
        new_lines[i] = None  # Mark for removal

# Filter out removed lines and merge
kept_lines = [l for l in new_lines if l is not None]

# =============================================================
# 第5步：在 station-manager.js 中添加桥接和函数导出
# =============================================================

# Find the position to insert window.__BR bridge (after var declarations, before _isRecommendEligible)
# Find _isRecommendEligible
insert_bridge_after = -1
for i, line in enumerate(kept_lines):
    if '_isRecommendEligible' in line:
        insert_bridge_after = i
        break

bridge_code = r'''
    // ============ 模块桥接（供 player-core.js 共享状态） ============
    window.__BR = window.__BR || {};
    (function() {
        var _expose = [
            'playStationLock', '_lpSkipClick', '_currentListenStation',
            '_currentListenStartTime', '_currentSessionId', '_autoReportTimer',
            '_autoDelayTimer', '_listenAccumulatedMs', '_wasPlayingBeforeOffline',
            '_wasPlayingStationUrl', '_autoResumeRetries', '_lastRecommendTime',
            '_hasLocalRecommend', 'hasShownError', 'currentExoPlayerUrl',
            'isUsingExoPlayer', '_currentPlayingStation', 'playbackStartTime',
            '_exoPlayingGen', '_exoPlaybackTimer', '_recommendCheckInterval',
            'savedVolume'
        ];
        for (var i = 0; i < _expose.length; i++) {
            (function(name) {
                Object.defineProperty(window.__BR, name, {
                    get: function() { return eval(name); },
                    set: function(v) { eval(name + ' = v;'); },
                    configurable: true
                });
            })(_expose[i]);
        }
    })();

'''

# Add _sppState bridge after const _sppState declaration
insert_spp_after = -1
for i, line in enumerate(kept_lines):
    if '_sppState' in line and '=' in line:
        insert_spp_after = i
        break

spp_code = '    window.__BR._sppState = _sppState;\n'

# Add function exports after _tryLocalRecommend function
insert_func_exports = -1
for i, line in enumerate(kept_lines):
    if line.strip().startswith('/**') and '尝试刷新推荐' in line:
        insert_func_exports = i + 2  # After function definition
        break

# Actually, let's find _tryLocalRecommend function end
for i in range(len(kept_lines)):
    if 'function _tryLocalRecommend' in kept_lines[i]:
        # Find the closing brace
        for j in range(i, len(kept_lines)):
            if kept_lines[j].strip() == '}':
                insert_func_exports = j + 1
                break
        break

# Insert export after _findInStationsByDisplayIdx
insert_find_exports = -1
for i in range(len(kept_lines)):
    if 'function _findInStationsByDisplayIdx' in kept_lines[i]:
        for j in range(i, len(kept_lines)):
            if kept_lines[j].strip() == '}':
                insert_find_exports = j + 1
                break
        break

print(f"Bridge insert after line: {insert_bridge_after}")
print(f"_sppState bridge at line: {insert_spp_after}")
print(f"Function exports at line: {insert_func_exports}")
print(f"_find exports at line: {insert_find_exports}")

# No, let's just add ALL the function exports at the end of the IIFE
# Find the last closing brace of the IIFE
iife_end = -1
brace_count_global = 0
for i, line in enumerate(kept_lines):
    for ch in line:
        if ch == '{':
            brace_count_global += 1
        elif ch == '}':
            brace_count_global -= 1

# The IIFE should end at brace_count_global == 0, but that's the last line
# Let's find "})();" which is the IIFE close
for i in range(len(kept_lines) - 1, -1, -1):
    if '})();' in kept_lines[i]:
        iife_end = i
        break

print(f"IIFE ends at line: {iife_end}")

# Actually, the simplest approach is just to insert function exports before the
# window export section at the bottom of the IIFE
# Let's find where window exports start
window_export_start = -1
for i, line in enumerate(kept_lines):
    if 'window.playStation = playStation;' in line:
        window_export_start = i
        break

print(f"Window exports start at line: {window_export_start}")

print("\nDone! Manual steps needed:")
print("1. Review the generated player-core.js for correctness")
print("2. Update the IIFE functions to use window.__BR and window.* patterns")
print("3. Add function exports to station-manager.js")
print("4. Remove old player-core function code from station-manager.js")
print("5. Update index.html to load modules/player-core.js")

# Write the modified station-manager.js for review
# (but don't do it automatically since we need to verify)
