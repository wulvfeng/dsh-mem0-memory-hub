/**
 * Restart integration test: the real service.ensureService, not a stub.
 *
 * The bug this guards: after a stale port was invalidated and start() spawned a
 * replacement, the wait loop required `port !== existing`. A service that
 * rebinds the SAME port number - which is what usually happens - was therefore
 * rejected, ensureService timed out and reported "service unavailable" while
 * the port file existed and the service was perfectly healthy.
 *
 * Every scenario below starts a REAL HTTP service that answers /health with its
 * own pid, and calls the shipped ensureService.
 *
 *   node plugin/selftest_restart.mjs
 */
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const service = require(join(HERE, 'service.cjs'))

const failures = []
function check(name, cond, detail) {
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''))
  if (!cond) failures.push(name)
}

/**
 * A real service. `pid` is reported on /health, so the caller can tell one
 * process from another. A "distinct" pid models a genuine restart even though
 * everything runs inside this test process.
 */
function startRealService(port, pid) {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json')
      if (req.url === '/health') {
        res.end(JSON.stringify({ ok: true, pid: pid }))
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ ok: false }))
    })
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close()
    server.closeAllConnections?.()
    resolve()
  })
}

/** A port that currently has nothing listening. */
function freePort() {
  return new Promise((resolve) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

const work = mkdtempSync(join(tmpdir(), 'mem0-restart-'))
const portFile = join(work, 'http-port.txt')
const live = []

try {
  // =====================================================================
  // 1. Restart on the SAME port number
  // =====================================================================
  const samePort = await freePort()
  // A stale port file pointing at a port with nothing behind it.
  writeFileSync(portFile, String(samePort))
  const state1 = service.createPortState({ portFile, cooldownMs: 5000 })

  let startCalls1 = 0
  const verified1 = await service.ensureService({
    state: state1,
    verify: { timeoutMs: 2000 },
    start: async () => {
      startCalls1 += 1
      // The replacement binds the SAME port, as a real restart typically does.
      const svc = await startRealService(samePort, 100001)
      live.push(svc.server)
      writeFileSync(portFile, String(svc.port))
      return { pid: 100001 }
    },
  })

  check('same-port restart starts exactly one service', startCalls1 === 1, startCalls1)
  check('same-port restart returns the reused port number', verified1 === samePort,
    { wanted: samePort, got: verified1 })
  check('same-port restart leaves the port file in place', existsSync(portFile))
  check('the port file names the restarted service',
    Number(readFileSync(portFile, 'utf8').trim()) === samePort, readFileSync(portFile, 'utf8').trim())
  check('the restarted service answers /health',
    (await service.verifyPort(samePort, { timeoutMs: 2000 })) === true)
  check('the restarted service reports the new pid',
    (await service.readServicePid(samePort, 2000)) === 100001,
    await service.readServicePid(samePort, 2000))

  // =====================================================================
  // 2. Restart on a DIFFERENT port number
  // =====================================================================
  const oldPort = await freePort()
  const diffFile = join(work, 'diff-port.txt')
  writeFileSync(diffFile, String(oldPort))
  const state2 = service.createPortState({ portFile: diffFile, cooldownMs: 5000 })

  let startCalls2 = 0
  let newPort = 0
  const verified2 = await service.ensureService({
    state: state2,
    verify: { timeoutMs: 2000 },
    start: async () => {
      startCalls2 += 1
      const svc = await startRealService(0, 100002) // OS picks a fresh port
      live.push(svc.server)
      newPort = svc.port
      writeFileSync(diffFile, String(svc.port))
      return { pid: 100002 }
    },
  })
  check('different-port restart starts exactly one service', startCalls2 === 1, startCalls2)
  check('different-port restart returns the new port', verified2 === newPort,
    { wanted: newPort, got: verified2 })
  check('different-port restart differs from the stale number', verified2 !== oldPort,
    { old: oldPort, got: verified2 })
  check('the port file names the new port',
    Number(readFileSync(diffFile, 'utf8').trim()) === newPort, readFileSync(diffFile, 'utf8').trim())
  check('the restarted service on a new port is healthy',
    (await service.verifyPort(newPort, { timeoutMs: 2000 })) === true)

  // =====================================================================
  // 3. A restart that never comes up must still fail (cooldown contract)
  // =====================================================================
  const deadFile = join(work, 'dead-port.txt')
  writeFileSync(deadFile, String(await freePort()))
  const state3 = service.createPortState({ portFile: deadFile, cooldownMs: 5000 })
  const neverStarted = await service.ensureService({
    state: state3,
    verify: { timeoutMs: 500 },
    start: async () => ({ pid: 100003 }), // claims to start but binds nothing
  })
  check('a service that never binds returns 0', neverStarted === 0, neverStarted)

  // =====================================================================
  // 4. A healthy existing service is never restarted
  // =====================================================================
  const healthy = await startRealService(0, 100004)
  live.push(healthy.server)
  const healthyFile = join(work, 'healthy-port.txt')
  writeFileSync(healthyFile, String(healthy.port))
  const state4 = service.createPortState({ portFile: healthyFile, cooldownMs: 5000 })
  let startCalls4 = 0
  const reused = await service.ensureService({
    state: state4,
    verify: { timeoutMs: 2000 },
    start: async () => { startCalls4 += 1; return { pid: 999999 } },
  })
  check('a healthy service is reused without starting', startCalls4 === 0, startCalls4)
  check('the healthy port is returned', reused === healthy.port, { wanted: healthy.port, got: reused })

  // =====================================================================
  // 5. A port owned by a foreign process is not accepted as the restart
  // =====================================================================
  // The stale file points at a dead port, so recovery proceeds. The "start"
  // then claims a pid but the port file ends up naming a DIFFERENT process's
  // service - the pid mismatch must stop ensureService from trusting it.
  const foreignPort = await freePort()
  const foreign = await startRealService(foreignPort, 100005)
  live.push(foreign.server)
  const foreignFile = join(work, 'foreign-port.txt')
  writeFileSync(foreignFile, String(await freePort())) // dead port
  const state5 = service.createPortState({ portFile: foreignFile, cooldownMs: 5000 })
  let startCalls5 = 0
  const wrongPid = await service.ensureService({
    state: state5,
    stalePort: Number(readFileSync(foreignFile, 'utf8').trim()),
    verify: { timeoutMs: 500 },
    start: async () => {
      startCalls5 += 1
      // Another process owns this port; our own pid is not what answers.
      writeFileSync(foreignFile, String(foreignPort))
      return { pid: 100006 }
    },
  })
  check('a foreign pid is not accepted as the restarted service', wrongPid === 0, wrongPid)
  check('the identity check ran', startCalls5 === 1, startCalls5)
} finally {
  for (const server of live) await closeServer(server)
  rmSync(work, { recursive: true, force: true })
}

console.log('')
console.log('failures:', failures.length, failures)
process.exit(failures.length ? 1 : 0)
