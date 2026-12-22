/**
 * Service recovery test: a stale port file must not make the plugin believe a
 * dead service is alive.
 *
 * The reported bug: died() cleared mem0Child and the in-memory port, but left
 * data/http-port.txt on disk, so ensureService() read the old port back and
 * returned it without ever calling startService(). The panel then talked to
 * nothing and no restart happened.
 *
 * This test drives the real recovery primitives from cli-runner/service.cjs
 * against a temporary data directory - no DSH, no real service required.
 *
 *   node plugin/selftest_service.mjs
 */
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

// The token every fake service in this file reports on /health.
const HEALTH_TOKEN = 'selftest-service-token'

const failures = []
function check(name, cond, detail) {
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''))
  if (!cond) failures.push(name)
}

/** Ask the OS for a TCP port nobody is listening on. */
function freePort() {
  return new Promise((resolve) => {
    const server = createNetServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

const service = require(join(HERE, 'service.cjs'))
const work = mkdtempSync(join(tmpdir(), 'mem0-service-'))
try {
  const dataDir = join(work, 'data')
  mkdirSync(dataDir, { recursive: true })
  const portFile = join(dataDir, 'http-port.txt')

  check('service module loads', typeof service.createPortState === 'function', Object.keys(service))

  // --- a stale port file must not survive invalidatePort ----------------
  const deadPort = await freePort()
  writeFileSync(portFile, String(deadPort))
  const state = service.createPortState({ portFile, cooldownMs: 5000 })
  check('a written port file is read back', state.read() === deadPort, state.read())

  state.invalidate()
  check('invalidate removes the port file', !existsSync(portFile))
  check('invalidate clears the cached port', state.read() === 0, state.read())

  // Second invalidate must be harmless (it runs on every crash).
  state.invalidate()
  check('invalidate is idempotent', !existsSync(portFile))

  // --- ensureService must detect a dead port instead of returning it ----
  // A port file pointing at a closed port, with no service behind it.
  const stalePort = await freePort()
  writeFileSync(portFile, String(stalePort))
  const state2 = service.createPortState({ portFile, cooldownMs: 5000 })
  let starts = 0
  const result = await service.ensureService({
    state: state2,
    start: () => { starts += 1; return null },
  })
  check('a dead service triggers a start attempt', starts === 1, starts)
  check('ensureService reports no usable port', result === 0, result)
  check('the stale port file was cleared', !existsSync(portFile))

  // --- cooldown prevents a tight restart loop ---------------------------
  const state3 = service.createPortState({ portFile, cooldownMs: 5000 })
  state3.markFailed()
  let starts3 = 0
  const during = await service.ensureService({
    state: state3,
    start: () => { starts3 += 1; return null },
  })
  check('no start is attempted inside the cooldown', starts3 === 0, starts3)
  check('ensureService reports failure during cooldown', during === 0, during)
  check('cooldown reports itself', state3.coolingDown() === true)

  // --- a healthy service is used as-is ----------------------------------
  // A real HTTP listener that answers the identifying /health shape: a bare
  // TCP connect is no longer enough to trust a port.
  const liveServer = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/health') {
      // Identity is the instance token; a health answer without one is a
      // legacy service and is deliberately not trusted.
      res.end(JSON.stringify({ ok: true, pid: process.pid, token: HEALTH_TOKEN }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ ok: false }))
  })
  const livePort = await new Promise((resolve) => {
    liveServer.listen(0, '127.0.0.1', () => resolve(liveServer.address().port))
  })
  try {
    writeFileSync(portFile, String(livePort))
    const state4 = service.createPortState({ portFile, cooldownMs: 5000 })
    let starts4 = 0
    const port4 = await service.ensureService({
      state: state4,
      verify: { timeoutMs: 2000, expectToken: HEALTH_TOKEN },
      start: () => { starts4 += 1; return null },
    })
    check('a healthy service is reused', port4 === livePort, port4)
    check('no restart when the service is healthy', starts4 === 0, starts4)
  } finally {
    await new Promise((resolve) => { liveServer.close(); liveServer.closeAllConnections?.(); resolve() })
  }

  // --- probePort distinguishes listening from dead ----------------------
  const dead = await freePort()
  check('probePort rejects a closed port', (await service.probePort(dead, 500)) === false)
  const probeServer = createNetServer((socket) => socket.end())
  const probePort = await new Promise((resolve) => {
    probeServer.listen(0, '127.0.0.1', () => resolve(probeServer.address().port))
  })
  try {
    check('probePort accepts a listening port', (await service.probePort(probePort, 1000)) === true)
    // A bare listener is NOT our service: identity requires /health.
    check('verifyPort rejects a listener that is not the service',
      (await service.verifyPort(probePort, { timeoutMs: 1000 })) === false)
    check('verifyPort accepts a TCP-only listener when explicitly allowed',
      (await service.verifyPort(probePort, { timeoutMs: 1000, allowConnectOnly: true })) === true)
  } finally {
    await new Promise((resolve) => { probeServer.close(); probeServer.closeAllConnections?.(); resolve() })
  }

  // --- an unreadable port file is treated as absent ---------------------
  const state5 = service.createPortState({ portFile: join(work, 'missing', 'port.txt'), cooldownMs: 1000 })
  check('a missing port file reads as zero', state5.read() === 0, state5.read())
  writeFileSync(portFile, 'not-a-number')
  const state6 = service.createPortState({ portFile, cooldownMs: 1000 })
  check('a malformed port file reads as zero', state6.read() === 0, state6.read())
} finally {
  rmSync(work, { recursive: true, force: true })
}

console.log('')
console.log('failures:', failures.length, failures)
process.exit(failures.length ? 1 : 0)
