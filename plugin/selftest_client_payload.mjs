/**
 * Payload rules for the "new memory" dialog.
 *
 * The bug this guards: the else-branch covered both project and global, so on
 * an empty vault (no projects known) choosing "global" still demanded a project
 * and failed, and choosing "project" had no control to pick one from.
 *
 * The rules live in buildAddPayload inside client.cjs; the module is loaded
 * with a minimal window shim so the real code runs, not a copy.
 *
 *   node plugin/selftest_client_payload.mjs
 */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const failures = []
function check(name, cond, detail) {
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''))
  if (!cond) failures.push(name)
}

// client.cjs is a web bundle: it registers itself on window.__ModuleLoader__
// and requires react. Provide just enough of both to evaluate it.
let exported = null
globalThis.window = {
  __ModuleLoader__: {
    load: ({ factory }) => {
      const stubReact = {
        createElement: () => null,
        useState: (v) => [v, () => {}],
        useEffect: () => {},
        useLayoutEffect: () => {},
        useCallback: (f) => f,
        useMemo: (f) => f(),
        useRef: (v) => ({ current: v }),
      }
      exported = factory((name) => (name === 'react' ? stubReact : {}))
    },
  },
  localStorage: { getItem: () => null, setItem: () => {} },
}

const clientPath = join(HERE, 'client.cjs')
// Evaluate as CommonJS-ish: the bundle ends with `return module.exports`.
const source = require('node:fs').readFileSync(clientPath, 'utf8')
new Function('require', 'module', 'exports', source)(require, { exports: {} }, {})

check('client bundle loaded', exported !== null)
const build = exported && exported.buildAddPayload
check('buildAddPayload is exported', typeof build === 'function', exported && Object.keys(exported))

if (typeof build === 'function') {
  // --- an empty vault: nothing is known yet -------------------------------
  const globalOnEmpty = build({ text: '一条全局记忆', scope: 'global', about: 'user', project: '', session: '' })
  check('global needs no project on an empty vault', !globalOnEmpty.error, globalOnEmpty.error)
  check('global payload carries no project',
    globalOnEmpty.payload && globalOnEmpty.payload.project === undefined, globalOnEmpty.payload)
  check('global payload keeps scope and text',
    globalOnEmpty.payload && globalOnEmpty.payload.scope === 'global'
    && globalOnEmpty.payload.text === '一条全局记忆', globalOnEmpty.payload)

  const projectTyped = build({ text: '一条项目记忆', scope: 'project', about: 'user', project: 'typed-project', session: '' })
  check('project payload carries the typed project',
    projectTyped.payload && projectTyped.payload.project === 'typed-project', projectTyped.payload)

  const projectMissing = build({ text: 'x', scope: 'project', about: 'user', project: '', session: '' })
  check('project without a name reports a reason', Boolean(projectMissing.error), projectMissing.error)

  // --- session scope ------------------------------------------------------
  const sessionWithId = build({ text: '会话记忆', scope: 'session', about: 'user', project: 'ignored', session: 'sess-1' })
  check('session payload carries the session',
    sessionWithId.payload && sessionWithId.payload.session === 'sess-1', sessionWithId.payload)
  check('session payload never carries a project',
    sessionWithId.payload && sessionWithId.payload.project === undefined, sessionWithId.payload)

  const sessionMissing = build({ text: 'x', scope: 'session', about: 'user', project: 'p', session: '' })
  check('session without an id reports a reason', Boolean(sessionMissing.error), sessionMissing.error)

  // --- shared rules -------------------------------------------------------
  const blank = build({ text: '   ', scope: 'global', about: 'user' })
  check('blank text is rejected', Boolean(blank.error), blank.error)
  const aboutAgent = build({ text: '笔记', scope: 'global', about: 'agent' })
  check('about is forwarded', aboutAgent.payload && aboutAgent.payload.about === 'agent', aboutAgent.payload)
  const trimmed = build({ text: '  空格  ', scope: 'global', about: 'user' })
  check('text is trimmed', trimmed.payload && trimmed.payload.text === '空格', trimmed.payload && trimmed.payload.text)
}

