package com.globalbreeze.radio;

import android.app.AlertDialog;
import android.os.Bundle;
import androidx.appcompat.app.AppCompatActivity;

/**
 * 透明 Activity：弹出"确认退出"对话框
 * 确认 → 停止播放服务并退出
 * 取消 → 直接关闭，继续播放
 */
public class ExitConfirmActivity extends AppCompatActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        new AlertDialog.Builder(this)
                .setTitle("退出确认")
                .setMessage("确定要退出寰宇听风吗？播放将停止。")
                .setPositiveButton("退出", (dialog, which) -> {
                    // 发送 EXIT 命令给 RadioService
                    android.content.Intent intent = new android.content.Intent(
                            this, RadioService.class);
                    intent.setAction(RadioService.ACTION_EXIT);
                    startService(intent);
                    finish();
                })
                .setNegativeButton("取消", (dialog, which) -> finish())
                .setOnCancelListener(dialog -> finish())
                .show();
    }
}
