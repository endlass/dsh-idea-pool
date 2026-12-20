# dsh-idea-pool 契约（v0.4.0）

本文件是 Host 与 Client 两个半片的唯一接口约定。改动先改这里，两边同步。
下面的描述以实现为准（v0.3.1，本机 / 云端双模已实现）；契约与实现不一致时，先修实现或先改本文件，不要两套口径并存。

- 目标 DSH：`>=0.2.2-rc.1 <1.0.0`（保留 0.2.x 公开 `admit()` / `requestRejection()` 兼容分支）。
- 两种运行模式：本机模式（默认，数据在 `$DSH_HOME/idea-pool/`）与云端模式（用户自备 ideas-api v2 后端）。
- 包名 / 插件 id / slot key：`dsh-idea-pool` / `idea-pool`。
- 不预置任何第三方云端地址：云端基址由用户显式配置（`CLOUD_DEFAULT_BASE = ''`）。

## 1. 目录与文件所有权

```
dsh-idea-pool/
  package.json            Lead
  cordis.patch.yml        Lead
  scripts/build.mjs       Lead
  scripts/dev-sandbox.sh  Lead
  CONTRACT.md             Lead
  README.md / LICENSE     Lead
  index.js                Host：inject + apply + 注册路由/工具
  lib/contract.mjs        数据契约：字段白名单、校验、标题兜底、idea_no
  lib/store-local.mjs     本机 JSON 存储：原子写、锁、撤销、备份
  lib/service.mjs         IdeaService：唯一业务写入口
  lib/settings.mjs        settings.json（600，密钥不回传）
  lib/routes.mjs          HTTP 路由（Node IncomingMessage/ServerResponse）
  lib/tools.mjs           agent 工具 idea_pool(action)
  test/*.test.mjs         node:test
  client/                 客户端源码（client-dev 所有）
  client/workbench.jsx    v0.4 云端三栏工作台（正式主题 / 随手灵感 / 待审核）
  client.js               esbuild 构建产物（不手写）
  icon.svg                client-dev
```

Host 代码**只 import Node 内置模块**，不 import 任何 `@deepseek-ai/*`（DSH 运行时会提供 `react` 给 client bundle，Host 不需要它）。

## 2. 数据模型

本机 state.json：

```jsonc
{
  "schema": 1,
  "device": "dsh-mac",            // 默认按平台：darwin→dsh-mac / win32→dsh-win / 其他→dsh
  "next_no": 2,                   // 下一个 idea 序号
  "ideas": [
    {
      "idea_no": "IDEA-001",      // 本机独立编号，IDEA-001 起
      "title": "一句话标题",       // 必填；缺省时用 raw_text 前 40 字符
      "raw_text": "原文逐字",      // 必填；**不做 trim 以外的任何改写**（外层首尾空白可 trim）
      "summary": "",              // 可空，详细摘要
      "gist": "",                 // 可空，一句话摘要（<=200 字，v0.3）
      "status": "pool",           // pool | active | parked | done
      "tags": ["DSH"],            // string[]，去重，<=24 个，每个 <=40 字符
      "source": "dsh-mac",        // 默认 settings.device
      "source_note": "",
      "session_refs": [],         // v0.3：关联的 DSH 会话，每项 {session_id,title,device,bound_at,reason}
      "created_at": "2026-11-08T21:00:00.000Z",
      "updated_at": "2026-11-08T21:00:00.000Z",
      "rev": 1,                   // 每次字段级修改 +1（为将来云端冲突检测预留）
      "updates": [
        { "id": "u_...", "content": "进展内容", "source": "dsh-mac", "created_at": "..." }
      ],
      "links": [
        { "id": "l_...", "title": "产出标题", "url": "https://...", "ref_type": "external", "ref_id": "", "created_at": "..." }
      ]
    }
  ],
  "meta": { "updated_at": "..." }
}
```

规则：

