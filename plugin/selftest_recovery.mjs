/**
 * Request-level recovery test.
 *
 * Covers the retry branch that the unit tests of service.cjs do not reach:
 * a failed request must be retried after recovery, and recovery on the SAME
 * port must work as well as recovery on a different one. The previous code
 * required `next !== port`, so the common same-port restart never retried.
 *
 *   node plugin/selftest_recovery.mjs
 */
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const recovery = require(join(HERE, 'request-recovery.cjs'))
const service = require(join(HERE, 'service.cjs'))

// Token reported by every fake service here.
const HEALTH_TOKEN = 'selftest-recovery-token'

const failures = []
function check(name, cond, detail) {
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''))
  if (!cond) failures.push(name)
}

/** A fake mem0 service that answers /health and one tool endpoint. */
function startService(port, options) {
  const opts = options || {}
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json')
      if (req.url === '/health') {
        // Identity is the instance token, not the pid.
        res.end(JSON.stringify({ ok: true, pid: process.pid, token: opts.token || HEALTH_TOKEN }))
        return
      }
      if (req.url === '/tools/search') {
        let body = ''
        req.on('data', (c) => { body += c })
        req.on('end', () => {
          const reply = () => {
            if (opts.failTools) {
              res.statusCode = 500
              res.end(JSON.stringify({ ok: false, error: 'simulated handler bug' }))
              return
            }
            res.end(JSON.stringify({ ok: true, echo: JSON.parse(body || '{}') }))
          }
          if (opts.slowMs) setTimeout(reply, opts.slowMs)
          else reply()
        })
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ ok: false }))
    })
    server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

function stop(server) {
  return new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()) })
}

