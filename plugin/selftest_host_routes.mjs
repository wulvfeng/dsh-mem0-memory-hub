/**
 * Host /mem0/api request-safety checks that execute the real handler.
 *
 * index.js is loaded with a stub Cordis context; no Python service is started
 * (the temporary install root has no server script) and every case below is
 * rejected or answered before any service call is needed.
 *
 *   node plugin/selftest_host_routes.mjs
 */
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { Readable } from 'node:stream'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from './index.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)
const failures = []
function check(name, cond, detail) {
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''))
  if (!cond) failures.push(name)
}

const scratch = mkdtempSync(join(ROOT, '.selftest-host-routes-'))
const installRoot = join(scratch, 'install')
const home = join(scratch, 'home')
const previousSkip = process.env.MEM0_SKIP_SETUP
const previousStateDir = process.env.MEM0_STATE_DIR
const previousDataDir = process.env.MEM0_DATA_DIR
process.env.MEM0_SKIP_SETUP = '1'
delete process.env.MEM0_STATE_DIR
delete process.env.MEM0_DATA_DIR

let route = null
const cleanups = []
const stub = {
  logger: { info() {}, warn() {}, debug() {} },
  effect(fn) {
    const dispose = fn()
    if (typeof dispose === 'function') cleanups.push(dispose)
  },
  tools: { register() {} },
  inject(deps, callback) {
    if (!deps.includes('webServer')) return
    callback({
      effect(fn) {
        const dispose = fn()
        if (typeof dispose === 'function') cleanups.push(dispose)
      },
      webServer: { register(options) { route = options; return function () {} } },
    })
  },
  on() {},
  agents: { list() { return [] } },
}

// No interpreter / server in the temp root: apply() must not spawn or install.
apply(stub, { root: installRoot, home, pythonPath: join(installRoot, 'missing-python.exe') })

function makeRequest(method, path, headers, body) {
  const req = new Readable({ read() {} })
  req.method = method
  req.url = '/mem0/api' + path
  req.headers = headers || {}
  if (body !== undefined) req.push(body)
  req.push(null)
  return req
}

function makeResponse() {
  let resolveDone
  const done = new Promise((resolve) => { resolveDone = resolve })
  const res = {
    status: 0,
    body: null,
    writeHead(status) { this.status = status },
    end(text) { this.body = text; resolveDone(this) },
  }
  return { res, done }
}

async function call(method, path, options = {}) {
  const headers = Object.assign({ host: '127.0.0.1:64355' }, options.headers || {})
  const req = makeRequest(method, path, headers, options.body)
  const { res, done } = makeResponse()
  await route.handler(req, res)
  const response = await Promise.race([done, new Promise((resolve) => setTimeout(() => resolve({ status: 0, body: null, hung: true }), 3000))])
  let doc = null
  try { doc = JSON.parse(response.body) } catch (error) { void error }
  return { status: response.status, doc, hung: !!response.hung }
}

