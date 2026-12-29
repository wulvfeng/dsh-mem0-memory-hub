/**
 * Simulated interactive UI smoke test for plugin/client.cjs.
 *
 * Mounts exported components (Settings, GraphView, MemoryPanel, AddDialog,
 * PageView, TranscriptView, MemoryDrawer) with a lightweight React hook &
 * VDOM harness and verifies real click/toggle interactions against mock API
 * endpoints without needing a browser or DSH runtime.
 *
 *   node plugin/selftest_ui_smoke.mjs
 */
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const failures = []
function check(name, cond, detail) {
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''))
  if (!cond) failures.push(name)
}

// --- lightweight React + DOM + fetch harness ---------------------------
function createReactHarness() {
  const instances = new Map()
  let pendingEffects = []
  let activeInst = null
  let hookCursor = 0
  let rootSpec = null
  let currentTree = null
  let onRerender = null

  function depsChanged(prev, next) {
    if (!prev || !next) return true
    if (prev.length !== next.length) return true
    for (let i = 0; i < prev.length; i++) {
      if (!Object.is(prev[i], next[i])) return true
    }
    return false
  }

  function getInst(pathKey, fn) {
    let inst = instances.get(pathKey)
    if (!inst || inst.fn !== fn) {
      inst = { pathKey, fn, hooks: [], cleanups: [] }
      instances.set(pathKey, inst)
    }
    return inst
  }

  function useState(initial) {
    const inst = activeInst
    const idx = hookCursor++
    if (!(idx in inst.hooks)) {
      inst.hooks[idx] = { kind: 'state', value: typeof initial === 'function' ? initial() : initial }
    }
    const slot = inst.hooks[idx]
    const setState = (next) => {
      const val = typeof next === 'function' ? next(slot.value) : next
      if (!Object.is(slot.value, val)) {
        slot.value = val
        scheduleRender()
      }
    }
    return [slot.value, setState]
  }

  function useRef(initial) {
    const inst = activeInst
    const idx = hookCursor++
    if (!(idx in inst.hooks)) inst.hooks[idx] = { kind: 'ref', ref: { current: initial } }
    return inst.hooks[idx].ref
  }

  function useMemo(factory, deps) {
    const inst = activeInst
    const idx = hookCursor++
    const prev = inst.hooks[idx]
    if (!prev || depsChanged(prev.deps, deps)) {
      const value = factory()
      inst.hooks[idx] = { kind: 'memo', deps: deps ? deps.slice() : null, value }
      return value
    }
    return prev.value
  }

  function useCallback(fn, deps) {
    return useMemo(() => fn, deps)
  }

  function useEffect(effect, deps) {
    const inst = activeInst
    const idx = hookCursor++
    const prev = inst.hooks[idx]
    if (!prev || depsChanged(prev.deps, deps)) {
      const slot = prev || { kind: 'effect', cleanup: null, deps: null }
      slot.deps = deps ? deps.slice() : null
      inst.hooks[idx] = slot
      pendingEffects.push(() => {
        if (typeof slot.cleanup === 'function') {
          try { slot.cleanup() } catch {} 
        }
        const c = effect()
        slot.cleanup = typeof c === 'function' ? c : null
      })
    }
  }

  function createElement(type, props, ...children) {
    const flat = []
    const pushChild = (c) => {
      if (Array.isArray(c)) c.forEach(pushChild)
      else if (c !== null && c !== undefined && c !== false && c !== true) flat.push(c)
    }
    children.forEach(pushChild)
    return { type, props: Object.assign({}, props || {}, { children: flat }) }
  }

  function expand(node, pathKey, seenPaths) {
    if (node === null || node === undefined || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map((c, i) => expand(c, pathKey + '.' + i, seenPaths))
    if (typeof node.type === 'function') {
      const key = pathKey + '/' + (node.type.name || 'fn') + (node.props?.key != null ? ':' + node.props.key : '')
      seenPaths.add(key)
      const inst = getInst(key, node.type)
      const prevInst = activeInst
      const prevCursor = hookCursor
      activeInst = inst
      hookCursor = 0
      let rendered
      try {
        rendered = node.type(node.props || {})
      } finally {
        activeInst = prevInst
        hookCursor = prevCursor
      }
      return expand(rendered, key, seenPaths)
    }
    const outChildren = (node.props?.children || []).map((c, i) => expand(c, pathKey + '.' + String(node.type) + '[' + i + ']', seenPaths))
    return { type: node.type, props: Object.assign({}, node.props, { children: outChildren }) }
  }

  function renderSync() {
    if (!rootSpec) return null
    pendingEffects = []
    const seen = new Set()
    currentTree = expand(createElement(rootSpec.Comp, rootSpec.props), 'root', seen)
    for (const [k, inst] of instances.entries()) {
      if (!seen.has(k)) {
        for (const h of inst.hooks) {
          if (h && typeof h.cleanup === 'function') {
            try { h.cleanup() } catch {} 
          }
        }
        instances.delete(k)
      }
    }
    const effects = pendingEffects.slice()
    pendingEffects = []
    for (const run of effects) run()
    if (onRerender) onRerender(currentTree)
    return currentTree
  }

  let queued = false
  function scheduleRender() {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      renderSync()
    })
  }

  function mount(Comp, props) {
    instances.clear()
    rootSpec = { Comp, props }
    return renderSync()
  }

  function unmount() {
    rootSpec = null
    for (const inst of instances.values()) {
      for (const h of inst.hooks) {
        if (h && typeof h.cleanup === 'function') {
          try { h.cleanup() } catch {} 
        }
      }
    }
    instances.clear()
  }

  return {
    react: { createElement, useState, useEffect, useLayoutEffect: useEffect, useCallback, useMemo, useRef },
    mount,
    unmount,
    tree: () => currentTree,
    rerender: renderSync,
  }
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.props?.children || [])
}

function findAll(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { node.forEach((n) => findAll(n, pred, out)); return out }
  if (pred(node)) out.push(node)
  for (const c of (node.props?.children || [])) findAll(c, pred, out)
  return out
}

async function flush(ms = 15) {
  await new Promise((r) => setTimeout(r, ms))
}

// --- setup global shims & mock fetch -----------------------------------
const harness = createReactHarness()
const requests = []
const apiState = {
  settings: { ok: true, policy: 'delete', autoAgentNote: false, autoInject: true, preStepRecall: true, wikiDistill: true, sessions: {} },
  storage: { ok: true, backend: 'wiki', vault: 'C:\\mock\\data\\wiki', hybridVector: false, migration: { migrated: 0 }, pipMirror: 'auto', pipIndexUrl: '', mem0Deps: { ready: false, status: 'idle', missing: ['mem0', 'qdrant_client', 'openai'], error: '' } },
  embedReady: false,
  mem0DepsReady: false,
  mem0InstallFail: false,
  graphConfig: { layout: 'force', limit: 120, hops: 2, showOrphans: true, edges: { links: true, tags: true, hierarchy: true, similar: false } },
}