// --- API error decoding -------------------------------------------------
const decode = exported && exported.decodeResponse
check('decodeResponse is exported', typeof decode === 'function')
if (typeof decode === 'function') {
  const fake = (ok, status, body) => ({ ok, status, text: () => Promise.resolve(body) })
  const html = await decode(fake(false, 502, '<html>bad gateway</html>'))
  check('non-JSON error keeps HTTP status', html.ok === false && html.status === 502 && /HTTP 502/.test(html.error), html)
  const empty = await decode(fake(true, 200, ''))
  check('empty body is not treated as success', empty.ok === false, empty)
  const plain = await decode(fake(false, 500, 'boom'))
  check('plain-text error is readable', plain.ok === false && /HTTP 500/.test(plain.error) && /boom/.test(plain.error), plain)
  const jsonErr = await decode(fake(false, 403, JSON.stringify({ ok: false, error: 'cross-origin request refused' })))
  check('JSON error reason is preserved', jsonErr.ok === false && jsonErr.error === 'cross-origin request refused', jsonErr)
  const good = await decode(fake(true, 200, JSON.stringify({ ok: true, results: [1] })))
  check('normal JSON is unchanged', good.ok === true && good.results.length === 1, good)
}

// --- embedding card states ----------------------------------------------
const info = exported && exported.embedInfo
check('embedInfo is exported', typeof info === 'function')
if (typeof info === 'function') {
  const checking = info(null, false)
  check('embedding starts as checking', checking.state === 'checking', checking)
  const skipped = info({ ok: false, skipped: true, backend: 'wiki', needsConfig: false, model: 'bge-m3', candidates: [] }, false)
  check('wiki skipped is not an error', skipped.state === 'skipped' && skipped.tone !== 'danger' && skipped.formVisible === false, skipped)
  check('wiki skipped explains optional embedding for hybridVector/mem0', /hybridVector/.test(skipped.hint) && skipped.configurable === true && !/Ollama/.test(skipped.hint), skipped.hint)
  const skippedWithStorage = info({ ok: false, skipped: true, backend: 'wiki', needsConfig: false, candidates: [] }, true)
  check('wiki backend keeps config form collapsed by default but allows manual config', skippedWithStorage.wiki === true && skippedWithStorage.formVisible === false && skippedWithStorage.configurable === true, skippedWithStorage)
  const wikiHybridUnready = info({ ok: false, skipped: false, backend: 'wiki', hybridVector: true, candidates: [] }, true, true, true)
  check('wiki with hybridVector enabled shows config form when embedding is unavailable', wikiHybridUnready.wiki === true && wikiHybridUnready.state === 'unavailable' && wikiHybridUnready.formVisible === true, wikiHybridUnready)
  const wikiReady = info({ ok: true, skipped: false, backend: 'wiki', model: 'bge-m3', candidates: [{ ok: true, provider: 'local', dims: 1024 }] }, true, true, true)
  check('wiki with working embedding reports ready state', wikiReady.wiki === true && wikiReady.state === 'ready' && wikiReady.tone === 'success', wikiReady)
  const wikiBeforeProbe = info(null, true)
  check('known wiki backend needs no probe', wikiBeforeProbe.state === 'skipped' && wikiBeforeProbe.formVisible === false, wikiBeforeProbe)
  const staleWikiOnMem0 = info({ ok: false, skipped: true, backend: 'wiki', candidates: [] }, false, true)
  check('authoritative mem0 backend ignores a stale wiki probe', staleWikiOnMem0.wiki === false && staleWikiOnMem0.state === 'unavailable', staleWikiOnMem0)
  const ready = info({ ok: true, model: 'bge-m3', candidates: [{ ok: true, provider: 'local', dims: 1024 }] }, false)
  check('working mem0 probe is ready', ready.state === 'ready' && ready.tone === 'success' && ready.formVisible === false, ready)
  const down = info({ ok: false, model: 'bge-m3', candidates: [{ ok: false, error: 'refused' }], needsConfig: true }, false)
  check('failing mem0 probe offers config', down.state === 'unavailable' && down.formVisible === true && down.tone === 'danger', down)
  const netErr = info({ ok: false, error: 'TypeError: Failed to fetch' }, false)
  check('probe transport failure is reported as error', netErr.state === 'error' && /Failed to fetch/.test(netErr.hint) && netErr.formVisible === true, netErr)
  const errText = exported.errorText
  check('errorText falls back sensibly',
    errText({ error: 'bad thing' }, 'fallback') === 'bad thing'
    && errText({ status: 502 }, 'fallback') === 'HTTP 502'
    && errText(null, 'fallback') === 'fallback', true)
}

