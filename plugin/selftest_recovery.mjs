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
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const recovery = require(join(HERE, 'request-recovery.cjs'))
const service = require(join(HERE, 'service.cjs'))

const failures = []
function check(name, cond, detail) {
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''))
  if (!cond) failures.push(name)
}

/** A fake mem0 service that answers /health and one tool endpoint. */
function startService(port) {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json')
      if (req.url === '/health') {
        res.end(JSON.stringify({ ok: true, pid: process.pid }))
        return
      }
      if (req.url === '/tools/search') {
        let body = ''
        req.on('data', (c) => { body += c })
        req.on('end', () => res.end(JSON.stringify({ ok: true, echo: JSON.parse(body || '{}') })))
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

  // --- 6. a port held by a foreign process is not trusted --------------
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
    (await service.verifyPort(genuine.port, { timeoutMs: 2000 })) === true)
} finally {
  for (const server of live) await stop(server)
  rmSync(work, { recursive: true, force: true })
}

console.log('')
console.log('failures:', failures.length, failures)
process.exit(failures.length ? 1 : 0)