globalThis.fetch = async (url, init = {}) => {
  const method = String(init.method || 'GET').toUpperCase()
  const path = String(url).replace(/^\/mem0\/api/, '')
  const body = init.body ? JSON.parse(init.body) : null
  requests.push({ method, path, body })
  const reply = (doc, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(doc),
  })
  if (path === '/settings' && method === 'GET') return reply(apiState.settings)
  if (path === '/settings' && method === 'POST') {
    if (body.policy !== undefined) apiState.settings.policy = body.policy
    if (body.autoAgentNote !== undefined) apiState.settings.autoAgentNote = body.autoAgentNote
    if (body.autoInject !== undefined) apiState.settings.autoInject = body.autoInject
    if (body.preStepRecall !== undefined) apiState.settings.preStepRecall = body.preStepRecall
    if (body.wikiDistill !== undefined) apiState.settings.wikiDistill = body.wikiDistill
    return reply(Object.assign({ ok: true }, apiState.settings))
  }
  if (path === '/storage' && method === 'GET') return reply(apiState.storage)
  if (path.startsWith('/deps/status')) {
    return reply({
      ok: true,
      pipMirror: apiState.storage.pipMirror || 'auto',
      pipIndexUrl: apiState.storage.pipIndexUrl || '',
      mem0: apiState.mem0DepsReady
        ? { ready: true, status: 'ready', missing: [], error: '' }
        : (apiState.mem0InstallFail
            ? { ready: false, status: 'failed', missing: ['mem0', 'qdrant_client'], error: '[清华大学镜像源] ReadTimeoutError' }
            : { ready: false, status: 'idle', missing: ['mem0', 'qdrant_client', 'openai'], error: '' }),
    })
  }
  if (path === '/deps/install' && method === 'POST') {
    if (body && body.mirror) apiState.storage.pipMirror = body.mirror
    if (apiState.mem0InstallFail) {
      apiState.mem0DepsReady = false
      return reply({ ok: true, backend: 'mem0', mem0: { ready: false, status: 'failed', missing: ['mem0'], error: '[清华大学镜像源] ReadTimeoutError' } })
    }
    apiState.mem0DepsReady = true
    apiState.storage.mem0Deps = { ready: true, status: 'ready', missing: [], error: '' }
    return reply({ ok: true, backend: 'mem0', mem0: { ready: true, status: 'ready', missing: [], error: '' } })
  }
  if (path === '/storage' && method === 'POST') {
    if (apiState.storageSwitchDelayMs > 0 && body.backend) {
      await new Promise((r) => setTimeout(r, apiState.storageSwitchDelayMs))
    }
    if (body.backend) apiState.storage.backend = body.backend
    if (body.hybridVector !== undefined) apiState.storage.hybridVector = Boolean(body.hybridVector)
    return reply(Object.assign({ ok: true }, apiState.storage))
  }
  if (path.startsWith('/embed/status')) {
    const isProbe = path.includes('probe=1')
    if (apiState.embedReady) {
      return reply({ ok: true, skipped: false, backend: apiState.storage.backend, hybridVector: apiState.storage.hybridVector, model: 'bge-m3', candidates: [{ ok: true, provider: 'ollama', dims: 1024 }] })
    }
    if (isProbe || apiState.storage.hybridVector || apiState.storage.backend === 'mem0') {
      return reply({ ok: false, skipped: false, backend: apiState.storage.backend, hybridVector: apiState.storage.hybridVector, model: 'bge-m3', candidates: [], needsConfig: true })
    }
    return reply({ ok: false, skipped: true, backend: apiState.storage.backend, hybridVector: false, model: 'bge-m3', candidates: [] })
  }
  if (path === '/current') return reply({ ok: true, session: 'sess-ui-1' })
  if (path.startsWith('/persona')) return reply({ ok: true, text: '' })
  if (path.startsWith('/session-config')) return reply({ ok: true, session: 'sess-ui-1', persona: 'helper', instructions: '', autoCapture: true })
  if (path.startsWith('/list')) return reply({ ok: true, results: [{ id: 'm1', memory: 'test memory', scope: 'project', about: 'user', project: 'demo', created_at: '2026-12-24' }] })
  if (path === '/wiki/enrich' && method === 'POST') {
    return reply({ ok: true, total_candidates: 12, processed: 12, updated: 5, skipped: 7, dry_run: !body.yes, sample: ['sample-1'] })
  }
  if (path === '/wiki/enrich/status' && method === 'GET') {
    return reply({ ok: true, running: false, done: false, stopped: false, total: 0, processed: 0, updated: 0, skipped: 0 })
  }
  if (path === '/wiki/enrich/start' && method === 'POST') {
    return reply({ ok: true, running: true, done: false, stopped: false, total: 12, processed: 0, updated: 0, skipped: 0 })
  }
  if (path === '/wiki/enrich/stop' && method === 'POST') {
    return reply({ ok: true, running: false, done: false, stopped: true, total: 12, processed: 3, updated: 3, skipped: 0 })
  }
  if (path === '/wiki/vectors/status' && method === 'GET') {
    return reply({ ok: true, running: false, done: false, stats: { total: 12, vectorized: 2, missing: 10, model: 'bge-m3' } })
  }
  if (path === '/wiki/vectors/backfill' && method === 'POST') {
    return reply({ ok: true, running: true, done: false, total: 10, processed: 0, embedded: 0, stats: { total: 12, vectorized: 2, missing: 10, model: 'bge-m3' } })
  }
  if (path === '/wiki/lint/status' && method === 'GET') {
    return reply({ ok: true, running: false, done: false, scanned_memories: 0, issues_count: 0, issues: [] })
  }
  if (path === '/wiki/lint/start' && method === 'POST') {
    return reply({ ok: true, running: false, done: true, scanned_memories: 10, issues_count: 1, issues: [{ kind: 'duplicate', obsolete_id: 'm1', keep_id: 'm2', reason: 'dup' }] })
  }
  if (path === '/wiki/lint/apply' && method === 'POST') {
    return reply({ ok: true, applied: 1, skipped: 0 })
  }
  if (path.startsWith('/wiki/topics/status')) {
    return reply({ ok: true, running: false, done: false, compiled: 0, total_topics: 0 })
  }
  if (path.startsWith('/wiki/topics/compile') && method === 'POST') {
    return reply({ ok: true, running: false, done: true, compiled: 1, total_topics: 1 })
  }
  if (path.startsWith('/wiki/topics/save') && method === 'POST') {
    return reply({ ok: true })
  }
  if (path.startsWith('/wiki/topics')) {
    return reply({
      ok: true, scope: 'project', project: 'demo',
      topics: [
        {
          id: 't1', title: '架构总览', summary: '**核心架构**采用 `wiki` 后端',
          body: '概览段落说明 **核心设计** 与 `index.db`。\n\n## 关键决策\n- 支持 [[存储细节]] 跳转\n- 参考 [[a1b2c3d4e5f6a7b8c9d0]]',
          tags: ['arch'], links: ['存储细节', 'a1b2c3d4e5f6a7b8c9d0'],
        },
        {
          id: 't2', title: '存储细节', summary: 'SQLite FTS5 细节',
          body: '## 存储细节\n使用 `PRAGMA temp_store=MEMORY`。',
          tags: ['db'], links: [],
        },
      ],
      index_md: '# 目录\n\n- [[架构总览]]：核心说明',
      projects: ['demo'],
    })
  }
  if (path.startsWith('/wiki/log')) {
    return reply({ ok: true, lines: ['- `2026-12-24` **[COMPILE]** test'] })
  }
  if (path === '/wiki/promote/suggest' && method === 'POST') {
    return reply({ ok: true, scanned: 5, suggestions: [{ id: 'm1', target_scope: 'project', suggested_text: '长期规则', tags: ['arch'], reason: '复用' }] })
  }
  if (path === '/wiki/promote/apply' && method === 'POST') {
    return reply({ ok: true, promoted: 1, skipped: 0 })
  }
  if (path === '/wiki/restore' && method === 'POST') {
    return reply({ ok: true })
  }
  if (path === '/wiki/compact' && method === 'POST') {
    return reply({ ok: true, matched: 9, compacted: body.yes ? 9 : 0, archived_id: body.yes ? 'arch-01' : '', dry_run: !body.yes, sample: ['old turn'] })
  }
  if (path === '/wiki/graph/config' && method === 'GET') return reply({ ok: true, config: apiState.graphConfig })
  if (path === '/wiki/graph/config' && method === 'POST') {
    apiState.graphConfig = body.config || apiState.graphConfig
    return reply({ ok: true, config: apiState.graphConfig })
  }
  if (path.startsWith('/wiki/graph/all')) {
    return reply({
      ok: true,
      nodes: [
        { id: 'grp:global', kind: 'group', scope: 'global', project: '', label: '全局' },
        { id: 'm1', kind: 'memory', scope: 'global', project: '', memory: 'node one', tags: ['arch'] },
        { id: 'm2', kind: 'memory', scope: 'project', project: 'demo', memory: 'node two', tags: ['arch'] },
      ],
      edges: [
        { source: 'grp:global', target: 'm1', kind: 'hierarchy' },
        { source: 'm1', target: 'm2', kind: 'tag' },
      ],
      stats: { nodes: 3, edges: 2 },
    })
  }
  if (path === '/panel') {
    const longTopicBody = '这是主题页的首段简介，用来验证首页列表默认不会把几百字原始 Markdown 全部摊开展示。\n\n## 详细规范\n- **要点一**：首页应当先展示紧凑摘要\n- **要点二**：点击展开后以 `MarkdownView` 渲染完整内容\n\n参考来源：[[a1b2c3d4e5f6a7b8c9d0]]'
    return reply({
      ok: true,
      results: [
        { id: 't-home-1', kind: 'topic', title: '全局百科示例', tags: ['偏好'], memory: longTopicBody, scope: 'global', about: 'user', project: '', session: '', created_at: '2026-12-24' },
        { id: 'm1', memory: 'hello **world** `code`', scope: 'global', about: 'user', project: '', session: 'sess-ui-1', created_at: '2026-12-24' },
      ],
      sessions: [{ id: 'sess-ui-1', project: 'demo', count: 1, modified: 1700000000, live: true }],
      titles: { 'sess-ui-1': 'Smoke Session' },
      stats: { total: 2 },
    })
  }
  if (path === '/backfill/status') return reply({ ok: true, state: 'idle' })
  if (path.startsWith('/wiki/page')) return reply({ ok: true, path: 'global/m1.md', markdown: '# m1', page: { id: 'm1', memory: 'hello', metadata: { scope: 'global' } } })
  if (path === '/assistant/overview') {
    return reply({
      ok: true,
      global: { persona: '全局搭子', instructions: '中文回答', configured: true },
      projects: [{ project: 'demo', cwd: 'C:\\work\\demo', sessionCount: 2, persona: '项目约定', instructions: '', configured: true }],
      monitor: { enabled: true, mode: 'realtime', scopeMode: 'all', projects: [], minTurns: 2, idleSeconds: 90, detailLevel: 'standard', toastNotify: true, provider: '', model: '' },
      models: { activeProvider: 'lenovo', activeModel: 'Qwen3.8-27B', providers: [{ id: 'lenovo', displayName: 'Lenovo', models: [{ id: 'Qwen3.8-27B', name: 'Qwen3.8-27B' }] }] },
    })
  }
  if (path === '/assistant/persona' && method === 'POST') return reply({ ok: true, scope: body.scope || 'global' })
  if (path === '/assistant/config') {
    const cfg = method === 'POST' ? Object.assign({ enabled: true, mode: 'realtime' }, body || {}) : { enabled: true, mode: 'realtime', scopeMode: 'all', projects: [], minTurns: 2, idleSeconds: 90, detailLevel: 'standard', toastNotify: true, provider: '', model: '' }
    return reply({ ok: true, config: cfg, models: { activeProvider: 'lenovo', activeModel: 'Qwen3.8-27B', providers: [] } })
  }
  if (path.startsWith('/assistant/reports/read') && method === 'POST') return reply({ ok: true, updated: 1, unreadCount: 0 })
  if (path.startsWith('/assistant/reports/delete') && method === 'POST') return reply({ ok: true, deleted: 1, unreadCount: 0 })
  if (path.startsWith('/assistant/reports/promote') && method === 'POST') return reply({ ok: true, id: 'mem-rep-1' })
  if (path === '/assistant/scan' && method === 'POST') return reply({ ok: true, scanned: 1, created: [], createdCount: 0 })
  if (path === '/assistant/chat/clear' && method === 'POST') return reply({ ok: true, messages: [] })
  if (path === '/assistant/chat/stream' && method === 'POST') {
    const q = (body && body.question) || ''
    const enc = new TextEncoder()
    const frames = [
      'data: ' + JSON.stringify({ type: 'delta', text: '【demo】已完成发布，' }) + '\n\n',
      'data: ' + JSON.stringify({ type: 'delta', text: '所有自测通过。' }) + '\n\n',
      'data: ' + JSON.stringify({
        type: 'done', ok: true, usedLlm: true,
        reply: { id: 'msg-a1', role: 'assistant', text: '【demo】已完成发布，所有自测通过。', createdAt: 1700000005 },
        messages: [
          { id: 'msg-u1', role: 'user', text: q, createdAt: 1700000001 },
          { id: 'msg-a1', role: 'assistant', text: '【demo】已完成发布，所有自测通过。', createdAt: 1700000005 },
        ],
      }) + '\n\n',
    ]
    let idx = 0
    return {
      ok: true,
      status: 200,
      headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : '') },
      body: {
        getReader() {
          return {
            read: async () => (idx < frames.length ? { done: false, value: enc.encode(frames[idx++]) } : { done: true, value: undefined }),
          }
        },
      },
      text: async () => frames.join(''),
    }
  }
  if (path.startsWith('/assistant/chat')) {
    if (method === 'POST') {
      const q = (body && body.question) || ''
      return reply({
        ok: true,
        usedLlm: true,
        reply: { id: 'msg-a1', role: 'assistant', text: '【demo】已完成发布，所有自测通过。', createdAt: 1700000005 },
        messages: [
          { id: 'msg-u1', role: 'user', text: q, createdAt: 1700000001 },
          { id: 'msg-a1', role: 'assistant', text: '【demo】已完成发布，所有自测通过。', createdAt: 1700000005 },
        ],
      })
    }
    return reply({ ok: true, messages: [], total: 0 })
  }
  if (path.startsWith('/assistant/reports')) {
    return reply({
      ok: true,
      unreadCount: 1,
      total: 5,
      config: { enabled: true, mode: 'realtime', toastNotify: true },
      projectSummary: [{ project: 'demo', status: 'completed', headline: 'demo 已完成发布', updatedAt: 1700000000, unread: 1, count: 5 }],
      reports: [{
        id: 'rep-smoke-1', sessionId: 'sess-ui-1', sessionTitle: 'Smoke Session', project: 'demo',
        status: 'completed', headline: 'demo 已完成发布', summary: '所有自测 0 failures 通过。',
        highlights: ['补齐全局助理配置'], nextSteps: [], turnsCovered: 3, createdAt: 1700000000, read: false, savedToMemory: false,
      }, {
        id: 'rep-smoke-2', sessionId: 'sess-ui-1', sessionTitle: 'Smoke 2', project: 'demo', status: 'in_progress', headline: '汇报二：索引优化', summary: '进行中', highlights: [], nextSteps: [], turnsCovered: 2, createdAt: 1699999900, read: true, savedToMemory: false,
      }, {
        id: 'rep-smoke-3', sessionId: 'sess-ui-1', sessionTitle: 'Smoke 3', project: 'demo', status: 'completed', headline: '汇报三：图谱升级', summary: '完成', highlights: [], nextSteps: [], turnsCovered: 2, createdAt: 1699999800, read: true, savedToMemory: false,
      }, {
        id: 'rep-smoke-4', sessionId: 'sess-ui-1', sessionTitle: 'Smoke 4', project: 'demo', status: 'completed', headline: '汇报四：隐藏在折叠区', summary: '完成', highlights: [], nextSteps: [], turnsCovered: 2, createdAt: 1699999700, read: true, savedToMemory: false,
      }, {
        id: 'rep-smoke-5', sessionId: 'sess-ui-1', sessionTitle: 'Smoke 5', project: 'demo', status: 'completed', headline: '汇报五：历史记录', summary: '完成', highlights: [], nextSteps: [], turnsCovered: 2, createdAt: 1699999600, read: true, savedToMemory: false,
      }],
    })
  }
  if (path.startsWith('/wiki/graph')) return reply({ ok: true, links: ['m2'], deadLinks: [], backlinks: [] })
  if (path === '/wiki/health') return reply({ ok: true, total: 2, edges: 1, deadLinks: [], orphans: [] })
  if (path.startsWith('/queries')) return reply({ ok: true, results: [] })
  if (path === '/cache') return reply({ ok: true, size: 1, maxsize: 64, hitRate: 1 })
  if (path.startsWith('/transcript')) return reply({ ok: true, results: [{ id: 't1', turn: 1, user: 'hi', assistant: 'hello', project: 'demo', created_at: '2026-12-24' }] })
  return reply({ ok: true })
}

