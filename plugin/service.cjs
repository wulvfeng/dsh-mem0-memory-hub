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
 * When a token is expected, only that exact token is accepted: a legacy
 * service without one is refused rather than trusted, because "no token" also
 * describes any unrelated local process that learned the health shape.
 * When no token is expected (connect-only launches), any answer counts.
 */
function identityMatches(identity, expectedToken) {
  if (!identity) return false
  if (expectedToken) return identity.token === expectedToken
  return !identity.legacy
}

/**
 * Verify a port before trusting it.
 *
 * Prefers the identifying /health response and falls back to a TCP connect
 * only when the caller explicitly accepts a weaker check (used for servers in
 * tests that do not implement /health).
 */
async function verifyPort(port, options) {
  const opts = options || {}
  const timeout = opts.timeoutMs || PROBE_TIMEOUT_MS
  if (identityMatches(await probeHealth(port, timeout), opts.expectToken)) return true
  if (opts.allowConnectOnly === false) return false
  if (opts.allowConnectOnly) return probePort(port, timeout)
  // Default: a listening service that does not answer /health is not ours.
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

  // Verify BEFORE touching the port file. Deleting it first meant a healthy
  // service lost its advertised port: start() then returned the still-running
  // child (no new process rewrote the file), the wait loop timed out and
  // every later request saw "no service" even though it was healthy.
  const existing = state.read(!!stalePort)
  if (existing) {
    // A live service on the advertised port is healthy: reuse it untouched.
    // In strict mode that means a /health answer carrying an instance token;
    // a legacy answer without one is not trusted, and in connect-only mode a
    // listening socket has to do.
    const health = verify.allowConnectOnly ? null : await probeHealth(existing, verify.timeoutMs)
    const healthy = verify.allowConnectOnly
      ? await probePort(existing, verify.timeoutMs)
      : Boolean(health && !health.legacy)
    if (healthy) return existing
    // Only now, with the port proven unusable, is it safe to drop it.
    state.invalidate()
  }

  if (state.coolingDown()) return 0
  let started = null
  try {
    // start() may be synchronous (the plugin's startService returns a child)
    // or asynchronous (tests, and any future async launcher). It should return
    // `{ token }` for the instance it launched; the pid is recorded for
    // diagnostics only and is never used as identity.
    started = await start({ stalePort: stalePort, force: Boolean(stalePort) })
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

  // Give the new process a moment to write its port file and answer.
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    const port = state.read(true)
    if (!port) continue
    if (verify.allowConnectOnly) {
      // Weaker mode: no identity is available, so trust a listening port.
      if (await probePort(port, verify.timeoutMs)) return port
      continue
    }
    const identity = await probeHealth(port, verify.timeoutMs)
    if (identityMatches(identity, expectedToken)) return port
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
