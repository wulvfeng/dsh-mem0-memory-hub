/**
 * Request-level service recovery for the host plugin.
 *
 * Extracted from index.js so the retry path can be executed by tests. The bug
 * this guards:
 *   - `if (next && next !== port)` meant a restart on the SAME port (the normal
 *     case) never retried the request at all;
 *   - the recursive retry called ensureService(stalePort) again, which
 *     invalidated the freshly written port file, so every later request lost
 *     the service even though it was running.
 *
 * No DSH or Cordis imports: this must load in a plain Node process.
 */
'use strict'

const http = require('node:http')

/** Issue one request and resolve `{ ok, doc }`; never rejects. */
function requestOnce(options) {
  const { port, method, path, body, timeoutMs, token } = options
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8')
    const headers = {}
    if (token) {
      headers['X-Mem0-Token'] = String(token)
    }
    if (payload) {
      headers['content-type'] = 'application/json; charset=utf-8'
      headers['content-length'] = payload.length
    }
    const req = http.request({
      host: '127.0.0.1',
      port,
      path,
      method: method || 'GET',
      headers,
      timeout: timeoutMs || 20000,
      agent: false,
    }, (res) => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { raw += chunk })
      // A service that dies mid-response emits 'aborted'/'error' on the
      // IncomingMessage. Without a listener the unhandled 'error' event takes
      // the whole host process down; resolving a diagnosable failure lets the
      // caller recover/retry instead.
      res.on('error', (error) => finish({ ok: false, error: 'response error: ' + String(error) }))
      res.on('aborted', () => finish({ ok: false, error: 'response aborted' }))
      res.on('end', () => {
        if (settled) return
        let doc = null
        try { doc = JSON.parse(raw) } catch (error) { doc = null }
        finish({ ok: true, status: res.statusCode, doc })
      })
    })
    req.on('timeout', () => { req.destroy(); finish({ ok: false, error: 'timeout' }) })
    req.on('error', (error) => finish({ ok: false, error: String(error) }))
    if (payload) req.write(payload)
    req.end()
  })
}

/**
 * Perform a request with one recovery retry.
 *
 * Two failure kinds are treated very differently:
 *
 * - Transport failure (connection refused/reset, timeout, no listener at all):
 *   the service is probably gone, so recover once and retry. `recover` gets the
 *   stale port and must return a verified healthy port (or 0).
 * - HTTP error response (4xx/5xx): the service answered, so it is alive. A 500
 *   is a bug in one handler, not a dead process; retrying it after a restart
 *   would also destroy the port file of a perfectly healthy service. The
 *   response is returned as-is.
 *
 * `ensure` may also be asynchronous and is used when no port is known yet: the
 * service may still be starting, so give it the same start+wait+health budget
 * as recovery instead of failing on the first attempt.
 */
async function requestWithRecovery(options) {
  const {
    ensure, recover, port: knownPort, method, path, body, timeoutMs, getToken, token,
  } = options
  const resolveToken = () => {
    if (typeof getToken === 'function') {
      try { return String(getToken() || '') } catch (e) { return '' }
    }
    return token ? String(token) : ''
  }

  const firstPort = knownPort || (ensure ? await ensure() : 0)
  if (!firstPort && recover) {
    // Nothing usable yet. That is indistinguishable from "it just died", so
    // recover before giving up - otherwise the first request after a crash
    // always fails and only the second one succeeds.
    const recoveredPort = await recover(0)
    if (recoveredPort) {
      const result = await requestOnce({ port: recoveredPort, method, path, body, timeoutMs, token: resolveToken() })
      return Object.assign(result, { recovered: true, port: recoveredPort })
    }
    return { ok: false, error: 'service unavailable' }
  }
  if (!firstPort) return { ok: false, error: 'service unavailable' }

  const first = await requestOnce({ port: firstPort, method, path, body, timeoutMs, token: resolveToken() })
  // Any non-401 HTTP answer means the process is alive and authorized: hand it back untouched.
  // A 401 indicates our token is stale (e.g. port restarted with a fresh token), so recover once.
  if (first.ok && first.status !== 401) return first
  if (!recover) return first

  const nextPort = await recover(firstPort)
  if (!nextPort) {
    if (first.ok) return first
    return { ok: false, error: 'service unavailable after recovery', firstError: first.error }
  }
  const second = await requestOnce({ port: nextPort, method, path, body, timeoutMs, token: resolveToken() })
  return Object.assign(second, { recovered: true, port: nextPort })
}

module.exports = { requestOnce, requestWithRecovery }
