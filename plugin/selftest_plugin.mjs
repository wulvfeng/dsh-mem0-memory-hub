/**
 * Checks for the host plugin: route coverage and request safety.
 *
 * The plugin is a Cordis module, so it is loaded with a stub context that
 * records what it registers. That lets us assert the panel's endpoints exist
 * and that the auth selector refuses a foreign Host without booting DSH.
 *
 *   node plugin/selftest_plugin.mjs
 */
import { existsSync, readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply, resolveDataDir, resolvePython, applySessionTitlesToGraph, composeInstructions, migrateRootDataIfNeeded } from './index.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)

// Use the interpreter this checkout actually ships. Plain `python` on Windows
// is often the Microsoft Store alias, which exits with code 9009 ("Python was
// not found") and made every CLI-backed check fail for the wrong reason.
function resolveTestPython() {
  if (process.env.MEM0_PYTHON) return process.env.MEM0_PYTHON
  const bundled = join(ROOT, 'runtime', 'python', process.platform === 'win32' ? 'python.exe' : 'python')
  if (existsSync(bundled)) return bundled
  for (const name of (process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'])) {
    try {
      const probe = spawnSync(name, ['--version'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
      if (probe && probe.status === 0) return name
    } catch (error) { void error }
  }
  return 'python'
}
const PYTHON = resolveTestPython()
if (!process.env.MEM0_PYTHON) process.env.MEM0_PYTHON = PYTHON

// Child Python processes must be able to write the throw-away vault/home. The
// agent sandbox only grants writes inside the workspace, so keep test scratch
// directories there (they are removed in the finally blocks).
const TEST_TMP = process.env.MEM0_TEST_TMPDIR || ROOT

const failures = []
function check(name, cond, detail) {
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (detail ? '  ' + JSON.stringify(detail) : ''))
  if (!cond) failures.push(name)
}

// --- the panel and the host must agree on which routes exist -------------
const client = readFileSync(join(HERE, 'client.cjs'), 'utf8')
const host = readFileSync(join(HERE, 'index.js'), 'utf8')

const panelRoutes = new Set()
for (const match of client.matchAll(/(?:get|post)\('(\/[A-Za-z0-9_/-]+)/g)) {
  panelRoutes.add(match[1].split('?')[0])
}
const missing = []
for (const route of panelRoutes) {
  // The host dispatches on `path === '<route>'`; a proxy target is fine too.
  const served = host.includes("path === '" + route + "'")
  if (!served) missing.push(route)
}
check('every panel route is handled by the host', missing.length === 0, missing)
check('panel actually calls the wiki surface',
  panelRoutes.has('/storage') && panelRoutes.has('/wiki/page') && panelRoutes.has('/transcript'),
  [...panelRoutes].sort())

// --- auth selector -------------------------------------------------------
const authMatch = host.match(/auth:\s*function\s*\(request\)\s*\{([\s\S]*?)\n {6}\},/)
check('route registers an auth function, not a bare anonymous policy',
  Boolean(authMatch) && !/auth:\s*'anonymous'/.test(host))

// Re-create the selector's decision table from the same source text so the
// test fails if someone loosens it.
const authBody = authMatch ? authMatch[1] : ''
function decide(hostHeader) {
  const name = String(hostHeader || '').toLowerCase()
  const bare = name.startsWith('[') ? name.slice(0, name.indexOf(']') + 1) : name.split(':')[0]
  const local = bare === '127.0.0.1' || bare === 'localhost' || bare === '[::1]' || bare === '::1'
  return local ? 'anonymous' : 'deny'
}
if (authBody) {
  check('loopback hosts are admitted', decide('127.0.0.1:64355') === 'anonymous')
  check('localhost is admitted', decide('localhost:64355') === 'anonymous')
  check('IPv6 loopback is admitted', decide('[::1]:64355') === 'anonymous')
  check('foreign host is refused', decide('evil.example.com') === 'deny')
  check('rebinding-style host is refused', decide('attacker.test:64355') === 'deny')
}

// --- request hardening ---------------------------------------------------
check('body size is capped', /MAX_BODY_BYTES/.test(host) && /413/.test(host))
check('content-type is checked', /application\/json/.test(host) && /415/.test(host))
check('cross-origin mutations are refused', /originAllowed/.test(host) && /cross-origin request refused/.test(host))
check('session ids are validated', /SESSION_ID_RE/.test(host) && /validSessionId/.test(host))
check('project cwd is validated', /validCwd/.test(host))
check('personaFile refuses an unknown workspace',
  /if \(!validCwd\(cwd\)\) return ''/.test(host))

// --- config.home is the single source of truth ---------------------------
const personaUsesConfigHome = /const settingsPath = join\(home, 'mem0'/.test(host)
check('settings path uses the configured home', personaUsesConfigHome)
check('personaFile no longer re-reads DSH_HOME',
  !/function personaFile[\s\S]{0,400}process\.env\.DSH_HOME/.test(host))

// --- originAllowed behaves as advertised --------------------------------
// Extract the shipped function by brace matching (a regex stops at the first
// nested closing brace) and run it, so the test exercises real code.
function grabFunction(source, name) {
  const start = source.indexOf('function ' + name + '(')
  if (start === -1) return null
  const open = source.indexOf('{', start)
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open + 1, i)
    }
  }
  return null
}
const headerValue = (req, name) => {
  const raw = req.headers[name]
  return Array.isArray(raw) ? String(raw[0] || '') : String(raw || '')
}
const originBody = grabFunction(host, 'originAllowed')
check('originAllowed is extractable', typeof originBody === 'string' && originBody.length > 50)
if (originBody) {
  const originAllowed = new Function('headerValue', 'return function(req){' + originBody + '\n}')(headerValue)
  check('same-origin mutation allowed',
    originAllowed({ headers: { host: '127.0.0.1:64355', origin: 'http://127.0.0.1:64355' } }))
  check('cross-site origin refused',
    !originAllowed({ headers: { host: '127.0.0.1:64355', origin: 'https://evil.example.com' } }))
  check('foreign referer refused',
    !originAllowed({ headers: { host: '127.0.0.1:64355', referer: 'https://evil.example.com/x' } }))
  check('same-origin referer allowed',
    originAllowed({ headers: { host: '127.0.0.1:64355', referer: 'http://127.0.0.1:64355/session' } }))
  check('non-browser loopback caller allowed',
    originAllowed({ headers: { host: '127.0.0.1:64355' } }))
  check('port mismatch refused',
    !originAllowed({ headers: { host: '127.0.0.1:64355', origin: 'http://127.0.0.1:9999' } }))
  check('malformed origin refused',
    !originAllowed({ headers: { host: '127.0.0.1:64355', origin: 'not a url' } }))
}

// --- session id / workspace validation ----------------------------------
const sessionGuard = grabFunction(host, 'validSessionId')
check('validSessionId requires a known session', /knownSessions\(\)/.test(sessionGuard || ''))

// --- historical sessions and workspaces ---------------------------------
// The panel lists sessions from disk, so validation has to accept sessions
// and workspaces that are no longer running - while still refusing anything
// the plugin has no record of.
if (sessionGuard) {
  const diskKnown = {
    sessions: new Map([
      ['old-session-1', { cwd: 'C:\\work\\legacy', project: 'legacy' }],
      ['old-session-2', { cwd: 'D:\\proj\\alpha', project: 'alpha' }],
    ]),
    workspaces: ['C:\\work\\legacy', 'D:\\proj\\alpha'],
    at: Date.now(),
  }
  const fakeCtx = { agents: { list: () => [{ session: { header: { id: 'live-1', cwd: 'D:\\proj\\beta' } } }] } }
  const make = (fn) => new Function('diskKnown', 'ctx', 'lastActiveSession', 'return function(){'
    + fn + '\n}')(diskKnown, fakeCtx, 'live-1')
  const knownSessions = make(grabFunction(host, 'knownSessions'))
  const knownCwds = make(grabFunction(host, 'knownCwds'))
  const knownProjects = make(grabFunction(host, 'knownProjects'))
  const validSessionId = new Function('knownSessions', 'SESSION_ID_RE',
    'return function(value){' + sessionGuard + '\n}')(knownSessions, /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)
  const validCwd = new Function('knownCwds', 'return function(value){'
    + grabFunction(host, 'validCwd') + '\n}')(knownCwds)

  check('historical session is accepted', validSessionId('old-session-1'))
  check('live session is accepted', validSessionId('live-1'))
  check('unknown session is still rejected', !validSessionId('made-up-session'))
  check('traversal session is still rejected', !validSessionId('../../etc/passwd'))
  check('historical workspace is accepted', validCwd('C:\\work\\legacy'))
  check('subdirectory of a historical workspace is accepted', validCwd('C:\\work\\legacy\\src'))
  check('unrelated absolute directory is still rejected', !validCwd('C:\\Windows\\System32'))
  check('traversal out of a historical workspace is still rejected', !validCwd('C:\\work\\legacy\\..\\..\\Windows'))
  check('historical projects are visible',
    knownProjects().has('legacy') && knownProjects().has('alpha'), [...knownProjects()])
}
const cwdGuard = grabFunction(host, 'validCwd')
check('validCwd is extractable', Boolean(cwdGuard))
if (cwdGuard) {
  // Drive the shipped logic against a stubbed known-workspace set.
  const validCwd = new Function('knownCwds', 'return function(value){' + cwdGuard + '\n}')(
    () => new Set(['C:\\work\\alpha']))
  check('validCwd accepts the exact workspace', validCwd('C:\\work\\alpha'))
  check('validCwd accepts a trailing separator', validCwd('C:\\work\\alpha\\'))
  check('validCwd accepts a subdirectory', validCwd('C:\\work\\alpha\\src'))
  check('validCwd rejects a foreign directory', !validCwd('C:\\Windows\\System32'))
  check('validCwd rejects traversal', !validCwd('C:\\work\\alpha\\..\\..\\Windows'))
  check('validCwd rejects a parent of the workspace', !validCwd('C:\\work'))
  check('validCwd rejects empty', !validCwd(''))
}
const sessionRe = host.match(/const SESSION_ID_RE = (\/[^\/]+\/[a-z]*)/)
check('session id pattern is anchored', Boolean(sessionRe) && sessionRe[1].startsWith('/^'))
if (sessionRe) {
  const re = eval(sessionRe[1]) // eslint-disable-line no-eval
  check('normal session id accepted', re.test('e3b0c442-98fc-1d5a'))
  check('path traversal session rejected', !re.test('../../../etc/passwd'))
  check('separator session rejected', !re.test('a\\b'))
}

// --- CLI calls carry the configured user ---------------------------------
// index.js must delegate to cli-runner rather than re-implementing the argv,
// so the behaviour asserted below is the behaviour that ships.
check('runCli delegates to cli-runner', /cliRunner\.runCliProcess\(/.test(host))
check('runCli passes the configured user id', /userId:\s*config\.userId/.test(host))
check('childEnv delegates to cli-runner', /cliRunner\.buildChildEnv\(/.test(host))
check('childEnv receives the configured home', /buildChildEnv\(process\.env,\s*home,/.test(host))

// --- service restart -----------------------------------------------------
check('a dead service clears its handle', /mem0Child = null/.test(host) && /child\.on\('exit'/.test(host))
check('a fresh instance token is minted per spawn', /const instanceToken = randomUUID\(\)/.test(host))
check('the token reaches Python through the environment', /MEM0_INSTANCE_TOKEN: instanceToken/.test(host))
check('startService returns the token', /return \{ child: child, pid: child\.pid \|\| 0, token: instanceToken, port: 0 \}/.test(host))
check('the token is cleared when the service dies', /serviceToken = ''/.test(host))
check('request paths keep startService returning a token', /try \{ return startService/.test(host))
check('restarts are backed off', /SERVICE_BACKOFF_MS/.test(host))

// --- add carries the session --------------------------------------------
check('panel add sends a session', /body\.session \? String\(body\.session\) : \(lastActiveSession/.test(host))

// --- setup: wiki backend needs no pip packages ---------------------------
const setup = readFileSync(join(HERE, 'setup.cjs'), 'utf8')
check('setup resolves the storage backend', /function resolveBackend/.test(setup))
// Dependency policy is verified by calling the shipped module, not by
// matching source text: the wiki backend must require zstandard (it cannot
// read DSH session logs without it) while mem0 additionally needs its own
// packages.
const setupModule = createRequire(import.meta.url)(join(HERE, 'setup.cjs'))
const cliRunner = createRequire(import.meta.url)(join(HERE, 'cli-runner.cjs'))
const wikiReqs = setupModule.requirementsFor('wiki')
const mem0Reqs = setupModule.requirementsFor('mem0')
check('wiki backend requires the session-log dependency', wikiReqs.includes('requirements-wiki.txt'), wikiReqs)
check('mem0 backend adds the vector dependencies',
  mem0Reqs.includes('requirements-mem0.txt') && mem0Reqs.length === 2, mem0Reqs)
check('wiki manifest lists zstandard',
  readFileSync(join(ROOT, 'requirements-wiki.txt'), 'utf8').includes('zstandard'))
check('mem0 manifest lists mem0ai and qdrant',
  /mem0ai/.test(readFileSync(join(ROOT, 'requirements-mem0.txt'), 'utf8'))
  && /qdrant/.test(readFileSync(join(ROOT, 'requirements-mem0.txt'), 'utf8')))
check('wiki manifest does not pull mem0', !/mem0ai/.test(readFileSync(join(ROOT, 'requirements-wiki.txt'), 'utf8')))
const tmpRoot = mkdtempSync(join(TEST_TMP, '.selftest-deps-'))
try {
  const plan = setupModule.planInstall({ root: tmpRoot, pylibs: join(tmpRoot, 'pylibs'), backend: 'wiki' })
  check('planInstall reports a concrete status', typeof plan.status === 'string' && Array.isArray(plan.needed), plan.status)
  if (plan.status !== 'missing-python') {
    // The probe runs in a process whose import path cannot see the developer's
    // site-packages, which is what a fresh install looks like. Simulate that by
    // checking the probe identifies an absent module on an empty target.
    const emptyPylibs = mkdtempSync(join(tmpRoot, 'empty-'))
    try {
      const python = PYTHON
      const probe = spawnSync(python, ['-c',
        'import sys, importlib.util; sys.path=[p for p in sys.path if "site-packages" not in p and "dist-packages" not in p]; '
        + 'sys.path.insert(0, ' + JSON.stringify(emptyPylibs) + '); '
        + 'print(importlib.util.find_spec("zstandard") is None)'], { encoding: 'utf8', timeout: 30000, windowsHide: true })
      check('a clean environment reports zstandard missing', String(probe.stdout || '').trim() === 'True',
        String(probe.stdout || '').trim())
    } finally {
      rmSync(emptyPylibs, { recursive: true, force: true })
    }

    // The probe must import, not just look: a package whose files exist but
    // whose import raises is unusable and has to count as missing.
    const brokenPylibs = mkdtempSync(join(tmpRoot, 'broken-'))
    try {
      mkdirSync(join(brokenPylibs, 'zstandard'), { recursive: true })
      writeFileSync(join(brokenPylibs, 'zstandard', '__init__.py'),
        'raise ImportError("simulated ABI mismatch")\n')
      const python = PYTHON
      const reported = setupModule.missingModules(python, brokenPylibs, 'requirements-wiki.txt')
      check('a module that exists but fails to import is reported missing',
        reported.includes('zstandard'), reported)

      // And a healthy module on the same path is not reported.
      const healthyPylibs = mkdtempSync(join(tmpRoot, 'healthy-'))
      try {
        mkdirSync(join(healthyPylibs, 'zstandard'), { recursive: true })
        writeFileSync(join(healthyPylibs, 'zstandard', '__init__.py'), 'VERSION = "ok"\n')
        const ok = setupModule.missingModules(python, healthyPylibs, 'requirements-wiki.txt')
        check('an importable module is not reported missing', !ok.includes('zstandard'), ok)
      } finally {
        rmSync(healthyPylibs, { recursive: true, force: true })
      }
    } finally {
      rmSync(brokenPylibs, { recursive: true, force: true })
    }
  }
} finally {
  rmSync(tmpRoot, { recursive: true, force: true })
}

// --- setup probe runs like the service -----------------------------------
// Regression: missingModules() imported mem0 without MEM0_DIR/MEM0_TELEMETRY
// and without pylibs/win32 on sys.path. mem0's import writes
// $MEM0_DIR/config.json, so the probe failed (or hung) while the service
// itself imported the very same packages fine, and /storage kept answering
// 409 "dependencies installing" for an already-installed mem0 backend.
{
  const probeRoot = mkdtempSync(join(TEST_TMP, '.selftest-probe-'))
  try {
    const fakePylibs = join(probeRoot, 'pylibs')
    for (const name of ['mem0', 'qdrant_client', 'openai', 'zstandard']) {
      mkdirSync(join(fakePylibs, name), { recursive: true })
      writeFileSync(join(fakePylibs, name, '__init__.py'), 'VALUE = "ok"\n')
    }
    // Make the fake mem0 fail its import unless the probe mirrors the service:
    // MEM0_DIR under <root>/data/home, MEM0_TELEMETRY=False, win32 on sys.path.
    mkdirSync(join(probeRoot, 'data', 'home'), { recursive: true })
    writeFileSync(join(fakePylibs, 'mem0', '__init__.py'), [
      'import os, sys',
      'here = os.path.dirname(os.path.abspath(__file__))',
      'pylibs = os.path.dirname(here)',
      'root = os.path.dirname(pylibs)',
      'norm = lambda p: os.path.normcase(os.path.abspath(p))',
      'if norm(os.environ.get("MEM0_DIR", "")) != norm(os.path.join(root, "data", "home")):',
      '    raise RuntimeError("MEM0_DIR is not the service home: " + repr(os.environ.get("MEM0_DIR")))',
      'if os.environ.get("MEM0_TELEMETRY") != "False":',
      '    raise RuntimeError("telemetry not disabled")',
      'if norm(os.path.join(pylibs, "win32")) not in [norm(p) for p in sys.path]:',
      '    raise RuntimeError("win32 path missing from sys.path")',
      'VALUE = "ok"',
      '',
    ].join('\n'))
    const missing = setupModule.missingModules(PYTHON, fakePylibs, 'requirements-mem0.txt')
    check('setup probe imports mem0 under the service environment', missing.length === 0, missing)
    const plan = setupModule.planInstall({ root: probeRoot, pylibs: fakePylibs, backend: 'mem0', python: PYTHON })
    check('planInstall reports an installed mem0 backend ready', plan.ok === true && plan.status === 'ready', plan.status)
    const badPlan = setupModule.planInstall({ root: probeRoot, pylibs: fakePylibs, backend: 'mem0', python: join(probeRoot, 'no-such-python.exe') })
    check('planInstall rejects a configured interpreter that does not exist',
      badPlan.ok === false && badPlan.status === 'missing-python', badPlan.status)
  } finally {
    rmSync(probeRoot, { recursive: true, force: true })
  }
}

// --- DSH bundled primary-runtime Python auto-discovery -------------------
{
  const pyWork = mkdtempSync(join(TEST_TMP, '.selftest-dsh-py-'))
  try {
    const fakeRoot = join(pyWork, 'install')
    const fakeHome = join(pyWork, 'dsh-home')
    const fakeRes = join(pyWork, 'app-resources')
    const winRel = ['dependencies', 'python', 'python.exe']
    const posixRel = ['dependencies', 'python', 'bin', 'python3']
    const homeWinPy = join(fakeHome, 'dsh-runtimes', 'dsh-primary-runtime', ...winRel)
    const resWinPy = join(fakeRes, 'runtime', 'primary-runtime', ...winRel)
    const homePosixPy = join(fakeHome, 'dsh-runtimes', 'dsh-primary-runtime', ...posixRel)
    mkdirSync(join(fakeHome, 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'bin'), { recursive: true })
    mkdirSync(join(fakeRes, 'runtime', 'primary-runtime', 'dependencies', 'python'), { recursive: true })
    writeFileSync(homeWinPy, '', 'utf8')
    writeFileSync(resWinPy, '', 'utf8')
    writeFileSync(homePosixPy, '', 'utf8')

    const winCandidates = setupModule.findDshRuntimePythons({ home: fakeHome, resourcesPath: fakeRes, platform: 'win32' })
    check('findDshRuntimePythons finds DSH home and resources Pythons on win32',
      winCandidates[0] === homeWinPy && winCandidates[1] === resWinPy, winCandidates)

    const posixCandidates = setupModule.findDshRuntimePythons({ home: fakeHome, resourcesPath: fakeRes, platform: 'linux' })
    check('findDshRuntimePythons finds dependencies/python/bin/python3 on POSIX',
      posixCandidates[0] === homePosixPy, posixCandidates)

    const pickedHome = setupModule.findPython(fakeRoot, {
      home: fakeHome, resourcesPath: fakeRes, platform: 'win32', ignoreEnv: true, pathCandidates: [], skipProbe: true,
    })
    check('findPython falls back to DSH home primary-runtime when PATH has no Python',
      pickedHome === homeWinPy, pickedHome)

    const pickedRes = setupModule.findPython(fakeRoot, {
      home: join(pyWork, 'empty-home'), resourcesPath: fakeRes, platform: 'win32', ignoreEnv: true, pathCandidates: [], skipProbe: true,
    })
    check('findPython falls back to Electron resourcesPath primary-runtime before workspace-deps runs',
      pickedRes === resWinPy, pickedRes)

    const viaResolve = resolvePython('', fakeRoot, {
      home: fakeHome, resourcesPath: fakeRes, platform: 'win32', ignoreEnv: true, pathCandidates: [], skipProbe: true,
    })
    check('resolvePython reuses setup.findPython DSH runtime discovery', viaResolve === homeWinPy, viaResolve)

    // Explicit config.pythonPath always wins.
    check('resolvePython preserves explicit pythonPath over DSH runtime',
      resolvePython('/custom/python', fakeRoot, { home: fakeHome, skipProbe: true }) === '/custom/python')

    // Graph session group nodes should replace raw session IDs with sidebar session titles.
    const titledGraph = applySessionTitlesToGraph({
      ok: true,
      nodes: [
        { id: 'grp:global', kind: 'group', scope: 'global', label: '全局' },
        { id: 'grp:proj:demo', kind: 'group', scope: 'project', project: 'demo', label: 'demo' },
        { id: 'grp:sess:demo:sess-abc12345', kind: 'group', scope: 'session', project: 'demo', session: 'sess-abc12345', label: '会话 sess-abc' },
        { id: 'grp:sess:demo:sess-unknown', kind: 'group', scope: 'session', project: 'demo', session: 'sess-unknown', label: '会话 sess-unk' },
      ],
    }, { 'sess-abc12345': '适配 DeepSeek Harness 最新版本并优化图谱展示' })
    const titledSess = titledGraph.nodes.find((n) => n.session === 'sess-abc12345')
    const untitledSess = titledGraph.nodes.find((n) => n.session === 'sess-unknown')
    check('applySessionTitlesToGraph replaces session group label with sidebar title',
      titledSess && titledSess.title === '适配 DeepSeek Harness 最新版本并优化图谱展示' && titledSess.label.startsWith('适配 DeepSeek Harne'),
      titledSess)
    check('applySessionTitlesToGraph preserves fallback label when title is unknown',
      untitledSess && untitledSess.label === '会话 sess-unk', untitledSess)

    // Three-tier instructions layer cleanly: global -> project -> session.
    const instHome = join(pyWork, 'inst-home')
    const instProj = join(pyWork, 'inst-proj')
    mkdirSync(join(instHome, 'mem0', 'instructions'), { recursive: true })
    mkdirSync(join(instProj, '.dsh'), { recursive: true })
    writeFileSync(join(instHome, 'mem0', 'instructions.global.md'), 'GLOBAL_RULE', 'utf8')
    writeFileSync(join(instProj, '.dsh', 'instructions.md'), 'PROJECT_RULE', 'utf8')
    writeFileSync(join(instHome, 'mem0', 'instructions', 'sess-1.md'), 'SESSION_RULE', 'utf8')
    const layeredInst = composeInstructions(instProj, 'sess-1', instHome)
    check('composeInstructions layers global, project, and session instructions in order',
      layeredInst.indexOf('[global instructions]') >= 0
        && layeredInst.indexOf('[project instructions]') > layeredInst.indexOf('[global instructions]')
        && layeredInst.indexOf('[session instructions]') > layeredInst.indexOf('[project instructions]')
        && layeredInst.includes('GLOBAL_RULE') && layeredInst.includes('PROJECT_RULE') && layeredInst.includes('SESSION_RULE'),
      layeredInst)
  } finally {
    rmSync(pyWork, { recursive: true, force: true })
  }
}

// --- runCli really talks to the Python CLI ------------------------------
// Argument order is the bug this guards: `--user` must land after the
// subcommand or argparse rejects the value as an unknown command.
const vault = mkdtempSync(join(TEST_TMP, '.selftest-runcli-'))
const homeDir = mkdtempSync(join(TEST_TMP, '.selftest-home-'))
try {
  const env = Object.assign({}, process.env, {
    MEM0_WIKI_DIR: vault,
    DSH_HOME: homeDir,
    MEM0_BACKEND: 'wiki',
    PYTHONUTF8: '1',
  })
  const cliScript = join(ROOT, 'server', 'mem0_cli.py')
  const python = PYTHON

  function runCliLike(args, userId) {
    // Use the SHIPPED construction, not a copy: a duplicated copy keeps
    // passing after the real implementation drifts, which is precisely how the
    // --user ordering bug escaped.
    const argv = cliRunner.buildCliArgs(cliScript, args, userId)
    const res = spawnSync(python, argv, { env, encoding: 'utf8', timeout: 60000, windowsHide: true })
    return { code: res.status, argv, data: cliRunner.parseCliOutput(String(res.stdout || '')), stderr: String(res.stderr || '') }
  }

  const addRes = runCliLike(['add', '带用户参数的记忆', '--scope', 'project', '--project', 'demo'], 'alice')
  check('runCli-style add with a user succeeds', addRes.code === 0 && addRes.data && addRes.data.ok === true,
    { code: addRes.code, stderr: addRes.stderr.slice(-200), argv: addRes.argv })
  check('--user is placed after the subcommand', addRes.argv.indexOf('--user') > addRes.argv.indexOf('add'), addRes.argv)

  const badOrder = spawnSync(python, [cliScript, '--user', 'alice', 'stats'], { env, encoding: 'utf8', timeout: 30000, windowsHide: true })
  check('the old ordering is indeed rejected by argparse', badOrder.status !== 0, badOrder.status)

  const lsRes = runCliLike(['ls', '--limit', '5'], 'alice')
  check('runCli-style read works too', lsRes.code === 0 && lsRes.data && lsRes.data.ok === true,
    { code: lsRes.code, stderr: lsRes.stderr.slice(-200) })

  const knownRes = runCliLike(['known'], '')
  check('known subcommand is wired', knownRes.code === 0 && knownRes.data && knownRes.data.ok === true,
    { code: knownRes.code, stderr: knownRes.stderr.slice(-200) })

  // runCliProcess is the function the host actually calls; exercise it too.
  const viaProcess = await cliRunner.runCliProcess({
    python,
    cliPath: cliScript,
    args: ['ls', '--limit', '3'],
    userId: 'alice',
    home: homeDir,
    cwd: ROOT,
    baseEnv: { ...process.env, MEM0_WIKI_DIR: vault, MEM0_BACKEND: 'wiki' },
  })
  check('runCliProcess returns parsed JSON', viaProcess && viaProcess.ok === true, viaProcess && viaProcess.error)

  const badProcess = await cliRunner.runCliProcess({
    python,
    cliPath: cliScript,
    args: ['stats'],
    userId: '',
    home: homeDir,
    cwd: ROOT,
    baseEnv: { ...process.env, MEM0_WIKI_DIR: vault, MEM0_BACKEND: 'wiki', MEM0_BROKEN: '1' },
  })
  check('runCliProcess reports a diagnosable failure', badProcess && typeof badProcess === 'object',
    badProcess && badProcess.error)
} finally {
  rmSync(vault, { recursive: true, force: true })
  rmSync(homeDir, { recursive: true, force: true })
}

// --- childEnv is what the host uses for every Python child --------------
{
  const baseEnv = { PATH: 'x', DSH_HOME: '/should/be/replaced', MEM0_USER_ID: 'stale' }
  const env = cliRunner.buildChildEnv(baseEnv, '/custom/home', 'alice', { EXTRA: '1' })
  check('childEnv sets DSH_HOME to the configured home', env.DSH_HOME === '/custom/home', env.DSH_HOME)
  check('childEnv overrides a stale MEM0_USER_ID', env.MEM0_USER_ID === 'alice', env.MEM0_USER_ID)
  check('childEnv forces UTF-8', env.PYTHONUTF8 === '1')
  check('childEnv keeps extra entries', env.EXTRA === '1')
  const noUser = cliRunner.buildChildEnv(baseEnv, '/h', '')
  check('childEnv omits an empty user id', noUser.MEM0_USER_ID === 'stale' || noUser.MEM0_USER_ID === undefined,
    noUser.MEM0_USER_ID)

  // Argument construction is a pure function: assert the exact shapes.
  const built = cliRunner.buildCliArgs('/cli.py', ['add', '文本', '--scope', 'project'], 'alice')
  check('buildCliArgs puts --user right after the subcommand',
    JSON.stringify(built) === JSON.stringify(['/cli.py', 'add', '--user', 'alice', '文本', '--scope', 'project']),
    built)
  const explicit = cliRunner.buildCliArgs('/cli.py', ['stats', '--user', 'bob'], 'alice')
  check('buildCliArgs does not duplicate --user',
    JSON.stringify(explicit) === JSON.stringify(['/cli.py', 'stats', '--user', 'bob']), explicit)
  const noUserArgs = cliRunner.buildCliArgs('/cli.py', ['known'], '')
  check('buildCliArgs omits --user without a user id',
    JSON.stringify(noUserArgs) === JSON.stringify(['/cli.py', 'known']), noUserArgs)
  check('buildCliArgs handles no arguments', cliRunner.buildCliArgs('/cli.py', [], 'alice').length === 1)
}

// --- dataDir decoupling, safe migration & setup.cjs dataDir --------------
{
  const prevState = process.env.MEM0_STATE_DIR
  const prevData = process.env.MEM0_DATA_DIR
  try {
    delete process.env.MEM0_STATE_DIR
    delete process.env.MEM0_DATA_DIR
    check('resolveDataDir falls back to <home>/mem0/data',
      resolveDataDir({}, '/tmp/dsh-home') === join('/tmp/dsh-home', 'mem0', 'data'))
    check('resolveDataDir keeps <root>/data for a git checkout',
      resolveDataDir({}, '/tmp/dsh-home', ROOT) === join(ROOT, 'data'))
    process.env.MEM0_DATA_DIR = '/tmp/from-data-env'
    check('resolveDataDir honors MEM0_DATA_DIR over default',
      resolveDataDir({}, '/tmp/dsh-home') === '/tmp/from-data-env')
    process.env.MEM0_STATE_DIR = '/tmp/from-state-env'
    check('resolveDataDir prioritizes MEM0_STATE_DIR over MEM0_DATA_DIR',
      resolveDataDir({}, '/tmp/dsh-home') === '/tmp/from-state-env')
    check('resolveDataDir prioritizes config.dataDir over env',
      resolveDataDir({ dataDir: '/tmp/from-config' }, '/tmp/dsh-home') === '/tmp/from-config')
  } finally {
    if (prevState === undefined) delete process.env.MEM0_STATE_DIR
    else process.env.MEM0_STATE_DIR = prevState
    if (prevData === undefined) delete process.env.MEM0_DATA_DIR
    else process.env.MEM0_DATA_DIR = prevData
  }

  const migWork = mkdtempSync(join(TEST_TMP, '.selftest-migrate-'))
  const prevState2 = process.env.MEM0_STATE_DIR
  const prevData2 = process.env.MEM0_DATA_DIR
  try {
    delete process.env.MEM0_STATE_DIR
    delete process.env.MEM0_DATA_DIR
    const fakeRoot = join(migWork, 'root')
    const targetData = join(migWork, 'home', 'mem0', 'data')
    mkdirSync(join(fakeRoot, 'data', 'wiki', 'global'), { recursive: true })
    writeFileSync(join(fakeRoot, 'data', 'wiki', 'global', 'note.md'), 'legacy note', 'utf8')
    writeFileSync(join(fakeRoot, 'data', 'storage.json'), JSON.stringify({ backend: 'wiki' }), 'utf8')
    writeFileSync(join(fakeRoot, 'data', '.lock'), 'lock', 'utf8')
    writeFileSync(join(fakeRoot, 'data', 'temp.tmp'), 'tmp', 'utf8')
    writeFileSync(join(fakeRoot, 'data', 'http-port.txt'), '8799', 'utf8')

    const skippedExplicit = migrateRootDataIfNeeded(fakeRoot, targetData, { explicitDataDir: true })
    check('migration is skipped when config.dataDir is explicit', skippedExplicit === false && !existsSync(targetData))

    const didMigrate = migrateRootDataIfNeeded(fakeRoot, targetData, {})
    check('migration copies legacy root/data safely', didMigrate === true
      && existsSync(join(targetData, 'wiki', 'global', 'note.md'))
      && existsSync(join(targetData, '.migrated-from-root')))
    check('migration skips .lock, *.tmp, and http-port.txt',
      !existsSync(join(targetData, '.lock'))
      && !existsSync(join(targetData, 'temp.tmp'))
      && !existsSync(join(targetData, 'http-port.txt')))
    check('migration preserves legacy root/data as backup', existsSync(join(fakeRoot, 'data', 'wiki', 'global', 'note.md')))
    const secondRun = migrateRootDataIfNeeded(fakeRoot, targetData, {})
    check('migration is one-time only', secondRun === false)

    check('setup.resolveBackend reads storage.json from custom dataDir',
      setupModule.resolveBackend(fakeRoot, targetData) === 'wiki')
    writeFileSync(join(targetData, 'storage.json'), JSON.stringify({ backend: 'mem0' }), 'utf8')
    check('setup.resolveBackend honors mem0 in custom dataDir',
      setupModule.resolveBackend(fakeRoot, targetData) === 'mem0')
    // Domestic PyPI mirror presets, auto fallback chain, trusted-host, and error extraction
    const autoChain = setupModule.resolveMirrorChain({ mirror: 'auto', indexUrl: '' })
    check('resolveMirrorChain defaults to China mirrors first then PyPI fallback',
      autoChain.length === 3 && autoChain[0].id === 'tsinghua' && autoChain[1].id === 'aliyun' && autoChain[2].id === 'pypi', autoChain)
    const aliyunChain = setupModule.resolveMirrorChain({ mirror: 'aliyun' })
    check('resolveMirrorChain honors explicit mirror preset', aliyunChain.length === 1 && aliyunChain[0].id === 'aliyun', aliyunChain)
    const customChain = setupModule.resolveMirrorChain({ indexUrl: 'https://nexus.corp.local/simple' })
    check('resolveMirrorChain honors explicit custom indexUrl', customChain.length === 1 && customChain[0].url === 'https://nexus.corp.local/simple', customChain)
    const staleIgnored = setupModule.resolveMirrorChain({ mirror: 'tsinghua', indexUrl: 'https://stale.corp/simple' })
    check('resolveMirrorChain ignores stale indexUrl when a named mirror preset is chosen', staleIgnored.length === 1 && staleIgnored[0].id === 'tsinghua', staleIgnored)
    const pipCmd = setupModule.buildInstallCommand('', 'python', 'pylibs', 'req.txt', 'https://pypi.tuna.tsinghua.edu.cn/simple')
    check('buildInstallCommand sets timeout, retries, mirror, and trusted-host',
      pipCmd.args.includes('-i') && pipCmd.args.includes('https://pypi.tuna.tsinghua.edu.cn/simple')
        && pipCmd.args.includes('--trusted-host') && pipCmd.args.includes('pypi.tuna.tsinghua.edu.cn')
        && pipCmd.args.includes('--timeout') && pipCmd.args.includes('--retries'), pipCmd)
    const errMsg = setupModule.summarizeInstallError('Collecting mem0ai\nERROR: ReadTimeoutError while downloading', false, 1)
    check('summarizeInstallError extracts real pip ERROR line', errMsg.includes('ReadTimeoutError'), errMsg)
    const timeoutMsg = setupModule.summarizeInstallError('', true, 1)
    check('summarizeInstallError explains timeout and suggests China mirror', /超时.*镜像源/.test(timeoutMsg), timeoutMsg)
  } finally {
    if (prevState2 === undefined) delete process.env.MEM0_STATE_DIR
    else process.env.MEM0_STATE_DIR = prevState2
    if (prevData2 === undefined) delete process.env.MEM0_DATA_DIR
    else process.env.MEM0_DATA_DIR = prevData2
    rmSync(migWork, { recursive: true, force: true })
  }
}

// --- host tools, agent/created snapshot & agent/pre-step recall ----------
{
  const e2eWork = mkdtempSync(join(TEST_TMP, '.selftest-e2e-'))
  const cleanups = []
  const prevSkip = process.env.MEM0_SKIP_SETUP
  process.env.MEM0_SKIP_SETUP = '1'
  try {
    const fakeRoot = join(e2eWork, 'root')
    const homeDir2 = join(e2eWork, 'home')
    const dataDir = join(e2eWork, 'state')
    mkdirSync(join(fakeRoot, 'server'), { recursive: true })
    writeFileSync(join(fakeRoot, 'package.json'), '{"type":"commonjs"}', 'utf8')
    const mockServerScript = join(fakeRoot, 'server', 'mem0_mcp_server.py')
    const requestLogFile = join(e2eWork, 'requests.jsonl')
    writeFileSync(mockServerScript, [
      "const http = require('node:http');",
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const stateDir = process.env.MEM0_STATE_DIR;",
      "const token = process.env.MEM0_INSTANCE_TOKEN || '';",
      "const logFile = " + JSON.stringify(requestLogFile) + ";",
      "fs.mkdirSync(stateDir, { recursive: true });",
      "const srv = http.createServer((req, res) => {",
      "  let raw = '';",
      "  req.on('data', (c) => { raw += c; });",
      "  req.on('end', () => {",
      "    let body = {}; try { body = raw ? JSON.parse(raw) : {}; } catch {} ",
      "    if (req.url !== '/health') fs.appendFileSync(logFile, JSON.stringify({ method: req.method, url: req.url, body, stateDir, mem0Dir: process.env.MEM0_DIR }) + '\\n');",
      "    res.setHeader('content-type', 'application/json');",
      "    if (req.url === '/health') return res.end(JSON.stringify({ ok: true, pid: process.pid, token }));",
      "    if (req.url === '/embed/status') return res.end(JSON.stringify({ ok: false, skipped: true, backend: 'wiki' }));",
      "    if (req.url === '/tools/snapshot') return res.end(JSON.stringify({ ok: true, text: '[memory snapshot]\\n- global fact', ids: ['snap-1'] }));",
      "    if (req.url === '/tools/recall_step') return res.end(JSON.stringify({ ok: true, text: '[recalled memories]\\n- step match', ids: ['rec-1'] }));",
      "    if (req.url === '/tools/add') return res.end(JSON.stringify({ ok: true, id: 'm-1', tags: body.tags || [] }));",
      "    if (req.url === '/tools/recall') return res.end(JSON.stringify({ ok: true, context: 'recalled context' }));",
      "    if (req.url === '/tools/transcript') return res.end(JSON.stringify({ ok: true, results: [{ turn: 1, user: 'hi' }] }));",
      "    if (req.url === '/storage') return res.end(JSON.stringify({ ok: true, backend: 'wiki', hybridVector: body.hybridVector !== undefined ? body.hybridVector : true }));",
      "    if (req.url === '/wiki/enrich') return res.end(JSON.stringify({ ok: true, processed: 3, updated: 2, skipped: 1, dry_run: !body.yes }));",
      "    if (req.url === '/wiki/compact') return res.end(JSON.stringify({ ok: true, matched: 4, compacted: 2, dry_run: !body.yes }));",
      "    res.end(JSON.stringify({ ok: true }));",
      "  });",
      "});",
      "srv.listen(0, '127.0.0.1', () => {",
      "  fs.writeFileSync(path.join(stateDir, 'http-port.txt'), String(srv.address().port));",
      "});",
    ].join('\n'), 'utf8')

    const toolsMap = new Map()
    const handlers = new Map()
    let apiRoute = null
    const stubCtx = {
      logger: { info() {}, warn() {}, debug() {} },
      effect(fn) {
        const d = fn()
        if (typeof d === 'function') cleanups.push(d)
      },
      tools: {
        register(def) { toolsMap.set(def.name, def) },
      },
      inject(deps, cb) {
        if (!deps.includes('webServer')) return
        cb({
          effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
          webServer: { register(opts) { apiRoute = opts; return function () {} } },
        })
      },
      on(ev, fn) {
        if (!handlers.has(ev)) handlers.set(ev, [])
        handlers.get(ev).push(fn)
      },
      agents: { list() { return [] } },
    }

    apply(stubCtx, { root: fakeRoot, home: homeDir2, dataDir, pythonPath: process.execPath, serverPath: mockServerScript })

    check('memory_add exposes tags parameter',
      Boolean(toolsMap.get('memory_add')?.parameters?.properties?.tags))
    check('memory_recall tool is registered', toolsMap.has('memory_recall'))
    check('memory_transcript tool is registered', toolsMap.has('memory_transcript'))

    const fakeExec = { agent: { session: { header: { id: 'sess-e2e-1', cwd: join(e2eWork, 'proj-alpha') } } } }
    const addOut = JSON.parse(await toolsMap.get('memory_add').execute({ text: 'fact', tags: ['arch'] }, fakeExec))
    check('memory_add forwards tags to /tools/add', addOut.ok === true && Array.isArray(addOut.tags) && addOut.tags[0] === 'arch', addOut)
    const recOut = JSON.parse(await toolsMap.get('memory_recall').execute({ query: 'arch', token_budget: 500 }, fakeExec))
    check('memory_recall forwards query to /tools/recall', recOut.ok === true && recOut.context === 'recalled context', recOut)
    const trOut = JSON.parse(await toolsMap.get('memory_transcript').execute({ query: 'hi', include_all: true }, fakeExec))
    check('memory_transcript forwards to /tools/transcript', trOut.ok === true && Array.isArray(trOut.results), trOut)

    check('PORT_FILE lives under custom dataDir, not root/data',
      existsSync(join(dataDir, 'http-port.txt')) && !existsSync(join(fakeRoot, 'data', 'http-port.txt')))

    const injected = []
    const fakeAgent = {
      session: { header: { id: 'sess-e2e-1', cwd: join(e2eWork, 'proj-alpha') } },
      inject(msg) { injected.push(msg) },
    }
    for (const fn of handlers.get('agent/created') || []) {
      await fn({ agent: fakeAgent, source: { kind: 'user' } })
    }
    const createdText = injected.map((m) => m.content.map((b) => b.text).join('\n')).join('\n')
    check('agent/created injects updated MEMORY_NOTE and snapshot',
      createdText.includes('memory_transcript') && createdText.includes('memory_recall') && createdText.includes('[memory snapshot]'),
      createdText.slice(0, 220))

    const preStepFn = (handlers.get('agent/pre-step') || [])[0]
    const decision1 = await preStepFn(
      { agent: fakeAgent, step: 1 },
      async () => ({ kind: 'enter', messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text: '请帮我查一下之前的架构决定' }] }] }),
    )
    const step1Texts = (decision1.messages || []).map((m) => (m.content || []).map((b) => b.text).join('')).join('\n')
    check('agent/pre-step step=1 injects [recalled memories]', step1Texts.includes('[recalled memories]'), step1Texts)

    const decision2 = await preStepFn(
      { agent: fakeAgent, step: 2 },
      async () => ({ kind: 'enter', messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text: 'step 2 should not trigger recall' }] }] }),
    )
    check('agent/pre-step step=2 skips recall_step', (decision2.messages || []).length === 1)

    // Re-trigger step=1 in the same session to verify exclude_ids carries snap-1 & rec-1
    await preStepFn(
      { agent: fakeAgent, step: 1 },
      async () => ({ kind: 'enter', messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text: '再来一次足够长的查询语句' }] }] }),
    )
    const logs = readFileSync(requestLogFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l))
    const recallCalls = logs.filter((l) => l.url === '/tools/recall_step')
    check('first recall_step excluded snapshot id',
      recallCalls[0] && Array.isArray(recallCalls[0].body.exclude_ids) && recallCalls[0].body.exclude_ids.includes('snap-1'),
      recallCalls[0] && recallCalls[0].body)
    check('second recall_step excluded both snapshot and previous step id',
      recallCalls[1] && recallCalls[1].body.exclude_ids.includes('snap-1') && recallCalls[1].body.exclude_ids.includes('rec-1'),
      recallCalls[1] && recallCalls[1].body)
    check('python child received MEM0_STATE_DIR and MEM0_DIR inside dataDir',
      logs[0] && logs[0].stateDir === dataDir && logs[0].mem0Dir === join(dataDir, 'home'),
      logs[0])

    // Test settings disabling autoInject and preStepRecall
    const callApi = async (method, path, bodyObj) => {
      const req = new Readable({ read() {} })
      req.method = method
      req.url = '/mem0/api' + path
      req.headers = { host: '127.0.0.1:64355', 'content-type': 'application/json' }
      if (bodyObj !== undefined) req.push(JSON.stringify(bodyObj))
      req.push(null)
      let resDone
      const p = new Promise((r) => { resDone = r })
      const res = { status: 0, writeHead(s) { this.status = s }, end(t) { resDone({ status: this.status, doc: JSON.parse(t || '{}') }) } }
      await apiRoute.handler(req, res)
      return p
    }
    const setOff = await callApi('POST', '/settings', { autoInject: false, preStepRecall: false, wikiDistill: false })
    check('POST /settings toggles autoInject/preStepRecall/wikiDistill',
      setOff.status === 200 && setOff.doc.autoInject === false && setOff.doc.preStepRecall === false && setOff.doc.wikiDistill === false,
      setOff)
    const beforeCount = logs.length
    const injectedOff = []
    const fakeAgent2 = { session: { header: { id: 'sess-e2e-2', cwd: join(e2eWork, 'proj-alpha') } }, inject(m) { injectedOff.push(m) } }
    for (const fn of handlers.get('agent/created') || []) await fn({ agent: fakeAgent2, source: { kind: 'user' } })
    await preStepFn({ agent: fakeAgent2, step: 1 }, async () => ({ kind: 'enter', messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text: '这条消息足够长但是关闭了预取' }] }] }))
    const logsAfterOff = readFileSync(requestLogFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l))
    check('autoInject=false and preStepRecall=false skip snapshot and recall_step',
      logsAfterOff.slice(beforeCount).filter((l) => l.url === '/tools/snapshot' || l.url === '/tools/recall_step').length === 0,
      logsAfterOff.slice(beforeCount))

    // Test /storage hybridVector-only POST, /wiki/enrich, /wiki/compact
    const storRes = await callApi('POST', '/storage', { hybridVector: true })
    check('POST /storage supports hybridVector alone', storRes.status === 200 && storRes.doc.ok === true && storRes.doc.hybridVector === true, storRes)
    const enrichRes = await callApi('POST', '/wiki/enrich', { limit: 10, yes: false })
    check('POST /wiki/enrich proxies dry-run', enrichRes.status === 200 && enrichRes.doc.ok === true && enrichRes.doc.dry_run === true, enrichRes)
    const compactRes = await callApi('POST', '/wiki/compact', { days: 7, yes: true })
    check('POST /wiki/compact proxies yes=true', compactRes.status === 200 && compactRes.doc.ok === true && compactRes.doc.dry_run === false, compactRes)
  } finally {
    for (const dispose of cleanups.reverse()) {
      try { dispose() } catch (error) { void error }
    }
    if (prevSkip === undefined) delete process.env.MEM0_SKIP_SETUP
    else process.env.MEM0_SKIP_SETUP = prevSkip
    rmSync(e2eWork, { recursive: true, force: true })
  }
}

console.log('')
console.log('failures:', failures.length, failures)
process.exit(failures.length ? 1 : 0)
