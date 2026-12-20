// 浏览器侧状态：Host 状态的本地镜像 + 只属于界面的选中、筛选、对话框与提示。
// 用 external store（useSyncExternalStore）而不是 Context，写操作和渲染解耦。
import React from 'react'
import { t } from './i18n.js'

const BASE = 'idea-pool/'
const LIST_LIMIT = 500

function emptyCounts() {
  return { all: 0, pool: 0, active: 0, done: 0, parked: 0 }
}

let snapshot = {
  booted: false,
  loading: true,
  error: null,
  mode: 'local',
  device: '',
  storagePath: '',
  // 云端模式下的 ideas-api 基址（local 模式为 ''）
  cloudBase: '',
  canUndo: false,
  counts: emptyCounts(),
  total: 0,
  status: 'all',
  query: '',
  sortBy: 'created',
  view: 'list',
  ideas: [],
  listLoading: false,
  selectedNo: null,
  newIdeaNo: null,
  suppressAutoSelect: false,
  detail: null,
  detailLoading: false,
  detailError: null,
  settings: null,
  settingsLoading: false,
  // 双模连续性（契约 §12）：本机账本 vs 云端账本的差异状态；云端不可达时也不阻塞列表
  continuity: null,
  continuityLoading: false,
  continuityRefreshing: false,
  continuityAt: 0,
  // v0.4 云端三栏工作台（独立于旧列表与连续性状态）
  wb: null,
  toast: null,
}

const WB_SECTIONS = ['summary', 'topics', 'sparks', 'proposals', 'queue', 'inboxes']
const WB_EMPTY_FILTERS = () => ({
  topicFilter: { status: 'all', q: '' },
  sparkFilter: { status: 'raw', source_type: '', tag: '' },
})
const WB_EMPTY_MAP = (value) => Object.fromEntries(WB_SECTIONS.map((key) => [key, value]))

function blankWorkbench(workspace = 'core', epoch = 0) {
  return {
    workspace,
    epoch,
    loading: false,
    loaded: false,
    refreshing: false,
    error: null,
    summary: null,
    topics: [],
    topicCounts: {},
    sparks: [],
    sparkNextCursor: null,
    proposals: [],
    proposalNextCursor: null,
    queue: [],
    inboxes: [],
    ...WB_EMPTY_FILTERS(),
    topicDetail: null,
    errors: WB_EMPTY_MAP(null),
    loadingSections: WB_EMPTY_MAP(false),
  }
}

snapshot.wb = blankWorkbench()

const listeners = new Set()

/** 当前快照（不要在组件里直接用，组件用 useStore 订阅）。 */
export function getStore() {
  return snapshot
}

function set(patch) {
  snapshot = { ...snapshot, ...(typeof patch === 'function' ? patch(snapshot) : patch) }
  listeners.forEach(fn => {
    try { fn() } catch (err) { console.error('[idea-pool] store listener failed', err) }
  })
}

function subscribe(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** 订阅状态切片；selector 要返回原始值或稳定引用，避免每次渲染生成新对象。 */
export function useStore(selector) {
  return React.useSyncExternalStore(subscribe, () => selector(snapshot))
}

/* ---------- 提示 ---------- */

let toastTimer = null
let newIdeaTimer = null

export function toast(text, { error = false, duration = 0 } = {}) {
  clearTimeout(toastTimer)
  const id = Date.now() + Math.random()
  set({ toast: { id, text, error } })
  const ms = duration || (error ? 6000 : 3200)
  toastTimer = setTimeout(() => {
    if (snapshot.toast && snapshot.toast.id === id) set({ toast: null })
  }, ms)
}

export function dismissToast() {
  clearTimeout(toastTimer)
  set({ toast: null })
}

export function report(err) {
  toast((err && err.message) || String(err), { error: true })
  // 云端 rev 冲突（409）：重新拉一遍列表与当前详情，用户能在最新版本上直接重试
  if (err && Number(err.status) === 409) {
    Promise.allSettled([fetchState(), fetchList(), refreshSelected()])
  }
}

/* ---------- 请求 ---------- */

async function request(path, init) {
  const options = { credentials: 'same-origin', ...(init || {}) }
  let res
  try {
    res = await fetch(BASE + path, options)
  } catch (err) {
    if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) {
      const aborted = new Error('请求已取消')
      aborted.name = 'AbortError'
      aborted.status = 499
      throw aborted
    }
    throw new Error(t('连不上本机服务：{error}', { error: (err && err.message) || String(err) }))
  }
  let data = null
  try { data = await res.json() } catch (err) { data = null }
  if (!res.ok || (data && data.ok === false)) {
    const error = new Error((data && data.error) || t('请求失败（{status}）', { status: res.status }))
    // 带上 HTTP 状态：401 / 409 / 502 的分支处理在 report() 里
    error.status = res.status
    if (data && typeof data.code === 'string') error.code = data.code
    if (data && data.details && typeof data.details === 'object') error.details = data.details
    if (data && data.current && typeof data.current === 'object') error.current = data.current
    throw error
  }
  return data || {}
}

