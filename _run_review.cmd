@echo off
cd /d D:\Working\Claw\radio-pwa
npx --yes @steipete/oracle --engine browser --slug br-server-offline-review -p "作为一名资深前端/Web 应用代码审查专家，请对以下针对同一 PWA 电台 APP 的全部修改做交叉审查，检查：1)代码质量隐患 2)边界情况 3)竞态条件 4)模块接口一致性 5)回退路径完整性 6)SW 兼容性 7)i18n 完整性。按 critical/warning/info 给出评级和修复建议。" --file www/cache-system.js --file www/server-status.js --file www/sw.js --file www/index.html --file www/station-manager.js --file www/user-auth.js --file www/i18n-manager.js
