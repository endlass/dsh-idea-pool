# Changelog

## 0.4.1 — 2026-12-24

### 兼容
- DSH `0.4.0-alpha.1`：`ctx.inject` 的关联服务键由 `connection.authentication` 迁移为 `connection:authentication`（官方 0.4 指南要求；旧 `.` 键在当前版本仅作过渡兼容）。
- `dsh.client.inject` 由已不存在的 `@deepseek-ai/dsh-client-runtime` 换成现有的 `@deepseek-ai/dsh-client-ui-slots`；`engines.dsh` 保持既有的 `>=0.2.2-rc.1 <1.0.0` 不放窄。
- 本机活体：`idea_pool list` 返回真实数据；全量测试 159 项通过。

## 0.4.0 — local release candidate（2026-12-20）

### 新增
- 云端三栏工作台（`lib/cloud-engine.mjs` 的 `WorkbenchEngine` + Host 代理 `/idea-pool/api/workbench/*`）：正式主题、随手灵感、待审核三条完整路径；个人 `core` / 工作 `work` 双空间切换，分别使用各自 Scoped Token 访问 ideas-api `/api/v2/workbench/*`。
- 设置新增 `cloud.workbenchBase`（默认受控工作台地址）与 `cloud.workspaces.{core,work}`：支持本机 `tokenFile`（自动检测 `~/.dsh/ideas-tokens/<space>-agent-rw.token`，支持 `token=` 元数据行）或手填 `token`；`settings.json` 保持 600，公开设置只回 `hasToken`/`hint`/`source`，令牌不出 Host、不进错误文案。
- 侧栏清爽阅读态 UI：紧凑空间切换胶囊 + 刷新；正式主题四状态/关注筛选、搜索、详情/状态卡/修订与「推进到当前会话」；随手灵感单行回车快捕、默认待整理、状态/来源/标签筛选、转正式题（1500 字节计数）/并入搜索点选/归档恢复/底部历史收件箱抽屉；待审核清爽提案卡（一键采纳/微调后采纳/暂缓 14 天/不需要，默认收起编辑与拒因框）及待确认线索。
- 切空间使用 `AbortController` + 请求代次，取消旧请求、丢弃迟到响应并清空草稿/展开态；所有工作台写请求带 `client_id`，409 过期/冲突不盲目重试。
- 新增 0.4.0 双空间/工作台引擎/代理路由/设置安全/UI 契约测试；`engines.dsh` 放宽到 `>=0.2.2-rc.1 <1.0.0`。

### 兼容
- 本机模式与旧云端模式（`cloud.base` + `cloud.apiKey`）原样保留；仅配置旧 API Key 的云端用户仍进入旧列表，并在顶部看到一键配置三栏工作台的引导。旧 `/idea-pool` 路由鉴权、错误映射与本机数据契约不变。

## 0.3.1 — published

- Published to npm as `dsh-idea-pool@0.3.1` (`latest`).

## Unreleased

### 鉴权（2026-12-13，P0）
- 严格走官方公开契约：优先 `connection.admit(request)`（0.3 起，来源策略 + 凭据一步到位，返回 `{ peer }` / `{ rejection: 401|403 }`）；保留 0.2.2 及更早的 `requestRejection()` 兼容分支；`isTrustedRequest()` / `isTrusted()` 降级为公开 `admit()` 之后的兜底，且只用于否决。
- 显式声明 `connection.authentication` 依赖：`index.js` 用 `ctx.inject` 建一个只供鉴权使用的子上下文；0.2.x 没有该服务时子上下文不加载，admissionCtx 保持原 ctx，行为不变。`admit()` 抛错时降级到兜底并告警一次（不刷屏），未校验请求绝不因此放行。
- 写请求的 `sec-fetch-site` 检查与 1 MB body 上限保持不变。
- 测试：新增 `test/route-auth.test.mjs`（13 组：admit 放行 / 401 / 403、请求形状、抛错兜底与告警一次、无栅栏 403、0.2.x 兼容、admit 优先于 requestRejection、跨站写、注入子上下文）；`npm test` 141/141。
- 实测更正：在 cordis 4.2.0 + `dsh-client-connection@0.3.0-rc.1` 下，`admit()` 不额外注入 `connection.authentication` 也能工作（`authentication` 是 Connection 实例的自有字段）；0.3.2 记录的 `cannot get property "connection.authentication" without inject` 来自**直接访问该嵌套服务**，不是 `admit()` 内部。

