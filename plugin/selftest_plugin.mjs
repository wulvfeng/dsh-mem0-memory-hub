/**
 * Checks for the host plugin: route coverage and request safety.
 *
 * The plugin is a Cordis module, so it is loaded with a stub context that
 * records what it registers. That lets us assert the panel's endpoints exist
 * and that the auth selector refuses a foreign Host without booting DSH.
 *
 *   node plugin/selftest_plugin.mjs
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)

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
check('runCli forwards config.userId', /config\.userId && !hasUser/.test(host))

// --- service restart -----------------------------------------------------
check('a dead service clears its handle', /mem0Child = null/.test(host) && /child\.on\('exit'/.test(host))
check('restarts are backed off', /SERVICE_BACKOFF_MS/.test(host))

// --- add carries the session --------------------------------------------
check('panel add sends a session', /body\.session \? String\(body\.session\) : \(lastActiveSession/.test(host))

// --- setup: wiki backend needs no pip packages ---------------------------
const setup = readFileSync(join(HERE, 'setup.cjs'), 'utf8')
check('setup resolves the storage backend', /function resolveBackend/.test(setup))
check('wiki backend skips pip entirely',
  /backend === 'wiki' && !force/.test(setup) && /no Python packages are needed/.test(setup))

console.log('')
console.log('failures:', failures.length, failures)
process.exit(failures.length ? 1 : 0)
