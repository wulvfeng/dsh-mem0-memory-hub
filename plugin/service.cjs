/**
 * Loopback service lifecycle helpers for the host plugin.
 *
 * Extracted from index.js so the crash-recovery logic can be executed by a
 * test. The bug this guards: a dead service left data/http-port.txt on disk,
 * so ensureService() read the old port and returned it without ever starting a
 * replacement.
 *
 * No DSH or Cordis imports: this must load in a plain Node process.
 */
'use strict'

const { existsSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const http = require('node:http')
const net = require('node:net')

const DEFAULT_COOLDOWN_MS = 5000
const PORT_CACHE_TTL_MS = 10000
const PROBE_TIMEOUT_MS = 1500

/**
 * Cached view of the port advertised by the Python service.
 *
 * `read()` trusts a fresh cache entry and otherwise re-reads the file; the
 * file is the only cross-process channel, and it outlives the process that
 * wrote it, which is why `invalidate()` removes it rather than just clearing
 * memory.
 */
function createPortState(options) {
  const portFile = options.portFile
  const cooldownMs = options.cooldownMs || DEFAULT_COOLDOWN_MS
  const cacheTtlMs = options.cacheTtlMs || PORT_CACHE_TTL_MS
  let cachedPort = 0
  let cachedAt = 0
  let failedAt = 0

  return {
    portFile,
    read(forceFresh) {
      const now = Date.now()
      if (!forceFresh && cachedPort > 0 && now - cachedAt < cacheTtlMs) return cachedPort
      try {
        const value = Number(readFileSync(portFile, 'utf8').trim())
        if (Number.isFinite(value) && value > 0) {
          cachedPort = value
          cachedAt = now
          return value
        }
        cachedPort = 0
        cachedAt = 0
        return 0
      } catch (error) {
        cachedPort = 0
        cachedAt = 0
        return 0
      }
    },
    /** Forget the advertised port: memory and file, so a restart is forced. */
    invalidate() {
      cachedPort = 0
      cachedAt = 0
      try {
        rmSync(portFile, { force: true })
      } catch (error) { void error }
    },
    markFailed() {
      failedAt = Date.now()
    },
    coolingDown() {
      return failedAt > 0 && (Date.now() - failedAt) < cooldownMs
    },
    cooldownMs,
  }
}

/** Resolve true when something accepts connections on this port. */
function probePort(port, timeoutMs) {
  return new Promise((resolve) => {
    if (!port) return resolve(false)
    const socket = new net.Socket()
    let settled = false
    const done = (ok) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs || PROBE_TIMEOUT_MS)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
    try {
      socket.connect(port, '127.0.0.1')
    } catch (error) {
      done(false)
    }
  })
}

/**
 * Ask a port who it is.
 *
 * A bare TCP connect is not enough: if the old port number was reused by an
 * unrelated local process, the plugin would send memory reads and writes to
 * it. The Python service answers GET /health with JSON that identifies itself.
 * The identity is the per-spawn token, not the pid: py.exe and venv shims are
 * launchers that exec a different interpreter, so the pid Node spawned is not
 * the pid that answers /health.
 *
 * @returns `{ pid, token, legacy }` for our service, or null when it is not ours.
 *          `legacy` marks a service that answers without a token (older
 *          builds); the caller decides whether that is acceptable.
 */
function probeHealth(port, timeoutMs) {
  return new Promise((resolve) => {
    if (!port) return resolve(null)
    const target = {
      host: '127.0.0.1',
      port: port,
      path: '/health',
      timeout: timeoutMs || PROBE_TIMEOUT_MS,
      // No pooled connection: a lingering socket would keep short-lived
      // callers (and tests) alive after the answer arrived.
      agent: false,
    }
    const req = http.get(target, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { if (body.length < 4096) body += chunk })
      res.on('end', () => {
        let doc = null
        try { doc = JSON.parse(body) } catch (error) { return resolve(null) }
        if (!doc || doc.ok !== true) return resolve(null)
        const token = typeof doc.token === 'string' ? doc.token : ''
        const pid = typeof doc.pid === 'number' ? doc.pid : 0
        // An answer without a token comes from an older build; it is reported
        // as legacy so callers never accept it silently in strict mode.
        if (!token) return resolve(pid ? { pid: pid, token: '', legacy: true } : null)
        resolve({ pid: pid, token: token, legacy: false })
      })
    })
    req.on('timeout', () => { req.destroy(); resolve(null) })
    req.on('error', () => resolve(null))
  })
}

/** The pid a live service reports on a port, or 0 when it is not answering. */
async function readServicePid(port, timeoutMs) {
  const identity = await probeHealth(port, timeoutMs)
  return identity ? identity.pid : 0
}

/** The instance token a live service reports, or '' when it is not ours. */
async function readServiceToken(port, timeoutMs) {
  const identity = await probeHealth(port, timeoutMs)
  return identity ? identity.token : ''
}

/**
 * Does this /health answer belong to the instance we are waiting for?
 *
 * Only an exact token match counts. Without an expected token there is nothing
 * to compare against, so no /health answer can be attributed to us: a legacy
 * service (no token) and an unrelated local process that learned the health
 * shape are both refused. Callers that genuinely cannot supply an identity must
 * opt into `allowConnectOnly` explicitly, which is a documented weaker check.
 */
