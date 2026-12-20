// 工作台本机代理路由：先过 DSH 信任栅栏，再按 workspace 选择 Host 侧令牌；令牌永不回传。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { IdeaService } from '../lib/service.mjs'
import { Settings } from '../lib/settings.mjs'
import { createRouteHandler } from '../lib/routes.mjs'
import { cleanup, makeReq, makeRes, tempRoot } from './helpers.mjs'

const PREFIX = '/idea-pool'
const CORE_TOKEN = 'ctx_route_core_secret_aaaa'
const WORK_TOKEN = 'ctx_route_work_secret_bbbb'

async function startMock() {
  const state = { requests: [] }
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const text = Buffer.concat(chunks).toString('utf8')
    const url = new URL(req.url || '/', 'http://mock')
    state.requests.push({
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      body: text ? JSON.parse(text) : null,
    })
    const ok = { ok: true, workspace_id: req.headers['x-workspace'], topics: [], sparks: [], proposals: [], signals: [], inboxes: [], count: 0 }
    res.statusCode = 200
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(ok))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return {
    state,
    url: `http://127.0.0.1:${address.port}/api/v2/workbench`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function hit(handler, { method = 'GET', path = '/api/workbench/summary?workspace=core', headers = {}, body } = {}) {
  const res = makeRes()
  await handler(makeReq({
    method,
    url: `${PREFIX}${path}`,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }), res)
  return { res, json: res.body ? JSON.parse(res.body) : null }
}

async function withRoutes(fn, { configureWork = false, rejection } = {}) {
  const mock = await startMock()
  const root = await tempRoot('idea-pool-workbench-routes')
  try {
    const settings = new Settings({ root, device: 'dsh-test' })
    await settings.update({
      cloud: {
        workbenchBase: mock.url,
        workspaces: { core: { token: CORE_TOKEN }, ...(configureWork ? { work: { token: WORK_TOKEN } } : {}) },
      },
    })
    const service = new IdeaService({ root, settings, env: { DSH_HOME: root } })
    const ctx = { connection: { requestRejection: () => rejection } }
    const handler = createRouteHandler({ ctx, service })
    return await fn({ mock, root, settings, service, handler })
  } finally {
    await cleanup(root)
    await mock.close()
  }
}

test('工作台代理：每空间用 Host 侧令牌，客户端自带 Authorization/API Key 不参与', async () => {
  await withRoutes(async ({ mock, handler }) => {
    const result = await hit(handler, {
      headers: { authorization: 'Bearer attacker-should-not-be-used', 'x-api-key': 'old-key' },
    })
    assert.equal(result.res.statusCode, 200)
    const req = mock.state.requests[0]
    assert.equal(req.path, '/api/v2/workbench/summary')
    assert.equal(req.headers.authorization, `Bearer ${CORE_TOKEN}`)
    assert.equal(req.headers['x-workspace'], 'core')
    assert.equal(req.headers.authorization.includes('attacker'), false)
    assert.equal(req.headers['x-api-key'], undefined)
  }, { configureWork: true })
})

test('工作台代理：workspace 切换选对应令牌；查询参数白名单；写入透传 client_id', async () => {
  await withRoutes(async ({ mock, handler }) => {
    const topics = await hit(handler, { path: '/api/workbench/topics?workspace=work&status=active&q=项目&limit=10&evil=1' })
    assert.equal(topics.res.statusCode, 200)
    const req = mock.state.requests.at(-1)
    assert.equal(req.headers.authorization, `Bearer ${WORK_TOKEN}`)
    assert.equal(req.headers['x-workspace'], 'work')
    assert.deepEqual(req.query, { status: 'active', q: '项目', limit: '10' })
    const capture = await hit(handler, {
      method: 'POST',
      path: '/api/workbench/sparks?workspace=core',
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
      body: { content: '随手一记', client_id: 'route-cap-1', workspace: 'core' },
    })
    assert.equal(capture.res.statusCode, 200)
    const post = mock.state.requests.at(-1)
    assert.equal(post.method, 'POST')
    assert.equal(post.headers['x-workspace'], 'core')
    assert.equal(post.body.content, '随手一记')
    assert.equal(post.body.client_id, 'route-cap-1')

    const action = await hit(handler, {
      method: 'POST',
      path: '/api/workbench/proposals/p-1/approve?workspace=work',
      headers: { 'content-type': 'application/json' },
      body: { if_rev: 2, client_id: 'route-pr-1' },
    })
    assert.equal(action.res.statusCode, 200)
    assert.equal(mock.state.requests.at(-1).path, '/api/v2/workbench/proposals/p-1/approve')
  }, { configureWork: true })
})

test('工作台代理：非法空间 400；未配令牌 400 且不发请求；不泄漏令牌/路径', async () => {
  await withRoutes(async ({ mock, handler }) => {
    const bad = await hit(handler, { path: '/api/workbench/summary?workspace=private' })
    assert.equal(bad.res.statusCode, 400)
    assert.equal(bad.json.ok, false)
    assert.equal(mock.state.requests.length, 0)
    // work 没有配置，DSH_HOME 也没有自动文件 → 友好降级，不请求上游
    const missing = await hit(handler, { path: '/api/workbench/summary?workspace=work' })
    assert.equal(missing.res.statusCode, 400)
    assert.equal(missing.json.code, 'workbench_not_configured')
    assert.equal(missing.json.error.includes(CORE_TOKEN), false)
    assert.equal(mock.state.requests.length, 0)
    const settings = await hit(handler, { path: '/api/settings' })
    const text = JSON.stringify(settings.json)
    assert.equal(text.includes(CORE_TOKEN), false)
    assert.equal(text.includes('workbenchBase'), true)
    assert.equal(text.includes('workspaces'), true)
    assert.deepEqual(settings.json.settings.cloud.workspaces.core, { hasToken: true, hint: 'aaaa', source: 'manual' })
  })
})

test('工作台代理：本机信任栅栏仍先行；跨站写 403；不支持的方法 404', async () => {
  await withRoutes(async ({ mock, handler }) => {
    const res = await hit(handler, { method: 'POST', path: '/api/workbench/sparks?workspace=core', headers: { 'sec-fetch-site': 'cross-site' }, body: { content: 'x' } })
    assert.equal(res.res.statusCode, 403)
    assert.equal(mock.state.requests.length, 0)
    const wrong = await hit(handler, { method: 'PATCH', path: '/api/workbench/summary?workspace=core' })
    assert.equal(wrong.res.statusCode, 404)
    assert.equal(mock.state.requests.length, 0)
  })
  await withRoutes(async ({ mock, handler }) => {
    const denied = await hit(handler)
    assert.equal(denied.res.statusCode, 403)
    assert.equal(mock.state.requests.length, 0)
  }, { rejection: 403 })
})
