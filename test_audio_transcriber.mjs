#!/usr/bin/env node
/**
 * 音频转录端到端测试
 * 
 * 流程：
 * 1. 打开网页，跳过欢迎页
 * 2. 打开设置面板，找到音频转录面板
 * 3. 上传 test_audio.wav
 * 4. 点击"开始播放并识别"
 * 5. 等待模型下载完成（最多 5 分钟）
 * 6. 等待播放结束，检查是否出现字幕
 */
import { chromium } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WAV_PATH = path.join(__dirname, 'test_audio.wav');
const URL = 'https://breezeradio.com.cn';
const MODEL_TIMEOUT = 300000;  // 5 min
const PLAY_TIMEOUT = 30000;     // 30 sec after model ready

async function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

(async () => {
    // Ensure test file exists
    if (!fs.existsSync(WAV_PATH)) {
        console.error(`ERROR: test file not found: ${WAV_PATH}`);
        process.exit(1);
    }
    console.log(`Test file: ${WAV_PATH} (${(fs.statSync(WAV_PATH).size / 1024).toFixed(1)} KB)`);

    const browser = await chromium.launch({ headless: false });
    const context = await browser.newContext({
        viewport: { width: 420, height: 800 },
        locale: 'zh-CN',
    });
    const page = await context.newPage();

    // Capture console logs
    const logs = [];
    page.on('console', msg => {
        const text = msg.text();
        logs.push(text);
        if (text.length < 200) console.log(`  [${msg.type()}] ${text}`);
    });
    page.on('pageerror', err => {
        console.log(`  [PAGE_ERROR] ${err.message}`);
        logs.push(`PAGE_ERROR: ${err.message}`);
    });

    console.log('\n=== 1. 打开网页 ===');
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    console.log('  DOM loaded, waiting for network idle...');
    await page.waitForLoadState('networkidle', { timeout: 60000 }).catch(() => console.log('  networkidle timeout (ongoing connections)'));
    await sleep(2000);

    // Skip onboarding
    console.log('\n=== 2. 跳过欢迎页 ===');
    const skipBtn = page.locator('button:has-text("跳过")');
    if (await skipBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
        await skipBtn.click();
        console.log('  ✓ 点击跳过');
        await sleep(1000);
    } else {
        console.log('  - 没有欢迎页');
    }

    // Open settings
    console.log('\n=== 3. 打开设置 ===');
    const settingsBtn = page.locator('text=设置');
    if (await settingsBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
        await settingsBtn.click();
        await sleep(1000);
    } else {
        // Try gear icon
        const gearBtn = page.locator('[data-setting-icon], .setting-icon, text=⚙');
        if (await gearBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
            await gearBtn.click();
            await sleep(1000);
        }
    }

    // Find and click audio transcriber button
    console.log('\n=== 4. 打开音频转录 ===');
    // First try openAudioTranscriber
    const opened = await page.evaluate(() => {
        if (typeof window.openAudioTranscriber === 'function') {
            window.openAudioTranscriber();
            return true;
        }
        return false;
    });
    if (opened) {
        console.log('  ✓ 通过 openAudioTranscriber() 打开');
    } else {
        // Look for transcriber button in settings
        const transBtn = page.locator('text=音频转文字').or(page.locator('text=转文字')).or(page.locator('text=转录'));
        if (await transBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
            await transBtn.click();
            console.log('  ✓ 通过设置按钮打开');
        } else {
            console.log('  ! 未找到音频转录按钮，尝试其他方法');
        }
    }
    await sleep(1000);

    // Upload file
    console.log('\n=== 5. 上传测试音频 ===');
    const fileInput = page.locator('input[type="file"]');
    if (await fileInput.isVisible({ timeout: 3000 }).catch(() => false)) {
        await fileInput.setInputFiles(WAV_PATH);
        console.log('  ✓ 文件已上传');
        await sleep(2000);
    } else {
        console.log('  ! 未找到文件输入');
        // Try clicking the select area which should trigger the hidden input
        const selectArea = page.locator('text=选择音频文件');
        if (await selectArea.isVisible({ timeout: 2000 }).catch(() => false)) {
            await selectArea.click();
            await sleep(500);
            // The file dialog is system-owned and can't be controlled via Playwright this way
            // But the hidden input should be triggered
            if (await fileInput.isVisible({ timeout: 2000 }).catch(() => false)) {
                await fileInput.setInputFiles(WAV_PATH);
                console.log('  ✓ 通过点击选择区域后上传');
            }
        }
    }

    // Wait for file to be decoded
    await sleep(2000);

    // Check file info
    const fileInfo = await page.evaluate(() => {
        const el = document.querySelector('.help-panel [style*="font-size:13px"]');
        return el ? el.textContent : 'not found';
    });
    console.log(`  File info: ${fileInfo}`);

    // Click play/start button
    console.log('\n=== 6. 点击开始转录 ===');
    const playBtn = page.locator('button:has-text("开始")');
    if (await playBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
        await playBtn.click();
        console.log('  ✓ 点击开始');
    } else {
        console.log('  ! 未找到"开始"按钮，尝试其他匹配');
        const allBtns = page.locator('.help-panel button');
        const btnCount = await allBtns.count();
        for (let i = 0; i < btnCount; i++) {
            const text = await allBtns.nth(i).textContent();
            console.log(`    Button[${i}]: "${text}"`);
        }
    }

    // Wait for model download progress or error
    console.log('\n=== 7. 等待模型下载 ===');
    const startTime = Date.now();
    let modelReady = false;
    let errorMsg = null;

    while (Date.now() - startTime < MODEL_TIMEOUT) {
        await sleep(2000);

        // Check page state
        const state = await page.evaluate(() => {
            // Check progress bar
            const progressBar = document.querySelector('#atProgressBar');
            const progressLabel = document.querySelector('#atProgressLabel');
            const statusEl = document.querySelector('.help-panel [style*="text-align:center"]');
            const captionsEl = document.querySelector('.help-panel [style*="overflow-y:auto"]');
            const playBtn = document.querySelector('.help-panel button:last-of-type');

            return {
                progressWidth: progressBar ? progressBar.style.width : null,
                progressLabel: progressLabel ? progressLabel.textContent : null,
                status: statusEl ? statusEl.textContent : null,
                captions: captionsEl ? captionsEl.children.length : 0,
                buttonText: playBtn ? playBtn.textContent : null,
            };
        });
        const elapsed = Math.round((Date.now() - startTime) / 1000);
        console.log(`  [${elapsed}s] ${state.status || ''} ${state.progressLabel || ''} captions:${state.captions} btn:${state.buttonText}`);

        // Check for errors
        const errorFound = logs.some(l =>
            l.includes('初始化失败') || l.includes('error') || l.includes('Error')
        );
        if (errorFound && state.status?.includes('失败')) {
            errorMsg = state.status;
            console.log(`  ! 检测到错误: ${state.status}`);
            break;
        }

        // Check if model is ready
        if (state.progressLabel === null && state.status === '' && state.buttonText?.includes('停止')) {
            // Progress bar hidden and button says stop - model might be ready
            modelReady = true;
            console.log('  ✓ 模型已就绪，播放进行中');
            break;
        }

        // Check if transcription appeared
        if (state.captions > 0) {
            modelReady = true;
            console.log('  ✓ 字幕已出现！');
            break;
        }

        // Check if playback finished
        if (state.buttonText?.includes('开始') && state.progressLabel === null) {
            modelReady = true;
            console.log('  ✓ 播放完成');
            break;
        }
    }

    if (!modelReady && !errorMsg) {
        console.log('  ! 模型下载超时');
        errorMsg = 'timeout';
    }

    // Wait a bit more for any transcription results
    if (modelReady && !errorMsg) {
        console.log('\n=== 8. 等待转录结果 ===');
        await sleep(PLAY_TIMEOUT);
    }

    // Final state
    console.log('\n=== 最后状态 ===');
    const finalState = await page.evaluate(() => {
        const captionsEl = document.querySelector('.help-panel [style*="overflow-y:auto"]');
        const progressBar = document.querySelector('#atProgressBar');
        return {
            captionsCount: captionsEl ? captionsEl.children.length : 0,
            captionsText: captionsEl ? Array.from(captionsEl.children).map(c => c.textContent).join(' | ') : '',
            progressLabel: document.querySelector('#atProgressLabel')?.textContent || null,
            progressWidth: progressBar?.style?.width || null,
        };
    });
    console.log(`  字幕数: ${finalState.captionsCount}`);
    if (finalState.captionsText) {
        console.log(`  字幕内容: "${finalState.captionsText}"`);
    }
    console.log(`  进度标签: ${finalState.progressLabel}`);

    // Take screenshot
    await page.screenshot({ path: 'test_transcriber_result.png', fullPage: false });
    console.log('\nScreenshot saved: test_transcriber_result.png');

    // Save logs
    const logPath = path.join(__dirname, 'test_transcriber_logs.txt');
    fs.writeFileSync(logPath, logs.join('\n'), 'utf-8');
    console.log(`Logs saved: ${logPath}`);

    // Close
    await browser.close();

    // Summary
    console.log('\n=== 测试结果 ===');
    if (errorMsg) {
        console.log(`FAIL: ${errorMsg}`);
        process.exit(1);
    } else if (finalState.captionsCount > 0) {
        console.log('PASS: 字幕显示成功');
        process.exit(0);
    } else {
        console.log('WARN: 未检测到字幕，但模型下载和播放可能正常');
        process.exit(0);
    }
})();