function identityMatches(identity, expectedToken) {
  if (!identity) return false
  const expected = String(expectedToken || '')
  if (!expected) return false
  if (identity.legacy) return false
  return identity.token === expected
}

/**
 * Verify a port before trusting it.
 *
 * Requires the identifying /health answer with a matching instance token. A TCP
 * connect is used only when the caller explicitly accepts that weaker check,
 * and it never substitutes for identity when a token is expected.
 */
async function verifyPort(port, options) {
  const opts = options || {}
  const timeout = opts.timeoutMs || PROBE_TIMEOUT_MS
  if (opts.expectToken) return identityMatches(await probeHealth(port, timeout), opts.expectToken)
  if (opts.allowConnectOnly) return probePort(port, timeout)
  // Nothing to compare against and no opt-in: refuse rather than trust.
  return false
}

/**
 * Return a usable port, starting the service when none is usable.
 *
 * A port that was just proven dead is dropped first, so the restart cannot
 * pick the same stale value back up. Inside the cooldown no start is
 * attempted (a service that fails on every boot must not spin), but the
 * caller is told unmistakably by receiving 0.
 */
async function ensureService(options) {
  const state = options.state
  const start = options.start || function () {}
  const stalePort = options.stalePort || 0
  const verify = options.verify || {}
  // The instance the caller is currently attached to. When set, an existing
  // port is only reusable if it answers with EXACTLY this token; anything else
  // on that port is a stranger and must not be adopted.
  const expectToken = typeof verify.expectToken === 'string' ? verify.expectToken : ''

  // Verify BEFORE touching the port file. Deleting it first meant a healthy
  // service lost its advertised port: start() then returned the still-running
  // child (no new process rewrote the file), the wait loop timed out and
  // every later request saw "no service" even though it was healthy.
  const existing = state.read(!!stalePort)
  let invalidatedExisting = false
  if (existing) {
    let reusable
    if (verify.allowConnectOnly) {
      reusable = await probePort(existing, verify.timeoutMs)
    } else {
      let health = await probeHealth(existing, verify.timeoutMs)
      if (!health && expectToken && !stalePort) {
        await new Promise((r) => setTimeout(r, 250))
        health = await probeHealth(existing, verify.timeoutMs)
      }
      reusable = identityMatches(health, expectToken)
    }
    if (reusable) return existing
    // Only now, with the port proven not ours, is it safe to drop it.
    state.invalidate()
    invalidatedExisting = true
  }

  if (state.coolingDown()) return 0
  let started = null
  try {
    // start() may be synchronous (the plugin's startService returns a child)
    // or asynchronous (tests, and any future async launcher). It should return
    // `{ token }` for the instance it launched; the pid is recorded for
    // diagnostics only and is never used as identity.
    const forceRestart = Boolean(stalePort || invalidatedExisting)
    started = await start({ stalePort: stalePort || (invalidatedExisting ? existing : 0), force: forceRestart })
  } catch (error) {
    started = null
  }
  if (!started) {
    state.markFailed()
    return 0
  }

  // Identity is the per-spawn token, not the port number and not the pid.
  //
  //   - The port says nothing: a restart usually rebinds the SAME number.
  //   - The pid says nothing reliable either: on Windows `py.exe` and venv
  //     `python.exe` are launchers that exec a different interpreter, so the
  //     pid Node spawned differs from the pid that answers /health. Requiring
  //     pid equality rejected every legitimate restart in those setups.
  const expectedToken = typeof started.token === 'string' ? started.token : ''
  // A launcher may hand back the port of an instance that is already serving
  // (for example when the plugin still owns a live child but data/http-port.txt
  // was removed or overwritten by another instance). Remember it so a lost
  // advertisement file cannot leave a healthy child unreachable forever.
  const fallbackPort = Number.isFinite(Number(started.port)) && Number(started.port) > 0
    ? Number(started.port)
    : 0

  // Give the new process a moment to write its port file and answer.
  for (let attempt = 0; attempt < 80; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    const port = state.read(true)
    if (port) {
      if (verify.allowConnectOnly) {
        // Weaker mode: no identity is available, so trust a listening port.
        if (await probePort(port, verify.timeoutMs)) return port
      } else {
        const identity = await probeHealth(port, verify.timeoutMs)
        if (identityMatches(identity, expectedToken)) return port
      }
    }
    if (!fallbackPort || fallbackPort === port) continue
    let fallbackOk = false
    if (verify.allowConnectOnly) {
      fallbackOk = await probePort(fallbackPort, verify.timeoutMs)
    } else {
      fallbackOk = identityMatches(await probeHealth(fallbackPort, verify.timeoutMs), expectedToken)
    }
    if (fallbackOk) {
      // Re-publish the port of our verified instance for the other callers
      // that only know the service through the port file.
      try { writeFileSync(state.portFile, String(fallbackPort)) } catch (error) { void error }
      return fallbackPort
    }
  }
  state.markFailed()
  return 0
}

module.exports = {
  createPortState,
  probePort,
  probeHealth,
  readServicePid,
  readServiceToken,
  identityMatches,
  verifyPort,
  ensureService,
  DEFAULT_COOLDOWN_MS,
}
