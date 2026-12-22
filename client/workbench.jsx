// v0.4 云端三栏工作台：为 DSH 窄侧栏设计的单列阅读态界面。
// 所有请求经本机 /idea-pool/api/workbench/* 代理；令牌只存在 Host 设置的 600 文件里。
import React from 'react'
import css from './styles.css'
import { t, useLang } from './i18n.js'
import {
  bootWorkbench,
  captureWorkbenchSpark,
  closeWorkbenchTopic,
  fetchWorkbenchTopicForAction,
  hasWorkbenchAccess,
  loadMoreWbProposals,
  loadMoreWbSparks,
  materializeWorkbenchSignal,
  newWorkbenchClientId,
  openWorkbenchTopic,
  refreshWorkbench,
  searchWorkbenchTopics,
  setWbSparkFilter,
  setWbTopicFilter,
  switchWorkbench,
  toast,
  useStore,
  workbenchProposalAction,
  workbenchResolveSignal,
  workbenchSparkAction,
} from './store.js'
import { Button, Dialog, Field, Icon, IconButton, Spinner, Toast, copyText } from './ui.jsx'

const STATUS_META = {
  active: { label: '推进中', className: 'active' },
  pool: { label: '待启动', className: 'pool' },
  parked: { label: '搁置', className: 'parked' },
  done: { label: '已完成', className: 'done' },
}
const TOPIC_FILTERS = [
  ['all', '全部'],
  ['active', '推进中'],
  ['pool', '待启动'],
  ['parked', '搁置'],
  ['done', '已完成'],
  ['watching', '关注'],
]
const SPARK_STATUS = {
  raw: '待整理',
  promoted: '已转主题',
  merged: '已并入',
  archived: '已归档',
  moved: '已移至他处',
}
const SPARK_STATUS_OPTIONS = [
  ['all', '全部'],
  ['raw', '待整理'],
  ['promoted', '已转主题'],
  ['merged', '已并入'],
  ['archived', '已归档'],
  ['moved', '已移至他处'],
]
const SPARK_SOURCES = [
  ['', '全部来源'],
  ['manual_web', '随手记'],
  ['doubao_personal', '个人豆包'],
  ['doubao_work', '工作豆包'],
  ['agent_mcp', '会话采集'],
  ['agent_harvest', '自动收口'],
  ['legacy_signal', '历史导入'],
]
const SOURCE_LABEL = Object.fromEntries(SPARK_SOURCES.filter(([key]) => key))
const PROPOSAL_TYPE = {
  promote_new: '建议立新主题',
  merge_into_existing: '建议并入主题',
  archive_stale: '建议归档',
}
const PROPOSAL_REASONS = [
  ['not_now', '现在不需要'],
  ['one_off_noise', '一次性闲聊'],
  ['duplicate_topic', '重复主题'],
  ['bad_grouping', '分组不合适'],
  ['other', '其他'],
]
const SIGNAL_STATE = {
  raw: '待整理',
  promoted: '已转主题',
  merged: '已并入',
  archived: '已归档',
  moved: '已移至他处',
  open: '待处理',
  folded: '历史折叠',
  dismissed: '已忽略',
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

function formatTime(iso, { short = false } = {}) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return String(iso)
  const now = new Date()
  if (short) {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    if (date.getTime() >= start) return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
    if (date.getFullYear() === now.getFullYear()) return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

function utf8Bytes(text) {
  const value = String(text == null ? '' : text)
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value).length
  let count = 0
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x80) count += 1
    else if (code < 0x800) count += 2
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) { count += 4; i += 1 }
    else count += 3
  }
  return count
}

function safeHref(url) {
  const text = String(url || '').trim()
  if (!text) return ''
  try {
    const parsed = new URL(text, typeof window === 'undefined' ? 'http://localhost' : window.location.origin)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : ''
  } catch {
    return ''
  }
}

function actorLabel(actor) {
  const value = String(actor || '')
  if (!value) return t('系统')
  if (value === 'web') return t('网页')
  if (value.startsWith('oauth:')) return 'Gemini'
  if (/core-agent-rw|work-agent-rw/i.test(value)) return t('账号代理写入')
  if (/doubao|ingest/i.test(value)) return t('自动采集')
  return t('会话助手')
}

function displayTitle(text, max = 40) {
  const oneLine = String(text || '').replace(/\s+/g, ' ').trim()
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine
}

function StatusPill({ status }) {
  const meta = STATUS_META[status] || { label: status || '主题', className: 'pool' }
  return <span className={`wb-status is-${meta.className}`}><i aria-hidden="true" />{t(meta.label)}</span>
}

function ByteCounter({ value }) {
  const bytes = utf8Bytes(value)
  return <span className={`wb-byte-count ${bytes > 1500 ? 'is-over' : ''}`}>{bytes} / 1500 字节</span>
}

function wbAdvancePrompt(topic, workspace) {
  const no = topic.idea_no || ''
  const title = displayTitle(topic.title || '', 200)
  const space = workspace === 'work' ? t('工作空间') : t('个人空间')
  return `请展开推进灵感池「${space}」里的正式主题 ${no}《${title}》。\n`
    + '\n【继承进度·防重复】先读这个主题的当前状态卡、摘要、全部待审核线索与修订记录（在 DSH 侧栏「灵感池」→「正式主题」打开详情）。'
    + '\n（「待审核线索」是接力账本：以最新条目与状态卡为准，已完成的不重做。）'
    + '\n如果曾在其他机器或会话推进过，开工前先查重，并回填一条「开工对齐」进展（本次范围 + 不重做项）。'
    + '\n【推进记录】先读已有记录并在完成后追加本轮条目。'
    + '\n【先澄清后开工】继承检查之后、动手之前，按澄清期纪律只问会改变方向、只有用户能答的 3~5 个关键问题；小想法可少问，用户说「直接展开」则跳过。'
    + '\n完成后回填「已完成 / 未完成 / 下一步」，产出发布后挂到关联产出。'
}

/* ---------- 顶部栏 ---------- */

function WorkbenchTopbar({ wb, settings, onOpenSettings }) {
  const workspaceConfigured = (key) => Boolean(
    settings && settings.cloud && settings.cloud.workspaces && settings.cloud.workspaces[key] && settings.cloud.workspaces[key].hasToken,
  )
  return (
    <header className="wb-topbar" data-window-drag="">
      <div className="wb-brand">
        <span className="wb-brand-mark"><Icon name="bulb" size={16} stroke={1.7} /></span>
        <span className="wb-title">{t('灵感池')}</span>
      </div>
      <div className="wb-space-switch" role="group" aria-label={t('切换空间')}>
        {[['core', t('个人')], ['work', t('工作')]].map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`${wb.workspace === key ? 'is-on' : ''} ${workspaceConfigured(key) ? '' : 'is-muted'}`}
            aria-pressed={wb.workspace === key}
            onClick={() => { switchWorkbench(key).catch(() => {}) }}
          >
            <span>{label}</span>
            <small>{key}</small>
          </button>
        ))}
      </div>
      <span className="wb-topbar-spacer" />
      <IconButton
        icon="refresh"
        label={wb.refreshing ? t('刷新中…') : t('刷新')}
        disabled={wb.refreshing || wb.loading}
        onClick={() => { refreshWorkbench().catch(() => {}) }}
      />
      <IconButton icon="settings" label={t('设置')} onClick={() => onOpenSettings(false)} />
    </header>
  )
}