// --- configurable graph helpers -----------------------------------------
const normGraph = exported && exported.normalizeGraphConfig
const defGraph = exported && exported.DEFAULT_GRAPH_CONFIG
const layGraph = exported && exported.layoutGraph
check('graph helpers are exported', typeof normGraph === 'function' && Boolean(defGraph) && typeof layGraph === 'function')
if (typeof normGraph === 'function' && typeof layGraph === 'function') {
  check('default graph config enables links, tags and hierarchy',
    defGraph.layout === 'force' && defGraph.limit === 120 && defGraph.edges.links && defGraph.edges.tags && defGraph.edges.hierarchy && !defGraph.edges.similar, defGraph)
  const custom = normGraph({ layout: 'cluster', limit: 9999, hops: 0, showOrphans: false, edges: { similar: true, tags: false } })
  check('normalizeGraphConfig clamps bounds and merges defaults',
    custom.layout === 'cluster' && custom.limit === 500 && custom.hops === 1 && custom.showOrphans === false && custom.theme === 'auto' && custom.edges.links === true && custom.edges.tags === false && custom.edges.similar === true, custom)
  const themed = normGraph({ theme: 'light' })
  check('normalizeGraphConfig preserves valid graph canvas theme', themed.theme === 'light' && normGraph({ theme: 'bogus' }).theme === 'auto', themed)
  if (typeof exported?.resolveGraphPalette === 'function') {
    const lightPal = exported.resolveGraphPalette('light', true)
    const darkPal = exported.resolveGraphPalette('dark', false)
    const autoDark = exported.resolveGraphPalette('auto', true)
    check('resolveGraphPalette honors explicit light/dark override and host auto-detection',
      lightPal.mode === 'light' && lightPal.canvasBg === '#f8fafc'
        && darkPal.mode === 'dark' && darkPal.canvasBg === '#131826' && darkPal.text === '#f1f5f9'
        && autoDark.mode === 'dark')
  }
  const pos = layGraph([
    { id: 'grp:global', kind: 'group', scope: 'global', project: '' },
    { id: 'm1', kind: 'memory', scope: 'global', project: '' },
    { id: 'm2', kind: 'memory', scope: 'project', project: 'alpha' },
  ], [{ source: 'grp:global', target: 'm1', kind: 'hierarchy' }], 'force', 920, 560)
  check('layoutGraph computes finite coordinates for every node',
    Number.isFinite(pos.m1.x) && Number.isFinite(pos.m1.y) && Number.isFinite(pos.m2.x), pos)
  const zoomAt = exported && exported.zoomAroundPoint
  check('zoomAroundPoint is exported', typeof zoomAt === 'function')
  if (typeof zoomAt === 'function') {
    const before = { x: 40, y: -20, zoom: 1.5 }
    const sx = 320, sy = 210
    const gxBefore = (sx - before.x) / before.zoom
    const gyBefore = (sy - before.y) / before.zoom
    const after = zoomAt(before, sx, sy, 1.2)
    const gxAfter = (sx - after.x) / after.zoom
    const gyAfter = (sy - after.y) / after.zoom
    check('zoomAroundPoint keeps the pointer world coordinate fixed',
      Math.abs(gxBefore - gxAfter) < 1e-3 && Math.abs(gyBefore - gyAfter) < 1e-3 && after.zoom > before.zoom,
      { gxBefore, gxAfter, gyBefore, gyAfter, after })
  }
  const showLabel = exported && exported.shouldShowGraphNodeLabel
  const resolveLabel = exported && exported.resolveGraphNodeLabel
  check('graph label helpers are exported', typeof showLabel === 'function' && typeof resolveLabel === 'function')
  if (typeof showLabel === 'function' && typeof resolveLabel === 'function') {
    const grpGlobal = { id: 'grp:global', kind: 'group', scope: 'global', label: '全局' }
    const grpProj = { id: 'grp:proj:demo', kind: 'group', scope: 'project', project: 'demo', label: 'demo' }
    const grpSess = { id: 'grp:sess:demo:s1', kind: 'group', scope: 'session', project: 'demo', session: 's1', label: '会话 s1' }
    const memNode = { id: 'm1', kind: 'memory', scope: 'project', label: '记忆摘要', memory: '完整记忆内容' }
    const topicNode = { id: 't1', kind: 'memory', isTopic: true, scope: 'global', title: '主题页', label: '主题页' }
    check('default graph labels show global, project, and session groups only',
      showLabel(grpGlobal, { isHovered: false, zoom: 1 }) === true
        && showLabel(grpProj, { isHovered: false, zoom: 1 }) === true
        && showLabel(grpSess, { isHovered: false, zoom: 1 }) === true)
    check('zooming in never floods memory or topic labels without hover',
      showLabel(memNode, { isHovered: false, zoom: 3.0, hasRelationEdge: false }) === false
        && showLabel(topicNode, { isHovered: false, zoom: 3.0, hasRelationEdge: false }) === false)
    check('memories connected by relation edges show content by default',
      showLabel(memNode, { isHovered: false, zoom: 1.0, hasSelection: false, hasRelationEdge: true }) === true)
    check('clicking a node reveals content for itself and connected neighbors while hiding unrelated memories',
      showLabel(memNode, { isHovered: false, hasSelection: true, isSelected: true, hasRelationEdge: false }) === true
        && showLabel(memNode, { isHovered: false, hasSelection: true, isSelectedNeighbor: true, hasRelationEdge: false }) === true
        && showLabel(topicNode, { isHovered: false, hasSelection: true, isSelected: false, isSelectedNeighbor: false, hasRelationEdge: true }) === false)
    check('hovering reveals memory and topic labels',
      showLabel(memNode, { isHovered: true, zoom: 1.0 }) === true
        && showLabel(topicNode, { isHovered: true, zoom: 1.0 }) === true)
    check('resolveGraphNodeLabel prefers sidebar session title over raw id label',
      resolveLabel(grpSess, { s1: '左侧会话真实标题' }) === '左侧会话真实标题',
      resolveLabel(grpSess, { s1: '左侧会话真实标题' }))
  }
}

