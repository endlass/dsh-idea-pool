/**
 * 灵感池 HTTP 路由：/idea-pool/*。
 *
 * 路由由 ctx.webServer.register({ kind: 'prefix', path: '/idea-pool', handler }) 拿到原始
 * Node IncomingMessage / ServerResponse。安全只有一处：
 *   1. 每个请求先过 ctx.connection 的信任栅栏（Host/Origin + 浏览器登录凭证）：
 *      0.2.2 及更早用 requestRejection()，0.2.3 起用它内部的 isTrustedRequest()/isTrusted()；
 *      拿不到任何栅栏时一律 403（fail closed）；
 *   2. 写请求（非 GET/HEAD）再查 sec-fetch-site，存在且不是 same-origin/none 就 403；
 *   3. JSON body 上限 1 MB（超了 413）。
 * 最外层 try/catch 兜未预期异常 → 500，只回 err.message，不把堆栈发给浏览器。
 * 这里不 import DSH：鉴权服务由调用方通过 ctx 传进来，方便单测。
 */
import { ContractError } from './contract.mjs'

export const PREFIX = '/idea-pool'
/** JSON 请求体上限：1 MB（契约 §3）。 */
export const MAX_BODY_BYTES = 1024 * 1024

const CROSS_SITE_OK = new Set(['same-origin', 'none'])

/** 统一 JSON 响应；HEAD 只发头。 */
function sendJson(res, status, payload, { head = false } = {}) {
  if (!res.headersSent) {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
  }
  if (head) {
    res.end()
    return
  }
  res.end(JSON.stringify(payload))
}

/**
 * 信任栅栏能力探测（按官方公开契约优先）：
 *   1. `admit(request)`：DSH 0.3 起的公开契约——`webserver/authorize` 同一套来源策略 +
 *      凭据校验，返回 `{ peer }` 或 `{ rejection: 401|403 }`（同步）。
 *   2. `requestRejection()`：0.2.2 及更早的公开包装，行为保持不变。
 *   3. `isTrustedRequest()` / `isTrusted()`：过渡期私有实现，**只做 Host/Origin 栅栏**
 *      ——凭据校验已由 webServer 路由的 auth（默认 required）在进入 handler 前完成；
 *      仅在公开 admit() 不可用时兜底，且只能用于否决，不能把未校验的请求变成放行。
 * 三者都没有 → 403（保持 fail closed）。
 */
const GATE_FALLBACKS = ['isTrustedRequest', 'isTrusted']

function gateKind(service) {
  if (!service) return undefined
  if (typeof service.admit === 'function') return 'admit'
  if (typeof service.requestRejection === 'function') return 'requestRejection'
  for (const name of GATE_FALLBACKS) if (typeof service[name] === 'function') return name
  return undefined
}

/**
 * 取连接/鉴权服务：优先 ctx.connection，其次 ctx.get('connection')。
 * 拿不到就返回 undefined —— 调用方按 403 处理（fail closed）。
 */
export function connectionOf(ctx) {
  if (!ctx) return undefined
  let direct
  try {
    direct = ctx.connection
  } catch {
    direct = undefined
  }
  if (gateKind(direct)) return direct
  if (typeof ctx.get === 'function') {
    try {
      const service = ctx.get('connection')
      return gateKind(service) ? service : undefined
    } catch {
      return undefined
    }
  }
  return undefined
}

/** 交给信任栅栏的请求形状：真实 Node req 的 headers/method/url（admit 只读 headers）。 */
function trustRequest(req) {
  const headers = req?.headers && typeof req.headers === 'object' ? req.headers : {}
  return {
    headers,
    method: typeof req?.method === 'string' ? req.method.toUpperCase() : 'GET',
    url: typeof req?.url === 'string' && req.url !== '' ? req.url : '/',
  }
}

