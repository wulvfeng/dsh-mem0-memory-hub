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
 * A real service. `token` is the instance identity echoed on /health; `pid` is
 * only what the process reports and is deliberately allowed to differ from
 * whatever the launcher reported (py.exe, venv shims).
 */
function startRealService(port, token, reportedPid) {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json')
      if (req.url === '/health') {
        res.end(JSON.stringify({ ok: true, pid: reportedPid, token: token }))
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
  writeFileSync(portFile, String(samePort)) // stale: nothing is listening
  const state1 = service.createPortState({ portFile, cooldownMs: 5000 })

  let startCalls1 = 0
  const token1 = 'tok-same-port'
  const verified1 = await service.ensureService({
    state: state1,
    verify: { timeoutMs: 2000 },
    start: async () => {
      startCalls1 += 1
      // The replacement binds the SAME port, as a real restart typically does.
      const svc = await startRealService(samePort, token1, 100001)
      live.push(svc.server)
      writeFileSync(portFile, String(svc.port))
      return { token: token1, pid: 100001 }
    },
  })

  check('same-port restart starts exactly one service', startCalls1 === 1, startCalls1)
  check('same-port restart returns the reused port number', verified1 === samePort,
    { wanted: samePort, got: verified1 })
  check('same-port restart leaves the port file in place', existsSync(portFile))
  check('the port file names the restarted service',
    Number(readFileSync(portFile, 'utf8').trim()) === samePort, readFileSync(portFile, 'utf8').trim())
  check('the restarted service answers /health',
    (await service.verifyPort(samePort, { timeoutMs: 2000, expectToken: token1 })) === true)
  check('the restarted service reports the expected token',
    (await service.readServiceToken(samePort, 2000)) === token1)

  // =====================================================================
  // 2. Restart on a DIFFERENT port number
  // =====================================================================
  const oldPort = await freePort()
  const diffFile = join(work, 'diff-port.txt')
  writeFileSync(diffFile, String(oldPort))
  const state2 = service.createPortState({ portFile: diffFile, cooldownMs: 5000 })

  let startCalls2 = 0
  let newPort = 0
  const token2 = 'tok-diff-port'
  const verified2 = await service.ensureService({
    state: state2,
    verify: { timeoutMs: 2000 },
    start: async () => {
      startCalls2 += 1
      const svc = await startRealService(0, token2, 100002) // OS picks a port
      live.push(svc.server)
      newPort = svc.port
      writeFileSync(diffFile, String(svc.port))
      return { token: token2 }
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
    (await service.verifyPort(newPort, { timeoutMs: 2000, expectToken: token2 })) === true)

  // =====================================================================
  // 3. Launcher case: the pid Node spawned differs from the serving pid
  // =====================================================================
  // This is the Windows `py.exe` / venv shim situation: the token travels with
  // the process, the pid does not. An identity check based on pid equality
  // rejected this legitimate restart.
  const launcherPort = await freePort()
  const launcherFile = join(work, 'launcher-port.txt')
  writeFileSync(launcherFile, String(launcherPort))
  const launcherState = service.createPortState({ portFile: launcherFile, cooldownMs: 5000 })
  const launcherToken = 'tok-through-launcher'
  const LAUNCHER_PID = 200001
  const SERVING_PID = 200999
  const viaLauncher = await service.ensureService({
    state: launcherState,
    verify: { timeoutMs: 2000 },
    start: async () => {
      const svc = await startRealService(launcherPort, launcherToken, SERVING_PID)
      live.push(svc.server)
      writeFileSync(launcherFile, String(svc.port))
      // start() reports the pid it spawned (the launcher), while /health
      // reports the pid of the interpreter that actually serves requests.
      return { token: launcherToken, pid: LAUNCHER_PID }
    },
  })
  check('a launcher restart is accepted despite a different pid', viaLauncher === launcherPort,
    { wanted: launcherPort, got: viaLauncher })
  check('the launcher case reports the serving pid, not the launcher pid',
    (await service.readServicePid(launcherPort, 2000)) === SERVING_PID,
    await service.readServicePid(launcherPort, 2000))

  // =====================================================================
  // 4. A service with a DIFFERENT token is still rejected
  // =====================================================================
  const wrongTokenPort = await freePort()
  const wrongTokenFile = join(work, 'wrong-token-port.txt')
  writeFileSync(wrongTokenFile, String(await freePort())) // stale, dead
  const wrongTokenState = service.createPortState({ portFile: wrongTokenFile, cooldownMs: 5000 })
  const foreign = await startRealService(wrongTokenPort, 'tok-somebody-else', 200002)
  live.push(foreign.server)
  const rejected = await service.ensureService({
    state: wrongTokenState,
    stalePort: Number(readFileSync(wrongTokenFile, 'utf8').trim()),
    verify: { timeoutMs: 500 },
    start: async () => {
      // The port file ends up naming a different instance.
      writeFileSync(wrongTokenFile, String(wrongTokenPort))
      return { token: 'tok-ours' }
    },
  })
  check('a different instance token is rejected', rejected === 0, rejected)

  // =====================================================================
  // 5. A legacy /health without a token is not silently trusted
  // =====================================================================
  const legacyPort = await freePort()
  const legacyFile = join(work, 'legacy-port.txt')
  writeFileSync(legacyFile, String(await freePort()))
  const legacyState = service.createPortState({ portFile: legacyFile, cooldownMs: 5000 })
  const legacySvc = await new Promise((resolve) => {
    const server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json')
      // An older build: ok + pid, no token.
      res.end(JSON.stringify({ ok: true, pid: 200003 }))
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
  live.push(legacySvc.server)
  const legacyResult = await service.ensureService({
    state: legacyState,
    stalePort: Number(readFileSync(legacyFile, 'utf8').trim()),
    verify: { timeoutMs: 500 },
    start: async () => {
      writeFileSync(legacyFile, String(legacySvc.port))
      return { token: 'tok-ours' }
    },
  })
  check('a tokenless service is not accepted as ours', legacyResult === 0, legacyResult)
  check('a tokenless service is reported as legacy, not as ours',
    (await service.probeHealth(legacySvc.port, 1000))?.legacy === true)

  // =====================================================================
  // 6. A restart that never binds must still fail (cooldown contract)
  // =====================================================================
  const deadFile = join(work, 'dead-port.txt')
  writeFileSync(deadFile, String(await freePort()))
  const state3 = service.createPortState({ portFile: deadFile, cooldownMs: 5000 })
  const neverStarted = await service.ensureService({
    state: state3,
    verify: { timeoutMs: 500 },
    start: async () => ({ token: 'tok-never' }), // claims a token, binds nothing
  })
  check('a service that never binds returns 0', neverStarted === 0, neverStarted)
  check('a failed restart enters the cooldown', state3.coolingDown() === true)

  // =====================================================================
  // 7. A healthy existing service is never restarted
  // =====================================================================
  const healthyToken = 'tok-already-running'
  const healthy = await startRealService(0, healthyToken, 200004)
  live.push(healthy.server)
  const healthyFile = join(work, 'healthy-port.txt')
  writeFileSync(healthyFile, String(healthy.port))
  const state4 = service.createPortState({ portFile: healthyFile, cooldownMs: 5000 })
  let startCalls4 = 0
  const reused = await service.ensureService({
    state: state4,
    // The caller is already attached to this instance, so it names its token;
    // only a matching answer counts as reusable.
    verify: { timeoutMs: 2000, expectToken: healthyToken },
    start: async () => { startCalls4 += 1; return { token: 'tok-unused' } },
  })
  check('a healthy service is reused without starting', startCalls4 === 0, startCalls4)
  check('the healthy port is returned', reused === healthy.port, { wanted: healthy.port, got: reused })

  // =====================================================================
  // 8. Existing port holds token A, caller expects B -> not reused
  // =====================================================================
  // An orphaned earlier instance (or another install) still answers /health
  // with a perfectly valid token of its own. It must NOT be adopted: the
  // caller names the instance it owns, and only that one may be reused.
  const tokenA = 'tok-instance-a'
  const tokenB = 'tok-instance-b'
  const orphan = await startRealService(0, tokenA, 200005)
  live.push(orphan.server)
  const orphanFile = join(work, 'orphan-port.txt')
  writeFileSync(orphanFile, String(orphan.port))
  const orphanState = service.createPortState({ portFile: orphanFile, cooldownMs: 5000 })

  let orphanStarts = 0
  let replacementPort = 0
  const notAdopted = await service.ensureService({
    state: orphanState,
    verify: { timeoutMs: 2000, expectToken: tokenB },
    start: async () => {
      orphanStarts += 1
      // The caller's own instance starts on a fresh port.
      const svc = await startRealService(0, tokenB, 200006)
      live.push(svc.server)
      replacementPort = svc.port
      writeFileSync(orphanFile, String(svc.port))
      return { token: tokenB }
    },
  })
  check('a service answering with a different token is not adopted',
    notAdopted !== orphan.port, { orphan: orphan.port, got: notAdopted })
  check('a fresh instance was started instead', orphanStarts === 1, orphanStarts)
  check('the caller gets its own instance', notAdopted === replacementPort,
    { wanted: replacementPort, got: notAdopted })
  check('the orphan keeps running but is no longer advertised',
    Number(readFileSync(orphanFile, 'utf8').trim()) !== orphan.port,
    readFileSync(orphanFile, 'utf8').trim())

  // =====================================================================
  // 9. No expected token, foreign service on the port -> not reused
  // =====================================================================
  // Cold start with no attached child: there is no identity to compare
  // against, so an unknown service must not be trusted just because it looks
  // healthy.
  const stranger = await startRealService(0, 'tok-stranger', 200007)
  live.push(stranger.server)
  const strangerFile = join(work, 'stranger-port.txt')
  writeFileSync(strangerFile, String(stranger.port))
  const strangerState = service.createPortState({ portFile: strangerFile, cooldownMs: 5000 })
  let strangerStarts = 0
  const strangerResult = await service.ensureService({
    state: strangerState,
    verify: { timeoutMs: 500 }, // no expectToken
    start: async () => {
      strangerStarts += 1
      return { token: 'tok-ours-2' } // never binds, so the wait must fail
    },
  })
  check('an unknown service is not reused without an expected token', strangerResult === 0, strangerResult)
  check('a start was attempted for the unknown service', strangerStarts === 1, strangerStarts)

  // =====================================================================
  // 10. verifyPort refuses an unidentified service on the production path
  // =====================================================================
  check('verifyPort refuses without an expected token',
    (await service.verifyPort(healthy.port, { timeoutMs: 1000 })) === false)
  check('verifyPort accepts with the matching token',
    (await service.verifyPort(healthy.port, { timeoutMs: 1000, expectToken: healthyToken })) === true)
  check('verifyPort refuses a mismatched token',
    (await service.verifyPort(healthy.port, { timeoutMs: 1000, expectToken: 'tok-wrong' })) === false)
  check('identityMatches refuses an empty expectation',
    service.identityMatches({ pid: 1, token: 'x', legacy: false }, '') === false)
  check('identityMatches refuses a legacy answer even with an expectation',
    service.identityMatches({ pid: 1, token: '', legacy: true }, 'x') === false)
  check('identityMatches accepts an exact match',
    service.identityMatches({ pid: 1, token: 'x', legacy: false }, 'x') === true)

  // =====================================================================
  // 11. A healthy child whose port file was lost/overwritten is recovered
  // =====================================================================
  // The plugin still owns the child (so start() hands back the existing
  // instance and its known port) while data/http-port.txt was deleted or
  // overwritten by another instance. Without the known-port fallback the wait
  // loop only watched the file, timed out, and every later request failed
  // forever while the child was actually healthy.
  const lostToken = 'tok-lost-port-file'
  const lostSvc = await startRealService(0, lostToken, 200008)
  live.push(lostSvc.server)
  const lostFile = join(work, 'lost-port.txt')
  rmSync(lostFile, { force: true })
  const lostState = service.createPortState({ portFile: lostFile, cooldownMs: 5000 })
  let lostStarts = 0
  const recoveredLost = await service.ensureService({
    state: lostState,
    verify: { timeoutMs: 2000, expectToken: lostToken },
    start: async () => {
      lostStarts += 1
      return { token: lostToken, port: lostSvc.port }
    },
  })
  check('a live child is recovered after its port file is deleted',
    recoveredLost === lostSvc.port, { wanted: lostSvc.port, got: recoveredLost })
  check('the port file is restored for the healthy child',
    existsSync(lostFile) && Number(readFileSync(lostFile, 'utf8').trim()) === lostSvc.port,
    existsSync(lostFile) ? readFileSync(lostFile, 'utf8').trim() : 'missing')
  check('the port file was not treated as a new spawn', lostStarts === 1, lostStarts)

  const overwrittenBy = await startRealService(0, 'tok-overwriter', 200009)
  live.push(overwrittenBy.server)
  writeFileSync(lostFile, String(overwrittenBy.port))
  const overwrittenState = service.createPortState({ portFile: lostFile, cooldownMs: 5000 })
  const recoveredOverwritten = await service.ensureService({
    state: overwrittenState,
    verify: { timeoutMs: 2000, expectToken: lostToken },
    start: async () => ({ token: lostToken, port: lostSvc.port }),
  })
  check('a known healthy child beats a foreign port file',
    recoveredOverwritten === lostSvc.port, { wanted: lostSvc.port, got: recoveredOverwritten })
  check('the port file is re-published for our own child',
    Number(readFileSync(lostFile, 'utf8').trim()) === lostSvc.port,
    readFileSync(lostFile, 'utf8').trim())
} finally {
  for (const server of live) await closeServer(server)
  rmSync(work, { recursive: true, force: true })
}

console.log('')
console.log('failures:', failures.length, failures)
process.exit(failures.length ? 1 : 0)
