# 日清（riqing）

每日任务 + 支出记账二合一 PWA。本地优先（IndexedDB / Dexie），离线可用；手机与电脑经 GitHub Gist（secret gist）同步同一份数据。

## 功能

- **今日**：固定模板每天 0 点自动生成今日清单 + 临时任务，勾选打卡，看完成进度；今日支出合计 + 记一笔（金额 / 分类 / 备注 / 日期可补记过去）。
- **明细**：按日期倒序分组，按月份筛选，删除需确认；已删分类仍显示原名并标「（已删除）」。
- **统计**：今日合计、本月合计、本月分类占比。
- **设置**：模板管理、分类管理、Gist 同步（PAT + Gist ID / 创建新 Gist）、导出备份 / 复制 JSON、合并导入 / 覆盖恢复、墓碑清理（仅未配置同步时可用）。

## 开发

```bash
npm install
npm run dev        # 本地开发
npm test           # Vitest 单测（76 个）
npm run build      # tsc -p tsconfig.json && vite build，产出 dist/ 与 dist/sw.js
npm run preview    # 预览构建产物
```

技术栈：Vite 8 · React 19 · TypeScript 7 · Tailwind CSS 4 · vite-plugin-pwa 2 · Dexie 4 · Vitest 5。

## 同步说明

- 同步使用 GitHub **secret gist**：拿到链接的人即可读取，请勿记录敏感内容。
- PAT 只存本机浏览器 `localStorage`，不进代码、不进 Dexie、不进导出备份。
- 生成 PAT：GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Account permissions → **Gists: Read and write**（有效期可设 1 年）。
- 覆盖恢复会把快照 `epoch + 1` 并强制覆盖云端；其他设备下次同步后也变成备份内容。

## 部署

仓库 Settings → Pages → Source 选 **GitHub Actions**；推送到 `main` 由 `.github/workflows/deploy-pages.yml` 自动构建部署（node 22）。

## 文档

设计与盲审记录在 `docs/`（已被 `.gitignore` 排除，不入公开仓库）。