### 打磨（2026-12-09）
- 录入条收紧：空闲态单行起（`rows=1`，最小高 32px）、点卡片任意空白处即聚焦输入、去掉文本域内层焦点环（只保留整张卡片的一圈）、去掉空闲态叠加内边距造成的聚焦横向跳动。
- 测试跨平台：新增 `assertPosixMode()`（Windows 上跳过 POSIX 权限位断言），路径期望值改用 `path.join()` 拼装；`npm test` 在 Windows 上全绿（128/128，修前 6 个用例恒红；GitHub CI 只跑 ubuntu，权限位实测仍由该任务覆盖）。

## 0.3.2 — 2026-11-30

### 修复
- **兼容 DSH 0.2.3+：`connection.requestRejection()` 被移除**。新宿主只留 `admit()`，但它内部读 `connection.authentication`（未注册成独立服务），外部插件调用会抛 `cannot get property "connection.authentication" without inject`。改为能力探测：`requestRejection()`（0.2.2 及更早）→ `isTrustedRequest()` / `isTrusted()`（0.2.3 起，只做 Host/Origin 栅栏；凭据校验已由 webServer 路由的 `auth` 默认 `required` 在进 handler 前完成）→ 都没有则 403（保持 fail closed）。双版本实测（同一份代码）：`0.2.2-rc.5` 与 `0.2.3-alpha.3` 结果一致——带凭据 200、无凭据 401（宿主层）、`sec-fetch-site: cross-site` 与异源 `Origin` 均 403（宿主层）。

### 变更
- 去个人化：`CLOUD_DEFAULT_BASE` 改为空，不再预置任何第三方云端地址；设置里的云端基址只给 `https://ideas.example.com/ideas/api` 作占位示例，本机模式保持零配置可用。
- 云端「复制链接」改为约定式：仅当基址形如 `<站点>/ideas/api` 时复制网站深链，否则复制引用文本，不再硬编码个人站点。
- `scripts/import-cloud.mjs` 的 `--base` 改为必填（或 `IDEAS_API_BASE`），密钥来源改为 `IDEAS_API_KEY` / `--key-file` / `$DSH_HOME/ideas-api.key`；`--site` 可选，用于补全云端相对链接。
- 默认设备名、测试 fixture、自建 server 的监听地址改用通用 `localhost`；移除个人备份/部署记录与一次性回填脚本。
- 文档：README 中英双版（`README.md` / `README.en.md`）互链并重写为外部用户视角；`INSTALL.md`、`CONTRACT.md`、`docs/ideas-api-v2.md`、`docs/release-checklist.md` 按 v0.3.1 实现校正。
- 工程化：新增 `SECURITY.md`（数据边界与本机/云端模式说明）与 GitHub Actions CI（Node 22/24：`npm ci`、`npm test`、`npm run build`、`npm pack --dry-run`）；`package.json` 补 `publishConfig.access=public`、`author`，`files` 纳入 SECURITY/CONTRACT/英文 README/server/deploy/compose 等发布内容。


## v0.3.1 — 2026-11-09

「看得见本机落后云端多少，且明确只是单向」。

### 新增
- **双模连续性**：本机模式下面板顶部常驻一条状态条，显示云端可达性、上次刷新时间与差异摘要（云端多出的想法 / 进展 / 产出）；设置里新增「云端连续性」区块（同样给出状态、差异与刷新入口）。
- **从云端增量刷新**：一键把云端新内容合并进本机。语义沿用 v0.2 的导入合并规则——按 `idea_no` 合并、两边都有的想法云端字段为准、进展 / 产出按 `id` 取并集、本机独有内容保留、不删数据；只拉有差异的想法详情，重复刷新幂等，不产生重复进展。
- `state.meta.last_sync` 记录上次刷新时间、云端条数与本次新增计数（旧 state.json 无此字段照常打开）。
- 刷新进本机撤销栈：有内容变化时可整体撤销（label「从云端刷新灵感池」）；无变化时只更新 last_sync，不占撤销位。
- 明确边界：刷新**只把云端内容并进本机**，本机新内容不回写云端；不是双向同步，面板与设置文案都直说。

### 变更
- 云端不可达 / 未配置 Key 时优雅降级：连续性检查在 boot 后异步进行，不阻塞列表与本地功能；不可达不重复弹 toast，状态条与设置内联说明各出现一次。
- 差异检查只对「云端计数更多或 updated_at 更新」的想法拉详情，避免每次打开面板全量拉取。

### 契约
- 新增 `GET /api/continuity`（永远 200，离线只降级）与 `POST /api/continuity/refresh`（单向增量刷新），见 `CONTRACT.md` §12。
- `state.meta.last_sync?: { at, base, cloud_total, imported, updated, added_updates, added_links }`；载入时静默清洗坏值。

