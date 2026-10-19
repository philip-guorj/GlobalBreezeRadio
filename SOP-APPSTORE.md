# SOP-APPSTORE · App Store 提审与内购测试清单

> 适用：寰宇听风 iOS 版（bundle `BreezeRadio`）。提交审核前按本清单过一遍，缺一项都可能被拒。
> 部署相关流程见 `SOP-DEPLOY.md`；iOS 构建/上传见 `ios/App/build_ipa.sh` 头注释。

## 一、构建与上传

```bash
# 版本号（任何代码改动必须先升版，pbxproj 由 bump 脚本同步）
npm run bump            # patch；已上传过同名 build 会被 ASC 拒收，务必先自增

# 同步 www → iOS 工程资源
npx cap sync ios

# 归档 + 导出 IPA + 上传 ASC（凭据读 .env 的 BR_APPLE_KEY_ID/ISSUER_ID/PRIVATE_KEY_PATH）
cd ios/App && ./build_ipa.sh --upload
```

上传成功仅表示 build 到达 ASC（会返回 Delivery UUID）；**不会自动提审**，需到 ASC 后台手动选 build、补元数据后提交。

## 二、App Store Connect 提交清单

| # | 项目 | 要求 |
|---|------|------|
| 1 | 订阅产品 ID | `BreezeRadio_VIP_Yearly`（与 `www/iap-apple.js` 的 `PRODUCT_IDS` 一致，改一边必须改另一边） |
| 2 | 订阅条款本地化 | 名称含「1年/Yearly」字样、描述写清自动续订与取消方式、每组截图需能看到订阅界面 |
| 3 | 价格档 | ASC 价格表选档；终端价以 StoreKit 本地化价格展示于 App 内 |
| 4 | 服务器通知 V2 | 生产与沙箱两个 URL 都填 `https://breezeradio.com.cn/api/v2/iap/apple/notifications` |
| 5 | 隐私政策 URL | `https://breezeradio.com.cn/privacy/` |
| 6 | 使用条款 URL | `https://breezeradio.com.cn/user-agreement.html` |
| 7 | ICP 备案（中国区） | App 信息页填备案号；无备案号中国区无法过审 |
| 8 | 分级/年龄 | 电台内容需说明可能含用户生成音频；按内容实际如实选 |
| 9 | App 隐私标签 | 按实际收集项勾选（账号邮箱、收听历史、标识符等），勿虚勾 |
| 10 | 银行/税务 | 「协议、税务和银行业务」全部签署完成，否则无法出交付物 |
| 11 | Small Business Program | 年营收 <100 万美元建议申请（抽成 30%→15%），在 ASC「协议、税务和银行业务」里申请 |

## 三、审核备注模板（Review Notes）

> 复制到 ASC「App 审核信息」备注框，替换 `<占位>` 后使用。中英都写，审核员可能是外籍。

```
【沙箱测试账号】
测试账号：<email@example.com>
密码：<password>
（该账号已开通全部免费功能；订阅功能请用 App Store 沙箱环境直接购买）

【应用说明】
寰宇听风是一款全球网络电台播放器，聚合公开的互联网广播电台流（radio-browser 数据源）。
核心收听功能完全免费，不订阅也可正常使用。VIP 订阅仅解锁附加功能：
AI 智能搜索与推荐、云同步收藏数量扩展、Stable Volume 等。

【订阅说明】
- 产品：寰宇听风 VIP（年度自动续订订阅），Product ID: BreezeRadio_VIP_Yearly
- 价格：以 App Store 本地化价格显示（订阅弹窗内可见）
- 自动续订：到期前 24 小时内自动续期，可随时在 系统设置 → Apple ID → 订阅 中取消
- 恢复购买：VIP 弹窗内提供「恢复已购」按钮；「管理订阅」链接指向
  https://apps.apple.com/account/subscriptions
- 退款/取消处理：服务端接入 App Store Server Notifications V2，自动回收权益

【测试指引】
1. 启动 App → 底部「我的」→ 任意 VIP 功能（如 AI 搜索）→ 弹出 VIP 弹窗
2. 弹窗内可见订阅标题、周期、价格、自动续订说明及隐私政策/使用条款/管理订阅链接
3. 点「开通会员」→ App Store 沙箱支付 → 成功后会员自动开通
4. 「恢复已购」可验证沙箱历史购买
```

## 四、沙箱测试清单（Sandbox Tester）

> ASC「用户和访问 → 沙箱测试员」建测试 Apple ID；真机退出个人 Apple ID 前**不要**在系统设置里登沙箱号，直接在购买弹窗里输入沙箱账号即可（iOS 12+）。
> 服务端配合：看 `br-api` 日志（journalctl -u br-api | grep -i iap），并查表 `iap_transactions` / `iap_notifications`。

| # | 场景 | 操作 | 预期 |
|---|------|------|------|
| 1 | 首次购买 | VIP 弹窗 → 点价格按钮 → 沙箱号登录并确认 | 支付成功 → 服务端 verify 发 VIP → 欢迎页；DB `iap_transactions` 新增一行（environment=sandbox） |
| 2 | 恢复已购 | 卸载重装 → VIP 弹窗 → 恢复已购 | 恢复成功或 /reconcile 对账补发；无历史购买时静默不报错 |
| 3 | 用户取消 | 支付面板点取消 | toast「已取消本次购买」，无异常、无重复弹窗 |
| 4 | Ask to Buy | 沙箱号开启「询问购买」，子号发起 | pending 提示；主号批准后 approved 自动走完 |
| 5 | 续订 | 沙箱时间加快（或等续订通知） | Server Notifications 收到 DID_RENEW，DB `expires_at` 延长 |
| 6 | 退款 | 沙箱号在 App Store 报告问题退款 | 收到 REFUND/REVOKE 通知，服务端回收 VIP |
| 7 | 定时关闭后续订失败 | 测试卡撤掉支付方式 | 收到 GRACE_PERIOD/FAILED 通知，宽限期内权益保留 |
| 8 | 断网购买 | 飞行模式下点购买 | 明确错误提示，可重试 |
| 9 | 未登录购买 | 退出账号后发起购买 | 引导登录后（购买意图记忆）续接完成，或明确提示需登录 |
| 10 | 完整对账 | 购买后手动 POST /api/v2/iap/apple/reconcile | 返回 ok，权益与 Apple 侧一致 |

## 五、常见拒审点自查

- [ ] 订阅弹窗缺失审核要求披露（标题/时长/价格/自动续订/取消方式）→ 本版本已内置（`iapSubNote`）
- [ ] 「恢复已购」缺失或点了没反应 → 已有 + toast 反馈
- [ ] iOS 端暴露外部支付（微信充值/网页充值入口）→ iOS 门控已隐藏，勿在审核版本打开
- [ ] 无测试账号或账号登录失败 → 备注里给可用沙箱期账号
- [ ] 隐私政策/条款链接打不开 → 上线前点一遍
- [ ] 删除账号入口缺失（5.1.1(v)）→ 「账号信息 → 注销账号」已实现
- [ ] build 号与上次重复 → bump 后再 archive