let exported = null
globalThis.window = {
  innerWidth: 1280,
  innerHeight: 800,
  addEventListener() {},
  removeEventListener() {},
  localStorage: { getItem: () => null, setItem: () => {} },
  __ModuleLoader__: {
    load: ({ factory }) => { exported = factory((name) => (name === 'react' ? harness.react : {})) },
  },
}
globalThis.document = { activeElement: null, body: {}, contains: () => false, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} }

const clientSource = readFileSync(join(HERE, 'client.cjs'), 'utf8')
new Function('require', 'module', 'exports', clientSource)(require, { exports: {} }, {})
check('client.cjs loaded into smoke harness', Boolean(exported && exported.Settings && exported.GraphView && exported.WikiView))

// --- 1. Settings interactive smoke (automation + storage) --------------
try {
  harness.mount(exported.Settings, {
    sessions: [{ id: 'sess-ui-1', project: 'demo', count: 1, modified: 1700000000 }],
    titles: { 'sess-ui-1': 'Smoke Session' },
    backfill: { state: 'idle' },
    initialSession: 'sess-ui-1',
    onStart() {},
    onStop() {},
    onSaved() {},
    onClose() {},
  })
  await flush(30)

  const navButtons = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n).includes('自动化'))
  check('Settings renders 自动化 nav tab', navButtons.length > 0)
  navButtons[0].props.onClick()
  await flush(20)

  const switches = findAll(harness.tree(), (n) => n.type === 'button' && n.props.role === 'switch')
  // Expected order in automation tab: autoCapture, autoAgentNote, wikiDistill, wikiReconcile, autoInject, preStepRecall
  check('Automation tab renders all 6 toggle switches', switches.length === 6, switches.length)
  if (switches.length === 6) {
    check('wikiDistill, wikiReconcile, autoInject, preStepRecall default to checked',
      switches[2].props['aria-checked'] === 'true'
        && switches[3].props['aria-checked'] === 'true'
        && switches[4].props['aria-checked'] === 'true'
        && switches[5].props['aria-checked'] === 'true')
    switches[2].props.onClick()
    switches[3].props.onClick()
    switches[4].props.onClick()
    switches[5].props.onClick()
    await flush(30)
    const postSettings = requests.filter((r) => r.method === 'POST' && r.path === '/settings')
    check('toggling 4 automation switches posts wikiDistill/wikiReconcile/autoInject/preStepRecall',
      postSettings.some((r) => r.body.wikiDistill === false)
        && postSettings.some((r) => r.body.wikiReconcile === false)
        && postSettings.some((r) => r.body.autoInject === false)
        && postSettings.some((r) => r.body.preStepRecall === false),
      postSettings)
  }

  const previewEnrichBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n) === '预览补标签')[0]
  check('预览补标签 button exists', Boolean(previewEnrichBtn))
  previewEnrichBtn.props.onClick()
  await flush(25)
  check('预览补标签 sends dry-run POST /wiki/enrich and renders stats',
    requests.some((r) => r.path === '/wiki/enrich' && r.body.yes === false)
      && textOf(harness.tree()).includes('预览：扫描 12 条'))

  const confirmBtns1 = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n) === '确认执行')
  check('both enrich and compact have 确认执行 buttons', confirmBtns1.length === 2, confirmBtns1.length)
  confirmBtns1[0].props.onClick()
  await flush(25)
  check('确认执行 enrich sends yes:true POST /wiki/enrich',
    requests.some((r) => r.path === '/wiki/enrich' && r.body.yes === true)
      && textOf(harness.tree()).includes('已完成：扫描 12 条'))

  const previewCompactBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n) === '预览归并')[0]
  check('预览归并 button exists', Boolean(previewCompactBtn))
  previewCompactBtn.props.onClick()
  await flush(25)
  const confirmBtns2 = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n) === '确认执行')
  confirmBtns2[1].props.onClick()
  await flush(25)
  check('compact preview and confirm post to /wiki/compact',
    requests.some((r) => r.path === '/wiki/compact' && r.body.yes === false)
      && requests.some((r) => r.path === '/wiki/compact' && r.body.yes === true)
      && textOf(harness.tree()).includes('arch-01'))

  // Switch to 存储与依赖 tab and toggle hybridVector
  const storageTabBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n).includes('存储与依赖'))[0]
  check('Settings renders 存储与依赖 nav tab', Boolean(storageTabBtn))
  storageTabBtn.props.onClick()
  await flush(20)
  check('Storage tab displays hybridVector switch label', textOf(harness.tree()).includes('混合向量检索'))
  check('LLM Wiki shows no error banner when optional mem0 deps are missing and shows China mirror card',
    textOf(harness.tree()).includes('Python 镜像源（PyPI）') && !textOf(harness.tree()).includes('Python 依赖安装失败'))
  check('LLM Wiki backend exposes 手动配置 button for embedding',
    findAll(harness.tree(), (n) => n.type === 'button' && (textOf(n) === '手动配置' || textOf(n) === '收起')).length >= 1)
  const hybridSwitch = findAll(harness.tree(), (n) => n.type === 'button' && n.props.role === 'switch')[0]
  check('hybridVector toggle starts unchecked', Boolean(hybridSwitch) && hybridSwitch.props['aria-checked'] === 'false')
  hybridSwitch.props.onClick()
  await flush(25)
  check('hybridVector toggle sends POST /storage { hybridVector: true }',
    requests.some((r) => r.method === 'POST' && r.path === '/storage' && r.body.hybridVector === true),
    requests.filter((r) => r.path === '/storage'))
  check('Enabling hybridVector without ready embedding opens Embedding config form',
    textOf(harness.tree()).includes('保存并生效'))

  // Preflight check: switching to mem0 without ready embedding is blocked and guides user to configure embedding
  requests.length = 0
  apiState.storageSwitchDelayMs = 40
  const mem0SwitchBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n).includes('mem0 向量库'))[0]
  check('Storage tab renders sliding segmented thumb and mem0 switch button',
    Boolean(mem0SwitchBtn) && findAll(harness.tree(), (n) => n.props && n.props.className === 'mem0-seg-thumb').length === 1)
  // Step A: mem0 deps missing -> prompts user to install with domestic mirror, does NOT switch away from wiki
  mem0SwitchBtn.props.onClick()
  await flush(25)
  check('Switching to mem0 without mem0 deps opens install prompt and stays on wiki',
    !requests.some((r) => r.method === 'POST' && r.path === '/storage' && r.body && r.body.backend === 'mem0')
      && textOf(harness.tree()).includes('切换到 mem0 向量库前需安装可选依赖')
      && textOf(harness.tree()).includes('开始安装并切换'))
  // Step B: simulated network install failure keeps wiki active and offers mirror retry
  apiState.mem0InstallFail = true
  const startInstBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n).includes('开始安装并切换'))[0]
  startInstBtn.props.onClick()
  await flush(25)
  check('Failed mem0 dep install keeps wiki active and shows retry button + error reason',
    apiState.storage.backend === 'wiki'
      && textOf(harness.tree()).includes('mem0 依赖安装未成功，仍保持在 LLM Wiki 后端')
      && textOf(harness.tree()).includes('ReadTimeoutError')
      && textOf(harness.tree()).includes('换源重试安装'))
  // Step C: retry install succeeds -> proceeds to embedding preflight (blocked while embedReady=false)
  apiState.mem0InstallFail = false
  requests.length = 0
  const retryInstBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n).includes('换源重试安装'))[0]
  retryInstBtn.props.onClick()
  await flush(35)
  check('Successful mem0 dep install proceeds to embedding preflight check',
    requests.some((r) => r.method === 'POST' && r.path === '/deps/install')
      && requests.some((r) => r.method === 'GET' && r.path === '/embed/status?probe=1')
      && !requests.some((r) => r.method === 'POST' && r.path === '/storage' && r.body && r.body.backend === 'mem0')
      && textOf(harness.tree()).includes('切换到 mem0 向量库前，请先在下方'))
  // Step D: verify explicit click while deps ready & embed still unready also stays blocked
  requests.length = 0
  mem0SwitchBtn.props.onClick()
  await flush(30)
  check('Switching to mem0 is blocked when embedding is not configured and stays on wiki',
    !requests.some((r) => r.method === 'POST' && r.path === '/storage' && r.body && r.body.backend === 'mem0')
      && requests.some((r) => r.method === 'GET' && r.path === '/embed/status?probe=1')
      && textOf(harness.tree()).includes('切换到 mem0 向量库前，请先在下方'))

  // Once embedding is ready, switching wiki -> mem0 -> wiki succeeds with animated progress + success feedback
  apiState.embedReady = true
  mem0SwitchBtn.props.onClick()
  await flush(10)
  check('Switching to mem0 renders animated progress bar and switching status',
    textOf(harness.tree()).includes('正在切换至 mem0 向量库')
      && findAll(harness.tree(), (n) => n.props && n.props.className === 'mem0-progress-bar').length === 1)
  await flush(60)
  check('Switching to mem0 displays success toast and banner with backend name',
    textOf(harness.tree()).includes('切换 mem0 向量库后端成功')
      && textOf(harness.tree()).includes('切换成功：已启用 mem0 向量库后端')
      && findAll(harness.tree(), (n) => n.props && n.props.className === 'mem0-switch-toast').length === 1
      && findAll(harness.tree(), (n) => n.props && n.props.className === 'mem0-check-pop').length >= 1)

  const wikiSwitchBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n).includes('Markdown LLM Wiki'))[0]
  wikiSwitchBtn.props.onClick()
  await flush(60)
  check('Switching back to wiki displays Markdown LLM Wiki success toast and banner',
    textOf(harness.tree()).includes('切换 Markdown LLM Wiki 后端成功')
      && textOf(harness.tree()).includes('切换成功：已启用 Markdown LLM Wiki 后端'))
  apiState.storageSwitchDelayMs = 0
  harness.unmount()
} catch (error) {
  check('Settings interactive smoke throws no errors', false, String(error && error.stack ? error.stack : error))
}

