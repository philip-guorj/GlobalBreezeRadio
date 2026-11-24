# 项目长期约定（radio-pwa）

## 部署批准规则（2026-11-24 用户指定，覆盖 AGENTS.md 旧表述）

- **沙箱侧一律直接执行，不再询问用户**：`scripts/deploy_sandbox.py`（网站）、`scripts/build_sandbox_apk.py`（沙箱 APK 构建）。改完代码就直接构建/部署到沙箱自测，不要停下来问「要不要构建/部署」。
- **仍需逐次明确批准**：生产发放（`deploy_www.py` / `deploy_all.py` / `hot_update_only.py` / `publish_apk.py`）、生产 APK/AAB 构建、iOS 构建与 ASC 上传（`build_ipa.sh --upload`）、nginx / crontab / 数据库结构变更、生产服务重启。
- 沙箱与生产共用版本号；「部署」=沙箱，「发放」=生产。
