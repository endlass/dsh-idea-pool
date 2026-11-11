# 灵感池 · Idea Pool — 项目约定（AGENTS.md 草案）

## 这是什么

- DSH 侧栏「灵感工作台」插件：随手记灵感，**本机优先、云端可选**（双模式存储）。
- 仓库：`~/dsh-src/dsh-idea-pool`；npm 包名 `dsh-idea-pool`。
- 定位：**开源但不主推**（2026-11-10 用户定）；npm 包名、README 发布口径按此把握。

## 入口与文档

- `README.md` / `README.en.md`、`INSTALL.md`（安装）、`CONTRACT.md`（契约）、`SECURITY.md`。
- `client/` + `client.js`：侧栏 UI；`scripts/build.mjs`：构建；`compose.yaml`：云端模式编排。

## 常用命令

- `npm run build` — 构建产物（`prepack` 会自动跑）。
- `npm test` — `node --test test/*.test.mjs`。
- `npm run watch` — 开发监听。

## 约定

- **双模式语义**：本机模式不依赖云端；云端模式经 ideas-api（PG）走鉴权。改动不得让本机模式退化。
- **用户数据零丢失**：灵感条目的迁移/同步要可回滚，不做破坏性重写；测试覆盖迁移路径。
- **契约与文档同步**：`CONTRACT.md` 是接口基准；用户可见行为变更同步 README/CHANGELOG。
- 云端 API key、数据库连接串只放凭据存储/环境配置，不入库、不写进前端。
- 发布走 npm workflow；开源仓库按"不主推"口径处理宣传/README 语言。

## 当前状态

- 2026-11-12 跨端接力演练：Windows 侧拉取并回写（演练记录，可保留）

- 2026-11-12 跨端接力演练：Mac 侧提交（演练记录，可保留）

- 2026-11：双模式改造 + UI 打磨；IDEA-026 / IDEA-018 推进中（详见 dossiers 的 projects/active.md 与灵感池系统）。
