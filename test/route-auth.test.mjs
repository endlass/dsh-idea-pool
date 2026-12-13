// 0.3 公开契约下的路由鉴权单测：admit() 优先，requestRejection 兼容，私有栅栏只做兜底。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRouteHandler, requestAdmission, requestRejection } from '../lib/routes.mjs'
import { makeReq, makeRes } from './helpers.mjs'

const PREFIX = '/idea-pool'
const service = { health: async () => ({ ok: true, mode: 'local', count: 0 }) }

async function hit(handler, { method = 'GET', path = '/health', headers = {} } = {}) {
  const res = makeRes()
  await handler(makeReq({ method, url: `${PREFIX}${path}`, headers }), res)
  return { res, json: res.body ? JSON.parse(res.body) : null }
}

test('admit 返回 { peer }：放行', async () => {
  const ctx = { connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) } }
  const { res, json } = await hit(createRouteHandler({ ctx, service }))
  assert.equal(res.statusCode, 200)
  assert.deepEqual(json, { ok: true, mode: 'local', count: 0 })
})

test('admit 返回 { peer: undefined } / { peer: null }：不得当放行（fail closed）', async () => {
  for (const peer of [undefined, null]) {
    const ctx = { connection: { admit: () => ({ peer }) } }
    const { res, json } = await hit(createRouteHandler({ ctx, service }))
    assert.equal(res.statusCode, 403, `peer=${String(peer)} 必须 403`)
    assert.equal(json.ok, false)
  }
})

test('admit 返回 { rejection: 401 }：原样 401（未认证）', async () => {
  const ctx = { connection: { admit: () => ({ rejection: 401 }) } }
  const { res, json } = await hit(createRouteHandler({ ctx, service }))
  assert.equal(res.statusCode, 401)
  assert.equal(json.ok, false)
})

test('admit 返回 { rejection: 403 }：原样 403（跨站/非法 Host）', async () => {
  const ctx = { connection: { admit: () => ({ rejection: 403 }) } }
  const { res } = await hit(createRouteHandler({ ctx, service }))
  assert.equal(res.statusCode, 403)
})

test('admit 收到真实请求形状（headers/method/url）', async () => {
  const seen = []
  const ctx = { connection: { admit: (request) => { seen.push(request); return { peer: {} } } } }
  const handler = createRouteHandler({ ctx, service })
  await hit(handler, { headers: { host: '127.0.0.1:49680', cookie: 'token=abc' } })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].method, 'GET')
  assert.equal(seen[0].url, '/idea-pool/health')
  assert.equal(seen[0].headers.cookie, 'token=abc')
})

test('admit 抛错（宿主未注入 connection.authentication）：降级私有栅栏并告警一次', async () => {
  const warnings = []
  const ctx = {
    connection: {
      admit: () => { throw new Error('cannot get property "authentication" without inject') },
      isTrustedRequest: () => true,
    },
  }
  const handler = createRouteHandler({ ctx, service, logger: { warn: (message) => warnings.push(message) } })
  const first = await hit(handler)
  assert.equal(first.res.statusCode, 200, '公开 admit 不可用时应走兜底而不是 403')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /admit\(\) 不可用/)
  assert.match(warnings[0], /without inject/)
  await hit(handler)
  assert.equal(warnings.length, 1, '降级告警只报一次，不刷屏')
})

test('admit 抛错且兜底判定不可信：403（fail closed）', async () => {
  const ctx = {
    connection: {
      admit: () => { throw new Error('boom') },
      isTrustedRequest: () => false,
    },
  }
  const { res } = await hit(createRouteHandler({ ctx, service }))
  assert.equal(res.statusCode, 403)
})

test('admit 抛错且没有任何兜底：403，不放行', async () => {
  const ctx = { connection: { admit: () => { throw new Error('boom') } } }
  const { res } = await hit(createRouteHandler({ ctx, service }))
  assert.equal(res.statusCode, 403)
})

test('0.2.x 兼容：只有 requestRejection 时行为不变', async () => {
  const allow = createRouteHandler({ ctx: { connection: { requestRejection: () => undefined } }, service })
  assert.equal((await hit(allow)).res.statusCode, 200)
  const deny = createRouteHandler({ ctx: { connection: { requestRejection: () => 403 } }, service })
  assert.equal((await hit(deny)).res.statusCode, 403)
})

test('admit 优先于 requestRejection（同时存在时用公开 admit）', async () => {
  const calls = []
  const ctx = {
    connection: {
      admit: () => { calls.push('admit'); return { rejection: 401 } },
      requestRejection: () => { calls.push('legacy'); return undefined },
    },
  }
  const { res } = await hit(createRouteHandler({ ctx, service }))
  assert.equal(res.statusCode, 401)
  assert.deepEqual(calls, ['admit'])
})

test('没有任何栅栏：403', async () => {
  assert.equal((await hit(createRouteHandler({ ctx: {}, service }))).res.statusCode, 403)
  assert.equal(requestRejection({}, makeReq({})), 403)
})

test('写请求的 sec-fetch-site 仍然 fail closed（admit 放行也要拦）', async () => {
  const ctx = { connection: { admit: () => ({ peer: {} }) } }
  const handler = createRouteHandler({ ctx, service })
  const { res } = await hit(handler, {
    method: 'POST',
    path: '/api/ideas',
    headers: { 'sec-fetch-site': 'cross-site' },
  })
  assert.equal(res.statusCode, 403)
})

test('admissionContext 可指定鉴权用的子上下文（0.3 注入连接）', async () => {
  const root = { connection: { admit: () => ({ rejection: 403 }) } }
  const authed = { connection: { admit: () => ({ peer: {} }) } }
  const handler = createRouteHandler({ ctx: root, service, admissionContext: () => authed })
  assert.equal((await hit(handler)).res.statusCode, 200)
})

test('requestAdmission 暴露 via，便于排障', () => {
  const outcome = requestAdmission({ connection: { admit: () => ({ peer: {} }) } }, makeReq({}))
  assert.deepEqual({ via: outcome.via, rejection: outcome.rejection }, { via: 'admit', rejection: undefined })
  const fallback = requestAdmission({ connection: { requestRejection: () => 401 } }, makeReq({}))
  assert.equal(fallback.via, 'requestRejection')
  assert.equal(fallback.rejection, 401)
})
