========================================================
  寰宇听风 (BreezeRadio) - Google Play 提报指南
  版本: 3.15.0 | versionCode: 136
  包名: com.globalbreeze.radio
========================================================

一、目录结构
===========
Google Play/
  ├── 寰宇听风-3.15.0.aab        ← 已签名的 AAB（主提交文件）
  ├── store_listing.txt          ← 商店列表文案
  ├── privacy_policy.html        ← 隐私政策 HTML（部署到服务器用）
  ├── feature_graphic.png        ← 宣传图 1024x500
  ├── globalbreeze-radio-key.keystore ← 密钥库（备份）
  ├── README.txt                 ← 本文件
  └── Screenshots/
      ├── screenshot1.jpg ~ screenshot8.jpg  ← 8 张截图

二、Google Play Console 提交流程
================================
1. 登录 https://play.google.com/console/
2. 创建应用 → 选择默认语言（中文/英文）
3. 填写"商店发布"信息：

   【应用名称】寰宇听风
   【短描述】(80字符内)
       寰宇听风 - 全球网络广播，触摸世界的声音
   【长描述】见 store_listing.txt
   【分类】音乐与音频
   【标签】网络广播, 电台, 音乐
   【联系方式】philip.guorj@qq.com
   【隐私政策URL】https://breezeradio.com.cn/privacy/

4. 上传素材：
   - AAB：寰宇听风-3.15.0.aab
   - 宣传图：feature_graphic.png (1024x500)
   - 截图：Screenshots/ 下的 8 张截图
   - 图标：使用项目已有的 icon（在构建AAB时已包含）

5. 填写"应用内容"：
   - 广告：无广告
   - 评分问卷：填报内容分级
   - 目标受众：所有人群

6. 填写"应用版本"页：
   - 上传 AAB → 保存 → 审核发布轨道

三、发布前检查清单
==================
[ ] AAB 已签名并上传
[ ] 商店文案完整
[ ] 隐私政策已部署到 https://breezeradio.com.cn/privacy/
[ ] 截图清晰展示核心功能
[ ] Feature Graphic 尺寸正确（1024x500）
[ ] 内容分级问卷已填写
[ ] 联系人邮箱有效
[ ] APK/AAB 在手机上测试过基本功能

四、后续版本更新步骤
====================
1. android/version.properties -> versionCode +1, versionName 升级
2. www/index.html -> meta version 同步
3. npx cap sync android
4. ./gradlew bundleRelease  # 构建AAB
5. ./gradlew assembleRelease  # 构建APK（可选，用于侧载测试）
6. 复制产物到 releases/
7. Play Console 上传新 AAB

五、密钥信息
============
密钥库: globalbreeze-radio-key.keystore
别名:   globalbreeze-radio
密码:   环境变量 BR_STORE_PASSWORD / BR_KEY_PASSWORD
        （也可以查看 android/gradle.properties 中的回退值）
