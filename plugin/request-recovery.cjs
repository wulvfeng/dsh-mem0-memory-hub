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
  const { port, method, path, body, timeoutMs } = options
  return new Promise((resolve) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8')
    const headers = {}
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
      res.on('end', () => {
        let doc = null
        try { doc = JSON.parse(raw) } catch (error) { doc = null }
        resolve({ ok: true, status: res.statusCode, doc })
      })
    })
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'timeout' }) })
    req.on('error', (error) => resolve({ ok: false, error: String(error) }))
    if (payload) req.write(payload)
    req.end()
  })
}

/**
 * Perform a request with one recovery retry.
 *
 * `recover(stalePort)` must return a verified port (or 0). ANY verified port is
 * accepted for the retry - including the same number, because a service that
 * restarts in place keeps its port and that is the common case. The retry uses
 * that verified port directly instead of going back through ensureService,
 * which would treat it as stale and delete the new service's port file.
 */
async function requestWithRecovery(options) {
  const {
    ensure, recover, port: knownPort, method, path, body, timeoutMs,
  } = options
  const firstPort = knownPort || (ensure ? ensure() : 0)
  if (!firstPort) return { ok: false, error: 'service unavailable' }

  const first = await requestOnce({ port: firstPort, method, path, body, timeoutMs })
  if (first.ok && first.status && first.status < 500) return first

  const nextPort = recover ? await recover(firstPort) : 0
  if (!nextPort) return { ok: false, error: 'service unavailable after recovery', firstError: first.error }
  const second = await requestOnce({ port: nextPort, method, path, body, timeoutMs })
  return Object.assign(second, { recovered: true, port: nextPort })
}

module.exports = { requestOnce, requestWithRecovery }
