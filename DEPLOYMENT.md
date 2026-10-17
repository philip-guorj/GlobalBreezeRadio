# 寰宇听风 - 部署与构建流程指南

> 本文档详细描述寰宇听风 (BreezeRadio) PWA 项目的网站部署、APK/AAB 构建、文件上传等完整流程。
>
> **最后更新**: 2026-07-15 | **当前版本**: v3.101.0 (versionCode=282) | **部署流程版本**: v2.2

---

## 目录

- [一、环境准备](#一环境准备)
- [二、部署网站](#二部署网站)
- [三、构建 APK](#三构建-apk)
- [四、构建 AAB](#四构建-aab)
- [五、上传 APK 到网站](#五上传-apk-到网站)
- [六、完整工作流示例](#六完整工作流示例)
- [七、注意事项](#七注意事项)
- [八、成熟部署方法论](#八成-熟部署方法论2026-07-15-修订)
- [九、故障排查](#九故障排查)

---

## 一、环境准备

### 1.1 本地开发环境

| 组件 | 版本/路径 | 说明 |
|------|----------|------|
| Python | 3.11+ | 后端脚本运行环境 |
| Node.js | 18+ | Capacitor 构建工具 |
| Android SDK | `D:\Working\Claw\android-sdk` | Android 构建工具 |
| Gradle | 内置于 Android SDK | 通过 `gradlew.bat` 调用 |
| Git | - | 代码版本管理 |
| SSH 密钥 | `C:/Users/phili/.ssh/tencent-vpn` | 服务器连接认证 |

### 1.2 服务器信息

| 项目 | 值 |
|------|-----|
| IP 地址 | `<SERVER_IP>` |
| 用户名 | `ubuntu` |
| 远程目录 | `/var/www/breezeradio` |
| API 服务目录 | `/home/ubuntu` |
| 前端域名 | https://breezeradio.com.cn |
| 主域名 | https://globalbreezeradio.com |

> **关于 `<SERVER_IP>`**：文档里的服务器 IP 一律用占位符表示，真实值只写在本地 `.env` 的 `BR_SSH_SERVER`（`.env` 已被 `.gitignore` 忽略）。照着本文档执行命令前，先把 `<SERVER_IP>` 换成本机 `.env` 里的实际值。

### 1.3 安装依赖

```bash
# Python 依赖
pip install paramiko requests

# Node.js 依赖
npm install

# Capacitor 初始化（首次）
npx cap init
```

---

## 二、部署网站

### 2.1 快速部署

**核心脚本**: `deploy_all.py`

```bash
# 在项目根目录执行
python deploy_all.py

# 可选：同时刷新备用电台静态数据
python deploy_all.py --with-builtin
```

### 2.2 详细流程

#### 步骤 1: SSH 连接到服务器

```python
# scripts/ssh_client.py
# 使用 SSH 密钥认证
client.connect('<SERVER_IP>', username='ubuntu', 
               key_filename='C:/Users/phili/.ssh/tencent-vpn')
```

#### 步骤 2: 自动版本号升级

```bash
python scripts/bump_version.py --deploy
```

- 自动 patch 升级 `versionName`
- `versionCode` +1
- 更新 `android/version.properties` 和 `capacitor.config.json`

#### 步骤 3: 增量上传文件 (基于 MD5 哈希对比)

| 模块 | 本地路径 | 远程路径 |
|------|---------|---------|
| 前端 www/ | `www/` | `/var/www/breezeradio/` |
| 后端 server/ | `server/` | `/var/www/breezeradio/server/` |
| 脚本 scripts/ | `scripts/` | `/var/www/breezeradio/scripts/` |
| 部署配置 deploy/ | `deploy/` | `/var/www/breezeradio/deploy/` |
| API v2 | `api_server_v2.py` | `/var/www/breezeradio/api_server_v2.py` |

**增量机制**:
- 计算本地文件 MD5
- 对比 `.deploy_cache.json` 中的缓存
- 仅上传有变化的文件
- 跳过 `.pyc`、`.apk` 等二进制文件

#### 步骤 4: 同步关键 Python 脚本

以下脚本需要单独复制到 `/home/ubuntu/` 供 systemd 服务使用：

| 本地文件 | 远程目标 | 服务名 |
|---------|---------|--------|
| `server/auth_api.py` | `/home/ubuntu/auth_api.py` | br-auth |
| `server/api_server.py` | `/home/ubuntu/api_server.py` | br-api |
| `server/ai_service.py` | `/home/ubuntu/ai_service.py` | br-api |
| `server/hourly_health.py` | `/home/ubuntu/hourly_health.py` | crontab |
| `server/disk_cleanup.py` | `/home/ubuntu/disk_cleanup.py` | crontab |
| `server/fetch_stations.py` | `/home/ubuntu/radio/backend/fetch_stations.py` | crontab |
| `scripts/daily_report.py` | `/home/ubuntu/daily_report.py` | crontab |
| `scripts/run_daily_report_server.py` | `/home/ubuntu/run_daily_report_server.py` | crontab |
| `scripts/run_dedup_report.py` | `/home/ubuntu/radio/backend/run_dedup_report.py` | crontab |

#### 步骤 5: 安装 crontab

```bash
# 读取 deploy/crontab.txt
cat deploy/crontab.txt

# 安装到系统
crontab /tmp/br-crontab.txt

# 验证
crontab -l
```

#### 步骤 6: 重启后端服务

```bash
sudo systemctl restart br-api
sudo systemctl restart br-auth
sudo systemctl restart br-admin
```

#### 步骤 7: 上传最新 APK (可选)

```bash
# 从 android/app/build/outputs/apk/release/ 找最新 APK
# 上传到 /var/www/breezeradio/寰宇听风.apk
# 写入 app-version.json 供自动更新检测
```

`app-version.json` 内容示例：
```json
{
  "versionCode": 282,
  "versionName": "3.101.0",
  "apkUrl": "/寰宇听风.apk",
  "apkSize": 40458752
}
```

### 2.3 验证部署

```bash
# 检查前端
curl -I https://breezeradio.com.cn

# 检查 API
curl https://breezeradio.com.cn/api/v1/stations?limit=1

# 检查服务状态
systemctl status br-api
systemctl status br-auth
```

---

## 三、构建 APK

### 3.1 快速构建

**核心脚本**: `build_apk.py`

```bash
# 在项目根目录执行
python build_apk.py
```

### 3.2 详细流程（3 步）

#### [1/3] 同步版本号

```bash
python scripts/sync_version.py
```

确保以下文件版本号一致：
- `android/version.properties`
- `capacitor.config.json`
- `www/index.html` (meta version)

#### [2/3] Capacitor 同步

```bash
npx cap sync android
```

**作用**:
- 将 `www/` 目录复制到 Android 项目
- 目标: `android/app/src/main/assets/public/`
- 复制资源文件、图标、启动画面

**⚠️ 重要**: 修改 `www/` 下任何文件后，构建 APK 前必须执行此步骤！

#### [3/3] Gradle 构建 Release APK

```bash
cd android && gradlew.bat assembleRelease
```

**输出**:
- 路径: `android/app/build/outputs/apk/release/寰宇听风-{version}.apk`
- 大小: ~3.7-3.9 MB
- 签名: 使用 keystore 自动签名

### 3.3 构建结果

```
android/app/build/outputs/apk/release/
├── 寰宇听风-3.101.0.apk          # Release APK
└── app-release.apk               # 符号链接
```

---

## 四、构建 AAB

### 4.1 自动构建

AAB 在 `build_apk.py` 的第 4 步自动构建，无需单独操作。

### 4.2 手动构建

```bash
cd android && gradlew.bat bundleRelease
```

### 4.3 AAB 用途

| 平台 | 格式 | 说明 |
|------|------|------|
| Google Play | AAB | 必需格式，2021 年起强制 |
| Huawei AppGallery | AAB | 支持 |
| 其他渠道 | APK | 直接分发 |
| 内部测试 | APK | 快速分发 |

### 4.4 归档 AAB

```bash
# 复制到 releases/Google Play/ 目录
copy android\app\build\outputs\bundle\release\寰宇听风-release.aab ^
       releases\Google Play\寰宇听风-{version}.aab
```

---

## 五、上传 APK 到网站

### 5.1 方式 1: 通过 deploy_all.py (推荐)

```bash
python deploy_all.py
```

**优点**:
- 自动检测最新 APK
- 包含在完整部署流程中
- 自动写入 `app-version.json`

### 5.2 方式 2: 单独上传 APK

```bash
python scripts/upload_apk.py
```

**实现**:
```python
# 使用 scp 上传
subprocess.run(["scp", local_path, remote_path])
# remote_path: ubuntu@<SERVER_IP>:/var/www/breezeradio/{apk_file}
```

### 5.3 方式 3: SFTP 上传 (指定文件名)

```bash
python scripts/upload_apk_sftp.py
```

**实现**:
```python
import paramiko

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect('<SERVER_IP>', username='ubuntu', 
               key_filename='C:/Users/phili/.ssh/tencent-vpn')

sftp = client.open_sftp()
sftp.put(local_path, remote_path)
sftp.close()
client.close()
```

**注意**: 需修改脚本中的 `apk_file` 变量指定文件名。

### 5.4 上传校验

**⚠️ 必须校验文件大小**

```python
import os
import paramiko

def upload_and_verify(sftp, local_path, remote_path):
    sftp.put(local_path, remote_path)
    
    # 校验远程文件大小
    local_size = os.path.getsize(local_path)
    remote_size = sftp.stat(remote_path).st_size
    
    if local_size != remote_size:
        raise Exception(f"文件大小不匹配: 本地 {local_size} vs 远程 {remote_size}")
    
    print(f"✅ 上传成功，大小一致: {local_size / 1024 / 1024:.2f} MB")
```

---

## 六、完整工作流示例

### 6.1 场景 1: 日常 Web 更新

```bash
# 1. 修改 www/ 下的 HTML/CSS/JS 文件

# 2. 部署到网站 (即时生效)
python deploy_all.py

# 3. 验证
curl -I https://breezeradio.com.cn

# 4. 推送到 GitHub
python git-push.py
```

### 6.2 场景 2: 发布新版本 APK

```bash
# 1. 修改代码并测试

# 2. 升级版本号 (可选，deploy_all.py 会自动升级)
python scripts/bump_version.py

# 3. 构建 APK + AAB
python build_apk.py

# 4. 验证 APK 文件
dir android\app\build\outputs\apk\release\
dir android\app\build\outputs\bundle\release\

# 5. 归档到 releases/ 目录
copy android\app\build\outputs\apk\release\寰宇听风-*.apk releases\
copy android\app\build\outputs\bundle\release\寰宇听风-release.aab ^
       releases\Google Play\

# 6. 部署到网站
python deploy_all.py

# 7. 推送到 GitHub
python git-push.py
```

### 6.3 场景 3: 紧急修复

```bash
# 1. 修复代码

# 2. 只部署 Web (快速生效)
python deploy_all.py

# 3. 验证修复
curl https://breezeradio.com.cn/api/v1/stations?limit=1

# 4. 推送到 GitHub
python git-push.py
```

### 6.4 场景 4: 后端 API 更新

```bash
# 1. 修改 server/*.py 文件

# 2. 部署 (自动同步所有 Python 脚本)
python deploy_all.py

# 3. 重启服务 (deploy_all.py 自动执行)
# sudo systemctl restart br-api
# sudo systemctl restart br-auth

# 4. 检查日志
ssh ubuntu@<SERVER_IP> "sudo journalctl -u br-api --since '1 hour ago'"
```

---

## 七、注意事项

### 7.1 版本号管理规则

| 变更类型 | versionName | versionCode | 示例 |
|---------|-------------|-------------|------|
| 新功能/模块 | minor 升级 | +10 | 3.101.0 → 3.102.0 |
| Bug fix | patch 升级 | +1 | 3.101.0 → 3.101.1 |
| 紧急修复 | patch 升级 | +1 | 3.101.1 → 3.101.2 |

**⚠️ 禁止**: 同一版本号下连续构建多次不升级

### 7.2 必须遵守的规则

1. **Capacitor 同步**: 修改 `www/` 后必须 `npx cap sync android` 再构建 APK

2. **上传校验**: APK 上传后必须校验文件大小

3. **等待确认**: 部署和构建 APK/AAB 前必须等用户确认

4. **代理配置**: `git-push.py` 已配置代理，推送 GitHub 无需额外设置

5. **Python 优先**: 涉及服务器操作优先使用 Python 脚本

6. **时限控制**: 命令执行超过 5 分钟未结束，立即终止并寻找替代方案

7. **模块化原则**: 超过 200 行的程序要考虑拆分

### 7.3 版本号文件位置

```
android/version.properties      # APK 版本号
capacitor.config.json            # WebDir 配置
www/index.html                   # meta name="version"
.deploy_cache.json               # 部署哈希缓存
releases/                        # 历史版本归档
```

---

## 八、成熟部署方法论（2026-07-15 修订）

### 8.1 历史教训总结

| # | 问题 | 后果 | 根因 |
|---|------|------|------|
| 1 | 重复 `let` 声明 | 页面完全空白，`SyntaxError` 阻止所有 JS 执行 | 重构时未做语法检查就部署 |
| 2 | `replace_all=true` 误改全局 CSS | 全站文字颜色变浅，视觉异常 | CSS 编辑未做 diff review |
| 3 | 构建环境不匹配 | gradlew.bat 在 WSL 中无法执行 | 未统一构建命令 |
| 4 | Debug vs Release APK 混淆 | deploy_all.py 跳过 APK 上传 | 未统一构建入口 |
| 5 | 版本号手动改动被覆盖 | deploy_all.py 自动升级导致版本跳跃 | 前端版本和部署脚本版本不同步 |
| 6 | SW 版本未更新 | 用户浏览器缓存旧代码，看不到最新改版 | 部署流程无 SW 刷新步骤 |
| 7 | 部署后无验证 | 不确认网站能否正常访问 | 缺少健康检查 |

### 8.2 改进后的部署流程

```bash
# ===== 1. 代码就绪 =====
# 修改代码后，本地验证
npm test                        # 跑 i18n 测试

# ===== 2. 构建 APK + AAB =====
python build_apk.py             # 自动 sync version + cap sync + assembleRelease + bundleRelease

# ===== 3. 一体化部署 =====
python deploy_all.py            # 内置 4 道检查：
                                #   🔍 预部署 → JS 语法检查 + 版本一致性 + SW 版本自动更新
                                #   📤 增量上传 → MD5 哈希对比
                                #   ♻️ 重启服务 → br-api / br-auth / br-admin
                                #   🩺 健康检查 → 前端200 + API返回数据 + APK大小 + systemctl状态

# ===== 4. 推送代码 =====
python git-push.py
```

### 8.3 部署前核查表

部署前逐一确认：

| # | 检查项 | 命令/方式 |
|---|--------|----------|
| 1 | JS 无语法错误 | `deploy_all.py` 自动执行 |
| 2 | 测试全部通过 | `npm test` |
| 3 | 版本号一致 | `deploy_all.py` 自动检查 |
| 4 | SW 版本已更新 | `deploy_all.py` 自动更新 |
| 5 | Release APK 已构建 | `dir android/app/build/outputs/apk/release/` |
| 6 | 部署后健康检查 | `deploy_all.py` 自动执行 |
| 7 | 无未提交代码 | `git status` |

### 8.4 紧急回滚

```bash
# 如果部署后发现问题，立即回滚到上一个缓存版本：
ssh ubuntu@<SERVER_IP> "ls -lt /var/www/breezeradio/.deploy_cache*"
# 或手动从 releases/ 恢复
```

---

## 九、故障排查

### 8.1 部署失败

**问题**: SSH 连接超时

```bash
# 检查网络
ping <SERVER_IP>

# 检查 SSH 密钥
ls -la C:/Users/phili/.ssh/tencent-vpn

# 手动连接测试
ssh ubuntu@<SERVER_IP>
```

**问题**: 文件上传不完整

```python
# 校验远程文件
sftp.stat(remote_path).st_size == os.path.getsize(local_path)
```

**问题**: 服务重启失败

```bash
# 检查服务状态
systemctl status br-api
journalctl -u br-api --no-pager -n 50

# 手动重启
sudo systemctl restart br-api
```

### 8.2 构建失败

**问题**: `npx cap sync android` 失败

```bash
# 清除缓存
rm -rf android/app/src/main/assets/public/*

# 重新同步
npx cap sync android
```

**问题**: Gradle 构建失败

```bash
# 清理构建缓存
cd android && ./gradlew clean

# 重新构建
./gradlew assembleRelease --info
```

### 8.3 APK 安装失败

**问题**: "解析包时出现问题"

- 检查 APK 是否完整下载
- 校验 MD5: `certutil -hashfile 寰宇听风.apk MD5`
- 重新上传 APK

**问题**: "应用未安装"

- 卸载旧版本: `adb uninstall com.globalbreeze.radio`
- 检查版本号是否递增
- 重新构建 APK

### 8.4 Web 页面异常

**问题**: 页面缓存导致旧代码

```bash
# 清除 SW 缓存
# 浏览器 DevTools → Application → Service Workers → Unregister

# 强制刷新
Ctrl + Shift + R
```

**问题**: API 请求失败

```bash
# 检查 API 服务
curl https://breezeradio.com.cn/api/v1/stations?limit=1

# 检查后端日志
ssh ubuntu@<SERVER_IP> "sudo journalctl -u br-api --since '30 min ago'"
```

---

## 附录

### A. 常用命令速查

```bash
# 部署
python deploy_all.py
python deploy_nginx.py

# 构建
python build_apk.py
npx cap sync android
cd android && gradlew.bat assembleRelease

# 上传
python scripts/upload_apk.py
python scripts/upload_apk_sftp.py

# 版本
python scripts/bump_version.py
python scripts/sync_version.py

# Git
python git-push.py

# 验证
curl -I https://breezeradio.com.cn
curl https://breezeradio.com.cn/api/v1/stations?limit=1
```

### B. 文件结构

```
radio-pwa/
├── www/                          # 前端代码 (PWA)
│   ├── index.html
│   ├── *.js
│   └── *.css
├── server/                       # 后端 Python 脚本
│   ├── api_server.py
│   ├── auth_api.py
│   ├── ai_service.py
│   └── *.py
├── scripts/                      # 工具脚本
│   ├── deploy_*.py
│   ├── upload_*.py
│   └── *.py
├── android/                      # Android 原生项目
│   ├── app/
│   │   └── build/outputs/
│   │       ├── apk/release/      # APK 输出
│   │       └── bundle/release/   # AAB 输出
│   └── version.properties
├── releases/                     # 历史版本归档
│   ├── *.apk
│   ├── *.aab
│   └── Google Play/
├── deploy_all.py                 # 部署脚本
├── build_apk.py                  # 构建脚本
└── DEPLOYMENT.md                 # 本文档
```

### C. 服务架构

```
客户端 (浏览器/Android App)
    ↓ HTTPS
Nginx (反向代理 + 静态文件)
    ↓
├── /var/www/breezeradio/     → 前端 www/ (PWA)
├── /api/v1/*                 → api_server.py (br-api)
├── /auth/*                   → auth_api.py (br-auth)
├── /live/*                   → API 服务器 (独立端口 8100)
└── /proxy/*                  → 代理服务器
```

### D. 联系方式与支持

- 项目仓库: GitHub
- 服务器: <SERVER_IP> (腾讯云)
- 前端域名: https://breezeradio.com.cn
- 主域名: https://globalbreezeradio.com

---

**文档版本**: v2.2  
**最后更新**: 2026-07-15  
**变更记录**:
- v2.2 (2026-07-15): 增加部署方法论章节（历史教训、核查表、回滚流程）；deploy_all.py 增加预部署检查+SW自动更新+健康检查
- v2.1 (2026-07-15): 移除 WASM 和 BRLL 相关说明，精简文档