// --- 2. GraphView interactive smoke ------------------------------------
try {
  requests.length = 0
  harness.mount(exported.GraphView, {
    projects: ['demo'],
    initialProject: '',
    initialFocusId: '',
    onClose() {},
    onOpenPage() {},
    onOpenDrawer() {},
  })
  await flush(30)
  const canvases = findAll(harness.tree(), (n) => n.type === 'canvas')
  check('GraphView renders Canvas graph cleanly', canvases.length > 0 && requests.some((r) => r.path.startsWith('/wiki/graph/all')))
  const themeSel = findAll(harness.tree(), (n) => n.type === 'select' && n.props.title === '切换知识图谱画布主题')[0]
  check('GraphView renders canvas theme selector (auto/light/dark)', Boolean(themeSel))
  if (themeSel) {
    const prevGraphCalls = requests.filter((r) => r.path.startsWith('/wiki/graph/all')).length
    themeSel.props.onChange({ target: { value: 'light' } })
    await flush(20)
    check('Changing graph theme persists /wiki/graph/config without refetching graph nodes',
      requests.some((r) => r.method === 'POST' && r.path === '/wiki/graph/config' && r.body && r.body.config && r.body.config.theme === 'light')
        && requests.filter((r) => r.path.startsWith('/wiki/graph/all')).length === prevGraphCalls)
  }
  const cfgBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n).includes('配置'))[0]
  if (cfgBtn) {
    cfgBtn.props.onClick()
    await flush(15)
  }
  const saveCfgBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n).includes('设为默认'))[0]
  if (saveCfgBtn) {
    saveCfgBtn.props.onClick()
    await flush(25)
  }
  check('GraphView config interaction works without throwing',
    !saveCfgBtn || requests.some((r) => r.method === 'POST' && r.path === '/wiki/graph/config'))
  harness.unmount()
} catch (error) {
  check('GraphView interactive smoke throws no errors', false, String(error && error.stack ? error.stack : error))
}

