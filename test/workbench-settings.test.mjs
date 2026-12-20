// v0.4 工作台设置：默认基址、双空间令牌/文件、自动检测、公开视图无密钥。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  Settings,
  WORKBENCH_DEFAULT_BASE,
  defaultTokenFile,
  parseTokenText,
  publicSettings,
  publicSettingsResolved,
  resolveWorkspaceToken,
} from '../lib/settings.mjs'
import { assertPosixMode, cleanup, tempRoot } from './helpers.mjs'

async function withRoot(fn) {
  const root = await tempRoot('idea-pool-wb-settings')
  try {
    return await fn(root)
  } finally {
    await cleanup(root)
  }
}

test('工作台默认基址 + 手动令牌：落盘 600，公开视图只给 hasToken/hint/source', async () => {
  await withRoot(async (root) => {
    const settings = new Settings({ root, device: 'dsh-test' })
    const first = await settings.read()
    assert.equal(first.cloud.workbenchBase, WORKBENCH_DEFAULT_BASE)
    const token = 'ctx_core_manual_secret_abcd'
    await settings.update({
      cloud: {
        workbenchBase: 'https://Example.COM/ideas/api/v2/workbench///',
        workspaces: {
          core: { token: `  ${token}  ` },
          work: { tokenFile: 'C:/Users/test/.dsh/ideas-tokens/work-agent-rw.token' },
        },
      },
    })
    const saved = JSON.parse(await readFile(join(root, 'settings.json'), 'utf8'))
    assert.equal(saved.cloud.workbenchBase, 'https://example.com/ideas/api/v2/workbench')
    assert.equal(saved.cloud.workspaces.core.token, token)
    assert.equal(saved.cloud.workspaces.work.tokenFile, 'C:/Users/test/.dsh/ideas-tokens/work-agent-rw.token')
    assertPosixMode(await stat(join(root, 'settings.json')), 0o600, 'settings.json')
    const pub = publicSettings(saved)
    const text = JSON.stringify(pub)
    assert.equal(text.includes(token), false)
    assert.equal(text.includes('tokenFile'), false)
    assert.deepEqual(pub.cloud.workspaces.core, { hasToken: true, hint: 'abcd', source: 'manual' })
    assert.equal(pub.cloud.workspaces.work.source, 'file')
    assert.equal(pub.cloud.workspaces.work.hasToken, false)
  })
})

test('令牌更新/清除与文件切换：手填与文件互斥，clear 优先', async () => {
  await withRoot(async (root) => {
    const settings = new Settings({ root, device: 'dsh-test' })
    await settings.update({ cloud: { workspaces: { core: { token: 'ctx_first_token_1111' } } } })
    let saved = await settings.read()
    assert.equal(saved.cloud.workspaces.core.token, 'ctx_first_token_1111')
    // 非空 tokenFile 会清空手填 token
    await settings.update({ cloud: { workspaces: { core: { tokenFile: '/tmp/core.token' } } } })
    saved = await settings.read()
    assert.equal(saved.cloud.workspaces.core.token, '')
    assert.equal(saved.cloud.workspaces.core.tokenFile, '/tmp/core.token')
    // 非空 token 会清空 tokenFile
    await settings.update({ cloud: { workspaces: { core: { token: 'ctx_second_token_2222' } } } })
    saved = await settings.read()
    assert.equal(saved.cloud.workspaces.core.token, 'ctx_second_token_2222')
    assert.equal(saved.cloud.workspaces.core.tokenFile, '')
    await settings.update({ cloud: { workspaces: { core: { clearToken: true, token: 'ctx_ignored' } } } })
    assert.equal((await settings.read()).cloud.workspaces.core.token, '')
    await settings.update({ cloud: { workspaces: { core: { tokenFile: '/tmp/core.token' } } } })
    await settings.update({ cloud: { workspaces: { core: { clearTokenFile: true } } } })
    assert.equal((await settings.read()).cloud.workspaces.core.tokenFile, '')
  })
})

test('令牌文件：解析 token= 行/裸令牌；auto/file 两级来源；不泄漏令牌与路径', async () => {
  await withRoot(async (root) => {
    const home = join(root, 'home')
    await writeFile(join(root, 'unused'), '')
    await import('node:fs/promises').then(({ mkdir }) => mkdir(join(home, 'ideas-tokens'), { recursive: true }))
    const coreToken = 'ctx_core_from_file_secret_beef'
    const workToken = 'ctx_work_from_file_secret_cafe'
    await writeFile(
      join(home, 'ideas-tokens', 'core-agent-rw.token'),
      `label=core-agent-rw\nworkspaces=core\ntoken=${coreToken}\n`,
    )
    await writeFile(join(root, 'custom-work.token'), `${workToken}\n`)
    const settings = new Settings({ root, device: 'dsh-test' })
    await settings.update({ cloud: { workspaces: { work: { tokenFile: join(root, 'custom-work.token') } } } })
    const value = await settings.read()
    const env = { DSH_HOME: home }
    assert.equal(defaultTokenFile('core', env), join(home, 'ideas-tokens', 'core-agent-rw.token'))
    assert.equal(parseTokenText(`a=b\ntoken = ${coreToken}\n`), coreToken)
    assert.equal(parseTokenText(`${workToken}\n`), workToken)
    assert.equal(parseTokenText('label=x\nprefix=ctx_123\n'), '')

    const core = await resolveWorkspaceToken(value, 'core', { env })
    assert.deepEqual(core, { token: coreToken, hint: 'beef', source: 'auto' })
    const work = await resolveWorkspaceToken(value, 'work', { env })
    assert.deepEqual(work, { token: workToken, hint: 'cafe', source: 'file' })

    const pub = await publicSettingsResolved(value, { env })
    const serialized = JSON.stringify(pub)
    assert.equal(serialized.includes(coreToken), false)
    assert.equal(serialized.includes(workToken), false)
    assert.equal(serialized.includes('custom-work.token'), false)
    assert.equal(serialized.includes('ideas-tokens'), false)
    assert.deepEqual(pub.cloud.workspaces.core, { hasToken: true, hint: 'beef', source: 'auto' })
    assert.deepEqual(pub.cloud.workspaces.work, { hasToken: true, hint: 'cafe', source: 'file' })
  })
})

test('令牌文件缺失/空：hasToken=false，仍只返回安全字段；非法 patch 400 不落盘', async () => {
  await withRoot(async (root) => {
    const settings = new Settings({ root, device: 'dsh-test' })
    await settings.update({ cloud: { workspaces: { work: { tokenFile: join(root, 'missing.token') } } } })
    const resolved = await publicSettingsResolved(await settings.read(), { env: { DSH_HOME: join(root, 'empty-home') } })
    assert.deepEqual(resolved.cloud.workspaces.work, { hasToken: false, hint: '', source: 'file' })
    assert.equal(resolved.cloud.workspaces.core.source, 'auto')
    assert.equal(JSON.stringify(resolved).includes('missing.token'), false)
    for (const patch of [
      { cloud: { workbenchBase: 'ftp://bad' } },
      { cloud: { workbenchBase: 'not-a-url' } },
      { cloud: { workspaces: { core: { token: 'a\nb' } } } },
      { cloud: { workspaces: { core: { token: 12 } } } },
      { cloud: { workspaces: { core: { token: 'ctx_a', tokenFile: '/tmp/a' } } } },
      { cloud: { workspaces: { core: { clearToken: 1 } } } },
      { cloud: { workspaces: 'bad' } },
    ]) {
      await assert.rejects(settings.update(patch), (err) => err.status === 400)
    }
  })
})
