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
  storage: { ok: true, backend: 'wiki', vault: 'C:\\mock\\data\\wiki', hybridVector: false, migration: { migrated: 0 } },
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
  if (path === '/storage' && method === 'POST') {
    if (body.backend) apiState.storage.backend = body.backend
    if (body.hybridVector !== undefined) apiState.storage.hybridVector = Boolean(body.hybridVector)
    return reply(Object.assign({ ok: true }, apiState.storage))
  }
  if (path === '/embed/status') return reply({ ok: false, skipped: true, backend: apiState.storage.backend })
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
    return reply({ ok: true, scope: 'project', project: 'demo', topics: [{ id: 't1', title: '架构总览', summary: '总结', body: '正文', tags: ['arch'], links: [] }], index_md: '# 目录', projects: ['demo'] })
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
    return reply({
      ok: true,
      results: [{ id: 'm1', memory: 'hello', scope: 'global', about: 'user', project: '', session: 'sess-ui-1', created_at: '2026-12-24' }],
      sessions: [{ id: 'sess-ui-1', project: 'demo', count: 1, modified: 1700000000, live: true }],
      titles: { 'sess-ui-1': 'Smoke Session' },
      stats: { total: 1 },
    })
  }
  if (path === '/backfill/status') return reply({ ok: true, state: 'idle' })
  if (path.startsWith('/wiki/page')) return reply({ ok: true, path: 'global/m1.md', markdown: '# m1', page: { id: 'm1', memory: 'hello', metadata: { scope: 'global' } } })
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
globalThis.document = { activeElement: null, body: {}, contains: () => false, querySelectorAll: () => [] }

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
  const hybridSwitch = findAll(harness.tree(), (n) => n.type === 'button' && n.props.role === 'switch')[0]
  check('hybridVector toggle starts unchecked', Boolean(hybridSwitch) && hybridSwitch.props['aria-checked'] === 'false')
  hybridSwitch.props.onClick()
  await flush(25)
  check('hybridVector toggle sends POST /storage { hybridVector: true }',
    requests.some((r) => r.method === 'POST' && r.path === '/storage' && r.body.hybridVector === true),
    requests.filter((r) => r.path === '/storage'))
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

console.log('')
console.log('failures:', failures.length, failures)
process.exit(failures.length ? 1 : 0)
