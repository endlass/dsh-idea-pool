// v0.4 界面契约的静态护栏：三栏关键控件、切空间取消/代次、无 prompt、主题 token。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const read = (path) => readFile(new URL(path, root), 'utf8')

test('package：0.4.1 且 engines.dsh 保持 <1.0.0（兼容线不变）', async () => {
  const pkg = JSON.parse(await read('package.json'))
  assert.equal(pkg.version, '0.4.1')
  assert.equal(pkg.engines.dsh, '>=0.2.2-rc.1 <1.0.0')
})

test('三栏 UI：空间胶囊 / 正式主题 / 随手灵感 / 待审核 / 清爽提案四按钮均在源码', async () => {
  const ui = await read('client/workbench.jsx')
  for (const text of [
    '个人', '工作', '正式主题', '随手灵感', '待审核', // 基础结构
    '搜索正式主题…', '推进到当前会话', '当前状态卡', // 正式主题
    '随手记一句，回车收下…', '转为正式主题', '并入已有主题', '归档', '历史收件箱', // 随手灵感
    '一键采纳', '微调后采纳', '暂缓 14 天', '不需要', '关联灵感', '待确认线索', // 提案与线索
    '/ 1500 字节', // 字节计数
  ]) {
    assert.equal(ui.includes(text), true, `缺少界面文案：${text}`)
  }
  assert.equal(/window\.prompt\s*\(/.test(ui), false, '工作台界面不得使用 window.prompt')
  assert.equal(ui.includes('<Dialog'), true)
  assert.equal(ui.includes("import css from './styles.css'"), true, '工作台入口必须引入 styles.css')
  assert.equal(ui.includes('<style>{css}</style>'), true, 'WorkbenchApp 必须挂载 <style>{css}</style>，否则切入三栏后整页无样式')
  assert.equal(ui.includes('target_if_rev: targetRev'), true, 'merge_into_existing 审批必须透传 target_if_rev 以兼容 Sprint 4 Phase A')
  assert.equal(ui.includes("'agent_harvest'"), true, '来源映射应包含 agent_harvest')
  assert.equal(ui.includes("moved: '已移至他处'"), true, '状态映射应包含 moved')
  assert.equal(ui.includes('已采纳：仅补证据（未改动活文档）'), true, '默认并入审批不得误报为已更新活文档')
})

test('工作台状态：AbortController + 请求代次 + 丢弃迟到响应 + 切空间清空草稿/详情', async () => {
  const store = await read('client/store.js')
  assert.equal(store.includes('new AbortController()'), true)
  assert.equal(store.includes('wbController?.abort()'), true)
  assert.equal(store.includes('wbGen += 1'), true)
  assert.equal(store.includes('gen !== wbGen'), true)
  assert.equal(store.includes('topicDetail: null'), true)
  assert.equal(store.includes('sparkFilter: { status: \'raw\'') || store.includes("sparkFilter: { status: 'raw'"), true)
})

test('样式：三栏只用主题 token，工作台不引入横向滚动条', async () => {
  const css = await read('client/styles.css')
  const start = css.indexOf('v0.4 云端三栏工作台')
  const wbCss = start >= 0 ? css.slice(start) : ''
  assert.equal(wbCss.length > 1000, true)
  assert.equal(wbCss.includes('overflow-x: auto'), false)
  assert.equal(wbCss.includes('var(--ip-'), true)
  assert.equal(wbCss.includes('overflow-wrap: anywhere'), true)
  assert.equal(wbCss.includes('@media (prefers-color-scheme: dark)'), false, '颜色应跟随宿主主题 token，不写死明暗分支')
})