/** A port that is guaranteed to have nothing listening. */
function deadPort() {
  return new Promise((resolve) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

const work = mkdtempSync(join(tmpdir(), 'mem0-recovery-'))
const portFile = join(work, 'http-port.txt')
let live = []

try {
  // --- 1. recovery on the SAME port ------------------------------------
  // The service dies, then comes back on the same port number.
  const samePort = await deadPort()
  writeFileSync(portFile, String(samePort))
  const state = service.createPortState({ portFile, cooldownMs: 5000 })
  let startedSame = 0

  const sameResult = await recovery.requestWithRecovery({
    path: '/tools/search',
    method: 'POST',
    body: { query: 'x' },
    port: samePort,
    ensure: () => samePort,
    recover: async (stalePort) => {
      startedSame += 1
      // Simulate the service restarting in place and rewriting the port file.
      const svc = await startService(stalePort)
      live.push(svc.server)
      writeFileSync(portFile, String(svc.port))
      return svc.port
    },
  })
  check('same-port recovery retries the request', sameResult.ok === true && sameResult.recovered === true,
    sameResult.error)
  check('same-port recovery actually reached the service',
    sameResult.doc && sameResult.doc.ok === true, sameResult.doc)
  check('same-port recovery started the service once', startedSame === 1, startedSame)
  check('same-port recovery returns the same port number',
    sameResult.port === samePort, { wanted: samePort, got: sameResult.port })
  check('port file still exists after same-port recovery', existsSync(portFile))
  check('port file still names the service after recovery',
    Number(readFileSync(portFile, 'utf8').trim()) === samePort, readFileSync(portFile, 'utf8').trim())
  check('state still reports the recovered port', state.read() === samePort, state.read())

  // --- 2. recovery on a DIFFERENT port ---------------------------------
  const oldPort = await deadPort()
  writeFileSync(portFile, String(oldPort))
  const state2 = service.createPortState({ portFile, cooldownMs: 5000 })
  let startedDiff = 0
  const diffResult = await recovery.requestWithRecovery({
    path: '/tools/search',
    method: 'POST',
    body: { query: 'y' },
    port: oldPort,
    ensure: () => oldPort,
    recover: async () => {
      startedDiff += 1
      const svc = await startService(0) // OS picks a new port
      live.push(svc.server)
      writeFileSync(portFile, String(svc.port))
      return svc.port
    },
  })
  check('different-port recovery retries the request',
    diffResult.ok === true && diffResult.recovered === true, diffResult.error)
  check('different-port recovery reached the service',
    diffResult.doc && diffResult.doc.echo && diffResult.doc.echo.query === 'y', diffResult.doc)
  check('different-port recovery returns the new port',
    diffResult.port !== oldPort, { old: oldPort, got: diffResult.port })
  check('port file names the new port',
    Number(readFileSync(portFile, 'utf8').trim()) === diffResult.port, readFileSync(portFile, 'utf8').trim())

  // --- 3. later calls keep working after recovery ----------------------
  const followUp = await recovery.requestOnce({ port: diffResult.port, path: '/tools/search', method: 'POST', body: { query: 'z' } })
  check('a later call still reaches the recovered service',
    followUp.ok === true && followUp.doc && followUp.doc.echo && followUp.doc.echo.query === 'z', followUp.error)

  // --- 4. no recovery available means a diagnosable failure ------------
  const gonePort = await deadPort()
  const failed = await recovery.requestWithRecovery({
    path: '/tools/search',
    method: 'POST',
    body: { query: 'q' },
    port: gonePort,
    ensure: () => gonePort,
    recover: async () => 0,
  })
  check('an unrecoverable service reports failure', failed.ok === false, failed)
  check('the failure is diagnosable', typeof failed.error === 'string' && failed.error.length > 0, failed.error)

  // --- 5. cooldown still prevents pointless retries --------------------
  // Use a port file that names nothing, so the cooldown is the only thing that
  // can decide the outcome.
  const coolFile = join(work, 'cooling-port.txt')
  writeFileSync(coolFile, String(await deadPort()))
  const coolState = service.createPortState({ portFile: coolFile, cooldownMs: 5000 })
  coolState.markFailed()
  let coolStarts = 0
  const coolPort = await service.ensureService({
    state: coolState,
    stalePort: 0,
    start: () => { coolStarts += 1; return null },
  })
  check('cooldown blocks a restart attempt', coolStarts === 0, coolStarts)
  check('cooldown returns no port', coolPort === 0, coolPort)

  // --- 7. HTTP 5xx must NOT destroy a healthy service -------------------
  // A handler bug answers 500 while /health is fine. Recovery used to run
  // anyway: it invalidated the port file, startService() returned the still
  // running child, nothing rewrote the file, and every later request lost the
  // service.
  const buggy = await startService(0, { failTools: true })
  live.push(buggy.server)
  writeFileSync(portFile, String(buggy.port))
  const fivestate = service.createPortState({ portFile, cooldownMs: 5000 })
  let fiveStarts = 0
  const five = await recovery.requestWithRecovery({
    path: '/tools/search',
    method: 'POST',
    body: { query: 'boom' },
    ensure: async () => buggy.port,
    recover: async () => { fiveStarts += 1; return buggy.port },
  })
  check('a 500 response is returned to the caller', five.ok === true && five.status === 500,
    { ok: five.ok, status: five.status })
  check('a 500 does not trigger a restart', fiveStarts === 0, fiveStarts)
  check('a 500 leaves the port file in place', existsSync(portFile))
  check('the port file still names the service',
    Number(readFileSync(portFile, 'utf8').trim()) === buggy.port, readFileSync(portFile, 'utf8').trim())
  check('the service is still healthy after a 500',
    (await service.verifyPort(buggy.port, { timeoutMs: 2000, expectToken: HEALTH_TOKEN })) === true)
  check('state still reports the live port', fivestate.read() === buggy.port, fivestate.read())
  // And a later request still reaches the same live process: the 500 above did
  // not tear anything down, so the next call is answered (with its own 500,
  // because this fake fails the tool on purpose) instead of "unavailable".
  const afterFive = await recovery.requestOnce({ port: buggy.port, path: '/tools/search', method: 'POST', body: { query: 'ok' } })
  check('a later request still reaches the same service after a 500',
    afterFive.ok === true && afterFive.status === 500, { ok: afterFive.ok, status: afterFive.status })

  // --- 8. a timeout is a transport failure, and must still recover -------
  // A slow LLM call over the client timeout looks identical to a dead socket
  // at the transport layer; recovery must hand back the same healthy port
  // rather than deleting its file.
  const slow = await startService(0, { slowMs: 400 })
  live.push(slow.server)
  writeFileSync(portFile, String(slow.port))
  const slowState = service.createPortState({ portFile, cooldownMs: 5000 })
  let slowStarts = 0
  const timedOut = await recovery.requestWithRecovery({
    path: '/tools/search',
    method: 'POST',
    body: { query: 'slow' },
    timeoutMs: 100,
    ensure: async () => slow.port,
    recover: async (stalePort) => {
      slowStarts += 1
      // The health probe still passes, so a correct recovery returns the same
      // port without deleting anything.
      return (await service.verifyPort(stalePort, { timeoutMs: 2000, expectToken: HEALTH_TOKEN })) ? stalePort : 0
    },
  })
  check('a timeout enters recovery', slowStarts >= 1, slowStarts)
  check('recovery keeps the healthy port after a timeout', timedOut.port === slow.port,
    { wanted: slow.port, got: timedOut.port })
  check('the port file survives a timeout', existsSync(portFile))
  check('the healthy service is not restarted for a timeout',
    (await service.verifyPort(slow.port, { timeoutMs: 2000, expectToken: HEALTH_TOKEN })) === true)

  // --- 9. cold start: no port file yet, first request must still work ----
  // After a real crash died() removes the file. The first request used to give
  // up ("service unavailable") because the new process had not written it yet.
  const coldFile = join(work, 'cold-port.txt')
  rmSync(coldFile, { force: true })
  const coldState = service.createPortState({ portFile: coldFile, cooldownMs: 5000 })
  let coldStarts = 0
  const cold = await recovery.requestWithRecovery({
    path: '/tools/search',
    method: 'POST',
    body: { query: 'cold' },
    ensure: async () => {
      // Simulates index.ensureReady(): the service is not up yet.
      return 0
    },
    recover: async () => {
      coldStarts += 1
      // The process takes a moment to bind and write its port file.
      await new Promise((r) => setTimeout(r, 300))
      const svc = await startService(0)
      live.push(svc.server)
      writeFileSync(coldFile, String(svc.port))
      return svc.port
    },
  })
  check('a cold start is recovered within the first request',
    cold.ok === true && cold.recovered === true, { ok: cold.ok, error: cold.error })
  check('the cold-start request reached the service',
    cold.doc && cold.doc.echo && cold.doc.echo.query === 'cold', cold.doc)
  check('recovery ran once for the cold start', coldStarts === 1, coldStarts)
  check('the port file exists after cold-start recovery', existsSync(coldFile))
  // A listener that is NOT our service: it accepts connections but does not
  // answer the identifying /health shape.
  const foreign = await new Promise((resolve) => {
    const server = createServer((req, res) => {
      res.statusCode = 200
      res.end('not-a-mem0-service')
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
  live.push(foreign.server)
  check('a plain TCP connect would have succeeded',
    (await service.probePort(foreign.port, 1000)) === true)
  check('an unrelated listener fails the identity check',
    (await service.verifyPort(foreign.port, { timeoutMs: 2000 })) === false)

  // A genuine service does pass, which proves the check is not just "always
  // false".
  const genuine = await startService(0)
  live.push(genuine.server)
  check('a genuine mem0 health response passes verification',
    (await service.verifyPort(genuine.port, { timeoutMs: 2000, expectToken: HEALTH_TOKEN })) === true)

  // --- 10. a response cut off mid-body resolves as a failure -------------
  // An IncomingMessage 'error'/'aborted' used to be unhandled: the host could
  // crash on an uncaught stream error, or the request promise never settled.
  const truncated = await new Promise((resolve) => {
    const server = createNetServer((socket) => {
      socket.once('data', () => {
        socket.write('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 80\r\nConnection: close\r\n\r\n{"ok":true,')
        setTimeout(() => socket.destroy(), 20)
      })
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
  try {
    const result = await Promise.race([
      recovery.requestOnce({ port: truncated.port, path: '/tools/search', method: 'GET', timeoutMs: 3000 }),
      new Promise((resolve) => setTimeout(() => resolve({ ok: true, hung: true }), 4000)),
    ])
    check('an aborted response resolves as a transport failure',
      result.ok === false && !result.hung && typeof result.error === 'string', result)
  } finally {
    await new Promise((resolve) => { truncated.server.close(() => resolve()); truncated.server.closeAllConnections?.() })
  }
} finally {
  for (const server of live) await stop(server)
  rmSync(work, { recursive: true, force: true })
}

console.log('')
console.log('failures:', failures.length, failures)
process.exit(failures.length ? 1 : 0)
