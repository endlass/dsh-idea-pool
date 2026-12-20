/**
 * 灵感池设置：$DSH_HOME/idea-pool/settings.json。
 *
 * v0.2 起支持运行模式（local / cloud）与云端配置：
 *   { device, mode, cloud: { base, apiKey } }
 * 文件权限 600；apiKey 只落盘、永不回传，publicSettings() 只给 hasKey 与末四位 keyHint。
 * 契约见 CONTRACT.md §11.1。
 */
import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  CLOUD_DEFAULT_BASE,
  MAX_API_KEY_LENGTH,
  MAX_CLOUD_BASE_LENGTH,
  MAX_DEVICE_LENGTH,
  MAX_TOKEN_FILE_LENGTH,
  MAX_WORKBENCH_TOKEN_LENGTH,
  MODES,
  WORKBENCH_DEFAULT_BASE,
  WORKBENCH_WORKSPACES,
  defaultDevice,
  isPlainObject,
  normalizeCloudBase,
  normalizeSettingsPatch,
  normalizeWorkbenchBase,
} from './contract.mjs'

export { CLOUD_DEFAULT_BASE, WORKBENCH_DEFAULT_BASE }

/** 默认设置（首次访问、文件缺失、旧版本迁移时用）。 */
export function defaultSettings(device = defaultDevice()) {
  return {
    device,
    mode: 'local',
    cloud: {
      base: CLOUD_DEFAULT_BASE,
      apiKey: '',
      workbenchBase: WORKBENCH_DEFAULT_BASE,
      workspaces: {
        core: { token: '', tokenFile: '' },
        work: { token: '', tokenFile: '' },
      },
    },
  }
}

/** 密钥末四位提示；没有密钥时为空串。 */
export function cloudKeyHint(apiKey) {
  return typeof apiKey === 'string' && apiKey.length > 0 ? apiKey.slice(-4) : ''
}

/** 默认只读令牌文件位置（自动检测用）：$DSH_HOME/ideas-tokens/<space>-agent-rw.token。 */
export function defaultTokenFile(workspace, envOrOptions = process.env) {
  if (!WORKBENCH_WORKSPACES.includes(workspace)) return ''
  const isOptions = envOrOptions && typeof envOrOptions === 'object'
    && (Object.hasOwn(envOrOptions, 'home') || Object.hasOwn(envOrOptions, 'env'))
  const env = isOptions ? envOrOptions.env : envOrOptions
  const home = (isOptions ? envOrOptions.home : '') || env?.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'ideas-tokens', `${workspace}-agent-rw.token`)
}

/**
 * 令牌文件既可能是裸令牌，也可能是 `key=value` 文本（本机现有文件为后者，含
 * label/role/workspaces/prefix 等元数据行）。只取 `token=` 的值；只有单行裸令牌
 * 时才退回整段。永不把元数据或文件内容回传。
 */
export function parseTokenText(text) {
  const raw = typeof text === 'string' ? text : ''
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const values = []
  for (const line of lines) {
    const match = /^token\s*=\s*(.+)$/i.exec(line)
    if (match) values.push(match[1].trim())
  }
  if (values.length === 1) return values[0]
  if (values.length > 1) return ''
  if (lines.length === 1 && !/\s/.test(lines[0])) return lines[0]
  return ''
}

/**
 * 解析某空间当前生效的工作台令牌（只在 Host 内使用，调用方不得回传）。
 * 手填 token 优先；否则读 tokenFile；两者都没配时自动找 ~/.dsh/ideas-tokens/ 对应文件。
 * @returns {Promise<{token:string,hint:string,source:'manual'|'file'|'auto'}>}
 */
export async function resolveWorkspaceToken(settings, workspace, { env = process.env, home = '' } = {}) {
  if (!WORKBENCH_WORKSPACES.includes(workspace)) {
    return { token: '', hint: '', source: 'auto' }
  }
  const row = settings?.cloud?.workspaces?.[workspace] || {}
  const manual = typeof row.token === 'string' ? row.token.trim() : ''
  if (manual) return { token: manual, hint: cloudKeyHint(manual), source: 'manual' }
  const configured = typeof row.tokenFile === 'string' ? row.tokenFile.trim() : ''
  const autoHome = env?.DSH_HOME || home
  const file = configured || (autoHome
    ? join(autoHome, 'ideas-tokens', `${workspace}-agent-rw.token`)
    : defaultTokenFile(workspace, env))
  const source = configured ? 'file' : 'auto'
  try {
    const token = parseTokenText(await readFile(file, 'utf8')).trim()
    if (token && !/\s/.test(token) && token.length <= MAX_WORKBENCH_TOKEN_LENGTH) {
      return { token, hint: cloudKeyHint(token), source }
    }
  } catch {
    // 文件缺失/不可读：按未配置降级；绝不把路径或异常细节回传前端
  }
  return { token: '', hint: '', source }
}