## v0.3.0 — 2026-11-09

「看得懂、捞得到、接得回」。

### 新增
- **一句话摘要 `gist`**：与详细 `summary` 分开；列表/梳理/详情优先显示 gist，现有 25 条已回填。
- **关联会话 / 一键推进**：`session_refs` 记录 DSH 会话；详情可查找并绑定会话、点击跳转；一键推进打开新会话并预填推进提示词（不自动发送）；若只新增/只有一个会话，自动回填关联。
- **梳理视图**：列表 / 梳理切换，按「待决定 / 该推进了 / 正在推进 / 已收口·搁置」分桶，支持随机捞一条。
- **状态改为动作菜单**：详情「状态 · 当前状态 ▾」，与列表筛选页签区分。
- **列表排序**：最近创建 / 最近更新。
- **下一步提取**：最新进展里显式写出的「下一步：…」置顶高亮。

### 改进
- 详情顺序改为摘要 → 最新进展 → 产出 → 关联会话 → 进展历史 → 原文（折叠）。
- 状态切换、加进展/产出改乐观更新；输入版本保护、编辑草稿保护。
- 设置分组；测试连接用当前填写配置，导入用已保存配置。

### 契约
- `idea` 新增可选字段 `gist`（≤200 字，默认空）与 `session_refs`（数组，默认空）；旧数据归一化时自动补默认值。
- 云端 SQLite 服务端已同步；现有 PostgreSQL 部署的字段迁移见 `docs/ideas-api-v2.md`。

## v0.2.1 — 2026-11-08

## v0.2.1 — 2026-11-08

发布准备（P3）。

### 新增
- `server/` 自建后端：纯 Python 标准库 + SQLite 的 ideas-api v2 兼容实现，附 Dockerfile、根目录 `compose.yaml`、21 个 unittest；`docker compose up -d` 即可拥有自己的云端账本。
- `INSTALL.md` 安装指南；`docs/compat-audit-20261108.md` 兼容审计记录。

### 变更
- 设置 → 云端模式：新增「清除已保存的 Key」（确认后只清 key，不动 mode/base）。
- 未保存 Key 时「从云端导入到本机」禁用并提示；测试连接失败只保留内联文案，不再重复弹 toast。
- 窄屏（<640px）设置对话框适配：输入、按钮换行不溢出。

### 修复
- 删除当前想法后，宽屏自动选中可能对已删除条目发起一次详情请求（404）；现在删除期间抑制自动选中。

## v0.2.0 — 2026-11-08

云端模式（P2）。

### 新增
- 设置里的运行模式：本机模式 / 云端模式，随时切换；顶栏模式徽标。
- 云端配置：ideas-api 基址、API Key（仅存本机 `settings.json`，600，不回传）、测试连接（条数/延迟）。
- 从云端导入到本机：按 `idea_no` 合并，进展/产出按 id 取并集，不删本机数据。
- 云端模式支持列表/详情/录入/进展/产出/状态/删除/导出；「复制链接」改为网站规范链接。
- agent 工具 `idea_pool` 自动跟随模式：本机或云端同一套动作。

### 变更
- `IdeaService` 改为 facade，本机逻辑拆为 `LocalEngine`，新增 `CloudEngine`。
- 服务端 ideas-api 升级 v2（向后兼容）：`rev` / `if_rev` 乐观锁、`client_id` 幂等；迁移 SQL 见 `deploy/ideas-api-v2.sql`，说明见 `docs/ideas-api-v2.md`。
- 云端写入冲突返回 409，界面提示刷新后重试。
- 云端模式暂不支持撤销（本机模式保留）。

### 修复
- 删除当前想法后，宽屏自动选中可能对已删除条目发起一次详情请求（404）；现在删除期间抑制自动选中。

## v0.1.0 — 2026-11-08

本机模式（P0/P1）。

### 新增
- DSH 侧栏一级入口「灵感池」：常驻录入条（原文逐字、⌘/Ctrl+Enter）、状态页签、搜索、列表、详情。
- 本机 JSON 存储：原子写、`state.lock`、30 步三方合并撤销、每日 `.bak`、目录 700/文件 600。
- 详情：原文只读、摘要、进展时间线、关联产出、状态切换、编辑、删除确认。
- 设置：存储路径、设备标识、导出 JSON。
- agent 工具 `idea_pool`（add/list/get/progress/link/status/export）。
- 中英双语、明暗主题、宽屏两栏/窄屏下钻。