/**
 * 鉴权判定：返回 `{ rejection?, via, fallbackError? }`。
 *  - `rejection` 是整数状态码（401/403…），没有值表示可以继续；
 *  - `via` 记录实际生效的栅栏，便于观察日志与排障；
 *  - `fallbackError` 表示公开 admit() 抛错（例如宿主未注入 connection.authentication），
 *    调用方据此告警一次——但绝不因此放行未校验请求。
 * @returns {{rejection?: number, via: string, fallbackError?: unknown}}
 */
export function requestAdmission(ctx, req) {
  const connection = connectionOf(ctx)
  if (!connection) return { rejection: 403, via: 'no-connection' }
  const request = trustRequest(req)

  if (typeof connection.admit === 'function') {
    try {
      const admission = connection.admit(request)
      if (admission !== null && typeof admission === 'object') {
        if (Number.isInteger(admission.rejection)) return { rejection: admission.rejection, via: 'admit' }
        // 只认**有真值**的 peer：上游若返回 { peer: undefined } / { peer: null }，
        // 说明凭据校验没有真正产出 Peer，不能当放行（fail closed，继续走兜底）。
        if (admission.peer) return { via: 'admit' }
      }
      // 形状不明确（既没有 rejection 也没有 peer）：不当作放行，继续走兜底。
    } catch (error) {
      // 0.3 宿主若没注入 connection.authentication，admit() 会抛；留证后走兜底。
      return requestAdmissionFallback(connection, request, error)
    }
  }
  return requestAdmissionFallback(connection, request, undefined)
}

/** 公开 admit() 之后的兜底：0.2.x 的 requestRejection，其次过渡期私有栅栏（只用于否决）。 */
function requestAdmissionFallback(connection, request, fallbackError) {
  if (typeof connection.requestRejection === 'function') {
    try {
      const rejection = connection.requestRejection({ headers: request.headers })
      if (Number.isInteger(rejection) && rejection > 0) return { rejection, via: 'requestRejection', fallbackError }
      return { via: 'requestRejection', fallbackError }
    } catch {
      return { rejection: 403, via: 'requestRejection', fallbackError }
    }
  }
  for (const name of GATE_FALLBACKS) {
    if (typeof connection[name] !== 'function') continue
    try {
      // 私有栅栏只读 headers（0.2.3 起的实现如此，契约 §3 也只在 headers 上做断言）；
      // 传最小形状，避免把 method/url 混进它们的输入面。
      return connection[name]({ headers: request.headers }) === true
        ? { via: name, fallbackError }
        : { rejection: 403, via: name, fallbackError }
    } catch {
      return { rejection: 403, via: name, fallbackError }
    }
  }
  return { rejection: 403, via: 'no-gate', fallbackError }
}

/**
 * 鉴权：返回拒绝状态码（403/401…），可以继续时 undefined。
 * 契约要求请求原样传给 connection 的信任栅栏（它只看 headers）。
 * @returns {number|undefined}
 */
export function requestRejection(ctx, req) {
  return requestAdmission(ctx, req).rejection
}

/** 写请求的跨站检查：sec-fetch-site 存在且不是 same-origin/none。 */
function isCrossSiteWrite(req) {
  const raw = req?.headers?.['sec-fetch-site']
  const value = Array.isArray(raw) ? raw[0] : raw
  if (value === undefined || value === null || value === '') return false
  return !CROSS_SITE_OK.has(String(value).toLowerCase())
}

/**
 * 拆路由：把 /idea-pool 前缀去掉，按 / 切成段。
 * @param {string|undefined} rawUrl - req.url。
 */
export function splitRoute(rawUrl) {
  const url = new URL(typeof rawUrl === 'string' && rawUrl ? rawUrl : '/', 'http://localhost')
  let path = url.pathname
  if (path === PREFIX || path === `${PREFIX}/`) path = ''
  else if (path.startsWith(`${PREFIX}/`)) path = path.slice(PREFIX.length + 1)
  else path = path.replace(/^\/+/, '')
  return { url, parts: path.split('/').filter((part) => part !== '') }
}