function jsonInit(method, body) {
  return {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body == null ? {} : body),
  }
}

/* ---------- 规范化 ---------- */

function toCount(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

function normalizeCounts(raw, total) {
  const c = raw && typeof raw === 'object' ? raw : {}
  const counts = {
    pool: toCount(c.pool),
    active: toCount(c.active),
    done: toCount(c.done),
    parked: toCount(c.parked),
  }
  const sum = counts.pool + counts.active + counts.done + counts.parked
  counts.all = toCount(c.all) || toCount(c.total) || toCount(total) || sum
  return counts
}

function applyState(data) {
  if (!data || typeof data !== 'object') return
  const patch = {
    mode: typeof data.mode === 'string' ? data.mode : snapshot.mode,
    canUndo: Boolean(data.canUndo),
    counts: normalizeCounts(data.counts, data.total),
    total: toCount(data.total),
  }
  if (typeof data.device === 'string') patch.device = data.device
  // local 模式 storagePath 是字符串、cloudBase 是 null；cloud 模式反过来，按「字段存在」处理
  if (Object.hasOwn(data, 'storagePath')) patch.storagePath = typeof data.storagePath === 'string' ? data.storagePath : ''
  if (Object.hasOwn(data, 'cloudBase')) patch.cloudBase = typeof data.cloudBase === 'string' ? data.cloudBase : ''
  set(patch)
}

/* ---------- 读取 ---------- */

async function fetchState() {
  const data = await request('api/state')
  applyState(data)
  return data
}

let listSeq = 0

async function fetchList() {
  const seq = ++listSeq
  const params = new URLSearchParams()
  if (snapshot.status !== 'all') params.set('status', snapshot.status)
  const q = snapshot.query.trim()
  if (q) params.set('q', q)
  params.set('limit', String(LIST_LIMIT))
  params.set('offset', '0')
  set({ listLoading: true })
  try {
    const data = await request('api/ideas?' + params.toString())
    if (seq !== listSeq) return
    const ideas = Array.isArray(data.ideas) ? data.ideas : []
    set({
      ideas,
      listLoading: false,
      counts: normalizeCounts(data.counts, data.total),
      total: toCount(data.total) || ideas.length,
      error: null,
    })
  } catch (err) {
    if (seq === listSeq) set({ listLoading: false })
    throw err
  }
}

let detailSeq = 0

async function fetchDetail(no) {
  const seq = ++detailSeq
  set({ detailLoading: true, detailError: null })
  try {
    const data = await request('api/ideas/' + encodeURIComponent(no))
    if (seq !== detailSeq) return data
    set({ detail: data, detailLoading: false, detailError: null })
    return data
  } catch (err) {
    if (seq === detailSeq) set({ detailLoading: false, detailError: err.message })
    throw err
  }
}

async function refreshSelected() {
  const no = snapshot.selectedNo
  if (!no) return
  try {
    await fetchDetail(no)
  } catch (err) {
    set({ selectedNo: null, detail: null, detailError: null })
  }
}

/** 写操作之后重新对齐 Host 状态与列表（detail 可选）。 */
async function reload({ withDetail = false } = {}) {
  const jobs = [fetchState(), fetchList()]
  if (withDetail && snapshot.selectedNo) jobs.push(fetchDetail(snapshot.selectedNo))
  await Promise.allSettled(jobs)
}

/* ---------- 启动 / 刷新 ---------- */

let bootPromise = null

export function boot() {
  if (bootPromise) {
    // 面板被重新挂载（切走再切回）：静默对齐一次，拿别的入口（agent 工具 / CLI）写的最新数据
    if (snapshot.booted) Promise.allSettled([fetchState(), fetchList()])
    return bootPromise
  }
  bootPromise = (async () => {
    set({ loading: true, error: null })
    try {
      await Promise.all([fetchState(), fetchList()])
      set({ booted: true, loading: false })
      // 本机模式下静默查一次云端差异（不阻塞列表；失败已在端点里降级，不弹 toast）
      if (snapshot.mode === 'local') fetchContinuity().catch(() => {})
    } catch (err) {
      set({ loading: false, error: err.message })
    }
  })()
  return bootPromise
}

export function retryBoot() {
  bootPromise = null
  return boot()
}

export async function refresh({ quiet = false } = {}) {
  try {
    await Promise.all([fetchState(), fetchList()])
    await refreshSelected()
    // 首屏失败（比如云端没配好）后修好设置再刷新，也要能回到正常界面
    set({ booted: true, loading: false, error: null })
    if (snapshot.mode === 'local') fetchContinuity({ force: true }).catch(() => {})
    if (!quiet) toast(t('已刷新'))
  } catch (err) {
    report(err)
  }
}

/* ---------- 筛选 / 选中 ---------- */

let queryTimer = null

export function setView(view) {
  set({ view: view === 'review' ? 'review' : 'list' })
}

export function setSortBy(sortBy) {
  set({ sortBy: sortBy === 'updated' ? 'updated' : 'created' })
}

export function setFilter(status) {
  if (snapshot.status === status) return
  set({ status, selectedNo: null, detail: null, detailError: null })
  fetchList().catch(report)
}

export function setQuery(query) {
  set({ query, selectedNo: null, detail: null, detailError: null })
  clearTimeout(queryTimer)
  queryTimer = setTimeout(() => { fetchList().catch(report) }, 220)
}

export function selectIdea(no) {
  if (!no) {
    set({ selectedNo: null, detail: null, detailError: null })
    return
  }
  if (snapshot.selectedNo === no && snapshot.detail) return
  const keep = snapshot.selectedNo === no ? snapshot.detail : null
  set({ selectedNo: no, detail: keep, detailLoading: true, detailError: null })
  fetchDetail(no).catch(report)
}

export function closeDetail() {
  set({ selectedNo: null, detail: null, detailError: null })
}

/* ---------- 写入 ---------- */

export async function addIdea(fields) {
  try {
    const payload = { ...fields }
    // source 如实填：录入自动带本机设备标识，跨机接力时这是定位来源的第一线索
    if (!payload.source && snapshot.device) payload.source = snapshot.device
    const data = await request('api/ideas', jsonInit('POST', payload))
    const idea = data.idea || null
    await reload()
    toast(t('已入池 {no}', { no: idea ? idea.idea_no : '' }).trim())
    if (idea) {
      clearTimeout(newIdeaTimer)
      set({ newIdeaNo: idea.idea_no })
      newIdeaTimer = setTimeout(() => {
        newIdeaTimer = null
        if (snapshot.newIdeaNo === idea.idea_no) set({ newIdeaNo: null })
      }, 1100)
    }
    return idea
  } catch (err) {
    report(err)
    return null
  }
}

export async function updateIdea(no, patch, successText) {
  // 乐观更新：状态切换先在本地生效，失败再回滚（云端模式下感知延迟最明显）
  const before = { ideas: snapshot.ideas, detail: snapshot.detail, counts: snapshot.counts }
  const prevStatus = patch.status && snapshot.ideas.find(idea => idea.idea_no === no)?.status
  if (patch.status && prevStatus && prevStatus !== patch.status) {
    const counts = { ...snapshot.counts }
    counts[prevStatus] = Math.max(0, (counts[prevStatus] || 0) - 1)
    counts[patch.status] = (counts[patch.status] || 0) + 1
    set({
      counts,
      ideas: snapshot.ideas.map(idea => (idea.idea_no === no ? { ...idea, status: patch.status } : idea)),
      detail: snapshot.detail && snapshot.detail.idea && snapshot.detail.idea.idea_no === no
        ? { ...snapshot.detail, idea: { ...snapshot.detail.idea, status: patch.status } }
        : snapshot.detail,
    })
  }
  try {
    const data = await request('api/ideas/' + encodeURIComponent(no), jsonInit('PATCH', patch))
    const idea = data.idea || null
    if (idea) {
      set({
        ideas: snapshot.ideas.map(item => (item.idea_no === no ? { ...item, ...idea } : item)),
        detail: snapshot.detail && snapshot.detail.idea && snapshot.detail.idea.idea_no === no
          ? { ...snapshot.detail, idea: { ...snapshot.detail.idea, ...idea } }
          : snapshot.detail,
      })
    }
    if (successText) toast(successText)
    return idea
  } catch (err) {
    set(before)
    report(err)
    return null
  }
}

export async function deleteIdea(no) {
  const wasSelected = snapshot.selectedNo === no
  try {
    await request('api/ideas/' + encodeURIComponent(no), { method: 'DELETE' })
    if (wasSelected) set({ selectedNo: null, detail: null, detailError: null, suppressAutoSelect: true })
    try {
      await reload()
    } finally {
      if (wasSelected) set({ suppressAutoSelect: false })
    }
    toast(t('已删除 {no}', { no }))
    return true
  } catch (err) {
    report(err)
    return false
  }
}

export async function addUpdate(no, content) {
  const temp = {
    id: 'tmp-' + Date.now(),
    content,
    source: snapshot.device || '',
    created_at: new Date().toISOString(),
  }
  const beforeDetail = snapshot.detail
  const beforeIdeas = snapshot.ideas
  const detailMatches = snapshot.detail && snapshot.detail.idea && snapshot.detail.idea.idea_no === no
  if (detailMatches) set({ detail: { ...snapshot.detail, updates: [...(snapshot.detail.updates || []), temp] } })
  try {
    const payload = { content }
    if (snapshot.device) payload.source = snapshot.device
    const data = await request('api/ideas/' + encodeURIComponent(no) + '/updates', jsonInit('POST', payload))
    if (detailMatches) {
      const saved = data.update || null
      set({
        detail: {
          ...snapshot.detail,
          updates: [
            ...(snapshot.detail.updates || []).filter(item => item.id !== temp.id),
            ...(saved ? [saved] : []),
          ],
        },
        ideas: snapshot.ideas.map(idea => (idea.idea_no === no ? { ...idea, n_updates: (idea.n_updates || 0) + 1 } : idea)),
      })
    }
    toast(t('已记录进展'))
    return true
  } catch (err) {
    if (detailMatches) set({ detail: beforeDetail, ideas: beforeIdeas })
    report(err)
    return false
  }
}

export async function addLink(no, { title, url }) {
  const temp = { id: 'tmp-' + Date.now(), title, url, created_at: new Date().toISOString() }
  const beforeDetail = snapshot.detail
  const beforeIdeas = snapshot.ideas
  const detailMatches = snapshot.detail && snapshot.detail.idea && snapshot.detail.idea.idea_no === no
  if (detailMatches) set({ detail: { ...snapshot.detail, links: [...(snapshot.detail.links || []), temp] } })
  try {
    const data = await request('api/ideas/' + encodeURIComponent(no) + '/links', jsonInit('POST', { title, url }))
    if (detailMatches) {
      const saved = data.link || null
      set({
        detail: {
          ...snapshot.detail,
          links: [...(snapshot.detail.links || []).filter(item => item.id !== temp.id), ...(saved ? [saved] : [])],
        },
        ideas: snapshot.ideas.map(idea => (idea.idea_no === no ? { ...idea, n_links: (idea.n_links || 0) + 1 } : idea)),
      })
    }
    toast(t('已添加产出'))
    return true
  } catch (err) {
    if (detailMatches) set({ detail: beforeDetail, ideas: beforeIdeas })
    report(err)
    return false
  }
}

export async function undo() {
  try {
    const data = await request('api/undo', jsonInit('POST', {}))
    if (data.state) applyState(data.state)
    await Promise.allSettled([fetchList(), refreshSelected()])
    const label = typeof data.label === 'string' ? data.label.trim() : ''
    toast(label ? t('已撤销：{label}', { label }) : t('已撤销上一步'))
    return true
  } catch (err) {
    report(err)
    return false
  }
}

/* ---------- 设置 / 云端 / 导出 ---------- */

export async function loadSettings() {
  set({ settingsLoading: true })
  try {
    const data = await request('api/settings')
    set({ settings: data.settings || null, settingsLoading: false })
    return data.settings || null
  } catch (err) {
    set({ settingsLoading: false })
    report(err)
    return null
  }
}

/**
 * 保存设置（v0.2 支持 device / mode / cloud{base,apiKey}）。
 * 切换模式后重新对齐 state + 列表 + 详情；新引擎拉取失败只 toast，不丢面板。
 * @returns {Promise<object|null>} 保存后的公开设置；失败返回 null。
 */
export async function saveSettings(patch) {
  try {
    const data = await request('api/settings', jsonInit('POST', patch))
    const settings = data.settings || null
    const previousMode = snapshot.mode
    set({ settings })
    if (settings && settings.mode && settings.mode !== previousMode) {
      // 切引擎：先清掉旧引擎的列表/选中与旧连续性状态，避免旧数据一闪而过
      set({ ideas: [], selectedNo: null, detail: null, detailError: null, canUndo: false, continuity: null, continuityAt: 0 })
    }
    if (settings && settings.mode === 'cloud' && hasWorkbenchAccess(settings)) {
      // 三栏工作台启用后不拉旧 /api/state，避免没配旧 API Key 时弹出无关的鉴权提示。
      set({ booted: true, loading: false, error: null })
      toast(t('设置已保存'))
      return settings
    }
    toast(t('设置已保存'))
    try {
      await fetchState()
      await fetchList()
      await refreshSelected()
      // 模式从坏配置修好时，boot() 可能曾经失败过：这里直接标记就绪
      set({ booted: true, loading: false, error: null })
      if (snapshot.mode === 'local') fetchContinuity({ force: true }).catch(() => {})
    } catch (err) {
      report(err)
    }
    return settings
  } catch (err) {
    report(err)
    return null
  }
}

/** 公开设置里是否至少有一个空间配置了可用的工作台令牌（只读布尔，不含密钥）。 */
export function hasWorkbenchAccess(settings) {
  const w = settings && settings.cloud && settings.cloud.workspaces
  return Boolean(w && ((w.core && w.core.hasToken) || (w.work && w.work.hasToken)))
}

/** 兼容 v0.1 的只改设备名。 */
export async function saveDevice(device) {
  return Boolean(await saveSettings({ device }))
}

/**
 * 测试云端连接（POST /api/cloud/test）。请求里的 base/apiKey 覆盖已存配置，留空则用已存。
 * 失败不抛异常、也不弹 error toast（设置里已有内联提示，避免重复），结果里带 status 方便分诊。
 */
export async function testCloud({ base, apiKey } = {}) {
  const payload = {}
  const nextBase = typeof base === 'string' ? base.trim() : ''
  const nextKey = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (nextBase) payload.base = nextBase
  if (nextKey) payload.apiKey = nextKey
  try {
    const data = await request('api/cloud/test', jsonInit('POST', payload))
    return {
      ok: true,
      base: typeof data.base === 'string' ? data.base : '',
      count: toCount(data.count),
      latencyMs: toCount(data.latencyMs),
    }
  } catch (err) {
    return {
      ok: false,
      error: (err && err.message) || String(err),
      status: err && Number.isInteger(err.status) ? err.status : 0,
    }
  }
}

/**
 * 清除已保存的云端 API Key（POST settings { cloud: { clearKey: true } }）。
 * 只改 key，不动当前 mode / base，也不触发引擎重拉（云端会 401 是用户预期内的）。
 */
export async function clearCloudKey() {
  try {
    const data = await request('api/settings', jsonInit('POST', { cloud: { clearKey: true } }))
    set({ settings: data.settings || snapshot.settings })
    toast(t('已清除已保存的 API Key'))
    return data.settings || null
  } catch (err) {
    report(err)
    return null
  }
}

/** 从云端把全量想法导入本机 store（不切换模式）。 */
export async function importCloudToLocal() {
  try {
    const data = await request('api/cloud/import-local', jsonInit('POST', {}))
    const imported = toCount(data.imported)
    const updated = toCount(data.updated)
    const total = toCount(data.total)
    if (imported || updated) toast(t('已从云端导入 {imported} 条，更新 {updated} 条', { imported, updated }))
    else toast(t('云端没有新的想法可导入'))
    await Promise.allSettled([fetchState(), fetchList(), refreshSelected()])
    fetchContinuity({ force: true }).catch(() => {})
    return { imported, updated, total }
  } catch (err) {
    report(err)
    return null
  }
}

/* ---------- 双模连续性（契约 §12） ---------- */

let continuitySeq = 0
/** 检查结果的本地缓存时长：面板保持打开时不要每次操作都打云端。 */
const CONTINUITY_CACHE_MS = 60_000

/**
 * 拉本机 vs 云端的连续性状态（GET /api/continuity）。
 * 端点自身对「未配置 Key / 云端不可达」做了 200 降级，这里失败（500）也只记状态、不弹 toast。
 * @param {{force?: boolean}} [options] - force=true 绕过缓存（手动刷新/设置里重查）。
 * @returns {Promise<object|null>}
 */
export async function fetchContinuity({ force = false } = {}) {
  if (!force && snapshot.continuity && Date.now() - snapshot.continuityAt < CONTINUITY_CACHE_MS) {
    return snapshot.continuity
  }
  const seq = ++continuitySeq
  set({ continuityLoading: true })
  try {
    const data = await request('api/continuity')
    if (seq !== continuitySeq) return data
    set({ continuity: data, continuityLoading: false, continuityAt: Date.now() })
    return data
  } catch (err) {
    if (seq === continuitySeq) set({ continuityLoading: false })
    return null
  }
}

/**
 * 从云端增量刷新本机账本（POST /api/continuity/refresh）。
 * 单向：只把云端新内容合并到本机，本机内容不回写云端。
 * @returns {Promise<object|null>}
 */
export async function refreshFromCloud() {
  if (snapshot.continuityRefreshing) return null
  set({ continuityRefreshing: true })
  try {
    const data = await request('api/continuity/refresh', jsonInit('POST', {}))
    set({ continuityRefreshing: false })
    const addedUpdates = toCount(data.added_updates)
    const addedLinks = toCount(data.added_links)
    const imported = toCount(data.imported)
    if (addedUpdates || addedLinks || imported) {
      toast(t('已从云端刷新：+{updates} 条进展、+{links} 个产出、+{ideas} 条想法', {
        updates: addedUpdates,
        links: addedLinks,
        ideas: imported,
      }))
    } else {
      toast(t('本机已是最新（云端 {n} 条）', { n: toCount(data.cloud_total) }))
    }
    await Promise.allSettled([fetchState(), fetchList(), refreshSelected()])
    await fetchContinuity({ force: true })
    return data
  } catch (err) {
    set({ continuityRefreshing: false })
    report(err)
    return null
  }
}

function stamp() {
  const d = new Date()
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`
}

function download(filename, text) {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function exportJson() {
  try {
    const data = await request('api/export')
    const payload = data && data.data ? data.data : data
    download(`idea-pool-${stamp()}.json`, JSON.stringify(payload, null, 2))
    toast(t('已导出 JSON'))
    return true
  } catch (err) {
    report(err)
    return false
  }
}

/* ======================================================================
 * v0.4 云端三栏工作台：请求代次 + AbortController + 迟到响应丢弃。
 * 所有令牌都在 Host 侧；这里只把选中的 workspace 放到本机代理查询串。
 * ==================================================================== */

let wbGen = 0
let wbController = null
let wbTopicDetailSeq = 0
const wbSeq = Object.fromEntries(WB_SECTIONS.map((key) => [key, 0]))

function wbSet(patch) {
  set({ wb: { ...snapshot.wb, ...(typeof patch === 'function' ? patch(snapshot.wb) : patch) } })
}

function wbSetError(name, message) {
  wbSet((wb) => ({ errors: { ...wb.errors, [name]: message || null } }))
}

function wbSetLoading(name, value) {
  wbSet((wb) => ({ loadingSections: { ...wb.loadingSections, [name]: Boolean(value) } }))
}

function wbStaleError() {
  const error = new Error('旧空间响应已丢弃')
  error.name = 'AbortError'
  error.stale = true
  error.status = 499
  return error
}

function wbIsStale(err, gen, ws) {
  return Boolean(
    (err && (err.name === 'AbortError' || err.stale || err.status === 499))
    || gen !== wbGen
    || ws !== snapshot.wb.workspace,
  )
}

export function newWorkbenchClientId(prefix = 'wb') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

function withWbQuery(path, ws) {
  return `${path}${path.includes('?') ? '&' : '?'}workspace=${encodeURIComponent(ws)}`
}

async function wbCall(ws, path, init, gen, signal) {
  const data = await request(withWbQuery('api/workbench/' + path, ws), {
    ...(init || {}),
    signal: signal || wbController?.signal,
  })
  if (gen !== wbGen || ws !== snapshot.wb.workspace) throw wbStaleError()
  if (!data || typeof data !== 'object' || data.ok !== true) {
    const error = new Error('工作台返回结果异常，请稍后重试')
    error.status = 502
    throw error
  }
  return data
}

async function loadWbSection(name, path, apply) {
  const gen = wbGen
  const ws = snapshot.wb.workspace
  const seq = ++wbSeq[name]
  wbSetLoading(name, true)
  wbSetError(name, null)
  try {
    const data = await wbCall(ws, path, {}, gen)
    if (gen !== wbGen || ws !== snapshot.wb.workspace || seq !== wbSeq[name]) return null
    apply(data)
    wbSetLoading(name, false)
    return data
  } catch (err) {
    if (wbIsStale(err, gen, ws) || seq !== wbSeq[name]) return null
    wbSetError(name, (err && err.message) || String(err))
    wbSetLoading(name, false)
    return null
  }
}

function wbTopicsPath() {
  const params = new URLSearchParams()
  const filter = snapshot.wb.topicFilter
  if (filter.status && filter.status !== 'all') params.set('status', filter.status)
  if (filter.q && filter.q.trim()) params.set('q', filter.q.trim())
  params.set('limit', '500')
  return `topics?${params.toString()}`
}

function wbLoadSummary() {
  return loadWbSection('summary', 'summary', (data) => wbSet({ summary: data }))
}

function wbLoadTopics() {
  return loadWbSection('topics', wbTopicsPath(), (data) => wbSet({
    topics: Array.isArray(data.topics) ? data.topics : [],
    topicCounts: data.counts && typeof data.counts === 'object' ? data.counts : {},
  }))
}

function wbLoadSparks({ append = false } = {}) {
  const filter = snapshot.wb.sparkFilter
  if (append && (!snapshot.wb.sparkNextCursor || snapshot.wb.loadingSections.sparks)) return Promise.resolve(null)
  const gen = wbGen
  const ws = snapshot.wb.workspace
  const seq = ++wbSeq.sparks
  const params = new URLSearchParams()
  params.set('status', filter.status || 'raw')
  if (filter.source_type) params.set('source_type', filter.source_type)
  if (filter.tag) params.set('tag', filter.tag)
  params.set('limit', '60')
  if (append && snapshot.wb.sparkNextCursor) params.set('cursor', snapshot.wb.sparkNextCursor)
  wbSetLoading('sparks', true)
  wbSetError('sparks', null)
  return wbCall(ws, `sparks?${params.toString()}`, {}, gen).then((data) => {
    if (gen !== wbGen || ws !== snapshot.wb.workspace || seq !== wbSeq.sparks) return null
    const rows = Array.isArray(data.sparks) ? data.sparks : []
    let merged = rows
    if (append) {
      const seen = new Set((snapshot.wb.sparks || []).map((row) => row.spark_id))
      merged = [...snapshot.wb.sparks, ...rows.filter((row) => row && !seen.has(row.spark_id))]
    }
    wbSet({ sparks: merged, sparkNextCursor: data.next_cursor || null })
    wbSetLoading('sparks', false)
    return data
  }).catch((err) => {
    if (wbIsStale(err, gen, ws) || seq !== wbSeq.sparks) return null
    wbSetError('sparks', (err && err.message) || String(err))
    wbSetLoading('sparks', false)
    return null
  })
}

function wbLoadProposals({ append = false } = {}) {
  if (append && (!snapshot.wb.proposalNextCursor || snapshot.wb.loadingSections.proposals)) return Promise.resolve(null)
  const gen = wbGen
  const ws = snapshot.wb.workspace
  const seq = ++wbSeq.proposals
  const params = new URLSearchParams()
  params.set('status', 'pending')
  params.set('limit', '20')
  if (append && snapshot.wb.proposalNextCursor) params.set('cursor', snapshot.wb.proposalNextCursor)
  wbSetLoading('proposals', true)
  wbSetError('proposals', null)
  return wbCall(ws, `proposals?${params.toString()}`, {}, gen).then((data) => {
    if (gen !== wbGen || ws !== snapshot.wb.workspace || seq !== wbSeq.proposals) return null
    const rows = Array.isArray(data.proposals) ? data.proposals : []
    let merged = rows
    if (append) {
      const seen = new Set((snapshot.wb.proposals || []).map((row) => row.proposal_id))
      merged = [...snapshot.wb.proposals, ...rows.filter((row) => row && !seen.has(row.proposal_id))]
    }
    wbSet({ proposals: merged, proposalNextCursor: data.next_cursor || null })
    wbSetLoading('proposals', false)
    return data
  }).catch((err) => {
    if (wbIsStale(err, gen, ws) || seq !== wbSeq.proposals) return null
    wbSetError('proposals', (err && err.message) || String(err))
    wbSetLoading('proposals', false)
    return null
  })
}

function wbLoadQueue() {
  return loadWbSection('queue', 'queue?limit=200', (data) => wbSet({
    queue: Array.isArray(data.signals) ? data.signals : [],
  }))
}

function wbLoadInboxes() {
  return loadWbSection('inboxes', 'inboxes', (data) => wbSet({
    inboxes: Array.isArray(data.inboxes) ? data.inboxes : [],
  }))
}

async function loadWorkbenchInternal({ quiet = false } = {}) {
  const gen = wbGen
  const ws = snapshot.wb.workspace
  if (!wbController) wbController = new AbortController()
  if (!quiet) wbSet({ loading: !snapshot.wb.loaded })
  wbSet({ refreshing: quiet || snapshot.wb.loaded })
  await Promise.allSettled([
    wbLoadSummary(),
    wbLoadTopics(),
    wbLoadSparks(),
    wbLoadProposals(),
    wbLoadQueue(),
    wbLoadInboxes(),
  ])
  if (gen !== wbGen || ws !== snapshot.wb.workspace) return
  const errors = snapshot.wb.errors || {}
  const firstError = WB_SECTIONS.map((key) => errors[key]).find(Boolean) || null
  const fatal = errors.summary || null
  wbSet({
    loading: false,
    loaded: snapshot.wb.loaded || !fatal,
    refreshing: false,
    error: firstError,
  })
}

/** 切换工作台空间：取消旧请求、递增代次、清空旧数据/筛选/详情/错误。 */
export async function switchWorkbench(workspace) {
  const ws = workspace === 'work' ? 'work' : 'core'
  if (ws === snapshot.wb.workspace && snapshot.wb.loaded && wbController && !wbController.signal.aborted) {
    return
  }
  try { wbController?.abort() } catch { /* ignore */ }
  wbGen += 1
  wbController = new AbortController()
  for (const key of WB_SECTIONS) wbSeq[key] = 0
  wbTopicDetailSeq += 1
  const epoch = (snapshot.wb.epoch || 0) + 1
  const next = blankWorkbench(ws, epoch)
  next.loading = true
  next.loadingSections = WB_EMPTY_MAP(false)
  set({ wb: next })
  await loadWorkbenchInternal()
}

export async function bootWorkbench(initialWorkspace = 'core') {
  if (snapshot.wb.loaded && snapshot.wb.workspace === initialWorkspace) return
  await switchWorkbench(initialWorkspace)
}

export async function refreshWorkbench({ quiet = false } = {}) {
  if (snapshot.wb.refreshing) return
  await loadWorkbenchInternal({ quiet: true })
  if (!quiet) {
    if (snapshot.wb.error) toast(snapshot.wb.error, { error: true })
    else toast(t('已刷新'))
  }
}

export function setWbTopicFilter(patch) {
  wbSet((wb) => ({
    topicFilter: { ...wb.topicFilter, ...patch },
    topicDetail: patch && Object.hasOwn(patch, 'status') ? null : wb.topicDetail,
  }))
  wbLoadTopics().catch(() => {})
}

export function setWbSparkFilter(patch) {
  wbSet((wb) => ({ sparkFilter: { ...wb.sparkFilter, ...patch } }))
  wbLoadSparks().catch(() => {})
}

export async function loadMoreWbSparks() {
  return wbLoadSparks({ append: true })
}

export async function loadMoreWbProposals() {
  return wbLoadProposals({ append: true })
}

export async function openWorkbenchTopic(no) {
  const gen = wbGen
  const ws = snapshot.wb.workspace
  const seq = ++wbTopicDetailSeq
  wbSet({ topicDetail: { ideaNo: no, loading: true, data: null, error: null } })
  try {
    const data = await wbCall(ws, `topics/${encodeURIComponent(no)}`, {}, gen)
    if (gen !== wbGen || ws !== snapshot.wb.workspace || seq !== wbTopicDetailSeq) return null
    wbSet({ topicDetail: { ideaNo: no, loading: false, data, error: null } })
    return data
  } catch (err) {
    if (wbIsStale(err, gen, ws) || seq !== wbTopicDetailSeq) return null
    wbSet({ topicDetail: { ideaNo: no, loading: false, data: null, error: (err && err.message) || String(err) } })
    return null
  }
}

export function closeWorkbenchTopic() {
  wbTopicDetailSeq += 1
  wbSet({ topicDetail: null })
}

/** 失败后的统一收尾：报告错误；409/过期时刷新当前空间，让卡片与角标回到真实状态。 */
async function wbAfterWriteError(err, gen, ws) {
  if (wbIsStale(err, gen, ws)) return null
  toast((err && err.message) || String(err), { error: true })
  if (Number(err?.status) === 409 || err?.code === 'proposal_stale_expired') {
    await refreshWorkbench({ quiet: true })
  }
  return null
}

export async function captureWorkbenchSpark(content, clientId) {
  const gen = wbGen
  const ws = snapshot.wb.workspace
  const text = String(content || '').trim()
  if (!text) return null
  try {
    const data = await wbCall(ws, 'sparks', jsonInit('POST', {
      content: text,
      client_id: clientId || newWorkbenchClientId('wb_capture'),
    }), gen)
    if (gen !== wbGen || ws !== snapshot.wb.workspace) return null
    toast(t('已收下这条灵感'))
    await refreshWorkbench({ quiet: true })
    return data
  } catch (err) {
    return wbAfterWriteError(err, gen, ws)
  }
}

export async function workbenchSparkAction(sparkId, action, body, successText) {
  const gen = wbGen
  const ws = snapshot.wb.workspace
  try {
    const data = await wbCall(ws, `sparks/${encodeURIComponent(sparkId)}/${action}`, jsonInit('POST', body), gen)
    if (gen !== wbGen || ws !== snapshot.wb.workspace) return null
    if (successText) toast(successText)
    await refreshWorkbench({ quiet: true })
    return data
  } catch (err) {
    return wbAfterWriteError(err, gen, ws)
  }
}

export async function workbenchProposalAction(proposalId, action, body, successText) {
  const gen = wbGen
  const ws = snapshot.wb.workspace
  try {
    const data = await wbCall(ws, `proposals/${encodeURIComponent(proposalId)}/${action}`, jsonInit('POST', body), gen)
    if (gen !== wbGen || ws !== snapshot.wb.workspace) return null
    if (successText) toast(successText)
    await refreshWorkbench({ quiet: true })
    return data
  } catch (err) {
    return wbAfterWriteError(err, gen, ws)
  }
}

export async function workbenchResolveSignal(signalId, body, successText) {
  const gen = wbGen
  const ws = snapshot.wb.workspace
  try {
    const data = await wbCall(ws, `signals/${Number(signalId)}/resolve`, jsonInit('POST', body), gen)
    if (gen !== wbGen || ws !== snapshot.wb.workspace) return null
    if (successText) toast(successText)
    await refreshWorkbench({ quiet: true })
    return data
  } catch (err) {
    return wbAfterWriteError(err, gen, ws)
  }
}

export async function materializeWorkbenchSignal(signalId, clientId) {
  const gen = wbGen
  const ws = snapshot.wb.workspace
  try {
    const data = await wbCall(ws, `inbox-signals/${Number(signalId)}/materialize`, jsonInit('POST', {
      client_id: clientId || newWorkbenchClientId('wb_materialize'),
    }), gen)
    if (gen !== wbGen || ws !== snapshot.wb.workspace) return null
    toast(t('已转为随手灵感，可在上方整理'))
    await refreshWorkbench({ quiet: true })
    return data
  } catch (err) {
    return wbAfterWriteError(err, gen, ws)
  }
}

/** 模态框搜索/点选/采纳线索前读取主题详情：不修改主列表与已打开的详情。 */
export async function fetchWorkbenchTopicForAction(no) {
  const gen = wbGen
  const ws = snapshot.wb.workspace
  try {
    const data = await wbCall(ws, `topics/${encodeURIComponent(no)}`, {}, gen)
    if (gen !== wbGen || ws !== snapshot.wb.workspace) return null
    return data
  } catch (err) {
    if (wbIsStale(err, gen, ws)) return null
    toast((err && err.message) || String(err), { error: true })
    return null
  }
}

export async function searchWorkbenchTopics(q) {
  const gen = wbGen
  const ws = snapshot.wb.workspace
  const params = new URLSearchParams()
  if (String(q || '').trim()) params.set('q', String(q).trim())
  params.set('limit', '50')
  try {
    const data = await wbCall(ws, `topics?${params.toString()}`, {}, gen)
    if (gen !== wbGen || ws !== snapshot.wb.workspace) return []
    return Array.isArray(data.topics) ? data.topics : []
  } catch (err) {
    if (!wbIsStale(err, gen, ws)) report(err)
    return []
  }
}
