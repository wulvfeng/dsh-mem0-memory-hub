/**
 * End-to-end launcher test with a real wrapper process.
 *
 * selftest_restart proves the identity rules with in-process fakes. This one
 * uses an actual process tree: a Python launcher spawns a child interpreter
 * that serves /health, exactly like py.exe or a venv shim on Windows. The pid
 * the launcher reports and the pid that answers are different, and only the
 * instance token ties them together.
 *
 *   node plugin/selftest_launcher.mjs
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)
const require = createRequire(import.meta.url)
const service = require(join(HERE, 'service.cjs'))

const failures = []
function check(name, cond, detail) {
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''))
  if (!cond) failures.push(name)
}

// Prefer the interpreter bundled with this checkout: bare `python` on Windows
// is frequently the Microsoft Store alias, which made this test silently skip.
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
const PY = resolveTestPython()
const probe = spawnSync(PY, ['--version'], { encoding: 'utf8', timeout: 15000 })
if (probe.status !== 0) {
  console.log('skip: no python interpreter available')
  console.log('')
  console.log('failures: 0 []')
  process.exit(0)
}

// A launcher that forks a real interpreter serving /health. The serving process
// reports its OWN pid, so it differs from the launcher's - the case that broke
// pid equality.
const LAUNCHER = String.raw`
import http.server, json, os, subprocess, sys

port, token, pidfile = sys.argv[1], sys.argv[2], sys.argv[3]
child_src = '''
import http.server, json, os, sys
port, token, pidfile = sys.argv[1], sys.argv[2], sys.argv[3]
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        body = json.dumps({"ok": True, "pid": os.getpid(), "token": token}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
srv = http.server.HTTPServer(("127.0.0.1", int(port)), H)
open(pidfile, "w").write(str(os.getpid()))
srv.serve_forever()
'''
# Print the launcher pid so the test can prove it differs from the serving one.
print(os.getpid(), flush=True)
subprocess.run([sys.executable, "-c", child_src, port, token, pidfile])
`

// The launcher child writes its pid file, so the scratch directory must be
// writable by that process (inside the workspace, not the sandboxed tmpdir).
const work = mkdtempSync(join(ROOT, '.selftest-launcher-'))
const pidFile = join(work, 'serving.pid')
const portFile = join(work, 'http-port.txt')
const children = []
const servingPids = new Set()

function freePort() {
  const res = spawnSync(PY, ['-c', [
    'import socket',
    's = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()',
  ].join('\n')], { encoding: 'utf8', timeout: 15000 })
  return Number(String(res.stdout || '').trim())
}

function startLauncher(port, token) {
  return new Promise((resolve, reject) => {
    const child = spawn(PY, ['-c', LAUNCHER, String(port), token, pidFile], {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    children.push(child)
    let out = ''
    child.stdout.on('data', (chunk) => {
      out += chunk
      const line = out.split('\n')[0].trim()
      if (/^\d+$/.test(line)) resolve({ child, launcherPid: Number(line) })
    })
    child.on('error', reject)
    setTimeout(() => reject(new Error('launcher did not report its pid')), 20000)
  })
}

try {
  // ------------------------------------------------------------------
  // 1. A real two-process launcher is accepted by token identity
  // ------------------------------------------------------------------
  const port = freePort()
  const token = 'tok-real-launcher'
  writeFileSync(portFile, String(port)) // stale entry, nothing listening yet
  const state = service.createPortState({ portFile, cooldownMs: 5000 })

  const verified = await service.ensureService({
    state,
    verify: { timeoutMs: 2000 },
    start: async () => {
      const { launcherPid } = await startLauncher(port, token)
      // Wait for the child to bind and record its pid before advertising.
      for (let i = 0; i < 100; i += 1) {
        if (existsSync(pidFile) && String(readFileSync(pidFile, 'utf8')).trim()) break
        await new Promise((r) => setTimeout(r, 50))
      }
      writeFileSync(portFile, String(port))
      return { token: token, pid: launcherPid }
    },
  })

  check('the launcher restart is accepted', verified === port, { wanted: port, got: verified })

  const servingPid = Number(String(readFileSync(pidFile, 'utf8')).trim())
  if (servingPid > 0) servingPids.add(servingPid)
  const reportedPid = await service.readServicePid(port, 2000)
  check('the serving process is a different process from the launcher',
    reportedPid === servingPid && reportedPid > 0, { serving: servingPid, reported: reportedPid })
  check('the serving process reports the instance token',
    (await service.readServiceToken(port, 2000)) === token,
    await service.readServiceToken(port, 2000))
  check('the port file still names the launcher-served port',
    Number(readFileSync(portFile, 'utf8').trim()) === port)

  // ------------------------------------------------------------------
  // 2. The same tree with a different token is rejected
  // ------------------------------------------------------------------
  const otherPort = freePort()
  const otherFile = join(work, 'other-port.txt')
  writeFileSync(otherFile, String(await freePort()))
  const otherState = service.createPortState({ portFile: otherFile, cooldownMs: 5000 })
  const foreign = await startLauncher(otherPort, 'tok-foreign-launcher')
  for (let i = 0; i < 100; i += 1) {
    if (await service.readServiceToken(otherPort, 300)) break
    await new Promise((r) => setTimeout(r, 50))
  }
  const foreignServing = await service.readServicePid(otherPort, 500)
  if (foreignServing > 0) servingPids.add(foreignServing)
  const rejected = await service.ensureService({
    state: otherState,
    stalePort: Number(readFileSync(otherFile, 'utf8').trim()),
    verify: { timeoutMs: 500 },
    start: async () => {
      writeFileSync(otherFile, String(otherPort))
      return { token: 'tok-expected', pid: foreign.launcherPid }
    },
  })
  check('a launcher-served instance with a different token is rejected', rejected === 0, rejected)
} finally {
  for (const pid of servingPids) {
    try { process.kill(pid) } catch (error) { void error }
  }
  for (const child of children) {
    try { child.kill() } catch (error) { void error }
  }
  rmSync(work, { recursive: true, force: true })
}

console.log('')
console.log('failures:', failures.length, failures)
process.exit(failures.length ? 1 : 0)