// --- 3. Other exported views mount cleanly -------------------------------
for (const [label, Comp, props] of [
  ['MemoryPanel', exported.MemoryPanel, {}],
  ['DotPanel', exported.DotPanel, {}],
  ['WikiView', exported.WikiView, { projects: ['demo'], initialProject: 'demo', onClose() {}, onSaved() {}, onOpenGraph() {} }],
  ['AddDialog', exported.AddDialog, { projects: ['demo'], currentSession: 'sess-ui-1', onSaved() {}, onClose() {} }],
  ['PageView', exported.PageView, { id: 'm1', onClose() {}, onOpenGraph() {} }],
  ['TranscriptView', exported.TranscriptView, { memoryId: '', onClose() {} }],
  ['MemoryDrawer', exported.MemoryDrawer, { row: { id: 'm1', memory: 'hello', scope: 'global', about: 'user' }, onClose() {}, onChanged() {} }],
]) {
  try {
    harness.mount(Comp, props)
    await flush(20)
    check(label + ' mounts and renders without error', Boolean(harness.tree()))
    harness.unmount()
  } catch (error) {
    check(label + ' mounts and renders without error', false, String(error && error.stack ? error.stack : error))
  }
}

// --- 4. mem0 backend hides Graph & Wiki buttons --------------------------
try {
  apiState.storage.backend = 'mem0'
  harness.mount(exported.MemoryPanel, {})
  await flush(30)
  const btns = findAll(harness.tree(), (n) => n.type === 'button').map((n) => textOf(n))
  check('mem0 backend hides 图谱 and 百科 buttons in MemoryPanel',
    !btns.includes('图谱') && !btns.includes('百科'), btns)
  harness.unmount()
  apiState.storage.backend = 'wiki'
} catch (error) {
  check('mem0 backend gating test throws no errors', false, String(error))
}

