# NVIDIA 免费 API 教程 - 配图说明

## 文章配图清单

以下是为《我把 NVIDIA 的免费大模型接进了自己的电台 App，真香！》一文准备的配图，均已保存在 `D:\Working\Claw\radio-pwa\` 目录下。

---

### 图 1：NVIDIA 模型广场首页
**文件名**: `nvidia-models-page.png`  
**使用位置**: 文章"二、NVIDIA 免费 API 到底是个啥？"章节  
**说明文字**: NVIDIA build.nvidia.com 平台展示了 150 个模型，其中 78 个可免费使用

**建议裁剪**: 
- 保留顶部导航栏 + 模型列表区域
- 高亮标注"Free Endpoint: 78"和"150 models"过滤器

---

### 图 2：API Keys 管理页面
**文件名**: `nvidia-api-keys-page.png`  
**使用位置**: 文章"三、手把手注册流程 - 第三步：生成 API Key"  
**说明文字**: 在 API Keys 页面点击"+ Create API Key"按钮

**注意**: 实际使用时需要你自己登录并截图（因为涉及登录状态）

---

### 图 3：模型 ID 示例（需补充）
**建议内容**: 点进 DeepSeek V4 Pro 模型页面，截图右侧代码示例中的 Model ID  
**使用位置**: 文章"三、手把手注册流程 - 第四步：找到模型 ID"  
**说明文字**: 在模型详情页右侧可以找到 Model ID，格式如 `deepseek-ai/deepseek-v4-pro`

---

### 图 4：寰宇听风 App 界面（需补充）
**建议内容**: 打开 breezeradio.com.cn，截取主界面 + AI 搜索功能  
**使用位置**: 文章"七、结尾 + 小广告"  
**说明文字**: 「寰宇听风」官网 breezeradio.com.cn，支持 AI 搜索和智能推荐

---

### 图 5：性能对比图表（可选）
**建议形式**: 用 Excel 或在线工具制作柱状图  
**数据**:
- NVIDIA (DeepSeek V4 Flash): 0.8s
- Gemini 2.0 Flash: 1.2s
- Cloudflare Worker: 1.5s

**使用位置**: 文章"五、性能对比"章节

---

## 图片处理建议

### 1. 隐私保护
- API Key 截图务必打码（`nvapi-` 开头的字符串）
- 登录后的页面截图，记得模糊邮箱、手机号等个人信息

### 2. 标注技巧
- 用红色方框标注重点按钮（如"Create API Key"）
- 用箭头指引操作流程
- 关键数字用黄色高亮（如"78 个免费模型"）

### 3. 图片尺寸
- 头条文章推荐宽度：800-1000px
- 保持纵横比，避免变形
- 每张图之间留白分隔

### 4. 备用方案
如果无法截图（需要登录），可用文字描述替代：
```
【图示：API Keys 管理页面】
登录后进入 API Keys 页面，点击右上角"+ Create API Key"按钮
```

---

## 图片保存位置

**当前保存位置**: `D:\Working\Claw\radio-pwa\`
- `nvidia-models-page.png` - 模型广场首页
- `nvidia-api-keys-page.png` - API Keys 管理页面

**建议移动位置**: `D:\Working\nvidia-article-images\`

---

## 下一步操作

1. 登录 build.nvidia.com 补充截图（需要登录态的页面）
2. 截取寰宇听风 App 界面
3. 制作性能对比图表
4. 所有图片统一移动到 `D:\Working\nvidia-article-images\`
5. 在头条文章编辑器中上传图片并插入到对应位置