try {
  check('route registered under /mem0/api', !!route && route.kind === 'prefix' && route.path === '/mem0/api')
  check('auth selector admits loopback Host', route.auth({ headers: { host: '127.0.0.1:64355' } }) === 'anonymous')
  check('auth selector refuses foreign Host', route.auth({ headers: { host: 'evil.example.com' } }) === 'deny')

  // --- mutation routes refuse cross-origin and wrong content-type ---------
  const mutationRoutes = [
    ['POST', '/add'], ['POST', '/delete'], ['POST', '/set'], ['POST', '/batch'],
    ['POST', '/settings'], ['POST', '/session-config'], ['POST', '/persona'],
    ['POST', '/embed/config'], ['POST', '/storage'], ['POST', '/migrate'],
    ['POST', '/queries'], ['POST', '/ingest'], ['POST', '/wiki/graph/config'],
    ['POST', '/wiki/enrich'], ['POST', '/wiki/compact'],
    ['POST', '/assistant/persona'], ['POST', '/assistant/config'], ['POST', '/assistant/scan'],
    ['POST', '/assistant/reports/read'], ['POST', '/assistant/reports/delete'], ['POST', '/assistant/reports/promote'],
    ['POST', '/assistant/chat'], ['POST', '/assistant/chat/clear'],
    ['POST', '/assistant/chat/stream'],
    ['POST', '/deps/install'],
  ]
  const crossOrigin = await call('POST', '/delete', {
    headers: { origin: 'https://evil.example.com', 'content-type': 'application/json' },
    body: JSON.stringify({ ids: ['x'] }),
  })
  check('cross-origin mutation is refused with 403', crossOrigin.status === 403, crossOrigin.status)

  for (const [method, path] of mutationRoutes) {
    const wrongType = await call(method, path, { headers: { 'content-type': 'text/plain' }, body: '{}' })
    check('wrong content-type is refused with 415 on ' + path, wrongType.status === 415 && wrongType.doc && wrongType.doc.ok === false,
      { status: wrongType.status, error: wrongType.doc && wrongType.doc.error })
    const badJson = await call(method, path, { headers: { 'content-type': 'application/json' }, body: '{not json' })
    check('malformed JSON is refused with 400 on ' + path, badJson.status === 400 && badJson.doc && badJson.doc.ok === false,
      { status: badJson.status, error: badJson.doc && badJson.doc.error })
    const primitive = await call(method, path, { headers: { 'content-type': 'application/json' }, body: '[]' })
    check('non-object JSON is refused with 400 on ' + path, primitive.status === 400, primitive.status)
  }

  // --- body size cap -------------------------------------------------------
  const huge = await call('POST', '/add', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'x'.repeat(600 * 1024) }),
  })
  check('oversized body is refused with 413', huge.status === 413, huge.status)

  // --- route-specific input validation ------------------------------------
  const badBatch = await call('POST', '/batch', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids: ['a'], action: 'bogus' }),
  })
  check('unknown batch action is rejected instead of defaulting to project',
    badBatch.status === 400 && /action/.test(String(badBatch.doc && badBatch.doc.error)), badBatch)

  const badScope = await call('POST', '/set', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'abcd1234', scope: '../../evil' }),
  })
  check('invalid scope is rejected by /set', badScope.status === 400, badScope)

  const badAbout = await call('POST', '/set', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'abcd1234', about: 'everyone' }),
  })
  check('invalid about is rejected by /set', badAbout.status === 400, badAbout)

  const traversalSession = await call('POST', '/persona', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scope: 'session', session: '../../evil', text: 'x' }),
  })
  check('traversal session id is rejected by /persona', traversalSession.status === 400, traversalSession)

  const traversalCwd = await call('POST', '/persona', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scope: 'project', cwd: 'C:\\Windows\\System32', text: 'x' }),
  })
  check('foreign workspace cwd is rejected by /persona', traversalCwd.status === 400, traversalCwd)

  const traversalRead = await call('GET', '/persona?scope=session&session=..%2F..%2Fevil')
  check('traversal session id is rejected by GET /persona', traversalRead.status === 400, traversalRead)

  const badSessionConfig = await call('POST', '/session-config', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session: '../escape', persona: 'x' }),
  })
  check('traversal session id is rejected by /session-config', badSessionConfig.status === 400, badSessionConfig)

  const badPolicy = await call('POST', '/settings', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ policy: 'drop-everything' }),
  })
  check('invalid delete policy is rejected by /settings', badPolicy.status === 400, badPolicy)

  const badSettingSession = await call('POST', '/settings', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session: '../bad', autoCapture: false }),
  })
  check('invalid session id is rejected by /settings', badSettingSession.status === 400, badSettingSession)

  const getSettings = await call('GET', '/settings')
  check('GET /settings returns autoInject/preStepRecall/wikiDistill defaults as true',
    getSettings.status === 200
      && getSettings.doc.autoInject === true
      && getSettings.doc.preStepRecall === true
      && getSettings.doc.wikiDistill === true,
    getSettings)

  const saveSettings = await call('POST', '/settings', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ autoInject: false, preStepRecall: false, wikiDistill: false }),
  })
  check('POST /settings updates autoInject/preStepRecall/wikiDistill',
    saveSettings.status === 200
      && saveSettings.doc.autoInject === false
      && saveSettings.doc.preStepRecall === false
      && saveSettings.doc.wikiDistill === false,
    saveSettings)

  const badAutoInject = await call('POST', '/settings', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ autoInject: 'yes' }),
  })
  check('non-boolean autoInject is rejected by /settings', badAutoInject.status === 400, badAutoInject)

  const badStorageEmpty = await call('POST', '/storage', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  check('empty /storage POST is rejected with 400', badStorageEmpty.status === 400, badStorageEmpty)

  const badHybrid = await call('POST', '/storage', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ hybridVector: 'true' }),
  })
  check('non-boolean hybridVector is rejected by /storage', badHybrid.status === 400, badHybrid)

  const badEnrichLimit = await call('POST', '/wiki/enrich', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ limit: 0 }),
  })
  check('invalid limit is rejected by /wiki/enrich', badEnrichLimit.status === 400, badEnrichLimit)

  const badCompactDays = await call('POST', '/wiki/compact', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ days: -3 }),
  })
  check('invalid days is rejected by /wiki/compact', badCompactDays.status === 400, badCompactDays)

  const backfillStop = await call('POST', '/backfill/stop', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  check('/backfill/stop writes stop marker into home/mem0/data',
    backfillStop.status === 200
      && existsSync(join(home, 'mem0', 'data', 'autosave', 'backfill.stop'))
      && !existsSync(join(installRoot, 'data')),
    backfillStop)

  // --- global persona writes go to the configured home --------------------
  const savePersona = await call('POST', '/persona', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scope: 'global', kind: 'persona', text: 'test-persona' }),
  })
  check('global persona saves under the configured home',
    savePersona.status === 200 && savePersona.doc && savePersona.doc.ok === true
      && String(savePersona.doc.path).startsWith(home), savePersona)
  check('global persona file exists in the temp home',
    existsSync(join(home, 'mem0', 'persona.global.md')))

  const unknown = await call('GET', '/does-not-exist')
  check('unknown endpoint returns 404', unknown.status === 404, unknown.status)

  const current = await call('GET', '/current')
  check('/current answers ok', current.status === 200 && current.doc && current.doc.ok === true, current)

  // --- actionable errors when Python is missing ---------------------------
  const panelMissing = await call('GET', '/panel')
  check('GET /panel explains missing Python instead of generic panel load failed',
    panelMissing.status === 503 && panelMissing.doc && panelMissing.doc.ok === false
      && /Python/i.test(String(panelMissing.doc.error || '')),
    panelMissing)

  const storageMissing = await call('GET', '/storage')
  check('GET /storage explains missing Python instead of generic storage unavailable',
    storageMissing.status === 502 && storageMissing.doc && storageMissing.doc.ok === false
      && /Python/i.test(String(storageMissing.doc.error || '')),
    storageMissing)

  // --- three-tier assistant hub & security checks -------------------------
  const badAssistProj = await call('POST', '/assistant/persona', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scope: 'project', cwd: 'C:\\Windows\\System32', persona: 'x', instructions: 'y' }),
  })
  check('POST /assistant/persona rejects unknown project cwd', badAssistProj.status === 400, badAssistProj)

  const emptyAssistPayload = await call('POST', '/assistant/persona', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scope: 'global' }),
  })
  check('POST /assistant/persona rejects empty payload with 400', emptyAssistPayload.status === 400, emptyAssistPayload)

  const saveGlobalAssist = await call('POST', '/assistant/persona', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scope: 'global', persona: '全局搭子', instructions: '先给结论' }),
  })
  check('POST /assistant/persona saves global persona and instructions',
    saveGlobalAssist.status === 200 && saveGlobalAssist.doc && saveGlobalAssist.doc.ok === true
      && existsSync(join(home, 'mem0', 'persona.global.md'))
      && existsSync(join(home, 'mem0', 'instructions.global.md')),
    saveGlobalAssist)

  const assistOverview = await call('GET', '/assistant/overview')
  check('GET /assistant/overview returns saved global persona and instructions',
    assistOverview.status === 200 && assistOverview.doc && assistOverview.doc.ok === true
      && assistOverview.doc.global && assistOverview.doc.global.persona === '全局搭子'
      && assistOverview.doc.global.instructions === '先给结论',
    assistOverview)

  const emptyChat = await call('POST', '/assistant/chat', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question: '   ' }),
  })
  check('POST /assistant/chat rejects empty question with 400', emptyChat.status === 400, emptyChat)
  const emptyStreamChat = await call('POST', '/assistant/chat/stream', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question: '   ' }),
  })
  check('POST /assistant/chat/stream rejects empty question with 400', emptyStreamChat.status === 400, emptyStreamChat)

  // --- pip mirror settings & isolated /deps endpoints ---------------------
  const depsStatus = await call('GET', '/deps/status')
  check('GET /deps/status reports mem0 dep snapshot and China mirrors cleanly',
    depsStatus.status === 200 && depsStatus.doc && depsStatus.doc.ok === true
      && depsStatus.doc.pipMirror === 'auto' && Array.isArray(depsStatus.doc.mirrors) && depsStatus.doc.mirrors.length >= 5
      && depsStatus.doc.mem0 && depsStatus.doc.mem0.ready === false && !depsStatus.doc.mem0.error,
    depsStatus)
  const saveMirror = await call('POST', '/settings', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pipMirror: 'tsinghua', pipIndexUrl: '' }),
  })
  check('POST /settings persists pipMirror preference', saveMirror.status === 200 && saveMirror.doc && saveMirror.doc.pipMirror === 'tsinghua', saveMirror)
  const badMirrorUrl = await call('POST', '/settings', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pipMirror: 'custom', pipIndexUrl: 'ftp://evil.example/simple' }),
  })
  check('POST /settings rejects non-http(s) pipIndexUrl with 400', badMirrorUrl.status === 400, badMirrorUrl)
  const badInstallMirror = await call('POST', '/deps/install', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ backend: 'mem0', mirror: 'unknown-mirror' }),
  })
  check('POST /deps/install rejects unknown mirror with 400', badInstallMirror.status === 400, badInstallMirror)
} finally {
  for (const dispose of cleanups.reverse()) {
    try { dispose() } catch (error) { void error }
  }
  if (previousSkip === undefined) delete process.env.MEM0_SKIP_SETUP
  else process.env.MEM0_SKIP_SETUP = previousSkip
  if (previousStateDir === undefined) delete process.env.MEM0_STATE_DIR
  else process.env.MEM0_STATE_DIR = previousStateDir
  if (previousDataDir === undefined) delete process.env.MEM0_DATA_DIR
  else process.env.MEM0_DATA_DIR = previousDataDir
  rmSync(scratch, { recursive: true, force: true })
}

console.log('')
console.log('failures:', failures.length, failures)
process.exit(failures.length ? 1 : 0)