// --- 5. Markdown renderer, WikiView live preview, and Home compact cards ---
try {
  const clickedLinks = []
  const sampleMd = [
    '## 标题二',
    '',
    '包含 **加粗**、*斜体*、`inline()`、[外链](https://example.com) 与 [[主题A]]、[[a1b2c3d4e5f6a7b8c9d0]]。',
    '',
    '- 列表一',
    '- 列表二',
    '',
    '| 列1 | 列2 |',
    '| --- | --- |',
    '| 值1 | 值2 |',
    '',
    '```js',
    'const x = 1',
    '```',
    '',
    '<details><summary>原文折叠</summary>折叠里的 **内容**</details>',
  ].join('\n')
  harness.mount(exported.MarkdownView, {
    text: sampleMd,
    onWikiLink(target, isRef) { clickedLinks.push({ target, isRef }) },
  })
  await flush(10)
  check('MarkdownView renders h2, ul, strong, code, table, pre, details',
    findAll(harness.tree(), (n) => n.type === 'h2').length === 1
      && findAll(harness.tree(), (n) => n.type === 'li').length === 2
      && findAll(harness.tree(), (n) => n.type === 'strong').length >= 2
      && findAll(harness.tree(), (n) => n.type === 'code').length >= 2
      && findAll(harness.tree(), (n) => n.type === 'table').length === 1
      && findAll(harness.tree(), (n) => n.type === 'pre').length === 1
      && findAll(harness.tree(), (n) => n.type === 'details').length === 1)
  const wikiBtns = findAll(harness.tree(), (n) => n.type === 'button' && String(n.props.className || '').includes('mem0-wikilink'))
  check('MarkdownView renders clickable [[wikilinks]] for topic and hex id', wikiBtns.length === 2, wikiBtns.length)
  wikiBtns[0].props.onClick({ stopPropagation() {} })
  wikiBtns[1].props.onClick({ stopPropagation() {} })
  check('clicking wikilinks passes target and isRef flag',
    clickedLinks.length === 2 && clickedLinks[0].target === '主题A' && clickedLinks[0].isRef === false
      && clickedLinks[1].target === 'a1b2c3d4e5f6a7b8c9d0' && clickedLinks[1].isRef === true,
    clickedLinks)
  harness.unmount()

  const sum = exported.summarizeMarkdown('第一段概要内容。\n\n## 第二节\n- 很多细则<details><summary>原文</summary>超长原文</details>', 100)
  check('summarizeMarkdown strips details/sections and marks truncated',
    sum.text === '第一段概要内容。' && sum.truncated === true && sum.hasBlockMd === true, sum)

  // WikiView: rendered reading, wikilink jump, source toggle, and split live preview editing
  const openedPages = []
  harness.mount(exported.WikiView, {
    projects: ['demo'], initialProject: 'demo',
    onClose() {}, onSaved() {}, onOpenGraph() {},
    onOpenPage(id) { openedPages.push(id) },
  })
  await flush(30)
  check('WikiView renders active topic as formatted Markdown (h2 + li)',
    findAll(harness.tree(), (n) => n.type === 'h2' && textOf(n).includes('关键决策')).length === 1
      && findAll(harness.tree(), (n) => n.type === 'li').length >= 2)
  const topicJumpBtn = findAll(harness.tree(), (n) => n.type === 'button' && String(n.props.className || '').includes('mem0-wikilink') && textOf(n).includes('存储细节'))[0]
  check('WikiView has clickable topic wikilink', Boolean(topicJumpBtn))
  topicJumpBtn.props.onClick({ stopPropagation() {} })
  await flush(15)
  check('clicking topic wikilink switches active topic to 存储细节',
    findAll(harness.tree(), (n) => n.type === 'h3' && textOf(n).includes('存储细节')).length === 1)
  const editBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n) === '编辑')[0]
  check('WikiView has 编辑 button', Boolean(editBtn))
  editBtn.props.onClick()
  await flush(15)
  const editorArea = findAll(harness.tree(), (n) => n.type === 'textarea')[0]
  check('WikiView edit mode defaults to split live preview (textarea + MarkdownView)',
    Boolean(editorArea) && findAll(harness.tree(), (n) => n.type === 'h3' && textOf(n).includes('存储细节')).length === 1
      && findAll(harness.tree(), (n) => n.type === 'h2' && textOf(n).includes('存储细节')).length === 1)
  editorArea.props.onChange({ target: { value: '## 实时新标题\n- **即时渲染**' } })
  await flush(15)
  check('WikiView split editor updates rendered Markdown preview live',
    findAll(harness.tree(), (n) => n.type === 'h2' && textOf(n).includes('实时新标题')).length === 1
      && findAll(harness.tree(), (n) => n.type === 'strong' && textOf(n).includes('即时渲染')).length === 1)
  harness.unmount()

  // MemoryPanel: home cards stay fixed-size with 详细 button opening MemoryDrawer in rendered preview mode
  harness.mount(exported.MemoryPanel, {})
  await flush(40)
  const homeCards = findAll(harness.tree(), (n) => n.type === 'div' && n.props.className === 'mem0-memcard')
  check('Every home memory card has identical fixed height (150px)',
    homeCards.length >= 2 && homeCards.every((c) => c.props.style && c.props.style.height === '150px'),
    homeCards.map((c) => c.props.style && c.props.style.height))
  check('Home panel keeps long topic card compact with 详细 button (no inline h2)',
    findAll(harness.tree(), (n) => n.type === 'h2' && textOf(n).includes('详细规范')).length === 0
      && findAll(harness.tree(), (n) => n.type === 'button' && textOf(n) === '详细').length >= 1)
  const detailBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n) === '详细')[0]
  detailBtn.props.onClick({ stopPropagation() {} })
  await flush(15)
  check('Clicking 详细 opens MemoryDrawer directly in rendered Markdown preview mode (no textarea yet)',
    findAll(harness.tree(), (n) => n.type === 'h2' && textOf(n).includes('详细规范')).length === 1
      && findAll(harness.tree(), (n) => n.type === 'li').length >= 2
      && findAll(harness.tree(), (n) => n.type === 'textarea').length === 0)
  const switchEditBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n) === '编辑')[0]
  check('MemoryDrawer preview offers 编辑 toggle button', Boolean(switchEditBtn))
  switchEditBtn.props.onClick()
  await flush(15)
  check('Clicking 编辑 inside MemoryDrawer switches to Markdown textarea',
    findAll(harness.tree(), (n) => n.type === 'textarea').length === 1)
  harness.unmount()

  // --- 6. Settings lazy tab loading + Home search by title/tags ----------
  requests.length = 0
  harness.mount(exported.Settings, {
    sessions: [{ id: 'sess-ui-1', project: 'demo', count: 1, modified: 1700000000 }],
    titles: { 'sess-ui-1': 'Smoke Session' },
    backfill: { state: 'idle' },
    initialSession: 'sess-ui-1',
    onStart() {}, onStop() {}, onSaved() {}, onClose() {},
  })
  await flush(30)
  check('Opening Settings on assistant tab avoids unnecessary background tab requests',
    !requests.some((r) => r.path === '/settings')
      && !requests.some((r) => r.path === '/embed/status')
      && !requests.some((r) => r.path.startsWith('/persona'))
      && !requests.some((r) => r.path.startsWith('/wiki/enrich/status')),
    requests.map((r) => r.path))
  const globalTabBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n).includes('全局人设'))[0]
  globalTabBtn.props.onClick()
  await flush(25)
  check('Switching to 全局人设 tab lazily fetches /persona?scope=global',
    requests.some((r) => r.path.startsWith('/persona?scope=global')))
  check('Global assistant pane renders instructions and realtime monitor settings',
    textOf(harness.tree()).includes('全局指令（instructions.global.md）')
      && textOf(harness.tree()).includes('实时项目监测与完成汇报'))
  const saveMonBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n).includes('保存监测配置'))[0]
  if (saveMonBtn) {
    saveMonBtn.props.onClick()
    await flush(20)
  }
  check('Saving global monitor config posts to /assistant/config',
    requests.some((r) => r.method === 'POST' && r.path === '/assistant/config'))
  harness.unmount()

  // Home search matches topic title & tags in addition to body
  harness.mount(exported.MemoryPanel, {})
  await flush(40)
  const searchInput = findAll(harness.tree(), (n) => n.type === 'input' && n.props['data-mem0-search'] === '1')[0]
  searchInput.props.onChange({ target: { value: '全局百科示例' } })
  await flush(15)
  check('Home search matches topic title even when body does not contain title string',
    findAll(harness.tree(), (n) => n.type === 'div' && n.props.className === 'mem0-memcard').length === 1)
  // Clear search and test in-place two-step delete confirmation inside card menu
  searchInput.props.onChange({ target: { value: '' } })
  await flush(15)
  requests.length = 0
  const moreBtn = findAll(harness.tree(), (n) => n.type === 'button' && n.props.title === '更多操作')[0]
  check('Home card renders 更多操作 button', Boolean(moreBtn))
  moreBtn.props.onClick({ stopPropagation() {} })
  await flush(15)
  const delMenuItem1 = findAll(harness.tree(), (n) => n.type === 'button' && n.props.role === 'menuitem' && textOf(n) === '删除')[0]
  check('Opening card menu shows 删除 menu item', Boolean(delMenuItem1))
  delMenuItem1.props.onClick({ stopPropagation() {} })
  await flush(15)
  const delConfirmItem = findAll(harness.tree(), (n) => n.type === 'button' && n.props.role === 'menuitem' && textOf(n) === '再次点击确认删除')[0]
  check('First click on 删除 keeps menu open and switches in-place to 再次点击确认删除 without deleting yet',
    Boolean(delConfirmItem) && !requests.some((r) => r.method === 'POST' && r.path === '/delete'))
  delConfirmItem.props.onClick({ stopPropagation() {} })
  await flush(25)
  check('Second click on 再次点击确认删除 posts /delete and closes the menu',
    requests.some((r) => r.method === 'POST' && r.path === '/delete')
      && findAll(harness.tree(), (n) => n.props && n.props.role === 'menu').length === 0)
  // Switch to Dot 助理 tab and verify collapsed report card, expand-to-read, quick chat, and DotConfigModal
  requests.length = 0
  const assistTabBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n).includes('Dot 助理'))[0]
  check('Home renders Dot 助理 tab', Boolean(assistTabBtn))
  if (assistTabBtn) {
    assistTabBtn.props.onClick()
    await flush(30)
    const txt = textOf(harness.tree())
    check('Dot 助理 renders minimalist status header, collapsed report, and quick prompts',
      txt.includes('Dot · 项目助理') && txt.includes('demo 已完成发布') && txt.includes('今日各项目汇总'))
    check('Latest reports default to top 3 with expand button for overflow reports',
      findAll(harness.tree(), (n) => n.type === 'div' && n.props.className === 'mem0-dot-report').length === 3
        && !txt.includes('汇报四：隐藏在折叠区')
        && txt.includes('展开更多汇报（还有 2 条）'))
    const expandMoreBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n).includes('展开更多汇报'))[0]
    if (expandMoreBtn) {
      expandMoreBtn.props.onClick()
      await flush(15)
    }
    check('Clicking 展开更多汇报 reveals overflow reports and switches to 收起至最新 3 条',
      findAll(harness.tree(), (n) => n.type === 'div' && n.props.className === 'mem0-dot-report').length === 5
        && textOf(harness.tree()).includes('汇报四：隐藏在折叠区')
        && textOf(harness.tree()).includes('收起至最新 3 条'))
    // Expand the report card to reveal actions, then click 标为已读
    const repHeader = findAll(harness.tree(), (n) => n.type === 'div' && typeof n.props.onClick === 'function' && textOf(n).includes('demo 已完成发布'))[0]
    if (repHeader) {
      repHeader.props.onClick()
      await flush(15)
    }
    const readBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n).includes('标为已读'))[0]
    if (readBtn) {
      readBtn.props.onClick()
      await flush(20)
    }
    check('Clicking 标为已读 posts to /assistant/reports/read',
      requests.some((r) => r.method === 'POST' && r.path === '/assistant/reports/read'))
    // Click a quick prompt pill to chat with Dot
    const quickBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n).includes('今日各项目汇总'))[0]
    if (quickBtn) {
      quickBtn.props.onClick()
      await flush(25)
    }
    check('Clicking quick prompt posts to /assistant/chat and renders Dot reply',
      requests.some((r) => r.method === 'POST' && r.path === '/assistant/chat/stream')
        && textOf(harness.tree()).includes('【demo】已完成发布，所有自测通过'))
    // Open DotConfigModal via 配置 button and verify plain-language project switches
    const cfgBtn = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n) === '配置')[0]
    if (cfgBtn) {
      cfgBtn.props.onClick()
      await flush(25)
    }
    check('Clicking 配置 opens DotConfigModal with 关注的项目 and 汇报与性格 tabs',
      textOf(harness.tree()).includes('配置 Dot 助理') && textOf(harness.tree()).includes('关注的项目') && textOf(harness.tree()).includes('汇报与性格'))
    // Toggle a project switch, then inspect 汇报与性格 and 单会话定制 tabs inside DotConfigModal
    const switchBtn = findAll(harness.tree(), (n) => n.type === 'button' && n.props.role === 'switch')[0]
    if (switchBtn) {
      switchBtn.props.onClick()
      await flush(20)
    }
    check('Toggling a project switch in DotConfigModal posts /assistant/config',
      requests.some((r) => r.method === 'POST' && r.path === '/assistant/config'))
    const styleTab = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n).includes('汇报与性格'))[0]
    if (styleTab) {
      styleTab.props.onClick()
      await flush(20)
    }
    check('汇报与性格 tab renders style presets and mode choices cleanly',
      textOf(harness.tree()).includes('精炼幕僚') && textOf(harness.tree()).includes('有阶段成果就自动汇报'))
    const sessTab = findAll(harness.tree(), (n) => n.type === 'button' && textOf(n).includes('单会话定制'))[0]
    if (sessTab) {
      sessTab.props.onClick()
      await flush(20)
    }
    check('单会话定制 tab renders session persona editor cleanly',
      textOf(harness.tree()).includes('保存会话定制'))
  }
  harness.unmount()
} catch (error) {
  check('Markdown & compact home interactive smoke throws no errors', false, String(error && error.stack ? error.stack : error))
}

console.log('')
console.log('failures:', failures.length, failures)
process.exit(failures.length ? 1 : 0)
