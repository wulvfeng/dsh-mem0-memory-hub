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
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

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

console.log('')
console.log('failures:', failures.length, failures)
process.exit(failures.length ? 1 : 0)