/** 读 JSON body：上限 1 MB；空 body 当 {}；非法 JSON 400。 */
async function readBody(req) {
  if (!req || typeof req[Symbol.asyncIterator] !== 'function') return {}
  const declared = req.headers?.['content-length']
  if (typeof declared === 'string' && declared !== '' && Number(declared) > MAX_BODY_BYTES) {
    throw new ContractError('请求体超过 1 MB', 413)
  }
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new ContractError('请求体超过 1 MB', 413)
    chunks.push(buffer)
  }
  if (size === 0) return {}
  let parsed
  try {
    parsed = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
  } catch {
    throw new ContractError('请求不是有效的 JSON', 400)
  }
  return parsed
}

function decodeSegment(raw) {
  try {
    return decodeURIComponent(raw)
  } catch {
    throw new ContractError('路径无效', 400)
  }
}

function optionalInteger(raw, name) {
  if (raw === null || raw === undefined || raw === '') return undefined
  const text = String(raw).trim()
  if (!/^-?\d+$/.test(text)) throw new ContractError(`${name} 必须是整数`)
  const value = Number(text)
  if (!Number.isSafeInteger(value)) throw new ContractError(`${name} 必须是整数`)
  return value
}

/** 列表查询参数（status/q/limit/offset，契约 §3）。 */
function parseListQuery(url) {
  const params = url.searchParams
  return {
    status: params.get('status') ?? undefined,
    q: params.get('q') ?? undefined,
    limit: optionalInteger(params.get('limit'), 'limit'),
    offset: optionalInteger(params.get('offset'), 'offset'),
  }
}

function workbenchWorkspace(url) {
  const workspace = String(url.searchParams.get('workspace') || '').trim().toLowerCase()
  if (!workspace) return 'core'
  if (workspace !== 'core' && workspace !== 'work') {
    throw new ContractError('空间只允许 core / work')
  }
  return workspace
}

function plainQuery(url) {
  const query = {}
  for (const [key, value] of url.searchParams.entries()) {
    if (key !== 'workspace') query[key] = value
  }
  return query
}

/** v0.4：本机代理到 ideas-api 受控工作台；令牌、错误脱敏均由 WorkbenchEngine 负责。 */
async function handleWorkbench({ service, req, res, method, url, parts, notFound, signal }) {
  const rest = parts.slice(2)
  const workspace = workbenchWorkspace(url)
  const query = plainQuery(url)
  const options = signal ? { signal } : {}
  const head = method === 'HEAD'
  const readOnly = method === 'GET' || method === 'HEAD'
  const call = (name, ...args) => {
    if (typeof service[name] !== 'function') {
      throw new ContractError('当前插件内核不支持工作台接口，请重新加载插件', 503)
    }
    return service[name](...args)
  }
  if (rest.length === 1) {
    const section = rest[0]
    if (section === 'summary') {
      if (!readOnly) return notFound()
      return sendJson(res, 200, await call('workbenchSummary', workspace, options), { head })
    }
    if (section === 'topics') {
      if (!readOnly) return notFound()
      return sendJson(res, 200, await call('workbenchTopics', workspace, query, options), { head })
    }
    if (section === 'sparks') {
      if (readOnly) return sendJson(res, 200, await call('workbenchSparks', workspace, query, options), { head })
      if (method === 'POST') {
        const body = await readBody(req)
        return sendJson(res, 200, await call('workbenchCaptureSpark', workspace, body, options))
      }
      return notFound()
    }
    if (section === 'proposals') {
      if (!readOnly) return notFound()
      return sendJson(res, 200, await call('workbenchProposals', workspace, query, options), { head })
    }
    if (section === 'queue') {
      if (!readOnly) return notFound()
      return sendJson(res, 200, await call('workbenchQueue', workspace, query, options), { head })
    }
    if (section === 'inboxes') {
      if (!readOnly) return notFound()
      return sendJson(res, 200, await call('workbenchInboxes', workspace, options), { head })
    }
    return notFound()
  }
  if (rest.length === 2 && rest[0] === 'topics' && readOnly) {
    return sendJson(res, 200, await call('workbenchTopic', workspace, decodeSegment(rest[1]), options), { head })
  }
  if (rest.length === 3 && method === 'POST') {
    const id = decodeSegment(rest[1])
    const action = decodeSegment(rest[2])
    if (rest[0] === 'sparks') {
      const body = await readBody(req)
      return sendJson(res, 200, await call('workbenchSparkAction', workspace, id, action, body, options))
    }
    if (rest[0] === 'proposals') {
      const body = await readBody(req)
      return sendJson(res, 200, await call('workbenchProposalAction', workspace, id, action, body, options))
    }
    if (rest[0] === 'signals' && action === 'resolve') {
      const body = await readBody(req)
      return sendJson(res, 200, await call('workbenchResolveSignal', workspace, id, body, options))
    }
    if (rest[0] === 'inbox-signals' && action === 'materialize') {
      const body = await readBody(req)
      return sendJson(res, 200, await call('workbenchMaterialize', workspace, id, body, options))
    }
  }
  return notFound()
}