- `status` 只允许四个值；非法值拒绝。
- `raw_text` 逐字保存：除首尾空白外不得 trim 内部、不得替换换行。
- `rev` 每次 `PATCH`（包括只改 status）加 1；`POST updates/links` 也把所在 idea 的 `updated_at` 刷新（rev 加不加由 Host 决定，v0.1 加）。
- `tags` 输入可以是 `"a,b"` 字符串或数组，统一成数组。
- 时间一律 ISO 8601 字符串。
- `idea_no` 本机从 `IDEA-001` 起；删除不回收编号。

## 3. HTTP 接口

前缀 `/idea-pool`，由 `ctx.webServer.register({kind:'prefix', path:'/idea-pool', handler})` 注册。
Client 用相对路径 `idea-pool/...` 请求（同源）。所有请求先过 `ctx.connection.requestRejection({ headers: req.headers })`；拿不到鉴权服务时一律 403。写请求（非 GET/HEAD）再检查 `sec-fetch-site`：存在且不为 `same-origin`/`none` 时 403。

响应统一 JSON，`content-type: application/json; charset=utf-8`。成功带 `ok: true`；失败 `{ ok: false, error: "中文或英文短句" }`，HTTP 400/403/404/409/500。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/idea-pool/health` | `{ ok:true, mode:'local', count:n }` |
| GET | `/idea-pool/api/state` | 首屏：`{ ok, mode, storagePath, device, canUndo, counts, total, ideas:[摘要] }` |
| GET | `/idea-pool/api/ideas?status=&q=&limit=&offset=` | 列表：`{ ok, ideas:[摘要], counts, total }` |
| GET | `/idea-pool/api/ideas/{idea_no}` | 详情：`{ ok, idea, updates, links }` |
| POST | `/idea-pool/api/ideas` | 入池：body `{ title?, raw_text, summary?, tags?, source?, source_note? }` → `{ ok, idea }` |
| PATCH | `/idea-pool/api/ideas/{idea_no}` | 改字段：body 任意子集 `{ title?, raw_text?, summary?, status?, tags?, source_note? }` → `{ ok, idea }` |
| POST | `/idea-pool/api/ideas/{idea_no}/updates` | 追加进展：`{ content, source? }` → `{ ok, update }` |
| POST | `/idea-pool/api/ideas/{idea_no}/links` | 挂产出：`{ title?, url, ref_type?, ref_id? }` → `{ ok, link }` |
| DELETE | `/idea-pool/api/ideas/{idea_no}` | 删除想法（连带进展/产出）→ `{ ok }` |
| POST | `/idea-pool/api/undo` | 撤销上一步 → `{ ok, label, state }`（state 同 `/api/state`） |
| GET | `/idea-pool/api/settings` | 公开设置：`{ ok, settings }` |
| POST | `/idea-pool/api/settings` | v0.1 只接受 `{ device? }` → `{ ok, settings }` |
| GET | `/idea-pool/api/export` | 导出：`{ ok, data:{ schema, device, exported_at, ideas } }`（可直接下载 JSON） |
| POST | `/idea-pool/api/cloud/test` | body `{ base?, apiKey? }`；用请求覆盖值或已存配置拉云端健康检查 → `{ ok, base, count, latencyMs }`；失败 502 |
| POST | `/idea-pool/api/cloud/import-local` | 用已存云端配置全量拉取并按 `idea_no` 合并到本机 → `{ ok, imported, updated, total }`；未配置 Key 400 |
| GET | `/idea-pool/api/continuity` | 双模连续性状态，**永远 200**，云端不可达/未配置 Key 只降级（见 §12） |
| POST | `/idea-pool/api/continuity/refresh` | 从云端**单向**增量刷新到本机（见 §12） |

摘要 `idea` 字段：`idea_no,title,summary,status,tags,source,created_at,updated_at,n_updates,n_links`。详情 `idea` 额外带 `raw_text,source_note,rev`；`updates`/`links` 数组按 created_at/id 升序。

URL 中的 `{idea_no}` 一律规范成大写。

### 校验与错误

- `POST /api/ideas`：`raw_text` 或 `title` 至少一个非空；否则 400 `{ok:false,error:"raw_text 或 title 至少填一个"}`。
- 未知 idea_no → 404 `{ok:false,error:"idea not found: IDEA-999"}`。
- 非法 status → 400。
- body 不是合法 JSON → 400。
- body 超过 1 MB → 413。
- 未知字段静默丢弃（白名单），不要报错。

## 4. 设置

`$DSH_HOME/idea-pool/settings.json`，权限 600，存在时也是 600：

```jsonc
{
  "device": "dsh-mac",
  "mode": "local",                         // local | cloud
  "cloud": {
    "base": "",                            // 用户显式填写的 ideas-api 基址，默认空
    "apiKey": ""                           // 只落盘，永不回传浏览器/工具
  }
}
```

- `POST /api/settings` 接受 `{ device?, mode?, cloud?: { base?, apiKey?, clearKey? } }`；`apiKey` 空串/缺省表示不改，`clearKey:true` 清空。
- `publicSettings()` 永远不返回密钥；只返回 `hasKey` 布尔与末四位 `keyHint`；`storagePath` 由服务按当前模式补上。

## 5. Agent 工具

名称：`idea_pool`。参数（author JSON Schema 的 raw 形式，直接交给 `ctx.tools.register`，**不要** import `defineTool`）：

```jsonc
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "action": { "type": "string", "enum": ["add","list","get","progress","link","status","export"] },
    "idea_no": { "type": "string" },
    "title": { "type": "string" },
    "raw_text": { "type": "string" },
    "summary": { "type": "string" },
    "gist": { "type": "string" },
    "tags": { "type": "array", "items": { "type": "string" } },
    "content": { "type": "string" },
    "url": { "type": "string" },
    "link_title": { "type": "string" },
    "status": { "type": "string", "enum": ["pool","active","parked","done"] },
    "q": { "type": "string" },
    "limit": { "type": "integer" }
  },
  "required": ["action"]
}
```

- `output.schema` 用同一个 raw JSON Schema DSL（object + properties + required），`output.render` 返回 `[{ type:'text', text }]` 摘要（例如 `已入池 IDEA-007《标题》`）。
- execute 必须自己校验参数（register 不校验 parameters），非法参数抛 `new Error(...)`。
- 工具写的是同一个 IdeaService（与 UI 同一入口）；不自动写「开工对齐」、不自动收口。

## 6. Host 接线的硬要求

- `index.js`：

```js
export const name = 'dsh-idea-pool'
export const inject = ['webServer', 'connection', 'tools']
export function apply(ctx) { ... }
```

- 路由：`ctx.effect(() => ctx.webServer.register({ kind:'prefix', path:'/idea-pool', handler }), 'dsh-idea-pool routes')`。
- 工具：`ctx.effect(() => ctx.tools.register(definition), 'dsh-idea-pool tool')`。
- 每个请求都先鉴权（见 §3），`connection.requestRejection` 的返回值按 media-desk 的写法处理（返回状态码则直接拒绝）。
- 错误处理：路由最外层 try/catch，未预期异常返回 500 `{ok:false,error:err.message}`，但不要把堆栈发给浏览器。

## 7. 本机 store 要求

- 路径：`$DSH_HOME/idea-pool/state.json`（目录 700，文件 600）。
- 写：先在内存改，再 `tmp` + `rename`；首次写前保证目录存在。
- 读：每次操作前 `stat` 比对 mtime，变了就重读（CLI 将来会并行写）。
- 锁：`state.lock`，`open(..., 'wx')` 写入 `{pid, at}`；EEXIST 时若锁超过 30 秒或 pid 不存活则清理重试，最多等 3 秒，超时抛错。
- 撤销：内存栈最多 30 条 `{ label, before, after }`；撤销时若当前状态与 `after` 完全一致，直接回 `before`；不一致则尽量三方合并（数组按 `idea_no`、updates/links 按 `id` 回滚本次改动，之后别人改的保留）；合并失败则拒绝并返回可读错误。`undoable:false` 的操作不进栈。
- 备份：每天第一次写入前，若 `state.json` 存在且 `state.json.bak` 不是今天的，复制一份 `state.json.bak`（只留一份）。
- 无示例数据；首次访问生成 `{schema:1, device, next_no:1, ideas:[], meta:{updated_at}}`。

## 8. Client 约定

- 入口 `client/index.jsx`：`export const inject = ['slots']`，`export function apply(ctx)`。
- 注册：

```js
ctx.slots.inject('main', () => ctx.slots.register({ name:'main', key:'idea-pool' }, App))
ctx.effect(() => {
  let release = null
  const mount = () => { release?.(); release = ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register({ name:'sidebar.panellist', id:'idea-pool', order:15, label: () => t('灵感池') }, PanelIcon)) }
  mount()
  const off = subscribeLang(mount)
  return () => { off(); release?.() }
}, 'dsh-idea-pool: sidebar entry')
```

- 构建：`node scripts/build.mjs` → 根目录 `client.js`，lazy CommonJS（banner/footer 见 scripts/build.mjs），react external。
- 请求：`fetch('idea-pool/api/...')`，带 `credentials:'same-origin'`；非 2xx 抛错并 toast。
- 主题：只用 `--dsw-alias-*`（可带 fallback），支持明暗；不自建全局样式覆盖宿主。
- 语言：中文原文作 key，英文查表（`client/en.js`）；默认跟随 `document.documentElement.lang`，切语言时重新注册侧栏 label（参考 media-desk `client/i18n.js`）。
- 无第三方依赖（除 react）；不 iframe；不写 document.body 之外的全局东西（toast 用页面内 fixed 元素即可）。
- v0.1 交互（按方案 §7）：顶栏 + 录入条 + 状态页签 + 列表 + 详情；宽屏两栏，窄屏下钻；撤销、设置（存储路径、模式说明、导出 JSON）、复制展开指令/复制链接、编辑、删除确认、加进展、加产出。

## 9. 验收（P0/P1）

Host：

```bash
cd dsh-idea-pool
npm test            # node --test test/*.test.mjs
node --check index.js && node --check lib/*.mjs
```

Client：

```bash
npm run build && node --check client.js
```

联调（Lead 做）：隔离 `DSH_HOME` 起 web 版，Playwright 打开带 token 的 URL，检查侧栏入口、录一条、改状态、加进展、刷新后还在、撤销；截图自检。

## 10. 非目标

- 双向同步（只做本机 ← 云端单向刷新）、附件、多用户/账号体系、权限与认领机制、移动端原生。
- 不修改用户自己的 ideas-api / 网站 / CLI / preset。

## 11. v0.2 云端模式增量（2026-11-08）

v0.1 的「只做本机」作废；以下为 P2 增量，未提到的地方保持 v0.1 约定。

### 11.1 设置与模式

`settings.json`（600）新增：

```jsonc
{
  "device": "dsh-mac",
  "mode": "local",                       // local | cloud
  "cloud": {
    "base": "",                          // 用户显式填写，默认空
    "apiKey": ""                         // 只落盘，永不回传
  }
}
```

- `CLOUD_DEFAULT_BASE = ''`（不预置第三方后端）；base 只接受 http(s)，去尾斜杠。云端操作前必须已配置非空 base。
- `GET /api/settings` 返回：`{ ok, settings: { device, mode, storagePath, cloud: { base, hasKey, keyHint } } }`。keyHint 为末四位；永不返回 apiKey。
- `POST /api/settings` 接受 `{ device?, mode?, cloud?: { base?, apiKey?, clearKey? } }`：
  - mode 只允许 local / cloud；
  - cloud.base 字符串，http(s)，去尾斜杠；
  - cloud.apiKey 非空字符串才更新（空串/缺省表示不改）；clearKey=true 清空；
  - 返回同上公开设置。

### 11.2 新端点

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/cloud/test` | body `{ base?, apiKey? }`；用请求里的覆盖值或已存配置，GET `{base}/health`；成功 `{ ok:true, base, count, latencyMs }`；失败 502 `{ok:false,error}`。永不回显 key。 |
| POST | `/api/cloud/import-local` | 用已存云端配置拉全量（列表 + 每条详情），按 idea_no 合并进本机 store；返回 `{ ok, imported, updated, total }`。不切换模式；未配置 key 时 400。 |

### 11.3 现有端点的模式行为

- 除 settings / cloud/test / cloud/import-local 外，所有接口按 `settings.mode` 路由到 active engine（local 或 cloud）。
- `GET /api/state`：`{ ok, mode, storagePath, cloudBase, device, canUndo, counts, total, ideas }`；
  - local：storagePath=本机 state.json，cloudBase=null；
  - cloud：storagePath=null，cloudBase=settings.cloud.base，canUndo 恒 false。
- `GET /health`：`{ ok, mode, count }`，count 取 active engine。
- 云端模式下 `POST /api/undo`：409 `{ ok:false, error:"云端模式暂不支持撤销" }`。
- `GET /api/export`：导出 active engine 数据（本机同 v0.1；云端为全量列表+详情合并后的 `{schema:1,device,exported_at,ideas}`）。
- `counts` 形状：`{ pool, active, parked, done, total }`（云端列表接口已返回，直接用）。

### 11.4 CloudEngine 行为

- 基址取 settings.cloud.base，请求头 `X-API-Key`；超时 15s。
- list `GET /ideas?status=&q=&limit=&offset=`；detail `GET /ideas/{no}`；add `POST /ideas`；update 先 `GET /ideas/{no}` 取 rev，再 `PATCH /ideas/{no}` 并带 `if_rev: rev`；progress/link `POST ...` 带 `client_id`（`u_<ts>_<rand>` / `l_<ts>_<rand>`）；delete `DELETE`。
- 错误映射：
  - 401/403 → `ContractError("云端鉴权失败，请检查 API Key", 401)`
  - 409（if_rev 冲突）→ `ContractError("云端这条想法已被其他端更新，请刷新后重试", 409)`
  - 网络/超时 → `ContractError("连不上云端：<message>", 502)`
  - 其他非 2xx → `ContractError("云端接口出错（HTTP n）：<error>", 502)`
- 密钥不出现在错误文案、日志与返回值里。

### 11.5 Client 增量

- 顶栏模式徽标：本机模式 / 云端模式；云端模式下不显示撤销按钮。
- 设置对话框：
  - 运行模式切换（本机 / 云端）；说明文字随模式变化；
  - 云端配置：base URL、API key（password；已保存时占位「已保存，末四位 xxxx」，留空表示不改）、「测试连接」按钮（显示条数与延迟）、「保存」；
  - 「从云端导入到本机」按钮（调用 11.2，成功 toast 导入条数）；
  - 本机模式继续显示存储路径与导出 JSON。
- 详情「复制链接」：云端基址形如 `<站点>/ideas/api` 时复制 `<站点>/ideas/#IDEA-xxx`；其他形态（自建纯 API、本机模式）复制引用文本，不编造不存在的链接。
- 云端 409/401/502 错误用 error toast 展示；409 后自动刷新当前列表/详情。

### 11.6 服务端（ideas-api）增量（向后兼容）

- `ideas` 增加 `rev integer not null default 0`；PATCH 时 `rev = rev + 1`，响应 idea 带 rev。
- PATCH 接受可选 `if_rev`（整数）：带值时 SQL 增加 `AND rev = %s`，未命中返回 409 JSON `{ ok:false, error:"version conflict", current: {...idea_out} }`。
- `idea_updates` / `idea_links` 增加可空 `client_id text`，各自建 `(idea_id, client_id)` 部分唯一索引；POST 带 client_id 时重复插入返回已存在行（200），并返回最新 `idea`。
- POST updates/links 成功后把所属 idea 的 `rev = rev + 1`、`updated_at = now()`，响应带最新 idea。
- 不带 if_rev / client_id 的旧客户端（网站、ideas.py）行为不变。

## 12. v0.3.1 双模连续性（2026-11-09）

本机模式（默认）的数据在 `$DSH_HOME/idea-pool/state.json`，可能是较早从云端导入的快照。v0.3.1 增加「本机账本 vs 云端账本」的差异可见性与**单向**增量刷新。

**边界（必须守住）**：不是双向同步。刷新只把云端新内容合并到本机；本机新增/修改的内容不会回写云端。UI 文案不许暗示「已同步」或「双向同步」。

### 12.1 state.meta.last_sync（可选）

`state.json` 的 `meta` 新增可选字段；旧文件没有该字段也能正常打开（不写 `null`）：

```jsonc
"meta": {
  "updated_at": "...",
  "last_sync": {
    "at": "2026-11-09T14:30:00.000Z",   // 本机时间（ISO 8601）
    "base": "https://ideas.example.com/ideas/api",
    "cloud_total": 25,                  // 本次拉到的云端想法条数
    "imported": 0,                      // 本次新增的想法条数
    "updated": 4,                       // 本次合并的已有想法条数
    "added_updates": 16,                // 实际并入的进展条数（按 id 去重后的新增）
    "added_links": 6                    // 实际并入的产出条数
  }
}
```

- 载入（`normalizeState`）时静默清洗：`at` 非法 → 整条丢弃；计数非负整数之外 → 0；`base` 截断。
- 刷新成功即更新 last_sync；刷新没有内容变化时不进撤销栈，但 last_sync 仍更新为本次时间。

### 12.2 差异摘要（drift）

```jsonc
{
  "behind": true,                 // 云端是否有本机没有的内容
  "cloud_total": 25,
  "local_total": 25,
  "missing_ideas": 0,             // 云端有、本机没有的想法数
  "missing_updates": 16,          // 云端有、本机没有的进展数（按 id 精确计数）
  "missing_links": 6,
  "changed_ideas": 4,             // 有云端更新的已有想法数
  "local_only_ideas": 0,          // 本机有、云端没有（刷新不会删）
  "checked_at": "2026-11-09T14:30:00.000Z"
}
```

判定：云端摘要 `n_updates` / `n_links` 比本机多，或云端 `updated_at` 比本机新 → 拉该条详情，按进展/产出 `id` 精确计数；本机没有的想法直接按云端摘要计数。刷新后按同一规则必须得到 `behind: false`。

### 12.3 新端点

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/continuity` | 连续性状态。**永远 200**（云端不可达/未配置 Key 只降级，不阻塞列表与本地功能）：`{ ok, mode, applicable, bidirectional:false, cloud:{configured,base,reachable,reason,error,latency_ms,checked_at}, lastSync, drift }`。未配置 Key → `reachable:false, reason:'no-key', drift:null`；云端不可达 → `reason:'unreachable'`，鉴权失败 → `'auth'`，`error` 已脱敏；`mode:'cloud'` 时 `applicable:false, drift:null` 且不联网。 |
| POST | `/api/continuity/refresh` | 从云端增量刷新到本机（不需要切换模式，只写本机 store）。成功 `{ ok, imported, updated, fetched, added_updates, added_links, cloud_total, before, drift, lastSync }`；未配置 Key 400；网络/超时 502；401/403 原样映射。 |

刷新语义复用 `lib/import-local.mjs` 的合并规则：按 `idea_no` 合并，两边都有的想法云端字段为准，`updates`/`links` 按 `id` 取并集（重复刷新幂等、不产生重复进展），本机独有的想法/进展/产出保留、不删数据。有内容变化时进本机撤销栈（label「从云端刷新灵感池」，可整体撤销）。

### 12.4 Client

- 本机模式面板顶部常驻状态条（`ip-continuity`）：云端可达性、差异摘要、上次刷新时间；有差异 →「从云端刷新」，不可达 →「重试」，未配置 Key →「设置」。纯本机用户（未配置且从未刷新）不显示，避免打扰。
- 设置 →「数据迁移」之后新增「云端连续性」区块：云端状态 / 上次刷新 / 差异 / 刷新按钮 + 单向说明。
- 降级：连续性检查在 boot 后异步进行，不阻塞列表与本地功能；不可达不重复弹 toast（状态条 + 设置内联说明各一次）。
- 文案必须明确「单向刷新，不是双向同步」。

## 13. v0.4.0 云端三栏工作台

### 13.1 设置（600 文件；令牌永不回传）

`settings.json` 在 v0.2 形态上新增，旧字段与旧 `apiKey` 语义原样保留：

```jsonc
{
  "device": "dsh-win",
  "mode": "cloud",
  "cloud": {
    "base": "",                                  // 旧云端列表基址（可选）
    "apiKey": "",                                // 旧云端 Key（只落盘、不回传）
    "workbenchBase": "https://www.zhaoningyuan.com/ideas/api/v2/workbench",
    "workspaces": {
      "core": { "token": "", "tokenFile": "" },
      "work": { "token": "", "tokenFile": "" }
    }
  }
}
```

- `cloud.workbenchBase` 默认 `https://www.zhaoningyuan.com/ideas/api/v2/workbench`；只接受 http(s)，去尾斜杠。
- `cloud.workspaces.{core,work}` 每个空间二选一：手填 `token` 或 `tokenFile`。
  - `POST /api/settings` 可传 `cloud.workspaces.<ws>.token`（非空才更新）、`tokenFile`（非空才更新）、`clearToken`、`clearTokenFile`（布尔）。同一空间非空 `token` 与 `tokenFile` 同时提交 → 400；写入任一方式会清掉另一方式；`clearToken`/`clearTokenFile` 分别清空。
  - `tokenFile` 为空时自动查找 `<DSH_HOME>/ideas-tokens/<ws>-agent-rw.token`（`DSH_HOME` 默认 `~/.dsh`）。文件既可为裸令牌，也可为 `key=value` 文本；解析器只取 `token=` 行，绝不解析 `prefix` 等其他行、绝不把文件内容回传。
  - `GET /api/settings` 的公开形状：`cloud.workbenchBase` 与 `cloud.workspaces.<ws> = { hasToken: boolean, hint: string, source: 'manual'|'file'|'auto' }`。**永不返回 `token` 或 `tokenFile`**；`hint` 仅末四位，无令牌为空串。
- 云端模式且至少一个空间 `hasToken=true` → 客户端显示三栏工作台；本机模式或仅配置旧 `apiKey` → 继续显示旧界面（旧列表/旧 API Key 完全兼容）。云端模式未配置工作台时旧界面顶部显示一条可一键打开设置引导，不阻断旧列表。

### 13.2 本机 Host 代理（前缀 `/idea-pool/api/workbench/*`）

所有请求先经过 §3 的 DSH `connection` 信任栅栏、写请求 `sec-fetch-site` 检查与 1 MB body 上限；这些规则不变。代理只接受 `workspace=core|work`（省略按 `core`；非法 400），令牌只在 Host 侧按 workspace 选取，客户端自带的 `Authorization` / `X-API-Key` 完全不参与；上游请求只带 `Authorization: Bearer <space token>` 与 `X-Workspace`。

| 方法 | 本机路径 | 上游（ideas-api `/api/v2/workbench/*`） |
| --- | --- | --- |
| GET | `/api/workbench/summary?workspace=` | `GET /summary` |
| GET | `/api/workbench/topics?workspace=&status=&q=&limit=` | `GET /topics` |
| GET | `/api/workbench/topics/{no}?workspace=` | `GET /topics/{no}` |
| GET | `/api/workbench/sparks?workspace=&status=&source_type=&tag=&limit=&cursor=` | `GET /sparks` |
| POST | `/api/workbench/sparks?workspace=` | `POST /sparks`（只透传业务字段；服务端强制 `manual_web` / `L0` / `online`） |
| POST | `/api/workbench/sparks/{id}/{promote\|merge\|archive\|restore}?workspace=` | 同名 `POST /sparks/{id}/{action}` |
| GET | `/api/workbench/proposals?workspace=&status=&limit=&cursor=` | `GET /proposals`（默认 pending，含 items 成员预览与 target） |
| POST | `/api/workbench/proposals/{id}/{approve\|snooze\|reject}?workspace=` | 同名 `POST /proposals/{id}/{action}` |
| GET | `/api/workbench/queue?workspace=&limit=` | `GET /queue`（open `unverified_signals`） |
| POST | `/api/workbench/signals/{id}/resolve?workspace=` | `POST /signals/{id}/resolve`（action `merge`/`adopt` 或 `dismiss`/`ignore`） |
| GET | `/api/workbench/inboxes?workspace=` | `GET /inboxes`（每个 inbox 附带 open+folded signals 预览） |
| POST | `/api/workbench/inbox-signals/{id}/materialize?workspace=` | `POST /inbox-signals/{id}/materialize` |

- 引擎 `WorkbenchEngine` 位于 `lib/cloud-engine.mjs`。所有写入缺省自动生成稳定格式 `client_id`，调用方显式提供时原样透传；查询参数只允许 `status/q/watching/limit/source_type/tag/cursor`，不透传 `workspace` 给上游 query（由 header 控制空间）。
- 成功响应必须是 JSON 对象且 `ok === true`；错误映射为友好中文并保留 HTTP 状态与 `code`（401 令牌失效 / 403 空间或角色不允许 / 404 不存在或不在当前空间 / 409 冲突或建议过期 / 5xx→502 / 网络与超时→502）。远端错误、网络错误、日志与返回值都不得包含令牌（双保险替换 `***`）。
- 401/403/404 永不触发跨空间回退；409 不自动重试写操作。
- 上游只接受数据库静态 Scoped Token 且 role ∈ {agent_rw, admin}，强制 `X-Workspace`；拒绝 `read_only`/`ingest_only`/`triage_worker`/OAuth/旧 `X-API-Key`。旧 `/api/*` 与 `/api/review/*` 的人类身份 + CSRF 语义不在本版改动范围。
- 上游写入统一 `if_rev`（及 merge 的 `target_if_rev`）为非负整数，`client_id` 幂等回执按真实 `auth.label`；409 建议过期由上游单事务释放整单。

### 13.3 工作台 UI 行为

- 顶栏：紧凑空间切换胶囊 `个人 core` / `工作 work` + 刷新 + 设置。切换空间：`AbortController.abort()` 取消旧空间请求、递增代次丢弃迟到响应、清空旧空间数据/筛选/详情/草稿与展开态（工作台组件用 `${workspace}:${epoch}` 作为 key 重新挂载）。
- Tab 1 正式主题：四状态（推进中/待启动/搁置/已完成）与 `关注` 派生筛选、搜索、单列卡片、详情/当前状态卡/原文折叠/线索/关联产出/修订记录；保留「推进到当前会话」——调用宿主 `uiWorkspace.startSession` 预填推进提示词，不支持时退回复制。
- Tab 2 随手灵感：单行回车快捕；默认只看「待整理」；状态/来源/标签胶囊筛选；卡片操作「转为正式主题」（弹窗含 1500 字节计数器）、「并入已有主题」（搜索并点选目标主题）、「归档」/「移回待整理」；底部折叠「历史收件箱」抽屉，单条按需物化。
- Tab 3 待审核：红点角标 = 待审核提案 + open 线索；清爽阅读态提案卡（大号标题、一句理由、摘要、关联灵感折叠展开前 2 条，默认收起微调与拒因面板），四按钮「一键采纳 / 微调后采纳 / 暂缓 14 天 / 不需要」；下方承接待确认线索，采纳时读取当前主题 rev 并编辑状态卡，忽略为 dismiss。
- 所有写成功按 HTTP 2xx + JSON 对象 + `ok===true` 判定；错误用页面内 toast，不回显令牌。无 `window.prompt`；所有链接仅允许 http(s)（相对路径按当前位置解析），其余降级为不可点击文本。
- 离线/令牌失效/未配置时：未配置显示引导面板与「去配置工作台」；可用数据已加载后断网保留旧数据并显示可刷新提示条；404 不回退到其他空间。