// --- settings & panel component exports ---------------------------------
check('Settings and MemoryPanel are exported',
  typeof exported?.Settings === 'function' && typeof exported?.MemoryPanel === 'function' && typeof exported?.GraphView === 'function' && typeof exported?.DotPanel === 'function' && typeof exported?.DotConfigModal === 'function')
if (typeof exported?.isProjectWatchedByDot === 'function') {
  const watched = exported.isProjectWatchedByDot
  check('isProjectWatchedByDot handles all, include, and exclude cleanly',
    watched('alpha', { scopeMode: 'all', projects: [] }) === true
      && watched('alpha', { scopeMode: 'exclude', projects: ['beta'] }) === true
      && watched('beta', { scopeMode: 'exclude', projects: ['beta'] }) === false
      && watched('alpha', { scopeMode: 'include', projects: ['alpha'] }) === true
      && watched('beta', { scopeMode: 'include', projects: ['alpha'] }) === false)
}
check('client bundle mentions new automation and storage controls',
  source.includes('wikiDistill') && source.includes('autoInject') && source.includes('preStepRecall')
    && source.includes('hybridVector') && source.includes('/wiki/enrich') && source.includes('/wiki/compact'))

console.log('')
console.log('failures:', failures.length, failures)
process.exit(failures.length ? 1 : 0)