/**
 * settings.json 读写。写入走 tmp + rename，权限 600；读时顺手把非 600 的文件修回来。
 */
export class Settings {
  /**
   * @param {object} options
   * @param {string} options.root - 数据目录（与 state.json 同一个 idea-pool 目录）。
   * @param {string} [options.device] - 文件缺失时的默认设备名。
   */
  constructor({ root, device = defaultDevice(), tokenHome = '' } = {}) {
    this.root = root
    this.file = join(root, 'settings.json')
    this.device = device
    // 生产 root 为 <DSH_HOME>/idea-pool，父目录即令牌自动检测根；测试临时目录也不会误读真实 home。
    this.tokenHome = tokenHome || (root ? dirname(root) : '')
    this.value = null
  }

  async ensureRoot() {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    await chmod(this.root, 0o700).catch(() => {})
  }

  /**
   * 静默清洗：坏字段回默认值；v0.1 的 cloud.hasKey/空 base 迁移成 v0.2 形态。
   * @param {unknown} saved
   */
  sanitize(saved) {
    const next = defaultSettings(this.device)
    if (!isPlainObject(saved)) return next
    if (typeof saved.device === 'string' && saved.device.trim()) {
      next.device = saved.device.trim().slice(0, MAX_DEVICE_LENGTH)
    }
    if (MODES.includes(saved.mode)) next.mode = saved.mode
    if (isPlainObject(saved.cloud)) {
      const base = normalizeCloudBase(saved.cloud.base)
      if (base) next.cloud.base = base
      if (typeof saved.cloud.apiKey === 'string') {
        next.cloud.apiKey = saved.cloud.apiKey.trim().slice(0, MAX_API_KEY_LENGTH)
      }
      const workbenchBase = normalizeWorkbenchBase(saved.cloud.workbenchBase)
      if (workbenchBase) next.cloud.workbenchBase = workbenchBase
      if (isPlainObject(saved.cloud.workspaces)) {
        for (const workspace of WORKBENCH_WORKSPACES) {
          const row = saved.cloud.workspaces[workspace]
          if (!isPlainObject(row)) continue
          if (typeof row.token === 'string') {
            const token = row.token.trim()
            if (token && token.length <= MAX_WORKBENCH_TOKEN_LENGTH && !/[\r\n]/.test(token)) {
              next.cloud.workspaces[workspace].token = token
            }
          }
          if (typeof row.tokenFile === 'string') {
            const tokenFile = row.tokenFile.trim()
            if (tokenFile && tokenFile.length <= MAX_TOKEN_FILE_LENGTH && !/[\r\n]/.test(tokenFile)) {
              next.cloud.workspaces[workspace].tokenFile = tokenFile
            }
          }
          // 旧数据若同时含两者，明确以手填令牌为准，避免误用别的文件。
          if (next.cloud.workspaces[workspace].token) next.cloud.workspaces[workspace].tokenFile = ''
        }
      }
    }
    return next
  }

  /** 每次读文件：桌面版和 Web 版可能同时运行。 */
  async read() {
    let saved = null
    try {
      saved = JSON.parse(await readFile(this.file, 'utf8'))
    } catch (err) {
      if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err
      saved = null
    }
    this.value = this.sanitize(saved)
    // 存在时也保证 600
    try {
      const info = await stat(this.file)
      if ((info.mode & 0o777) !== 0o600) await chmod(this.file, 0o600).catch(() => {})
    } catch {
      // 文件不存在：读默认值即可
    }
    return this.value
  }

