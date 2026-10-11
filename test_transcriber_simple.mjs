#!/usr/bin/env node
/**
 * 简易音频转录测试 - 所有输出写入文件
 */
import { chromium } from 'playwright';
import path from 'path';
import fs from 'fs';

const WAV_PATH = path.resolve('test_audio.wav');
const URL = 'https://breezeradio.com.cn';
const OUT_PATH = path.resolve('test_output.txt');
const SCREENSHOT_PATH = path.resolve('test_snapshot.png');

function log(msg) {
    fs.appendFileSync(OUT_PATH, msg + '\n', 'utf-8');
    process.stdout.write(msg + '\n');
}

async function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

(async () => {
    fs.writeFileSync(OUT_PATH, `=== 音频转录测试 ${new Date().toISOString()} ===\n`, 'utf-8');
    log(`Test file: ${WAV_PATH} (${(fs.statSync(WAV_PATH).size / 1024).toFixed(1)} KB)`);

    const browser = await chromium.launch({ headless: false });
    const page = await browser.newPage({ viewport: { width: 420, height: 800 } });

    // Collect browser logs
    const browserLogs = [];
    page.on('console', msg => browserLogs.push(`[${msg.type()}] ${msg.text()}`));
    page.on('pageerror', err => browserLogs.push(`[PAGE_ERROR] ${err.message}`));

    try {
        // Step 1: Open page
        log('\n=== 1. Opening page ===');
        await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await sleep(2000);

        // Step 2: Skip onboarding
        log('=== 2. Skip onboarding ===');
        const skipBtn = page.locator('button:has-text("跳过")');
        if (await skipBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
            await skipBtn.click();
            log('Clicked skip');
            await sleep(1000);
        } else {
            log('No onboarding found');
        }

        // Step 3: Open settings via query
        log('=== 3. Open audio transcriber via JS ===');
        const opened = await page.evaluate(() => {
            if (typeof window.openAudioTranscriber === 'function') {
                window.openAudioTranscriber();
                return true;
            }
            return false;
        });
        log(`openAudioTranscriber result: ${opened}`);
        await sleep(1500);

        // Check if overlay appeared
        const overlayVisible = await page.evaluate(() => {
            const overlay = document.querySelector('.help-overlay');
            return !!overlay;
        });
        log(`Overlay visible: ${overlayVisible}`);

        // Step 4: Upload file
        log('=== 4. Upload test file ===');
        const fileInput = page.locator('input[type="file"]');
        const inputCount = await fileInput.count();
        log(`File inputs found: ${inputCount}`);
        
        if (inputCount > 0) {
            await fileInput.setInputFiles(WAV_PATH);
            log('File uploaded');
            await sleep(2000);
        } else {
            log('ERROR: No file input found!');
            await page.screenshot({ path: SCREENSHOT_PATH });
            throw new Error('File input not found');
        }

        // Step 5: Check file info
        const fileInfo = await page.evaluate(() => {
            const el = document.querySelector('[style*="font-size:13px"]');
            return el ? el.textContent : 'N/A';
        });
        log(`File info: ${fileInfo}`);

        // Step 6: Click play/start button
        log('=== 5. Click start button ===');
        const playBtn = page.locator('button:has-text("开始"), button:has-text("播放")');
        if (await playBtn.count() > 0) {
            await playBtn.click();
            log('Clicked play');
        } else {
            // Try the last button in panel
            const btns = page.locator('.help-panel button');
            const count = await btns.count();
            log(`Panel buttons: ${count}`);
            for (let i = 0; i < count; i++) {
                log(`  Button[${i}]: "${await btns.nth(i).textContent()}"`);
            }
            if (count > 0) {
                await btns.last().click();
                log('Clicked last button');
            }
        }

        // Step 7: Wait and monitor progress
        log('=== 6. Monitoring progress for 60s ===');
        await sleep(5000);

        for (let i = 0; i < 30; i++) {  // 30 * 2s = 60s
            const state = await page.evaluate(() => {
                const progLabel = document.querySelector('#atProgressLabel');
                const progBar = document.querySelector('#atProgressBar');
                const statusEl = document.querySelector('[style*="text-align:center"]');
                const captionEl = document.querySelector('[style*="overflow-y:auto"]');
                const btn = document.querySelector('.help-panel button:last-of-type');
                return {
                    progress: progLabel ? progLabel.textContent : null,
                    progressW: progBar ? progBar.style.width : null,
                    status: statusEl ? statusEl.textContent : null,
                    captions: captionEl ? captionEl.children.length : 0,
                    btnText: btn ? btn.textContent : null,
                };
            });
            log(`[${i*2+5}s] ${JSON.stringify(state)}`);

            if (state.captions > 0) {
                log('>>> TRANSCRIPTION APPEARED! <<<');
                break;
            }
            if (state.status?.includes('失败')) {
                log(`>>> ERROR DETECTED: ${state.status} <<<`);
                break;
            }
            if (state.btnText?.includes('停止')) {
                log('>>> PLAYING / MODEL READY <<<');
            }
            if (state.btnText?.includes('开始') && !state.progress) {
                log('>>> PLAYBACK FINISHED <<<');
                break;
            }
            await sleep(2000);
        }

        // Step 8: Final screenshot
        await page.screenshot({ path: SCREENSHOT_PATH, fullPage: false });
        log(`\nScreenshot saved: ${SCREENSHOT_PATH}`);

        // Save browser logs
        const logsPath = path.resolve('test_browser_logs.txt');
        fs.writeFileSync(logsPath, browserLogs.join('\n'), 'utf-8');
        log(`Browser logs saved (${browserLogs.length} lines): ${logsPath}`);

        // Final state
        const finalState = await page.evaluate(() => {
            const captionEl = document.querySelector('[style*="overflow-y:auto"]');
            return {
                captionsText: captionEl ? Array.from(captionEl.children).map(c => c.textContent).join(' | ') : '',
                captionsCount: captionEl ? captionEl.children.length : 0,
            };
        });
        log(`\n=== FINAL RESULT ===`);
        log(`Captions count: ${finalState.captionsCount}`);
        if (finalState.captionsText) log(`Captions text: "${finalState.captionsText}"`);

    } catch (err) {
        log(`\nTEST ERROR: ${err.message}`);
        await page.screenshot({ path: SCREENSHOT_PATH }).catch(() => {});
    } finally {
        await browser.close();
        log(`\n=== TEST COMPLETE ${new Date().toISOString()} ===`);
    }
})();
