package com.globalbreeze.radio;

import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * 端侧字幕的云端翻译客户端（2026-11-27 从 LocalSubtitleEngine 抽出）。
 *
 * 两套 ASR 引擎（Whisper / Moonshine）共用同一翻译链路：
 *   POST /api/v2/translate（服务端 Agnes 报错/超时 → 自动切 DeepSeek → 其余 Provider）
 *
 * 阻塞式调用，必须在后台线程执行。返回 null 表示云端不可用，由调用方降级显示原文。
 */
final class SubtitleTranslator {

    private static final String TAG = "SubtitleTranslator";
    private static final String TRANSLATE_API = "/api/v2/translate";
    private static final int CONNECT_TIMEOUT_MS = 6000;
    private static final int READ_TIMEOUT_MS = 12000;

    private SubtitleTranslator() {
    }

    /**
     * 翻译一句原文。
     *
     * @param text     原文
     * @param srcLang  ASR 实际输出语言（Whisper/Moonshine 当前都只有英语词表，固定 "en"）
     * @param dstLang  目标语言（= 界面语言：zh / en）
     * @return 译文；HTTP 失败、超时、error 或空结果时返回 null（调用方降级显示原文）
     */
    static String translate(String text, String srcLang, String dstLang) {
        if (text == null || text.trim().isEmpty()) return null;
        HttpURLConnection conn = null;
        try {
            JSONObject body = new JSONObject();
            body.put("text", text);
            body.put("source_lang", srcLang);
            body.put("target_lang", dstLang);
            body.put("mode", "translate");
            URL url = new URL(BuildConfig.UPDATE_HOST + TRANSLATE_API);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setDoOutput(true);
            OutputStream os = conn.getOutputStream();
            try {
                os.write(body.toString().getBytes(StandardCharsets.UTF_8));
                os.flush();
            } finally {
                try { os.close(); } catch (Exception ignored) { }
            }
            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) {
                Log.w(TAG, "翻译 HTTP " + code + " → 降级");
                return null;
            }
            BufferedReader br = new BufferedReader(new InputStreamReader(
                    conn.getInputStream(), StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
            br.close();
            JSONObject resp = new JSONObject(sb.toString());
            String translated = resp.optString("translation", "");
            String provider = resp.optString("provider", "");
            if (translated == null || translated.trim().isEmpty()) return null;
            Log.i(TAG, "翻译成功 provider=" + provider + ": " + translated.trim());
            return translated.trim();
        } catch (Exception e) {
            Log.w(TAG, "翻译失败(" + e.getMessage() + ") → 降级");
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}
