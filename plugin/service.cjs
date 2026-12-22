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
 * it. The Python service answers GET /health with JSON that identifies itself,
 * so require that shape - and return the pid, which is what distinguishes a
 * freshly started process from the one that just died on the same port number.
 *
 * @returns the service pid, or 0 when the port is not our service.
 */
function probeHealth(port, timeoutMs) {
  return new Promise((resolve) => {
    if (!port) return resolve(0)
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
        try {
          const doc = JSON.parse(body)
          if (doc && doc.ok === true && typeof doc.pid === 'number') return resolve(doc.pid)
          resolve(0)
        } catch (error) {
          resolve(0)
        }
      })
    })
    req.on('timeout', () => { req.destroy(); resolve(0) })
    req.on('error', () => resolve(0))
  })
}

/** The pid a live service reports on a port, or 0 when it is not ours. */
async function readServicePid(port, timeoutMs) {
  return probeHealth(port, timeoutMs)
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
  if (await probeHealth(port, timeout)) return true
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
    // With full identity checking that means a /health answer; in the weaker
    // connect-only mode a listening socket has to do.
    const healthy = verify.allowConnectOnly
      ? await probePort(existing, verify.timeoutMs)
      : await readServicePid(existing, verify.timeoutMs)
    if (healthy) return existing
    // Only now, with the port proven unusable, is it safe to drop it.
    state.invalidate()
  }

  if (state.coolingDown()) return 0
  let started = null
  try {
    // start() may be synchronous (the plugin's startService returns a child)
    // or asynchronous (tests, and any future async launcher). Awaiting both is
    // what makes the pid available for the identity check below.
    started = await start({ stalePort: stalePort, force: Boolean(stalePort) })
  } catch (error) {
    started = null
  }
  if (!started) {
    state.markFailed()
    return 0
  }

  // Identify the new process. A restart very often binds the SAME port number
  // the dead service used, so the port number says nothing about whether this
  // is a new service; rejecting `port === existing` made every in-place restart
  // time out and report "service unavailable".
  const expectedPid = typeof started.pid === 'number' ? started.pid : 0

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
    const pid = await readServicePid(port, verify.timeoutMs)
    if (!pid) continue
    // Same port number is fine - a restart usually rebinds it. What must be
    // right is the PROCESS: when start() told us which pid it spawned, only
    // that pid may be accepted as the new service. Anything else owns the port
    // now, and is not ours.
    if (expectedPid && pid !== expectedPid) continue
    return port
  }
  state.markFailed()
  return 0
}

module.exports = {
  createPortState,
  probePort,
  probeHealth,
  readServicePid,
  verifyPort,
  ensureService,
  DEFAULT_COOLDOWN_MS,
}