/* ---------- Tab 1：正式主题 ---------- */

function WbTopicDetail({ detail, clientEnv, workspace }) {
  const topic = detail && detail.data
  if (!detail) return null
  const back = (
    <button type="button" className="wb-back" onClick={closeWorkbenchTopic}>
      <Icon name="chevL" size={14} />{t('返回主题列表')}
    </button>
  )
  if (detail.loading) return <div className="wb-detail">{back}<Spinner label={t('正在打开主题…')} /></div>
  if (detail.error || !topic) {
    return (
      <div className="wb-detail">
        {back}
        <div className="wb-inline-error">
          <Icon name="alert" size={16} />
          <span>{detail.error || t('没有找到这个主题')}</span>
          <Button size="sm" onClick={() => { openWorkbenchTopic(detail.ideaNo).catch(() => {}) }}>{t('重试')}</Button>
        </div>
      </div>
    )
  }
  const cardText = topic.living_card_md || topic.confirmed_state_md || ''
  const signals = Array.isArray(topic.unverified_signals) ? topic.unverified_signals : (Array.isArray(topic.signals) ? topic.signals : [])
  const links = Array.isArray(topic.links) ? topic.links : []
  const revisions = Array.isArray(topic.revisions) ? topic.revisions : []
  const advance = () => {
    const prompt = wbAdvancePrompt(topic, workspace)
    const api = clientEnv && clientEnv.uiWorkspace
    if (api && typeof api.startSession === 'function') {
      try {
        api.startSession(undefined, { prompt, whenDraftExists: 'append' })
        toast(t('已打开新会话并预填推进提示词'))
        return
      } catch {
        // 宿主暂不支持时退回复制，不阻断
      }
    }
    copyText(prompt, t('当前界面不能直接开新会话，已复制推进提示词'))
  }
  return (
    <div className="wb-detail">
      {back}
      <div className="wb-detail-head">
        <div className="wb-card-top">
          <StatusPill status={topic.status} />
          {topic.watchlist && topic.watchlist.enabled ? <span className="wb-pill is-watching">{t('关注')}</span> : null}
          <span className="wb-meta">{topic.idea_no}</span>
        </div>
        <h2 className="wb-detail-title">{topic.title || t('未命名主题')}</h2>
        {topic.gist || topic.summary
          ? <p className="wb-detail-gist">{topic.gist || topic.summary}</p>
          : null}
        <div className="wb-detail-actions">
          <Button variant="primary" icon="bolt" onClick={advance}>{t('推进到当前会话')}</Button>
          <Button icon="copy" onClick={() => copyText(topic.idea_no || '', t('已复制编号'))}>{t('复制编号')}</Button>
        </div>
        {Array.isArray(topic.tags) && topic.tags.length ? (
          <div className="wb-tags">{topic.tags.map((tag) => <span className="wb-tag" key={tag}>{tag}</span>)}</div>
        ) : null}
      </div>

      <section className="wb-detail-section">
        <div className="wb-section-label">{t('当前状态卡')}</div>
        <pre className={`wb-prose ${cardText ? '' : 'is-empty'}`}>{cardText || t('还没有状态卡')}</pre>
      </section>

      {topic.summary && topic.summary !== (topic.gist || '') ? (
        <section className="wb-detail-section">
          <div className="wb-section-label">{t('摘要')}</div>
          <p className="wb-prose-text">{topic.summary}</p>
        </section>
      ) : null}

      {topic.raw_text ? (
        <details className="wb-fold">
          <summary>{t('查看原文')}</summary>
          <pre className="wb-prose is-raw">{topic.raw_text}</pre>
        </details>
      ) : null}

      {signals.length ? (
        <section className="wb-detail-section">
          <div className="wb-section-label">{t('待审核线索（{n}）', { n: signals.length })}</div>
          <div className="wb-signal-list">
            {signals.map((signal) => (
              <div className="wb-mini-card" key={signal.id}>
                <p>{signal.signal_text}</p>
                <small>{actorLabel(signal.source_actor)} · {formatTime(signal.created_at, { short: true })}</small>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {links.length ? (
        <section className="wb-detail-section">
          <div className="wb-section-label">{t('关联产出')}</div>
          <div className="wb-link-list">
            {links.map((link) => {
              const href = safeHref(link.url)
              return (
                <div className="wb-link-row" key={link.id}>
                  {href && href !== '#'
                    ? <a href={href} target="_blank" rel="noreferrer noopener">{link.title || link.url}</a>
                    : <span>{link.title || t('未命名产出')}</span>}
                  <Icon name="upRight" size={12} />
                </div>
              )
            })}
          </div>
        </section>
      ) : null}

      {revisions.length ? (
        <details className="wb-fold">
          <summary>{t('修订记录（{n} 版）', { n: revisions.length })}</summary>
          <div className="wb-revision-list">
            {revisions.slice().reverse().slice(0, 12).map((rev) => (
              <div className="wb-revision-row" key={rev.id || `${rev.card_rev}-${rev.created_at}`}>
                <span className="wb-revision-no">{t('第 {n} 版', { n: rev.card_rev })}</span>
                <span className="wb-revision-summary">{rev.change_summary || t('状态卡更新')}</span>
                <small>{actorLabel(rev.actor)} · {formatTime(rev.created_at, { short: true })}</small>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  )
}

function WbTopicsTab({ clientEnv }) {
  const wb = useStore((s) => s.wb)
  const [draft, setDraft] = React.useState(wb.topicFilter.q || '')
  React.useEffect(() => {
    setDraft(wb.topicFilter.q || '')
  }, [wb.workspace, wb.epoch])
  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = draft.trim()
      if (next !== (wb.topicFilter.q || '')) setWbTopicFilter({ q: next })
    }, 220)
    return () => window.clearTimeout(timer)
  }, [draft])
  if (wb.topicDetail) {
    return <WbTopicDetail detail={wb.topicDetail} clientEnv={clientEnv} workspace={wb.workspace} />
  }
  const counts = wb.topicCounts || {}
  const status = wb.topicFilter.status || 'all'
  const rows = Array.isArray(wb.topics) ? wb.topics : []
  return (
    <div className="wb-pane">
      <div className="wb-search">
        <span className="wb-search-icon"><Icon name="search" size={14} /></span>
        <input
          type="search"
          value={draft}
          placeholder={t('搜索正式主题…')}
          aria-label={t('搜索正式主题')}
          onChange={(event) => setDraft(event.target.value)}
        />
        {draft ? (
          <button type="button" className="wb-search-clear" aria-label={t('清空搜索')} onClick={() => { setDraft(''); setWbTopicFilter({ q: '' }) }}>
            <Icon name="close" size={12} />
          </button>
        ) : null}
      </div>
      <div className="wb-pills" role="group" aria-label={t('按状态筛选')}>
        {TOPIC_FILTERS.map(([key, label]) => {
          const count = key === 'all' ? (counts.total || 0) : (counts[key] || 0)
          return (
            <button
              type="button"
              key={key}
              className={`wb-pill-btn ${status === key ? 'is-on' : ''}`}
              aria-pressed={status === key}
              onClick={() => setWbTopicFilter({ status: key })}
            >
              {t(label)}<span>{count}</span>
            </button>
          )
        })}
      </div>
      {wb.errors.topics ? (
        <div className="wb-inline-error">
          <Icon name="alert" size={15} />
          <span>{wb.errors.topics}</span>
          <Button size="sm" onClick={() => setWbTopicFilter({})}>{t('重试')}</Button>
        </div>
      ) : null}
      {wb.loadingSections.topics && rows.length === 0 ? <Spinner label={t('正在整理正式主题…')} /> : null}
      {!wb.loadingSections.topics && rows.length === 0 && !wb.errors.topics ? (
        <div className="wb-empty">
          <strong>{t('没有匹配的正式主题')}</strong>
          <span>{t('可以在「随手灵感」里把值得推进的内容转为正式主题。')}</span>
        </div>
      ) : null}
      <div className="wb-card-list">
        {rows.map((topic) => (
          <button
            type="button"
            className="wb-card wb-topic-card"
            key={topic.idea_no}
            onClick={() => { openWorkbenchTopic(topic.idea_no).catch(() => {}) }}
          >
            <div className="wb-card-top">
              <StatusPill status={topic.status} />
              {topic.watching ? <span className="wb-pill is-watching">{t('关注')}</span> : null}
              <span className="wb-meta">{topic.idea_no}</span>
            </div>
            <div className="wb-card-title">{topic.title || t('未命名主题')}</div>
            {topic.gist || topic.summary ? <div className="wb-card-summary">{topic.gist || topic.summary}</div> : null}
            {Array.isArray(topic.tags) && topic.tags.length ? (
              <div className="wb-tags">{topic.tags.slice(0, 5).map((tag) => <span className="wb-tag" key={tag}>{tag}</span>)}</div>
            ) : null}
            <div className="wb-card-foot">
              <span>{formatTime(topic.updated_at, { short: true })}</span>
              {topic.open_signals ? <span className="wb-open-signals">{t('{n} 条待审核线索', { n: topic.open_signals })}</span> : null}
              {topic.has_living_card ? <span>{t('有状态卡')}</span> : null}
            </div>
          </button>
        ))}
      </div>
    </div>
  )
}

/* ---------- Tab 2：随手灵感 ---------- */

function WbPromoteDialog({ spark, onClose }) {
  const initialTitle = displayTitle(spark.content || '', 40)
  const [title, setTitle] = React.useState(initialTitle)
  const [gist, setGist] = React.useState('')
  const [card, setCard] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const keyRef = React.useRef({ sig: '', id: '' })
  const bytes = utf8Bytes(card)
  const submit = async () => {
    if (busy) return
    if (!title.trim()) {
      toast(t('给正式主题起个标题'), { error: true })
      return
    }
    if (bytes > 1500) {
      toast(t('状态卡不能超过 1500 字节'), { error: true })
      return
    }
    const fields = {
      title: title.trim(),
      gist: gist.trim(),
      proposed_card_md: card.trim(),
    }
    const sig = JSON.stringify(fields)
    if (keyRef.current.sig !== sig) keyRef.current = { sig, id: newWorkbenchClientId('wb_promote') }
    setBusy(true)
    const result = await workbenchSparkAction(spark.spark_id, 'promote', {
      ...fields,
      if_rev: spark.rev,
      client_id: keyRef.current.id,
    }, t('已转为正式主题'))
    setBusy(false)
    if (result) onClose()
  }
  return (
    <Dialog
      title={t('转为正式主题')}
      onClose={onClose}
      width={480}
      footer={(
        <>
          <span className="ip-spacer" />
          <Button onClick={onClose} disabled={busy}>{t('取消')}</Button>
          <Button variant="primary" onClick={submit} disabled={busy || bytes > 1500}>
            {busy ? t('整理中…') : t('转为正式主题')}
          </Button>
        </>
      )}
    >
      <div className="wb-dialog-form">
        <div className="wb-dialog-source"><span>{t('这条灵感')}</span><p>{spark.content}</p></div>
        <Field label={t('主题标题')}>
          <input value={title} maxLength={200} autoFocus onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <Field label={t('一句话摘要（可选）')}>
          <input value={gist} maxLength={200} placeholder={t('方便日后扫列表')} onChange={(event) => setGist(event.target.value)} />
        </Field>
        <label className="ip-field">
          <span className="wb-field-row"><span className="ip-field-label">{t('当前状态卡（可选）')}</span><ByteCounter value={card} /></span>
          <textarea rows={5} value={card} className={bytes > 1500 ? 'is-over' : ''} placeholder={t('写下现在已经确认的状态；之后还可以继续补充')} onChange={(event) => setCard(event.target.value)} />
        </label>
      </div>
    </Dialog>
  )
}

function WbMergeDialog({ spark, onClose }) {
  const [query, setQuery] = React.useState('')
  const [rows, setRows] = React.useState([])
  const [loading, setLoading] = React.useState(true)
  const [selected, setSelected] = React.useState(null)
  const [busy, setBusy] = React.useState(false)
  const keyRef = React.useRef({ sig: '', id: '' })
  React.useEffect(() => {
    let cancelled = false
    setLoading(true)
    const timer = window.setTimeout(() => {
      searchWorkbenchTopics(query).then((list) => {
        if (cancelled) return
        setRows(list)
        setLoading(false)
      })
    }, query.trim() ? 220 : 0)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [query])
  const submit = async () => {
    if (busy || !selected) return
    const sig = `${spark.spark_id}:${spark.rev}:${selected.idea_no}:${selected.rev}`
    if (keyRef.current.sig !== sig) keyRef.current = { sig, id: newWorkbenchClientId('wb_merge') }
    setBusy(true)
    const result = await workbenchSparkAction(spark.spark_id, 'merge', {
      if_rev: spark.rev,
      target_if_rev: selected.rev,
      target_idea_no: selected.idea_no,
      client_id: keyRef.current.id,
    }, t('已并入这个主题'))
    setBusy(false)
    if (result) onClose()
  }
  return (
    <Dialog
      title={t('并入已有主题')}
      onClose={onClose}
      width={480}
      footer={(
        <>
          <span className="ip-spacer" />
          <Button onClick={onClose} disabled={busy}>{t('取消')}</Button>
          <Button variant="primary" onClick={submit} disabled={busy || !selected}>
            {busy ? t('并入中…') : t('确认并入')}
          </Button>
        </>
      )}
    >
      <div className="wb-dialog-form">
        <div className="wb-dialog-source"><span>{t('这条灵感')}</span><p>{spark.content}</p></div>
        <div className="wb-search">
          <span className="wb-search-icon"><Icon name="search" size={14} /></span>
          <input type="search" value={query} placeholder={t('搜主题标题、摘要或编号…')} aria-label={t('搜索要并入的主题')} autoFocus onChange={(event) => setQuery(event.target.value)} />
        </div>
        {loading ? <Spinner label={t('正在查找主题…')} /> : null}
        {!loading && rows.length === 0 ? <div className="wb-empty is-compact"><strong>{t('没有找到正式主题')}</strong><span>{t('换个词试试，或先把它转为正式主题。')}</span></div> : null}
        <div className="wb-pick-list">
          {rows.map((topic) => (
            <button
              type="button"
              key={topic.idea_no}
              className={`wb-pick ${selected && selected.idea_no === topic.idea_no ? 'is-on' : ''}`}
              onClick={() => setSelected(topic)}
            >
              <span className="wb-pick-top"><StatusPill status={topic.status} /><span className="wb-meta">{topic.idea_no}</span></span>
              <strong>{topic.title || t('未命名主题')}</strong>
              {topic.gist || topic.summary ? <small>{topic.gist || topic.summary}</small> : null}
            </button>
          ))}
        </div>
      </div>
    </Dialog>
  )
}

function WbInboxDrawer() {
  const wb = useStore((s) => s.wb)
  const [busy, setBusy] = React.useState(0)
  const inboxes = Array.isArray(wb.inboxes) ? wb.inboxes : []
  const totals = inboxes.reduce((acc, inbox) => {
    const c = inbox.counts || {}
    acc.open += Number(c.open || 0)
    acc.folded += Number(c.folded || 0)
    return acc
  }, { open: 0, folded: 0 })
  const materialize = async (signal) => {
    if (busy) return
    setBusy(Number(signal.id))
    await materializeWorkbenchSignal(signal.id)
    setBusy(0)
  }
  return (
    <details className="wb-inbox-drawer">
      <summary>
        <span className="wb-inbox-icon"><Icon name="folder" size={14} /></span>
        <span>{t('历史收件箱')}</span>
        <span className="wb-meta">{t('待整理 {open} · 已折叠 {folded}', { open: totals.open, folded: totals.folded })}</span>
      </summary>
      <div className="wb-inbox-body">
        {inboxes.length === 0 ? <p className="wb-muted">{t('这个空间没有历史收件箱。')}</p> : null}
        {inboxes.map((inbox) => {
          const signals = Array.isArray(inbox.signals) ? inbox.signals : []
          return (
            <div className="wb-inbox-group" key={inbox.idea_no}>
              <div className="wb-inbox-title">
                <strong>{inbox.title || inbox.idea_no}</strong>
                <span className="wb-meta">{inbox.idea_no}</span>
              </div>
              {signals.length === 0 ? <p className="wb-muted">{t('没有待整理的旧线索。')}</p> : null}
              {signals.map((signal) => (
                <div className="wb-inbox-signal" key={signal.id}>
                  <p>{signal.signal_text}</p>
                  <div className="wb-card-foot">
                    <span>{t(SIGNAL_STATE[signal.state] || '历史线索')}</span>
                    {signal.materialized ? (
                      <span>{t('已转为 {no}', { no: signal.display_no || t('随手灵感') })}</span>
                    ) : signal.materializable ? (
                      <Button size="sm" onClick={() => materialize(signal)} disabled={Boolean(busy)}>
                        {busy === Number(signal.id) ? t('整理中…') : t('转为随手灵感')}
                      </Button>
                    ) : (
                      <span>{t('只读')}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )
        })}
      </div>
    </details>
  )
}

function WbSparkCard({ spark, busy, onPromote, onMerge, onArchive, onRestore }) {
  const status = SPARK_STATUS[spark.status] ? spark.status : 'raw'
  const tags = Array.isArray(spark.tags) ? spark.tags : []
  const source = SOURCE_LABEL[spark.source_type] || t('其他来源')
  const targetNo = spark.target_idea_no_snapshot || spark.target_idea_no || ''
  return (
    <article className="wb-card wb-spark-card">
      <div className="wb-card-top">
        <span className={`wb-status is-spark is-${status}`}>{t(SPARK_STATUS[status])}</span>
        <span className="wb-meta">{spark.display_no}</span>
        <span className="wb-time">{formatTime(spark.captured_at || spark.source_occurred_at, { short: true })}</span>
      </div>
      <p className="wb-spark-content">{spark.content}</p>
      {tags.length ? <div className="wb-tags">{tags.slice(0, 8).map((tag) => <span className="wb-tag" key={tag}>{tag}</span>)}</div> : null}
      <div className="wb-card-foot">
        <span>{t(source)}</span>
        {spark.snooze_until && new Date(spark.snooze_until).getTime() > Date.now() ? <span>{t('稍后再看')}</span> : null}
        {targetNo && (status === 'promoted' || status === 'merged') ? <span>{t('去往 {no}', { no: targetNo })}</span> : null}
      </div>
      {status === 'raw' ? (
        <div className="wb-card-actions">
          <Button size="sm" variant="primary" onClick={() => onPromote(spark)} disabled={Boolean(busy)}>{t('转为正式主题')}</Button>
          <Button size="sm" onClick={() => onMerge(spark)} disabled={Boolean(busy)}>{t('并入已有主题')}</Button>
          <Button size="sm" onClick={() => onArchive(spark)} disabled={Boolean(busy)}>
            {busy === spark.spark_id ? t('整理中…') : t('归档')}
          </Button>
        </div>
      ) : null}
      {status === 'archived' ? (
        <div className="wb-card-actions">
          <Button size="sm" onClick={() => onRestore(spark)} disabled={Boolean(busy)}>
            {busy === spark.spark_id ? t('恢复中…') : t('移回待整理')}
          </Button>
        </div>
      ) : null}
    </article>
  )
}

function WbSparksTab() {
  const wb = useStore((s) => s.wb)
  const [capture, setCapture] = React.useState('')
  const [captureBusy, setCaptureBusy] = React.useState(false)
  const pendingRef = React.useRef(null)
  const [promoteSpark, setPromoteSpark] = React.useState(null)
  const [mergeSpark, setMergeSpark] = React.useState(null)
  const [busyId, setBusyId] = React.useState(null)
  const filter = wb.sparkFilter
  const rows = Array.isArray(wb.sparks) ? wb.sparks : []
  const submitCapture = async (event) => {
    if (event) event.preventDefault()
    const text = capture.trim()
    if (!text || captureBusy) return
    if (!pendingRef.current || pendingRef.current.text !== text) {
      pendingRef.current = { text, id: newWorkbenchClientId('wb_capture') }
    }
    setCaptureBusy(true)
    const result = await captureWorkbenchSpark(text, pendingRef.current.id)
    setCaptureBusy(false)
    if (result) {
      pendingRef.current = null
      setCapture((current) => (current === text ? '' : current))
    }
  }
  const archive = async (spark) => {
    if (busyId) return
    setBusyId(spark.spark_id)
    await workbenchSparkAction(spark.spark_id, 'archive', {
      if_rev: spark.rev,
      client_id: newWorkbenchClientId('wb_archive'),
    }, t('已归档这条灵感'))
    setBusyId(null)
  }
  const restore = async (spark) => {
    if (busyId) return
    setBusyId(spark.spark_id)
    await workbenchSparkAction(spark.spark_id, 'restore', {
      if_rev: spark.rev,
      client_id: newWorkbenchClientId('wb_restore'),
    }, t('已移回待整理'))
    setBusyId(null)
  }
  const tagNames = []
  if (filter.tag) tagNames.push(filter.tag)
  for (const row of rows) {
    for (const tag of (Array.isArray(row.tags) ? row.tags : [])) {
      if (!tagNames.includes(tag)) tagNames.push(tag)
    }
  }
  return (
    <div className="wb-pane">
      <form className="wb-quick-capture" onSubmit={submitCapture}>
        <input
          type="text"
          value={capture}
          placeholder={t('随手记一句，回车收下…')}
          aria-label={t('随手记一条灵感')}
          onChange={(event) => setCapture(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent?.isComposing) {
              event.preventDefault()
              submitCapture()
            }
          }}
        />
        <button type="submit" className="wb-quick-submit" aria-label={t('收下这条灵感')} disabled={captureBusy || !capture.trim()}>
          <Icon name={captureBusy ? 'clock' : 'plus'} size={16} />
        </button>
      </form>

      <div className="wb-filter-block">
        <div className="wb-filter-row" role="group" aria-label={t('按整理状态筛选')}>
          {SPARK_STATUS_OPTIONS.map(([key, label]) => (
            <button
              type="button"
              key={key}
              className={`wb-pill-btn ${(filter.status || 'raw') === key ? 'is-on' : ''}`}
              aria-pressed={(filter.status || 'raw') === key}
              onClick={() => setWbSparkFilter({ status: key })}
            >
              {t(label)}
            </button>
          ))}
        </div>
        <div className="wb-filter-row" role="group" aria-label={t('按来源筛选')}>
          {SPARK_SOURCES.map(([key, label]) => (
            <button
              type="button"
              key={key || 'all-source'}
              className={`wb-pill-btn ${(filter.source_type || '') === key ? 'is-on' : ''}`}
              aria-pressed={(filter.source_type || '') === key}
              onClick={() => setWbSparkFilter({ source_type: key })}
            >
              {t(label)}
            </button>
          ))}
        </div>
        {tagNames.length ? (
          <div className="wb-filter-row is-tags" role="group" aria-label={t('按标签筛选')}>
            {tagNames.slice(0, 12).map((tag) => (
              <button
                type="button"
                key={tag}
                className={`wb-pill-btn is-small ${filter.tag === tag ? 'is-on' : ''}`}
                aria-pressed={filter.tag === tag}
                onClick={() => setWbSparkFilter({ tag: filter.tag === tag ? '' : tag })}
              >
                #{tag}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {wb.errors.sparks ? (
        <div className="wb-inline-error">
          <Icon name="alert" size={15} />
          <span>{wb.errors.sparks}</span>
          <Button size="sm" onClick={() => setWbSparkFilter({})}>{t('重试')}</Button>
        </div>
      ) : null}
      {wb.loadingSections.sparks && rows.length === 0 ? <Spinner label={t('正在翻看随手灵感…')} /> : null}
      {!wb.loadingSections.sparks && rows.length === 0 && !wb.errors.sparks ? (
        <div className="wb-empty">
          <strong>{t(filter.status === 'raw' ? '还没有待整理的灵感' : '没有符合条件的灵感')}</strong>
          <span>{t('想到什么就先记下来，回车收下。')}</span>
        </div>
      ) : null}
      <div className="wb-card-list">
        {rows.map((spark) => (
          <WbSparkCard
            key={spark.spark_id}
            spark={spark}
            busy={busyId}
            onPromote={setPromoteSpark}
            onMerge={setMergeSpark}
            onArchive={archive}
            onRestore={restore}
          />
        ))}
      </div>
      {wb.sparkNextCursor ? (
        <div className="wb-more">
          <Button size="sm" onClick={() => { loadMoreWbSparks().catch(() => {}) }} disabled={wb.loadingSections.sparks}>
            {wb.loadingSections.sparks ? t('加载中…') : t('加载更多')}
          </Button>
        </div>
      ) : null}
      <WbInboxDrawer />
      {promoteSpark ? <WbPromoteDialog spark={promoteSpark} onClose={() => setPromoteSpark(null)} /> : null}
      {mergeSpark ? <WbMergeDialog spark={mergeSpark} onClose={() => setMergeSpark(null)} /> : null}
    </div>
  )
}

/* ---------- Tab 3：待审核 ---------- */

function proposalDraft(p) {
  return {
    title: String(p.draft_title || ''),
    gist: String(p.draft_gist || ''),
    card: String(p.draft_card_md || ''),
    applyCardUpdate: false,
    reasonCode: 'not_now',
    note: '',
    editOpen: false,
    rejectOpen: false,
    showAllItems: false,
  }
}

function WbAdoptSignalDialog({ state, onClose }) {
  const [card, setCard] = React.useState(state.card || '')
  const [busy, setBusy] = React.useState(false)
  const keyRef = React.useRef({ sig: '', id: '' })
  const bytes = utf8Bytes(card)
  const submit = async () => {
    if (busy || !card.trim()) return
    if (bytes > 1500) {
      toast(t('状态卡不能超过 1500 字节'), { error: true })
      return
    }
    const payload = {
      action: 'merge',
      if_rev: state.rev,
      proposed_card_md: card.trim(),
    }
    const sig = JSON.stringify(payload)
    if (keyRef.current.sig !== sig) keyRef.current = { sig, id: newWorkbenchClientId('wb_adopt') }
    setBusy(true)
    const result = await workbenchResolveSignal(state.signal.id, { ...payload, client_id: keyRef.current.id }, t('已采纳这条线索，并写入修订记录'))
    setBusy(false)
    if (result) onClose()
  }
  return (
    <Dialog
      title={t('采纳这条线索')}
      onClose={onClose}
      width={480}
      footer={(
        <>
          <span className="ip-spacer" />
          <Button onClick={onClose} disabled={busy}>{t('取消')}</Button>
          <Button variant="primary" onClick={submit} disabled={busy || !card.trim() || bytes > 1500}>
            {busy ? t('采纳中…') : t('采纳并更新状态卡')}
          </Button>
        </>
      )}
    >
      <div className="wb-dialog-form">
        <div className="wb-dialog-source"><span>{t('待确认线索')}</span><p>{state.signal.signal_text}</p></div>
        <label className="ip-field">
          <span className="wb-field-row"><span className="ip-field-label">{t('合并后的状态卡')}</span><ByteCounter value={card} /></span>
          <textarea rows={7} value={card} className={bytes > 1500 ? 'is-over' : ''} onChange={(event) => setCard(event.target.value)} />
        </label>
      </div>
    </Dialog>
  )
}

function WbReviewTab() {
  const wb = useStore((s) => s.wb)
  const proposals = Array.isArray(wb.proposals) ? wb.proposals : []
  const queue = Array.isArray(wb.queue) ? wb.queue : []
  const [drafts, setDrafts] = React.useState({})
  const [busyPid, setBusyPid] = React.useState(null)
  const [busyAction, setBusyAction] = React.useState('')
  const [signalBusy, setSignalBusy] = React.useState('')
  const [adoptState, setAdoptState] = React.useState(null)
  const keysRef = React.useRef({})

  const getDraft = (p) => ({ ...proposalDraft(p), ...(drafts[p.proposal_id] || {}) })
  const updateDraft = (p, patch) => setDrafts((current) => ({
    ...current,
    [p.proposal_id]: { ...proposalDraft(p), ...(current[p.proposal_id] || {}), ...patch },
  }))
  const clearKeys = (pid) => {
    for (const key of Object.keys(keysRef.current)) {
      if (key.startsWith(`${pid}:`)) delete keysRef.current[key]
    }
  }
  const clientIdFor = (pid, action, sig) => {
    const key = `${pid}:${action}:${sig}`
    if (!keysRef.current[key]) keysRef.current[key] = newWorkbenchClientId(`wb_${action}`)
    return keysRef.current[key]
  }
  const submitProposal = async (p, action, mode = 'quick') => {
    if (busyPid) return
    const d = getDraft(p)
    let body = { if_rev: p.rev }
    let sig = mode
    let successText = ''
    if (action === 'approve') {
      const isMerge = p.proposal_type === 'merge_into_existing'
      let targetRev = null
      if (isMerge) {
        const rawTargetRev = p.target && p.target.rev !== undefined && p.target.rev !== null
          ? p.target.rev
          : p.expected_target_rev
        if (typeof rawTargetRev === 'number' && Number.isInteger(rawTargetRev) && rawTargetRev >= 0) {
          targetRev = rawTargetRev
        } else {
          toast(t('缺少目标主题版本，请刷新后重试'), { error: true })
          return
        }
      }
      const applyUpdate = isMerge && mode === 'edit' && Boolean(d.applyCardUpdate)
      if (mode === 'edit') {
        if (!d.title.trim()) {
          toast(t('请填写标题'), { error: true })
          return
        }
        if (utf8Bytes(d.card) > 1500) {
          toast(t('状态卡不能超过 1500 字节'), { error: true })
          return
        }
        body = {
          if_rev: p.rev,
          draft_title: d.title,
          draft_gist: d.gist,
          draft_card_md: d.card,
          apply_card_update: applyUpdate,
          ...(isMerge ? { target_if_rev: targetRev } : {}),
        }
        sig = 'edit:' + JSON.stringify(body)
      } else {
        body = {
          if_rev: p.rev,
          apply_card_update: false,
          ...(isMerge ? { target_if_rev: targetRev } : {}),
        }
        if (isMerge) sig = `quick:t${targetRev}`
      }
      successText = isMerge
        ? (applyUpdate ? t('已采纳：已补证据并更新活文档') : t('已采纳：仅补证据（未改动活文档）'))
        : p.proposal_type === 'archive_stale' ? t('已采纳，已归档整理') : t('已采纳，已建立新主题')
    } else if (action === 'snooze') {
      successText = t('已暂缓 14 天')
    } else if (action === 'reject') {
      const reason = d.reasonCode || 'not_now'
      if (!PROPOSAL_REASONS.some(([key]) => key === reason)) {
        toast(t('请选择不需要的原因'), { error: true })
        return
      }
      body = { if_rev: p.rev, reason_code: reason, decision_note: d.note.trim() }
      sig = 'reject:' + reason + ':' + d.note.trim()
      successText = t('已标记为不需要')
    }
    const clientId = clientIdFor(p.proposal_id, action, sig)
    setBusyPid(p.proposal_id)
    setBusyAction(action + ':' + mode)
    const result = await workbenchProposalAction(p.proposal_id, action, { ...body, client_id: clientId }, successText)
    setBusyPid(null)
    setBusyAction('')
    if (result) clearKeys(p.proposal_id)
  }
  const fetchForSignal = async (signal, kind) => {
    if (signalBusy) return
    setSignalBusy(`${signal.id}:${kind}`)
    const detail = await fetchWorkbenchTopicForAction(signal.idea_no)
    setSignalBusy('')
    if (!detail) return
    if (kind === 'adopt') {
      const base = String(detail.living_card_md || detail.confirmed_state_md || '').trim()
      const line = `- ${String(signal.signal_text || '').trim()}`
      setAdoptState({ signal, rev: detail.rev, card: base ? `${base}\n${line}` : line })
      return
    }
    const clientId = newWorkbenchClientId('wb_ignore')
    await workbenchResolveSignal(signal.id, {
      action: 'dismiss',
      if_rev: detail.rev,
      client_id: clientId,
    }, t('已忽略这条线索'))
  }
  return (
    <div className="wb-pane">
      {wb.errors.proposals ? (
        <div className="wb-inline-error">
          <Icon name="alert" size={15} />
          <span>{wb.errors.proposals}</span>
          <Button size="sm" onClick={() => { refreshWorkbench({ quiet: true }).catch(() => {}) }}>{t('重试')}</Button>
        </div>
      ) : null}
      {wb.loadingSections.proposals && proposals.length === 0 ? <Spinner label={t('正在整理建议…')} /> : null}
      {!wb.loadingSections.proposals && proposals.length === 0 && !wb.errors.proposals ? (
        <div className="wb-empty">
          <strong>{t('暂无待审核建议')}</strong>
          <span>{t('有值得整理的灵感时，这里会出现建议。')}</span>
        </div>
      ) : null}
      <div className="wb-proposal-list">
        {proposals.map((p) => {
          const d = getDraft(p)
          const pid = p.proposal_id
          const busy = busyPid === pid
          const items = Array.isArray(p.items) ? p.items : []
          const shownItems = d.showAllItems ? items : items.slice(0, 2)
          const bytes = utf8Bytes(d.card)
          const summary = d.gist || (p.target && (p.target.gist || p.target.summary)) || ''
          const typeLabel = PROPOSAL_TYPE[p.proposal_type] || t('整理建议')
          const targetNo = p.target_idea_no || (p.target && p.target.idea_no) || ''
          const targetTitle = p.target && p.target.title ? p.target.title : ''
          return (
            <article className="wb-proposal-card" key={pid}>
              <div className="wb-card-top">
                <span className="wb-proposal-type">{t(typeLabel)}</span>
                {Number.isFinite(Number(p.confidence)) && p.confidence !== null && p.confidence !== '' ? (
                  <span className="wb-meta">{t('把握 {n}%', { n: Math.round(Math.max(0, Math.min(1, Number(p.confidence))) * 100) })}</span>
                ) : null}
                {p.expires_at ? <span className="wb-time">{t('到 {time}', { time: formatTime(p.expires_at, { short: true }) })}</span> : null}
              </div>
              <h3 className="wb-proposal-title">{d.title.trim() || t('未命名建议')}</h3>
              {p.rationale ? <p className="wb-proposal-rationale">{p.rationale}</p> : null}
              {summary ? (
                <div className="wb-proposal-summary">
                  <span className="wb-section-label">{t('摘要')}</span>
                  <p>{summary}</p>
                </div>
              ) : null}
              {p.proposal_type === 'merge_into_existing' && targetNo ? (
                <div className="wb-target-card">
                  <span>{t('并入目标')}</span>
                  <strong>{targetNo}</strong>
                  <span>{targetTitle}</span>
                </div>
              ) : null}
              <details className="wb-proposal-items">
                <summary>{t('关联灵感（{n} 条）', { n: items.length })}</summary>
                <div className="wb-proposal-items-body">
                  {items.length === 0 ? <p className="wb-muted">{t('没有关联的灵感。')}</p> : null}
                  {shownItems.map((item) => (
                    <div className="wb-proposal-item" key={item.spark_id || item.display_no}>
                      <p>{item.content}</p>
                      <small>{t(SOURCE_LABEL[item.source_type] || '其他来源')} · {formatTime(item.captured_at || item.source_occurred_at, { short: true })}</small>
                    </div>
                  ))}
                  {items.length > 2 ? (
                    <button type="button" className="wb-text-btn" onClick={() => updateDraft(p, { showAllItems: !d.showAllItems })}>
                      {d.showAllItems ? t('收起关联灵感') : t('查看全部 {n} 条', { n: items.length })}
                    </button>
                  ) : null}
                </div>
              </details>
              <div className="wb-proposal-actions">
                <Button size="sm" variant="primary" disabled={busy} onClick={() => submitProposal(p, 'approve', 'quick')}>
                  {busy && busyAction === 'approve:quick' ? t('采纳中…') : t('一键采纳')}
                </Button>
                <Button size="sm" disabled={busy} aria-expanded={d.editOpen} onClick={() => updateDraft(p, { editOpen: !d.editOpen, rejectOpen: false })}>
                  {t('微调后采纳')}
                </Button>
                <Button size="sm" disabled={busy} onClick={() => submitProposal(p, 'snooze', 'quick')}>
                  {busy && busyAction === 'snooze:quick' ? t('暂缓中…') : t('暂缓 14 天')}
                </Button>
                <Button size="sm" disabled={busy} aria-expanded={d.rejectOpen} onClick={() => updateDraft(p, { rejectOpen: !d.rejectOpen, editOpen: false })}>
                  {t('不需要')}
                </Button>
              </div>
              {d.editOpen ? (
                <div className="wb-proposal-edit">
                  <Field label={t('标题')}>
                    <input value={d.title} maxLength={200} onChange={(event) => updateDraft(p, { title: event.target.value })} />
                  </Field>
                  <Field label={t('摘要')}>
                    <textarea rows={2} value={d.gist} onChange={(event) => updateDraft(p, { gist: event.target.value })} />
                  </Field>
                  <label className="ip-field">
                    <span className="wb-field-row"><span className="ip-field-label">{t('状态卡草稿')}</span><ByteCounter value={d.card} /></span>
                    <textarea rows={5} value={d.card} className={bytes > 1500 ? 'is-over' : ''} onChange={(event) => updateDraft(p, { card: event.target.value })} />
                  </label>
                  {p.proposal_type === 'merge_into_existing' ? (
                    <label className="wb-check">
                      <input type="checkbox" checked={d.applyCardUpdate} onChange={(event) => updateDraft(p, { applyCardUpdate: event.target.checked })} />
                      <span>{t('同时更新主题状态卡（默认仅补证据，不改动活文档）')}</span>
                    </label>
                  ) : null}
                  <div className="wb-edit-actions">
                    <Button size="sm" variant="primary" disabled={busy || bytes > 1500} onClick={() => submitProposal(p, 'approve', 'edit')}>
                      {busy && busyAction === 'approve:edit' ? t('采纳中…') : t('确认微调并采纳')}
                    </Button>
                  </div>
                </div>
              ) : null}
              {d.rejectOpen ? (
                <div className="wb-proposal-reject">
                  <Field label={t('不需要的原因')}>
                    <select value={d.reasonCode} onChange={(event) => updateDraft(p, { reasonCode: event.target.value })}>
                      {PROPOSAL_REASONS.map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}
                    </select>
                  </Field>
                  <textarea rows={2} value={d.note} placeholder={t('补充说明（可选）')} onChange={(event) => updateDraft(p, { note: event.target.value })} />
                  <div className="wb-edit-actions">
                    <Button size="sm" disabled={busy} onClick={() => submitProposal(p, 'reject', 'quick')}>
                      {busy && busyAction === 'reject:quick' ? t('处理中…') : t('确认不需要')}
                    </Button>
                  </div>
                </div>
              ) : null}
            </article>
          )
        })}
      </div>
      {wb.proposalNextCursor ? (
        <div className="wb-more">
          <Button size="sm" onClick={() => { loadMoreWbProposals().catch(() => {}) }} disabled={wb.loadingSections.proposals}>
            {wb.loadingSections.proposals ? t('加载中…') : t('加载更多建议')}
          </Button>
        </div>
      ) : null}

      <div className="wb-queue-section">
        <div className="wb-queue-head">
          <h3>{t('待确认线索')}</h3>
          <span className="wb-meta">{queue.length}</span>
        </div>
        {wb.errors.queue ? (
          <div className="wb-inline-error">
            <Icon name="alert" size={15} />
            <span>{wb.errors.queue}</span>
            <Button size="sm" onClick={() => { refreshWorkbench({ quiet: true }).catch(() => {}) }}>{t('重试')}</Button>
          </div>
        ) : null}
        {!wb.loadingSections.queue && queue.length === 0 && !wb.errors.queue ? (
          <p className="wb-muted">{t('暂无待确认线索。')}</p>
        ) : null}
        <div className="wb-signal-list">
          {queue.map((signal) => {
            const busyKey = signalBusy.split(':')[0] === String(signal.id) ? signalBusy.split(':')[1] : ''
            return (
              <article className="wb-signal-card" key={signal.id}>
                <div className="wb-card-top">
                  <span className="wb-pill">{(signal.topic_title || t('未命名主题')).slice(0, 24)}</span>
                  <span className="wb-meta">{signal.idea_no}</span>
                </div>
                <p className="wb-signal-text">{signal.signal_text}</p>
                {signal.snippet && signal.snippet !== signal.signal_text ? <p className="wb-signal-snippet">{signal.snippet}</p> : null}
                <div className="wb-card-foot">
                  <span>{actorLabel(signal.source_actor)}</span>
                  <span>{formatTime(signal.created_at, { short: true })}</span>
                </div>
                <div className="wb-card-actions">
                  <Button size="sm" variant="primary" disabled={Boolean(signalBusy)} onClick={() => fetchForSignal(signal, 'adopt')}>
                    {busyKey === 'adopt' ? t('打开中…') : t('采纳')}
                  </Button>
                  <Button size="sm" disabled={Boolean(signalBusy)} onClick={() => fetchForSignal(signal, 'ignore')}>
                    {busyKey === 'ignore' ? t('处理中…') : t('忽略')}
                  </Button>
                </div>
              </article>
            )
          })}
        </div>
      </div>
      {adoptState ? <WbAdoptSignalDialog state={adoptState} onClose={() => setAdoptState(null)} /> : null}
    </div>
  )
}

/* ---------- 空态 / 降级 / 根组件 ---------- */

function WbSetupPane({ workspace, onOpenSettings }) {
  return (
    <div className="wb-state-pane">
      <span className="wb-state-icon"><Icon name="cloud" size={26} /></span>
      <h2>{t('这个空间还没有连接工作台')}</h2>
      <p>{t('配置对应空间的访问令牌，或读取本机已有的只读令牌文件，就能在这里直接整理。')}</p>
      <Button variant="primary" icon="settings" onClick={() => onOpenSettings(true)}>{t('去配置工作台')}</Button>
      <small>{workspace === 'core' ? t('个人空间（core）') : t('工作空间（work）')}</small>
    </div>
  )
}

function WbOfflinePane({ error, onRetry, onOpenSettings }) {
  return (
    <div className="wb-state-pane">
      <span className="wb-state-icon is-warn"><Icon name="alert" size={26} /></span>
      <h2>{t('暂时连不上工作台')}</h2>
      <p>{error || t('请检查网络后再试。')}</p>
      <div className="wb-state-actions">
        <Button variant="primary" icon="refresh" onClick={onRetry}>{t('重试')}</Button>
        <Button icon="settings" onClick={() => onOpenSettings(true)}>{t('检查设置')}</Button>
      </div>
      <small>{t('已经记下的内容不会丢；恢复连接后刷新即可。')}</small>
    </div>
  )
}

function WorkbenchWorkspace({ wb, clientEnv }) {
  const [tab, setTab] = React.useState('topics')
  const summary = wb.summary || {}
  const sparkPending = Number(summary.sparks && summary.sparks.pending) || 0
  const reviewPending = Number(summary.review_pending)
    || (Number(summary.proposals && summary.proposals.pending) || 0) + (Number(summary.signals && summary.signals.open) || 0)
  const tabs = [
    ['topics', t('正式主题')],
    ['sparks', t('随手灵感')],
    ['review', t('待审核')],
  ]
  return (
    <>
      <nav className="wb-tabs" role="tablist" aria-label={t('工作台分类')}>
        {tabs.map(([key, label]) => (
          <button
            type="button"
            role="tab"
            id={`wb-tab-${key}`}
            aria-selected={tab === key}
            aria-controls={`wb-panel-${key}`}
            key={key}
            className={`wb-tab ${tab === key ? 'is-on' : ''}`}
            onClick={() => setTab(key)}
          >
            <span>{label}</span>
            {key === 'sparks' && sparkPending > 0 ? <span className="wb-tab-badge">{sparkPending > 99 ? '99+' : sparkPending}</span> : null}
            {key === 'review' && reviewPending > 0 ? <span className="wb-tab-dot" aria-label={t('{n} 条待审核', { n: reviewPending })}>{reviewPending > 99 ? '99+' : reviewPending}</span> : null}
          </button>
        ))}
      </nav>
      <div className="wb-body" id={`wb-panel-${tab}`} role="tabpanel" aria-labelledby={`wb-tab-${tab}`}>
        {wb.error && wb.loaded ? (
          <div className="wb-offline-banner">
            <Icon name="alert" size={14} />
            <span>{wb.error}</span>
            <button type="button" onClick={() => { refreshWorkbench({ quiet: true }).catch(() => {}) }}>{t('刷新')}</button>
          </div>
        ) : null}
        {tab === 'topics' ? <WbTopicsTab clientEnv={clientEnv} /> : null}
        {tab === 'sparks' ? <WbSparksTab /> : null}
        {tab === 'review' ? <WbReviewTab /> : null}
      </div>
    </>
  )
}

export function WorkbenchApp({ SettingsDialog, clientEnv }) {
  useLang()
  const settings = useStore((s) => s.settings)
  const wb = useStore((s) => s.wb)
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [focusWorkbench, setFocusWorkbench] = React.useState(false)
  const bootedRef = React.useRef(false)
  const workspaces = settings && settings.cloud && settings.cloud.workspaces
  const configured = Boolean(workspaces && workspaces[wb.workspace] && workspaces[wb.workspace].hasToken)
  const configuredRef = React.useRef(configured)

  React.useEffect(() => {
    if (bootedRef.current) return
    bootedRef.current = true
    const w = settings && settings.cloud && settings.cloud.workspaces
    const coreOk = Boolean(w && w.core && w.core.hasToken)
    const workOk = Boolean(w && w.work && w.work.hasToken)
    const initial = coreOk || !workOk ? 'core' : 'work'
    bootWorkbench(initial).catch(() => {})
  }, [settings])

  React.useEffect(() => {
    const previous = configuredRef.current
    configuredRef.current = configured
    // 设置页刚保存好当前空间的令牌：自动重新拉一次，不让用户停在旧的“未配置”提示上。
    if (configured && !previous && !wb.loading) {
      switchWorkbench(wb.workspace).catch(() => {})
    }
  }, [configured, wb.workspace, wb.loading])

  const openSettings = (focus) => {
    setFocusWorkbench(Boolean(focus))
    setSettingsOpen(true)
  }
  const closeSettings = () => {
    setSettingsOpen(false)
    setFocusWorkbench(false)
  }
  let content = null
  if (!configured) {
    content = <WbSetupPane workspace={wb.workspace} onOpenSettings={openSettings} />
  } else if (wb.loading && !wb.loaded) {
    content = <div className="wb-loading-pane"><Spinner label={t('正在打开工作台…')} /></div>
  } else if (wb.error && !wb.loaded) {
    content = (
      <WbOfflinePane
        error={wb.error}
        onRetry={() => { switchWorkbench(wb.workspace).catch(() => {}) }}
        onOpenSettings={openSettings}
      />
    )
  } else {
    content = <WorkbenchWorkspace key={`${wb.workspace}:${wb.epoch}`} wb={wb} clientEnv={clientEnv} />
  }
  return (
    <div className="ip-root wb-root">
      <style>{css}</style>
      <WorkbenchTopbar wb={wb} settings={settings} onOpenSettings={openSettings} />
      {content}
      {settingsOpen ? <SettingsDialog onClose={closeSettings} focusWorkbench={focusWorkbench} /> : null}
      <Toast />
    </div>
  )
}

export function shouldUseWorkbench(settings) {
  return Boolean(settings && settings.mode === 'cloud' && hasWorkbenchAccess(settings))
}