  /**
   * 合并更新：{ device?, mode?, cloud?: { base?, apiKey?, clearKey? } }。
   * 校验失败抛 400；写入 600；返回内部设置（含 apiKey，调用方不得回传）。
   */
  async update(patch) {
    const normalized = normalizeSettingsPatch(patch)
    const current = await this.read()
    const next = {
      device: current.device,
      mode: current.mode,
      cloud: {
        base: current.cloud.base,
        apiKey: current.cloud.apiKey,
        workbenchBase: current.cloud.workbenchBase,
        workspaces: {
          core: { ...current.cloud.workspaces.core },
          work: { ...current.cloud.workspaces.work },
        },
      },
    }
    if (normalized.device !== undefined) next.device = normalized.device
    if (normalized.mode !== undefined) next.mode = normalized.mode
    if (normalized.cloud !== undefined) {
      if (normalized.cloud.base !== undefined) next.cloud.base = normalized.cloud.base
      if (normalized.cloud.apiKey !== undefined) next.cloud.apiKey = normalized.cloud.apiKey
      // clearKey 优先于同一次请求里的 apiKey
      if (normalized.cloud.clearKey === true) next.cloud.apiKey = ''
      if (normalized.cloud.workbenchBase !== undefined) next.cloud.workbenchBase = normalized.cloud.workbenchBase
      if (normalized.cloud.workspaces !== undefined) {
        for (const workspace of WORKBENCH_WORKSPACES) {
          const row = normalized.cloud.workspaces[workspace]
          if (!row) continue
          const target = next.cloud.workspaces[workspace]
          if (row.token !== undefined) {
            target.token = row.token
            target.tokenFile = ''
          }
          if (row.clearToken === true) target.token = ''
          if (row.tokenFile !== undefined) {
            target.tokenFile = row.tokenFile
            target.token = ''
          }
          if (row.clearTokenFile === true) target.tokenFile = ''
        }
      }
    }
    if (typeof next.cloud.base !== 'string' || next.cloud.base.length > MAX_CLOUD_BASE_LENGTH) {
      next.cloud.base = CLOUD_DEFAULT_BASE
    }
    if (!normalizeWorkbenchBase(next.cloud.workbenchBase)) {
      next.cloud.workbenchBase = WORKBENCH_DEFAULT_BASE
    }
    await this.ensureRoot()
    const tmp = `${this.file}.${process.pid}.tmp`
    try {
      await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
      await chmod(tmp, 0o600)
      await rename(tmp, this.file)
    } catch (err) {
      await unlink(tmp).catch(() => {})
      throw err
    }
    await chmod(this.file, 0o600).catch(() => {})
    this.value = next
    return next
  }
}

/**
 * 发给浏览器/工具的公开设置：没有 apiKey，只有 hasKey 与 keyHint（契约 §11.1）。
 * storagePath 由 IdeaService 按当前模式补上（local 才有）。
 */
export function publicSettings(settings) {
  const value = settings ?? defaultSettings()
  const apiKey = typeof value.cloud?.apiKey === 'string' ? value.cloud.apiKey : ''
  const base = normalizeCloudBase(value.cloud?.base) ?? CLOUD_DEFAULT_BASE
  const workbenchBase = normalizeWorkbenchBase(value.cloud?.workbenchBase) ?? WORKBENCH_DEFAULT_BASE
  const workspaces = {}
  for (const workspace of WORKBENCH_WORKSPACES) {
    const row = value.cloud?.workspaces?.[workspace] || {}
    const token = typeof row.token === 'string' ? row.token : ''
    workspaces[workspace] = {
      hasToken: token.length > 0,
      hint: cloudKeyHint(token),
      source: token ? 'manual' : (row.tokenFile ? 'file' : 'auto'),
    }
  }
  return {
    device: value.device,
    mode: MODES.includes(value.mode) ? value.mode : 'local',
    cloud: {
      base,
      hasKey: apiKey.length > 0,
      keyHint: cloudKeyHint(apiKey),
      workbenchBase,
      // 这里只描述“来源/是否可用/末四位”；绝不返回 token 或 tokenFile 内容。
      workspaces,
    },
  }
}

/**
 * 异步公开设置：在 sync 形状上补上文件令牌的可用性（只读文件判定，不返回值）。
 * /api/settings 与 UI 引导使用这个版本。
 */
export async function publicSettingsResolved(settings, { env = process.env, home = '' } = {}) {
  const base = publicSettings(settings)
  for (const workspace of WORKBENCH_WORKSPACES) {
    const resolved = await resolveWorkspaceToken(settings ?? defaultSettings(), workspace, { env, home })
    base.cloud.workspaces[workspace] = {
      hasToken: Boolean(resolved.token),
      hint: resolved.token ? resolved.hint : '',
      source: resolved.source,
    }
  }
  return base
}
