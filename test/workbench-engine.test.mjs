// WorkbenchEngine：双空间令牌、请求形状、路径映射、client_id、错误脱敏与超时。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { WorkbenchEngine } from '../lib/cloud-engine.mjs'
import { Settings } from '../lib/settings.mjs'
import { cleanup, tempRoot } from './helpers.mjs'

const CORE_TOKEN = 'ctx_core_workbench_secret_1111'
const WORK_TOKEN = 'ctx_work_workbench_secret_2222'

async function startMockWorkbench() {
  const state = {
    requests: [],
    failNext: null,
    delayNextMs: 0,
  }
  const send = (res, status, data, headers = {}) => {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    for (const [key, value] of Object.entries(headers)) res.setHeader(key, value)
    res.end(JSON.stringify(data))
  }
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const text = Buffer.concat(chunks).toString('utf8')
    let body = null
    if (text) {
      try { body = JSON.parse(text) } catch { body = text }
    }
    const url = new URL(req.url || '/', 'http://mock')
    state.requests.push({
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      body,
    })
    if (state.failNext) {
      const failure = state.failNext
      state.failNext = null
      send(res, failure.status, failure.body)
      return
    }
    if (state.delayNextMs > 0) {
      const delay = state.delayNextMs
      state.delayNextMs = 0
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
    const ws = req.headers['x-workspace']
    const expected = ws === 'core' ? CORE_TOKEN : ws === 'work' ? WORK_TOKEN : ''
    if (!expected || req.headers.authorization !== `Bearer ${expected}`) {
      send(res, 401, { ok: false, error: 'unauthorized', code: 'unauthorized' })
      return
    }
    const prefix = '/api/v2/workbench'
    const rest = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : ''
    if (!rest) {
      send(res, 404, { ok: false, error: 'not found', code: 'not_found' })
      return
    }
    const common = { ok: true, workspace_id: ws, actor: ws === 'core' ? 'core-agent-rw' : 'work-agent-rw' }
    if (rest === '/summary') return send(res, 200, { ...common, topics: { total: 1 }, sparks: { pending: 1 }, review_pending: 1 })
    if (rest === '/topics') return send(res, 200, { ...common, topics: [], count: 0 })
    if (rest === '/sparks' && req.method === 'GET') return send(res, 200, { ...common, sparks: [], count: 0, next_cursor: null })
    if (rest === '/sparks' && req.method === 'POST') return send(res, 200, { ...common, spark_id: '00000000-0000-0000-0000-000000000001', display_no: 'SPK-1', status: 'raw', idempotent: false })
    if (rest === '/proposals') return send(res, 200, { ...common, proposals: [], count: 0, next_cursor: null })
    if (rest === '/queue') return send(res, 200, { ...common, signals: [], count: 0 })
    if (rest === '/inboxes') return send(res, 200, { ...common, inboxes: [], count: 0 })
    if (rest.startsWith('/topics/')) return send(res, 200, { ...common, idea_no: decodeURIComponent(rest.slice(8)), title: '主题', rev: 2 })
    if (rest.startsWith('/sparks/') || rest.startsWith('/proposals/') || rest.startsWith('/signals/') || rest.startsWith('/inbox-signals/')) {
      return send(res, 200, { ...common, idempotent: false, path: rest })
    }
    send(res, 404, { ok: false, error: 'not found', code: 'not_found' })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return {
    state,
    url: `http://127.0.0.1:${address.port}/api/v2/workbench`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function withEngine(fn, { configure = true, timeoutMs } = {}) {
  const mock = await startMockWorkbench()
  const root = await tempRoot('idea-pool-workbench-engine')
  try {
    const settings = new Settings({ root, device: 'dsh-test' })
    if (configure) {
      await settings.update({
        cloud: {
          workbenchBase: mock.url,
          workspaces: { core: { token: CORE_TOKEN }, work: { token: WORK_TOKEN } },
        },
      })
    } else {
      await settings.update({ cloud: { workbenchBase: mock.url } })
    }
    const engine = new WorkbenchEngine({
      settings,
      timeoutMs,
      env: { DSH_HOME: join(root, '.dsh') },
    })
    return await fn({ mock, settings, engine, root })
  } finally {
    await cleanup(root)
    await mock.close()
  }
}

test('读取接口：按空间发 Authorization + X-Workspace，不带 X-API-Key，查询参数白名单透传', async () => {
  await withEngine(async ({ mock, engine }) => {
    await engine.summary('core')
    await engine.topics('work', { status: 'watching', q: '协议', watching: true, limit: 20, workspace: 'evil' })
    await engine.topic('core', 'IDEA-001')
    await engine.sparks('core', { status: 'raw', source_type: 'manual_web', tag: 'DSH', limit: 30, cursor: 'abc' })
    await engine.proposals('work', { status: 'pending', limit: 20 })
    await engine.queue('core', { limit: 50 })
    await engine.inboxes('work')

    const [summary, topics, topic, sparks, proposals, queue, inboxes] = mock.state.requests
    assert.equal(summary.path, '/api/v2/workbench/summary')
    assert.equal(summary.headers.authorization, `Bearer ${CORE_TOKEN}`)
    assert.equal(summary.headers['x-workspace'], 'core')
    assert.equal(summary.headers['x-api-key'], undefined)
    assert.equal(topics.headers.authorization, `Bearer ${WORK_TOKEN}`)
    assert.equal(topics.headers['x-workspace'], 'work')
    assert.deepEqual(topics.query, { status: 'watching', q: '协议', watching: '1', limit: '20' })
    assert.equal(topic.path, '/api/v2/workbench/topics/IDEA-001')
    assert.deepEqual(sparks.query, { status: 'raw', source_type: 'manual_web', tag: 'DSH', limit: '30', cursor: 'abc' })
    assert.equal(proposals.path, '/api/v2/workbench/proposals')
    assert.equal(queue.path, '/api/v2/workbench/queue')
    assert.equal(inboxes.path, '/api/v2/workbench/inboxes')
  })
})

test('写入接口：路径/动作映射、client_id 稳定透传、旧 apiKey 不参与', async () => {
  await withEngine(async ({ mock, engine }) => {
    const capture1 = await engine.captureSpark('core', { content: '一条灵感', idempotency_key: 'cap-keep-1' })
    assert.equal(capture1.ok, true)
    const captureReq = mock.state.requests.at(-1)
    assert.equal(captureReq.method, 'POST')
    assert.equal(captureReq.path, '/api/v2/workbench/sparks')
    assert.equal(captureReq.body.client_id, 'cap-keep-1')
    const generated = await engine.captureSpark('work', { content: '自动幂等键' })
    assert.equal(generated.ok, true)
    assert.match(mock.state.requests.at(-1).body.client_id, /^wb_capture_/)

    for (const action of ['promote', 'merge', 'archive', 'restore']) {
      await engine.sparkAction('core', 'spark-uuid', action, { if_rev: 2, client_id: `sp-${action}` })
      const req = mock.state.requests.at(-1)
      assert.equal(req.path, `/api/v2/workbench/sparks/spark-uuid/${action}`)
      assert.equal(req.body.client_id, `sp-${action}`)
    }
    for (const action of ['approve', 'snooze', 'reject']) {
      await engine.proposalAction('work', 'proposal-uuid', action, { if_rev: 3, client_id: `pr-${action}` })
      const req = mock.state.requests.at(-1)
      assert.equal(req.path, `/api/v2/workbench/proposals/proposal-uuid/${action}`)
      assert.equal(req.body.client_id, `pr-${action}`)
    }
    await engine.resolveSignal('core', 42, { action: 'merge', if_rev: 4, client_id: 'sig-keep' })
    assert.equal(mock.state.requests.at(-1).path, '/api/v2/workbench/signals/42/resolve')
    assert.equal(mock.state.requests.at(-1).body.client_id, 'sig-keep')
    await engine.materialize('work', 7, { client_id: 'mat-keep' })
    assert.equal(mock.state.requests.at(-1).path, '/api/v2/workbench/inbox-signals/7/materialize')
    assert.equal(mock.state.requests.at(-1).body.client_id, 'mat-keep')
    assert.equal(mock.state.requests.some((row) => Object.keys(row.headers).includes('x-api-key')), false)
    await assert.rejects(engine.sparkAction('core', 'x', 'destroy', {}), (err) => err.status === 400)
    await assert.rejects(engine.captureSpark('core', { client_id: 'bad id with spaces' }), (err) => err.status === 400)
  })
})

test('令牌自动检测/指定文件：token= 行解析、双空间各自取令牌、公开视图不含值', async () => {
  const root = await tempRoot('idea-pool-workbench-files')
  const mock = await startMockWorkbench()
  try {
    const home = join(root, 'home')
    await mkdir(join(home, 'ideas-tokens'), { recursive: true })
    await writeFile(join(home, 'ideas-tokens', 'core-agent-rw.token'), `label=core-agent-rw\ntoken=${CORE_TOKEN}\n`)
    const workFile = join(root, 'work.token')
    await writeFile(workFile, `${WORK_TOKEN}\n`)
    const settings = new Settings({ root, device: 'dsh-test' })
    await settings.update({ cloud: { workbenchBase: mock.url, workspaces: { work: { tokenFile: workFile } } } })
    const engine = new WorkbenchEngine({ settings, env: { DSH_HOME: home } })
    await engine.summary('core')
    await engine.summary('work')
    assert.equal(mock.state.requests[0].headers.authorization, `Bearer ${CORE_TOKEN}`)
    assert.equal(mock.state.requests[1].headers.authorization, `Bearer ${WORK_TOKEN}`)
    const { publicSettingsResolved } = await import('../lib/settings.mjs')
    const pub = JSON.stringify(await publicSettingsResolved(await settings.read(), { env: { DSH_HOME: home } }))
    assert.equal(pub.includes(CORE_TOKEN), false)
    assert.equal(pub.includes(WORK_TOKEN), false)
  } finally {
    await cleanup(root)
    await mock.close()
  }
})

test('错误映射：缺令牌 400 不发请求；401/403/404/409/500 友好中文；令牌绝不出现在错误中', async () => {
  await withEngine(async ({ mock, engine }) => {
    mock.state.failNext = { status: 401, body: { ok: false, error: 'bad', code: 'unauthorized' } }
    await assert.rejects(engine.summary('core'), (err) => err.status === 401 && /令牌无效/.test(err.message) && err.message.includes(CORE_TOKEN) === false)
    mock.state.failNext = { status: 403, body: { ok: false, error: 'forbidden', code: 'workspace_forbidden' } }
    await assert.rejects(engine.summary('work'), (err) => err.status === 403 && /不能访问这个空间/.test(err.message))
    mock.state.failNext = { status: 404, body: { ok: false, error: 'not found', code: 'not_found' } }
    await assert.rejects(engine.topic('core', 'IDEA-404'), (err) => err.status === 404 && /不在当前空间/.test(err.message))
    mock.state.failNext = { status: 409, body: { ok: false, error: 'stale', code: 'proposal_stale_expired', details: { status: 'expired' } } }
    await assert.rejects(engine.proposalAction('core', 'pid', 'approve', { if_rev: 1 }), (err) => err.status === 409 && /已过期/.test(err.message) && err.code === 'proposal_stale_expired')
    mock.state.failNext = { status: 418, body: { ok: false, error: `echo ${CORE_TOKEN} from upstream`, code: 'teapot' } }
    await assert.rejects(engine.summary('core'), (err) => {
      assert.equal(err.status, 418)
      assert.equal(err.message.includes(CORE_TOKEN), false)
      assert.match(err.message, /\*\*\*/)
      return true
    })
    mock.state.failNext = { status: 500, body: { ok: false, error: `server saw ${CORE_TOKEN}`, code: 'internal_error' } }
    await assert.rejects(engine.summary('core'), (err) => err.status === 502 && err.message.includes(CORE_TOKEN) === false)
    mock.state.failNext = { status: 200, body: 'not-an-object' }
    await assert.rejects(engine.summary('core'), (err) => err.status === 502 && err.code === 'invalid_response')
    await assert.rejects(engine.summary('private'), (err) => err.status === 400)
  })
  // 缺令牌：不发任何请求
  await withEngine(async ({ mock, engine }) => {
    await assert.rejects(engine.summary('core'), (err) => err.status === 400 && err.code === 'workbench_not_configured')
    assert.equal(mock.state.requests.length, 0)
  }, { configure: false })
})

test('超时与网络失败：统一 502 中文，不泄露令牌', async () => {
  await withEngine(async ({ mock, engine }) => {
    mock.state.delayNextMs = 50
    await assert.rejects(engine.summary('core'), (err) => err.status === 502 && /超时/.test(err.message))
  }, { timeoutMs: 5 })
  const root = await tempRoot('idea-pool-workbench-net')
  try {
    const settings = new Settings({ root, device: 'dsh-test' })
    await settings.update({
      cloud: {
        workbenchBase: 'http://127.0.0.1:1/api/v2/workbench',
        workspaces: { core: { token: CORE_TOKEN } },
      },
    })
    const engine = new WorkbenchEngine({ settings, timeoutMs: 100 })
    await assert.rejects(engine.summary('core'), (err) => err.status === 502 && /连不上工作台/.test(err.message) && err.message.includes(CORE_TOKEN) === false)
  } finally {
    await cleanup(root)
  }
})
