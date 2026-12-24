/**
 * dsh-idea-pool：Host 半片。
 *
 * - /idea-pool/* 前缀路由（Node 原生 req/res）：本机 state.json 的 HTTP 接口；
 * - idea_pool agent 工具：与 UI 走同一个 IdeaService；
 * - 两个注册都用 ctx.effect 包起来，插件卸载/重载时自动摘掉。
 *
 * 契约见 CONTRACT.md；Host 只 import Node 内置模块，不 import 任何 @deepseek-ai/*。
 */
import { IdeaService } from './lib/service.mjs'
import { Settings } from './lib/settings.mjs'
import { LocalStore, ideaPoolRoot } from './lib/store-local.mjs'
import { createRouteHandler } from './lib/routes.mjs'
import { createToolDefinition } from './lib/tools.mjs'

export const name = 'dsh-idea-pool'
export const inject = ['webServer', 'connection', 'tools']

export function apply(ctx) {
  const root = ideaPoolRoot()
  const store = new LocalStore({ root })
  const settings = new Settings({ root, device: store.device })
  const service = new IdeaService({ store, settings })

  // DSH 0.3 公开契约：`connection.admit(request)` 内部读 `connection.authentication`。
  // Cordis 的 Service 代理会把这次属性读取归到**调用方 fiber** 的 inject 上，所以直接在
  // 只注入 connection 的 ctx 里调用会抛 "cannot get property ... without inject"（实测）。
  // 这里显式建一个注入 connection.authentication 的子上下文专供鉴权；
  // 0.2.x 没有这个服务，子上下文永不加载，admissionCtx 保持原 ctx（旧行为不变）。
  let admissionCtx = ctx
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection:authentication'], (authed) => {
      admissionCtx = authed
      return () => {
        admissionCtx = ctx
      }
    })
  }
  const handler = createRouteHandler({ ctx, service, admissionContext: () => admissionCtx })

  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: '/idea-pool', handler }),
    'dsh-idea-pool routes',
  )
  ctx.effect(() => ctx.tools.register(createToolDefinition({ service })), 'dsh-idea-pool tool')
}
