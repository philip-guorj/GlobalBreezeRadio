# iOS Build Guide

## 工作流程

### 自动构建（每次推送 master 分支）

```bash
git push origin master
```

GitHub Actions 会自动：
1. 安装依赖
2. 添加 iOS 平台
3. 构建 Archive
4. 导出 IPA
5. 上传为 artifact

**结果**：在 Actions 页面下载 IPA 文件

---

### 上传到 TestFlight（手动触发）

1. 在 GitHub 仓库页面 → Actions → iOS Build & TestFlight
2. 点击 **Run workflow**
3. 选择分支（默认 master）
4. 点击 **Run workflow**

**前提条件**：需要配置以下 Secrets

---

## 配置 Secrets

在 GitHub 仓库设置中添加：

| Secret 名称 | 说明 | 获取方式 |
|------------|------|----------|
| `APPLE_API_KEY_ID` | API Key ID | Apple Developer → Keys |
| `APPLE_API_ISSUER_ID` | Issuer ID | Apple Developer → Keys |

### 创建 API Key

1. 登录 [Apple Developer](https://developer.apple.com/account)
2. **Keys** → **Create a Key**
3. 勾选 **App Store Connect API**
4. 下载 `.p8` 文件
5. 记录 Key ID 和 Issuer ID

---

## 测试流程

```
推送代码 → 自动构建 → 下载 IPA → 安装到 iPhone → TestFlight 测试 → 提交 App Store
```

### 安装 IPA 测试

1. 从 Actions 下载 IPA
2. 用 [TestFlight](https://testflight.apple.com) 或 [Diawi](https://www.diawi.com) 安装
3. 在 iPhone 上测试

---

## 上架 App Store

1. 在 App Store Connect 创建应用
2. 上传 IPA（通过 Xcode Organizer 或 Transporter）
3. 填写应用信息（截图、描述、隐私政策）
4. 提交审核

---

## 注意事项

- 免费额度：2000 分钟/月
- 构建时间：约 10-15 分钟
- IPA 保留 7 天
- 需要 Apple Developer 账号（$99/年）才能上传 TestFlight
