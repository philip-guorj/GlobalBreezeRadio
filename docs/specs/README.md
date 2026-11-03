# 需求 Spec 规范（devloop 流水线用）

一个需求 = 一个 spec 文件：`NNN-<english-slug>.md`，NNN 三位递增（000 为模板，不占号）。

## 生命周期

`draft → dev → verify(PASS/FAIL) → docs → released`

- devloop 阶段 1（分析）创建 spec，其余阶段只追加/更新「状态」与报告链接
- verify FAIL 会打回 dev（最多 3 轮），仍失败则置 `blocked` 交人工
- 发布（阶段 5）完成后状态改 `released`，spec 永久保留作为该版本的决策档案

## 硬性要求

- 验收标准必须是可逐条打勾的清单（测试命令、沙箱实测点、命令+期望输出）
- 影响面必须列出具体文件/模块；**版本指纹文件（index.html 的 ?v=、version.properties 等）禁止列入开发阶段改动**，由发布阶段统一处理
- 一个 spec 只切一个可交付切片；做不完的大需求先写「范围外」清单，另开新 spec