/** 想法集合下的子路由：列表/入池、详情/改/删、进展、产出。 */
async function handleIdeas({ service, req, res, method, url, parts, notFound }) {
  const head = method === 'HEAD'
  const readOnly = method === 'GET' || method === 'HEAD'
  if (parts.length === 2) {
    if (readOnly) return sendJson(res, 200, await service.list(parseListQuery(url)), { head })
    if (method === 'POST') return sendJson(res, 200, await service.add(await readBody(req)))
    return notFound()
  }
  if (parts.length === 3) {
    const ideaNo = decodeSegment(parts[2])
    if (readOnly) return sendJson(res, 200, await service.get(ideaNo), { head })
    if (method === 'PATCH') return sendJson(res, 200, await service.update(ideaNo, await readBody(req)))
    if (method === 'DELETE') {
      req.resume?.()
      return sendJson(res, 200, await service.remove(ideaNo))
    }
    return notFound()
  }
  if (parts.length === 4) {
    const ideaNo = decodeSegment(parts[2])
    if (parts[3] === 'updates') {
      if (method !== 'POST') return notFound()
      return sendJson(res, 200, await service.progress(ideaNo, await readBody(req)))
    }
    if (parts[3] === 'links') {
      if (method !== 'POST') return notFound()
      return sendJson(res, 200, await service.link(ideaNo, await readBody(req)))
    }
  }
  return notFound()
}

async function dispatch({ service, req, res, method, signal }) {
  const { url, parts } = splitRoute(req?.url)
  const head = method === 'HEAD'
  const readOnly = method === 'GET' || method === 'HEAD'
  const notFound = () => sendJson(res, 404, { ok: false, error: '接口不存在' }, { head })

  if (parts.length === 1 && parts[0] === 'health') {
    if (!readOnly) return notFound()
    return sendJson(res, 200, await service.health(), { head })
  }
  if (parts[0] !== 'api') return notFound()

  const section = parts[1]
  if (section === 'state') {
    if (parts.length !== 2 || !readOnly) return notFound()
    return sendJson(res, 200, await service.overview(), { head })
  }
  if (section === 'export') {
    if (parts.length !== 2 || !readOnly) return notFound()
    return sendJson(res, 200, await service.exportData(), { head })
  }
  if (section === 'undo') {
    if (parts.length !== 2 || method !== 'POST') return notFound()
    await readBody(req)
    return sendJson(res, 200, await service.undo())
  }
  if (section === 'settings') {
    if (parts.length !== 2) return notFound()
    if (readOnly) return sendJson(res, 200, await service.settingsPublic(), { head })
    if (method !== 'POST') return notFound()
    return sendJson(res, 200, await service.updateSettings(await readBody(req)))
  }
  if (section === 'cloud') {
    // 契约 §11.2：POST /api/cloud/test、POST /api/cloud/import-local
    if (parts.length !== 3) return notFound()
    const action = parts[2]
    if (action === 'test') {
      if (method !== 'POST') return notFound()
      return sendJson(res, 200, await service.cloudTest(await readBody(req)))
    }
    if (action === 'import-local') {
      if (method !== 'POST') return notFound()
      // body 不使用，但要读掉，避免 keep-alive 连接里残留
      await readBody(req)
      return sendJson(res, 200, await service.importLocal())
    }
    return notFound()
  }
  if (section === 'continuity') {
    // 契约 §12：GET /api/continuity 差异状态、POST /api/continuity/refresh 单向增量刷新
    if (parts.length === 2) {
      if (!readOnly) return notFound()
      return sendJson(res, 200, await service.continuity(), { head })
    }
    if (parts.length === 3 && parts[2] === 'refresh') {
      if (method !== 'POST') return notFound()
      await readBody(req)
      return sendJson(res, 200, await service.refreshFromCloud())
    }
    return notFound()
  }
  if (section === 'workbench') {
    return handleWorkbench({ service, req, res, method, url, parts, notFound, signal })
  }
  if (section === 'ideas') return handleIdeas({ service, req, res, method, url, parts, notFound })
  return notFound()
}

let admitFallbackWarned = false

/**
 * 路由处理器工厂。
 * @param {object} parts
 * @param {object} parts.ctx - Cordis 上下文（用来取 connection 鉴权）。
 * @param {import('./service.mjs').IdeaService} parts.service - 业务入口。
 * @param {() => object} [parts.admissionContext] - 鉴权专用上下文（0.3 下注入
 *   `connection.authentication` 的子上下文，见 index.js）；缺省用 ctx。
 * @param {object} [parts.logger] - 兜底降级时的告警出口（缺省 ctx.logger）。
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createRouteHandler({ ctx, service, admissionContext, logger } = {}) {
  if (!service) throw new Error('createRouteHandler: service 是必填的')
  const authCtx = () => (typeof admissionContext === 'function' ? admissionContext() : undefined) ?? ctx
  return async function route(req, res) {
    try {
      const admission = requestAdmission(authCtx(), req)
      if (admission.fallbackError && !admitFallbackWarned) {
        admitFallbackWarned = true
        try {
          const sink = logger ?? ctx?.logger
          const detail = admission.fallbackError?.message ?? String(admission.fallbackError)
          sink?.warn?.(`dsh-idea-pool: connection.admit() 不可用，降级为 ${admission.via} 兜底`
            + `（凭据仍由 webServer 路由 auth 校验）：${detail}`)
        } catch {
          // 告警失败不影响鉴权结论
        }
      }
      if (admission.rejection !== undefined) {
        sendJson(res, admission.rejection, { ok: false, error: '未授权' })
        return
      }
      const method = String(req?.method ?? 'GET').toUpperCase()
      if (method !== 'GET' && method !== 'HEAD' && isCrossSiteWrite(req)) {
        sendJson(res, 403, { ok: false, error: '拒绝跨站请求' })
        return
      }
      let controller = null
      if (typeof AbortController === 'function' && res && typeof res.on === 'function') {
        controller = new AbortController()
        res.on('close', () => {
          if (!res.writableEnded && !controller.signal.aborted) controller.abort()
        })
      }
      await dispatch({ service, req, res, method, signal: controller?.signal })
    } catch (err) {
      if (res.headersSent) {
        try {
          res.end()
        } catch {
          // 响应已经发出去，没别的可做
        }
        return
      }
      const status = Number.isInteger(err?.status) ? err.status : 500
      const payload = { ok: false, error: err?.message ? String(err.message) : '内部错误' }
      if (typeof err?.code === 'string' && err.code) payload.code = err.code
      if (err?.details && typeof err.details === 'object') payload.details = err.details
      if (err?.current && typeof err.current === 'object') payload.current = err.current
      sendJson(res, status, payload)
    }
  }
}
