/**
 * dsh-mem0 — mem0 long-term memory service + layered persona for DeepSeek Harness.
 *
 * 1. Registers the local mem0 MCP server so memory_* tools exist without a
 *    hand-written mcp-manager entry.
 * 2. Injects a persona at session start, layered global → project → session.
 *
 * No runtime imports from @deepseek-ai/*: a user message is the same plain
 * object createUserMessage() builds ({id, role, content, source}), so this
 * plugin loads even when the harness package resolution changes.
 */
import { createHash, randomUUID } from 'node:crypto'
import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, promises as fsPromises, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'
import setup from './setup.cjs'

export const name = 'dsh-mem0'
export const inject = ['tools']
const loopbackAgent = new http.Agent({ keepAlive: true, maxSockets: 8 })

// Resolve the install root from this file's own location instead of a
// hard-coded developer path. Layout: <root>/plugin/index.js + <root>/server/.
// Walk up a few levels looking for the server directory so the plugin keeps
// working whether it is installed as a bundle or linked from a checkout.
function resolveRoot() {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 4; i++) {
    if (existsSync(join(dir, 'server', 'mem0_mcp_server.py'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return dirname(dir) // last resort: one level above plugin/
}

// Prefer an explicit setting, then a bundled runtime, then whatever Python is
// on PATH. Returns either an absolute path or a bare command name (e.g. "python"),
// so callers must not use existsSync to decide availability.
function resolvePython(configured, root) {
  if (configured) return configured
  if (process.env.MEM0_PYTHON) return process.env.MEM0_PYTHON
  const bundled = join(root, 'runtime', 'python', process.platform === 'win32' ? 'python.exe' : 'python')
  if (existsSync(bundled)) return bundled
  for (const name of (process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'])) {
    try {
      const probe = spawnSync(name, ['--version'], { windowsHide: true, timeout: 5000 })
      if (probe && probe.status === 0) return name
    } catch (error) { void error }
  }
  return bundled // not found; keep a stable default for error messages
}

/**
 * Declared configuration: validated at load time and rendered as a form in
 * the plugin settings. Every field keeps its code-side fallback, so an empty
 * object behaves exactly like before the schema existed.
 */
export const Config = z.object({
  home: z.string().description('DSH home directory; defaults to $DSH_HOME or ~/.dsh'),
  root: z.string().description('mem0-dsh install directory (used by the MCP registration below)'),
  pythonPath: z.string().description('Python executable; only used when cordis.patch.yml has no mcp-manager servers.mem0 entry'),
  serverPath: z.string().description('MCP server script; only used when cordis.patch.yml has no mcp-manager servers.mem0 entry'),
  userId: z.string().description('mem0 user id for the MCP registration; only used when cordis.patch.yml has no servers.mem0 entry'),
  embedBaseUrl: z.string().description('Optional dedicated OpenAI-compatible base URL for embeddings (overrides DSH gateway)'),
  embedApiKey: z.string().description('Optional API key for the dedicated embedding gateway'),
  embedModel: z.string().description('Optional embedding model id; defaults to mem0_config.json / bge-m3'),
})

const MAX_PERSONA = 4000

function readText(path) {
  try {
    if (!existsSync(path)) return ''
    return readFileSync(path, 'utf8').trim()
  } catch {
    return ''
  }
}

/**
 * Mirror the live session (id + cwd) into ~/.dsh/mem0/live/<session>.json.
 *
 * The mem0 MCP server is a separate process whose own cwd is pinned to
 * mem0-dsh and whose DSH_SESSION_ID env is empty, so it cannot tell which
 * workspace a call belongs to. This file is its only reliable hint.
 */
export function writeLiveState(home, header) {
  try {
    if (!header || !header.id) return
    const file = join(home, 'mem0', 'live', String(header.id) + '.json')
    mkdirSync(dirname(file), { recursive: true })
    const cwd = String(header.cwd || '').replace(/[\\/]+$/, '')
    // Atomic replace: the MCP server reads these markers from another process,
    // and a half-written file would make it fall back to another session.
    const tmp = file + '.' + process.pid + '.tmp'
    writeFileSync(tmp, JSON.stringify({
      session: String(header.id),
      cwd: cwd,
      project: cwd ? cwd.split(/[\\/]/).pop() : '',
      at: Date.now(),
      pid: process.pid,
    }, null, 1))
    renameSync(tmp, file)
  } catch (error) {
    // best effort: a stale marker only degrades project inference
  }
}

export function personaPaths(cwd, sessionId, home) {
  return [
    { scope: 'global', path: join(home, 'mem0', 'persona.global.md') },
    { scope: 'project', path: join(cwd, '.dsh', 'persona.md') },
    { scope: 'session', path: join(home, 'mem0', 'persona', String(sessionId) + '.md') },
  ]
}

export function composePersona(cwd, sessionId, home) {
  const parts = []
  for (const item of personaPaths(cwd, sessionId, home)) {
    const text = readText(item.path)
    if (!text) continue
    parts.push('[' + item.scope + ' persona]\n' + text)
  }
  return parts.length === 0 ? '' : parts.join('\n\n').slice(0, MAX_PERSONA)
}

function contextMessage(text) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([{ type: 'text', text }]),
    source: Object.freeze({ kind: 'dsh-mem0' }),
  })
}

export function apply(ctx, config = {}) {
  const home = config.home || process.env.DSH_HOME || join(homedir(), '.dsh')
  const root = config.root || resolveRoot()

  const pythonPath = resolvePython(config.pythonPath, root)
  const serverPath = config.serverPath || join(root, 'server', 'mem0_mcp_server.py')
  // A bare command name ("python") is resolved via PATH at spawn time, so only
  // check existsSync for absolute interpreter paths.
  const pythonLooksAbsolute = /[\\/]/.test(pythonPath)

  // The memory tools live in this plugin instead of an MCP server: every tool
  // call carries the calling Agent, so reads and writes are attributed to the
  // right Session and project even when several Sessions are active at once.
  // The Python process below serves those tools plus the panel over loopback.
  let cachedPort = 0
  let cachedPortAt = 0
  let installingDeps = false
  let mem0Child = null

  function startService() {
    if (mem0Child) return mem0Child
    if ((pythonLooksAbsolute && !existsSync(pythonPath)) || !existsSync(serverPath)) {
      ctx.logger.warn('dsh-mem0: mem0 runtime missing (python=' + pythonPath + ', server=' + serverPath + ')')
      return null
    }
    try {
      cachedPort = 0
      cachedPortAt = 0
      const child = spawn(pythonPath, [serverPath], {
        cwd: root,
        env: Object.assign({}, process.env, {
          MEM0_HTTP_ONLY: '1',
          MEM0_DIR: join(root, 'data', 'home'),
          ...(config.userId ? { MEM0_USER_ID: config.userId } : {}),
          ...(config.embedBaseUrl ? { MEM0_EMBED_BASE_URL: config.embedBaseUrl } : {}),
          ...(config.embedApiKey ? { MEM0_EMBED_API_KEY: config.embedApiKey } : {}),
          ...(config.embedModel ? { MEM0_EMBED_MODEL: config.embedModel } : {}),
          MEM0_TELEMETRY: 'False',
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8',
        }),
        stdio: 'ignore',
        windowsHide: true,
      })
      child.on('error', function (error) {
        ctx.logger.warn('dsh-mem0: mem0 service failed to start: ' + String(error))
      })
      child.unref()
      mem0Child = child
      ctx.logger.info('dsh-mem0: started loopback memory service')
      return child
    } catch (error) {
      ctx.logger.warn('dsh-mem0: mem0 service spawn failed: ' + String(error))
      return null
    }
  }

  let depTask = { status: 'idle', cancel: function () {} }
  try {
    depTask = setup.ensureDepsAsync({
      root,
      logger: ctx.logger,
      onReady: function (ok) {
        installingDeps = false
        if (ok) startService()
      },
    })
    if (depTask.status === 'installing') installingDeps = true
  } catch (error) {
    ctx.logger.warn('dsh-mem0: dependency setup failed: ' + String(error))
  }

  ctx.effect(function () {
    return function () {
      try { depTask.cancel() } catch (error) { void error }
      try { if (mem0Child) mem0Child.kill() } catch (error) { void error }
      mem0Child = null
    }
  }, 'dsh-mem0: mem0 service')

  // Probe the embedding route once per launch so a broken endpoint shows up
  // in the log before the first memory write fails.
  function probeEmbeddingAtStartup() {
    let tries = 0
    const tick = function () {
      tries += 1
      if (tries > 12) return
      httpJsonAll('/embed/status', 45000).then(function (doc) {
        if (!doc) { setTimeout(tick, 1500); return }
        const working = (doc.candidates || []).filter(function (c) { return c.ok })
        if (doc.ok && working.length) {
          debugLog('embed ready: ' + working.map(function (c) { return c.provider + '@' + (c.dims || '?') }).join(', '))
          ctx.logger.info('dsh-mem0: embeddings ready via ' + working.map(function (c) { return c.provider }).join(', '))
        } else {
          debugLog('embed unavailable: ' + JSON.stringify((doc.candidates || []).map(function (c) { return { p: c.provider, ok: c.ok, e: (c.error || '').slice(0, 80) } })))
          ctx.logger.warn('dsh-mem0: no embeddings endpoint works; open the memory panel settings to configure one')
        }
      })
    }
    setTimeout(tick, 2500)
  }

  probeEmbeddingAtStartup()

  function memoryPort(forceFresh) {
    const now = Date.now()
    if (!forceFresh && cachedPort > 0 && now - cachedPortAt < 10000) return cachedPort
    try {
      const port = Number(readFileSync(join(root, 'data', 'http-port.txt'), 'utf8').trim())
      if (Number.isFinite(port) && port > 0) {
        cachedPort = port
        cachedPortAt = now
        return port
      }
      return 0
    } catch (error) {
      return 0
    }
  }

  function memoryRequest(path, payload, retried) {
    return new Promise(function (resolve, reject) {
      if (installingDeps) {
        return resolve({ ok: false, error: 'mem0 Python dependencies are installing in the background; please retry shortly.' })
      }
      const port = memoryPort(!!retried)
      if (!port) return reject(new Error('mem0 service is not ready'))
      const body = JSON.stringify(payload || {})
      const req = http.request({
        host: '127.0.0.1', port: port, path: path, method: 'POST', timeout: 30000,
        agent: loopbackAgent,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      }, function (res) {
        let raw = ''
        res.setEncoding('utf8')
        res.on('data', function (chunk) { raw += chunk })
        res.on('end', function () {
          try { resolve(JSON.parse(raw)) } catch (error) { reject(error) }
        })
      })
      req.on('timeout', function () { req.destroy(new Error('mem0 service timed out')) })
      req.on('error', function (err) {
        cachedPort = 0
        if (!retried && err && err.code === 'ECONNREFUSED') {
          return memoryRequest(path, payload, true).then(resolve, reject)
        }
        reject(err)
      })
      req.write(body)
      req.end()
    })
  }

  function toolContext(exec) {
    const agent = exec && exec.agent
    const header = agent && agent.session && agent.session.header
    const session = header ? String(header.id) : ''
    const cwd = header ? String(header.cwd || '') : ''
    const project = cwd ? cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : ''
    return { session: session, project: project }
  }

  function textOutput(schema) {
    return {
      schema: schema || { type: 'string' },
      render: function (args, value) {
        return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]
      },
    }
  }

  const scopeProp = {
    type: 'string',
    enum: ['auto', 'session', 'project', 'global', 'all'],
    description: '"auto" (default) reads this session + this project + global. "all" reads every session of this project plus global; it never crosses into another project.',
  }
  const aboutProp = {
    type: 'string',
    enum: ['user', 'agent'],
    description: 'Whose memory: "user" for facts about the user, "agent" for the assistant\'s own notes.',
  }

  registerMemoryTool(
    'memory_search',
    'Search stored long-term memories relevant to a query. Reads only this session, this project, and global memories.',
    {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Natural-language question or keywords.' },
        limit: { type: 'integer', description: 'Maximum memories to return; defaults to 5.' },
        scope: scopeProp,
        about: aboutProp,
      },
      required: ['query'],
    },
    '/tools/search',
  )

  registerMemoryTool(
    'memory_list',
    'List the most recent long-term memories for this session, this project, and global.',
    {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: 'Maximum memories to return; defaults to 50.' },
        scope: scopeProp,
        about: aboutProp,
      },
    },
    '/tools/list',
  )

  registerMemoryTool(
    'memory_add',
    'Store a durable fact or preference in long-term memory.',
    {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The fact to remember, written as a self-contained sentence.' },
        scope: {
          type: 'string',
          enum: ['session', 'project', 'global'],
          description: '"session" for this conversation only, "project" for every session of this project, "global" for every project.',
        },
        about: aboutProp,
      },
      required: ['text'],
    },
    '/tools/add',
  )

  registerMemoryTool(
    'memory_delete',
    'Delete one stored memory by its id.',
    {
      type: 'object',
      properties: {
        memory_id: { type: 'string', description: 'Id returned by memory_list or memory_search.' },
      },
      required: ['memory_id'],
    },
    '/tools/delete',
  )

  function registerMemoryTool(name, description, parameters, endpoint) {
    try {
      ctx.tools.register({
        name: name,
        description: description,
        parameters: parameters,
        output: textOutput(),
        execute: async function (args, exec) {
          const where = toolContext(exec)
          const payload = Object.assign({}, args || {}, where)
          const result = await memoryRequest(endpoint, payload)
          return JSON.stringify(result)
        },
      })
    } catch (error) {
      ctx.logger.warn('dsh-mem0: tool ' + name + ' registration failed: ' + String(error))
    }
  }
  // --- local HTTP API for the sidebar panel ------------------------------
  const python = pythonPath
  const cli = join(root, 'server', 'mem0_cli.py')

  function runCli(args, cwd) {
    return new Promise((resolve) => {
      try {
        const child = spawn(python, [cli, ...args], {
          cwd: cwd || root,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: Object.assign({}, process.env, { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }),
        })
        let out = ''
        const timer = setTimeout(function () {
          try { child.kill() } catch (error) { void error }
        }, 90000)
        child.stdout.on('data', (chunk) => { out += chunk })
        child.stderr.on('data', () => {})
        child.on('error', (error) => { clearTimeout(timer); resolve({ ok: false, error: String(error) }) })
        child.on('close', () => {
          clearTimeout(timer)
          const at = out.indexOf('{')
          if (at === -1) return resolve({ ok: false, error: 'no json from cli' })
          try {
            resolve(JSON.parse(out.slice(at)))
          } catch (error) {
            resolve({ ok: false, error: 'bad json: ' + String(error) })
          }
        })
      } catch (error) {
        resolve({ ok: false, error: String(error) })
      }
    })
  }



  const settingsPath = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'mem0', 'session-settings.json')
  const globalSettingsPath = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'mem0', 'settings.json')

  function readSettings() {
    try { return JSON.parse(readFileSync(globalSettingsPath, 'utf8')) } catch (error) { return {} }
  }

  function readSessionSettings() {
    try { return JSON.parse(readFileSync(settingsPath, 'utf8')) } catch (error) { return {} }
  }

  function writeJson(path, value) {
    try {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, JSON.stringify(value, null, 1))
      return true
    } catch (error) {
      return false
    }
  }

  function personaFile(scope, cwd, session, kind) {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    const base = kind === 'instructions' ? 'instructions' : 'persona'
    if (scope === 'global') return join(home, 'mem0', base + '.global.md')
    if (scope === 'project' && cwd) return join(cwd, '.dsh', base + '.md')
    if (scope === 'session' && session) return join(home, 'mem0', base, session + '.md')
    return ''
  }

  function readTextFile(path) {
    try { return readFileSync(path, 'utf8') } catch (error) { return '' }
  }



  // Short capability note injected with the persona so every session knows how
  // its three memory layers behave without reading workspace docs.
  const MEMORY_NOTE = [
    '[memory] 长期记忆通过 memory_search / memory_add / memory_list 访问。',
    '- 读取范围：本会话 + 本项目 + 全局（默认不包含其他会话）；当前会话由宿主自动识别，无需传 session。',
    '- 关于用户的事实与偏好用 about="user"（默认）；你自己的笔记、决定、工作状态用 about="agent"。',
    '- 本会话对话会被自动提炼成会话级记忆，不需要手动保存；跨会话有用的内容用 scope="project" 提升，',
    '  跨项目通用（身份、语言、机器配置）才用 scope="global"。',
    '- 不要存：密钥、token、一次性任务细节、隐私、能从文件或 git 直接读到的内容。',
  ].join('\n')

  const personaHashes = new Map()
  const personaStatSigs = new Map()
  let lastActiveSession = ''

  function debugLog(line) {
    try {
      mkdirSync(join(home, 'mem0'), { recursive: true })
      appendFileSync(join(home, 'mem0', 'plugin.log'), new Date().toISOString() + ' ' + line + '\n')
    } catch (error) { void error }
  }

  function hashText(value) {
    return createHash('sha1').update(String(value || '')).digest('hex')
  }

  function buildContext(header) {
    const layered = composePersona(header.cwd, header.id, home)
    const local = sessionContext(header.id)
    return [layered, MEMORY_NOTE, local].filter(Boolean).join('\n\n')
  }

  function sessionContext(sessionId) {
    const instructions = readTextFile(personaFile('session', '', sessionId, 'instructions')).trim()
    if (!instructions) return ''
    return '[session instructions]\n' + instructions.slice(0, 4000)
  }

  const titleCache = new Map()
  const panelCache = { at: 0, data: null, busy: false }
  let lastGcAt = 0


  function httpPort(forceFresh) { return memoryPort(forceFresh) }

  function httpJsonAll(path, timeoutMs) {
    return new Promise(function (resolve) {
      const port = httpPort()
      if (!port) return resolve(null)
      const req = http.get({ host: '127.0.0.1', port: port, path: path, agent: loopbackAgent, timeout: timeoutMs || 20000 }, function (res) {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', function (chunk) { body += chunk })
        res.on('end', function () {
          try { resolve(JSON.parse(body)) } catch (error) { resolve(null) }
        })
      })
      req.on('timeout', function () { req.destroy(); resolve(null) })
      req.on('error', function () { cachedPort = 0; resolve(null) })
    })
  }

  function httpJson(path, timeoutMs) {
    return new Promise(function (resolve) {
      const port = httpPort()
      if (!port) return resolve(null)
      const req = http.get({ host: '127.0.0.1', port: port, path: path, agent: loopbackAgent, timeout: timeoutMs || 20000 }, function (res) {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', function (chunk) { body += chunk })
        res.on('end', function () {
          try {
            const doc = JSON.parse(body)
            resolve(doc && doc.ok ? doc : null)
          } catch (error) {
            resolve(null)
          }
        })
      })
      req.on('timeout', function () { req.destroy(); resolve(null) })
      req.on('error', function () { cachedPort = 0; resolve(null) })
    })
  }

  function httpJsonPostAll(path, data, timeoutMs) {
    return new Promise(function (resolve) {
      const port = httpPort()
      if (!port) return resolve(null)
      const payload = Buffer.from(JSON.stringify(data || {}), 'utf8')
      const req = http.request({
        host: '127.0.0.1',
        port: port,
        path: path,
        method: 'POST',
        agent: loopbackAgent,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'content-length': payload.length,
        },
        timeout: timeoutMs || 20000,
      }, function (res) {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', function (chunk) { body += chunk })
        res.on('end', function () {
          try { resolve(JSON.parse(body)) } catch (error) { resolve(null) }
        })
      })
      req.on('timeout', function () { req.destroy(); resolve(null) })
      req.on('error', function () { cachedPort = 0; resolve(null) })
      req.end(payload)
    })
  }

  function httpJsonPost(path, data, timeoutMs) {
    return new Promise(function (resolve) {
      const port = httpPort()
      if (!port) return resolve(null)
      const payload = Buffer.from(JSON.stringify(data || {}), 'utf8')
      const req = http.request({
        host: '127.0.0.1',
        port: port,
        path: path,
        method: 'POST',
        agent: loopbackAgent,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'content-length': payload.length,
        },
        timeout: timeoutMs || 20000,
      }, function (res) {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', function (chunk) { body += chunk })
        res.on('end', function () {
          try {
            const doc = JSON.parse(body)
            resolve(doc && doc.ok ? doc : null)
          } catch (error) {
            resolve(null)
          }
        })
      })
      req.on('timeout', function () { req.destroy(); resolve(null) })
      req.on('error', function () { cachedPort = 0; resolve(null) })
      req.write(payload)
      req.end()
    })
  }

  const deletedTombstones = new Map() // id -> expireTimestamp (ms)

  function markTombstones(ids) {
    const expire = Date.now() + 60000
    for (const id of ids) {
      if (id) deletedTombstones.set(String(id), expire)
    }
  }

  function isTombstoned(id) {
    if (!id) return false
    const exp = deletedTombstones.get(String(id))
    if (!exp) return false
    if (Date.now() > exp) {
      deletedTombstones.delete(String(id))
      return false
    }
    return true
  }

  function filterTombstones(list) {
    if (!Array.isArray(list)) return list
    const now = Date.now()
    return list.filter(function (item) {
      if (!item || !item.id) return false
      const exp = deletedTombstones.get(String(item.id))
      if (!exp) return true
      if (now > exp) {
        deletedTombstones.delete(String(item.id))
        return true
      }
      return false
    })
  }

  function purgeFromPanelCache(ids) {
    markTombstones(ids)
    const idSet = new Set(ids.map(String))
    for (const id of ids) activePatches.delete(String(id))
    if (panelCache.data && Array.isArray(panelCache.data.results)) {
      panelCache.data.results = panelCache.data.results.filter(function (r) { return !idSet.has(String(r.id)) })
      if (panelCache.data.stats && typeof panelCache.data.stats.total === 'number') {
        panelCache.data.stats.total = panelCache.data.results.length
      }
    }
    try {
      const diskPath = join(root, 'data', 'panel-cache.json')
      const doc = JSON.parse(readFileSync(diskPath, 'utf8'))
      if (doc && Array.isArray(doc.results)) {
        doc.results = doc.results.filter(function (r) { return !idSet.has(String(r.id)) })
        if (doc.stats && typeof doc.stats.total === 'number') {
          doc.stats.total = doc.results.length
        }
        writeFileSync(diskPath, JSON.stringify(doc), 'utf8')
      }
    } catch (e) { void e }
    panelCache.at = Date.now()
  }

  const activePatches = new Map() // id -> { patch: object, expire: number }

  function recordActivePatch(id, patch) {
    if (!id || !patch) return
    const current = activePatches.get(String(id))
    const merged = Object.assign({}, (current && current.patch) || {}, patch)
    activePatches.set(String(id), { patch: merged, expire: Date.now() + 60000 })
  }

  function applyActivePatches(list) {
    if (!Array.isArray(list)) return list
    const now = Date.now()
    return list.map(function (item) {
      if (!item || !item.id) return item
      const entry = activePatches.get(String(item.id))
      if (!entry) return item
      if (now > entry.expire) {
        activePatches.delete(String(item.id))
        return item
      }
      return Object.assign({}, item, entry.patch)
    })
  }

  function updateInPanelCache(id, patch) {
    if (!id || !patch) return
    recordActivePatch(id, patch)
    if (panelCache.data && Array.isArray(panelCache.data.results)) {
      panelCache.data.results = panelCache.data.results.map(function (r) {
        return r.id === id ? Object.assign({}, r, patch) : r
      })
    }
    try {
      const diskPath = join(root, 'data', 'panel-cache.json')
      const doc = JSON.parse(readFileSync(diskPath, 'utf8'))
      if (doc && Array.isArray(doc.results)) {
        doc.results = doc.results.map(function (r) {
          return r.id === id ? Object.assign({}, r, patch) : r
        })
        writeFileSync(diskPath, JSON.stringify(doc), 'utf8')
      }
    } catch (e) { void e }
    panelCache.at = Date.now()
  }

  function batchUpdateInPanelCache(ids, patch) {
    if (!Array.isArray(ids) || !ids.length || !patch) return
    const idSet = new Set(ids.map(String))
    for (const id of ids) recordActivePatch(id, patch)
    if (panelCache.data && Array.isArray(panelCache.data.results)) {
      panelCache.data.results = panelCache.data.results.map(function (r) {
        return idSet.has(String(r.id)) ? Object.assign({}, r, patch) : r
      })
    }
    try {
      const diskPath = join(root, 'data', 'panel-cache.json')
      const doc = JSON.parse(readFileSync(diskPath, 'utf8'))
      if (doc && Array.isArray(doc.results)) {
        doc.results = doc.results.map(function (r) {
          return idSet.has(String(r.id)) ? Object.assign({}, r, patch) : r
        })
        writeFileSync(diskPath, JSON.stringify(doc), 'utf8')
      }
    } catch (e) { void e }
    panelCache.at = Date.now()
  }

  function invalidatePanel() { panelCache.at = 0 }

  function liveAgentSessions() {
    try {
      return ctx.agents.list().map(function (agent) {
        const header = agent.session.header
        return { id: String(header.id), cwd: String(header.cwd || '') }
      })
    } catch (error) {
      void error
      return []
    }
  }

  /**
   * Merge sessions that exist in memory but whose log is not flushed yet, so a
   * brand-new conversation shows up immediately instead of after the first
   * checkpoint.
   */
  function decorateSessions(sessions) {
    return sessions.map(function (item) {
      const persona = readTextFile(personaFile('session', '', item.id, 'persona')).trim()
      const instructions = readTextFile(personaFile('session', '', item.id, 'instructions')).trim()
      return Object.assign({}, item, {
        personaHint: persona.slice(0, 60),
        instructionsHint: instructions.slice(0, 60),
      })
    })
  }

  function withLiveSessions(data) {
    if (!data) return data
    const sessionsList = Array.isArray(data.sessions) ? data.sessions : []
    const live = liveAgentSessions()
    const liveIds = new Set(live.map(function (item) { return item.id }))
    const known = new Set(sessionsList.map(function (item) { return item.id }))
    const extra = live.filter(function (item) { return !known.has(item.id) }).map(function (item) {
      return {
        id: item.id,
        project: item.cwd ? item.cwd.split(/[\\/]/).pop() : '未标注项目',
        cwd: item.cwd,
        count: 0,
        modified: Math.floor(Date.now() / 1000),
        size_mb: 0,
        live: true,
      }
    })
    const sessions = extra.concat(sessionsList.map(function (item) {
      return liveIds.has(item.id) ? Object.assign({}, item, { live: true }) : item
    }))
    const patchedResults = Array.isArray(data.results) ? filterTombstones(applyActivePatches(data.results)) : data.results
    return Object.assign({}, data, {
      results: patchedResults,
      sessions: decorateSessions(sessions),
    })
  }

  /**
   * Session titles exactly as the sidebar shows them: DSH keeps one projection
   * file per session and its title row is the sidebar's source of truth. The
   * Python side has the same reader, but resolving here keeps the panel in sync
   * with the sidebar even when the MCP process is older.
   */
  let titlesCache = { at: 0, map: {}, pending: null }
  let archivedCache = { at: 0, ids: new Set(), pending: null }
  const FS_CACHE_TTL_MS = 15000

  async function refreshHiddenSessions() {
    if (archivedCache.pending) return archivedCache.pending
    archivedCache.pending = (async function () {
      const hidden = new Set()
      try {
        const raw = await fsPromises.readFile(join(home, 'storages', 'workspace.json'), 'utf8')
        const doc = JSON.parse(raw)
        const archived = (doc && doc.global && doc.global.archivedSessionIds) || []
        for (const id of archived) hidden.add(String(id))
      } catch (error) {
        void error
      }
      try {
        const sessionsRoot = join(home, 'sessions')
        const buckets = await fsPromises.readdir(sessionsRoot)
        const alive = new Set()
        await Promise.all(buckets.map(async function (bucket) {
          try {
            const names = await fsPromises.readdir(join(sessionsRoot, bucket))
            for (const name of names) alive.add(name)
          } catch (error) { void error }
        }))
        if (alive.size > 0 && panelCache.data && Array.isArray(panelCache.data.sessions)) {
          for (const item of panelCache.data.sessions) {
            if (item && item.id && !alive.has(String(item.id))) hidden.add(String(item.id))
          }
        }
      } catch (error) {
        void error
      }
      archivedCache.at = Date.now()
      archivedCache.ids = hidden
      return hidden
    })().finally(function () {
      archivedCache.pending = null
    })
    return archivedCache.pending
  }

  /** Non-blocking hidden session set: returns cache immediately, refreshes in background. */
  function readHiddenSessions() {
    if (Date.now() - archivedCache.at >= FS_CACHE_TTL_MS) {
      refreshHiddenSessions().catch(function () {})
    }
    return archivedCache.ids
  }

  function dropHidden(data) {
    if (!data) return data
    const hidden = readHiddenSessions()
    if (!hidden.size) return data
    const results = Array.isArray(data.results)
      ? data.results.filter(function (row) { return !(row && row.session && hidden.has(String(row.session))) })
      : data.results
    const sessions = Array.isArray(data.sessions)
      ? data.sessions.filter(function (item) { return !(item && item.id && hidden.has(String(item.id))) })
      : data.sessions
    return Object.assign({}, data, { results: results, sessions: sessions })
  }

  async function refreshProjectionTitles() {
    if (titlesCache.pending) return titlesCache.pending
    titlesCache.pending = (async function () {
      const titles = {}
      const folder = join(home, 'storages', 'session_projcache', 'sessions')
      let names = []
      try {
        names = (await fsPromises.readdir(folder)).filter(function (n) { return n.endsWith('.json') })
      } catch (error) {
        titlesCache.at = Date.now()
        return titlesCache.map
      }
      const BATCH = 32
      for (let i = 0; i < names.length; i += BATCH) {
        const slice = names.slice(i, i + BATCH)
        await Promise.all(slice.map(async function (name) {
          try {
            const doc = JSON.parse(await fsPromises.readFile(join(folder, name), 'utf8'))
            const value = doc && doc.record && doc.record.rows && doc.record.rows.title && doc.record.rows.title.val
            if (typeof value === 'string' && value.trim()) titles[name.slice(0, -5)] = value.trim()
          } catch (error) { void error }
        }))
      }
      titlesCache.at = Date.now()
      titlesCache.map = titles
      return titles
    })().finally(function () {
      titlesCache.pending = null
    })
    return titlesCache.pending
  }

  function readProjectionTitles() {
    if (Date.now() - titlesCache.at >= FS_CACHE_TTL_MS) {
      refreshProjectionTitles().catch(function () {})
    }
    return titlesCache.map
  }

  function readPanelDiskCache() {
    try {
      const doc = JSON.parse(readFileSync(join(root, 'data', 'panel-cache.json'), 'utf8'))
      if (doc && doc.ok && Array.isArray(doc.sessions)) {
        if (Array.isArray(doc.results)) {
          doc.results = filterTombstones(applyActivePatches(doc.results))
        }
        return doc
      }
    } catch (error) { void error }
    return null
  }

  async function refreshPanel() {
    if (panelCache.busy) return
    panelCache.busy = true
    try {
      let data = await httpJson('/panel', 25000)
      if (!data) data = await runCli(['panel'])
      if (data && data.ok) {
        if (Array.isArray(data.results)) {
          data.results = filterTombstones(applyActivePatches(data.results))
          if (data.stats && typeof data.stats.total === 'number') {
            data.stats.total = data.results.length
          }
        }
        panelCache.data = data
        panelCache.at = Date.now()
      } else {
        debugLog('panel refresh failed: ' + ((data && data.error) || 'unknown'))
      }
    } finally {
      panelCache.busy = false
    }
  }

  function readSessionTitles() {
    try {
      const home = process.env.DSH_HOME || join(homedir(), '.dsh')
      const doc = JSON.parse(readFileSync(join(home, 'storages', 'session_projcache.json'), 'utf8'))
      const sessions = (doc && doc.tables && doc.tables.sessions) || {}
      const out = {}
      for (const id of Object.keys(sessions)) {
        const value = sessions[id] && sessions[id].rows && sessions[id].rows.title && sessions[id].rows.title.val
        if (typeof value === 'string' && value.trim()) out[id] = value.trim()
      }
      return out
    } catch (error) {
      return {}
    }
  }

  function send(res, status, body) {
    const text = JSON.stringify(body)
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(text)
  }

  function readBody(req) {
    return new Promise((resolve) => {
      let raw = ''
      req.on('data', (chunk) => { raw += chunk })
      req.on('end', () => {
        try { resolve(raw ? JSON.parse(raw) : {}) } catch { resolve({}) }
      })
    })
  }

  ctx.inject(['webServer'], (scope) => {
    scope.effect(() => scope.webServer.register({
      kind: 'prefix',
      path: '/mem0/api',
      auth: 'anonymous',
      handler: async (req, res) => {
        try {
          const url = new URL(req.url, 'http://127.0.0.1')
          const path = url.pathname.replace(/^\/mem0\/api/, '')
          if (path === '/stats') {
            const data = await runCli(config.userId ? ['stats', '--user', config.userId] : ['stats'])
            return send(res, data.ok ? 200 : 500, data)
          }
          if (path === '/titles') {
            const ids = (url.searchParams.get('ids') || '').split(',').filter(Boolean)
            if (!ids.length) return send(res, 200, { ok: true, titles: readSessionTitles() })
            const cacheKey = ids.join(',')
            const cached = titleCache.get(cacheKey)
            if (cached && Date.now() - cached.at < 60000) return send(res, 200, cached.data)
            const data = await runCli(['titles', '--ids', cacheKey])
            titleCache.set(cacheKey, { at: Date.now(), data })
            return send(res, 200, data)
          }
          if (path === '/backfill' && req.method === 'POST') {
            try {
              const statusPath = join(root, 'data', 'autosave', 'backfill.json')
              try {
                const running = JSON.parse(readFileSync(statusPath, 'utf8'))
                if (running && running.state === 'running' && (Date.now() / 1000 - (running.updatedAt || 0)) < 120) {
                  return send(res, 200, { ok: true, alreadyRunning: true })
                }
              } catch (error) { void error }
              const child = spawn(python, [cli, 'backfill'], {
                cwd: root,
                detached: true,
                stdio: 'ignore',
                windowsHide: true,
                env: Object.assign({}, process.env, { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }),
              })
              child.unref()
              return send(res, 200, { ok: true, started: true })
            } catch (error) {
              return send(res, 500, { ok: false, error: String(error) })
            }
          }
          if (path === '/backfill/stop' && req.method === 'POST') {
            try {
              writeFileSync(join(root, 'data', 'autosave', 'backfill.stop'), 'stop')
              return send(res, 200, { ok: true })
            } catch (error) {
              return send(res, 500, { ok: false, error: String(error) })
            }
          }
          if (path === '/backfill/status') {
            try {
              const raw = readFileSync(join(root, 'data', 'autosave', 'backfill.json'), 'utf8')
              return send(res, 200, Object.assign({ ok: true }, JSON.parse(raw)))
            } catch (error) {
              return send(res, 200, { ok: true, state: 'idle' })
            }
          }

          if (path === '/add' && req.method === 'POST') {
            const body = await readBody(req)
            if (!body.text) return send(res, 400, { ok: false, error: 'text required' })
            const args = ['add', String(body.text)]
            if (body.scope) args.push('--scope', String(body.scope))
            if (body.about) args.push('--about', String(body.about))
            if (body.project) args.push('--project', String(body.project))
            if (body.session) args.push('--session', String(body.session))
            const data = await runCli(args)
            invalidatePanel()
            return send(res, data.ok ? 200 : 500, data)
          }
          if (path === '/session-config') {
            if (req.method === 'GET') {
              const session = url.searchParams.get('session') || ''
              if (!session) return send(res, 400, { ok: false, error: 'session required' })
              const settings = readSessionSettings()
              return send(res, 200, {
                ok: true,
                session: session,
                persona: readTextFile(personaFile('session', '', session, 'persona')),
                instructions: readTextFile(personaFile('session', '', session, 'instructions')),
                autoCapture: !(settings[session] && settings[session].autoCapture === false),
              })
            }
            const body = await readBody(req)
            if (!body.session) return send(res, 400, { ok: false, error: 'session required' })
            const writes = [
              [personaFile('session', '', body.session, 'persona'), String(body.persona || '')],
              [personaFile('session', '', body.session, 'instructions'), String(body.instructions || '')],
            ]
            let ok = true
            for (const [file, value] of writes) {
              try {
                mkdirSync(dirname(file), { recursive: true })
                writeFileSync(file, value, 'utf8')
              } catch (error) { ok = false }
            }
            const all = readSessionSettings()
            all[body.session] = Object.assign({}, all[body.session] || {}, { autoCapture: body.autoCapture !== false })
            writeJson(settingsPath, all)
            invalidatePanel()
            return send(res, ok ? 200 : 500, { ok: ok })
          }
          if (path === '/persona') {
            if (req.method === 'GET') {
              const scope = url.searchParams.get('scope') || 'global'
              const file = personaFile(scope, url.searchParams.get('cwd'), url.searchParams.get('session'), url.searchParams.get('kind'))
              if (!file) return send(res, 400, { ok: false, error: 'bad scope' })
              let body = ''
              try { body = readFileSync(file, 'utf8') } catch (error) { void error }
              return send(res, 200, { ok: true, scope: scope, path: file, text: body })
            }
            const body = await readBody(req)
            const file = personaFile(body.scope, body.cwd, body.session, body.kind)
            if (!file) return send(res, 400, { ok: false, error: 'bad scope' })
            let ok = true
            try {
              mkdirSync(dirname(file), { recursive: true })
              writeFileSync(file, String(body.text || ''), 'utf8')
            } catch (error) {
              ok = false
            }
            return send(res, ok ? 200 : 500, { ok: ok, path: file })
          }
          if (path === '/embed/status') {
            const data = await httpJsonAll('/embed/status', 120000)
            return send(res, data ? 200 : 500, data || { ok: false, error: 'embedding probe failed' })
          }
          if (path === '/embed/config' && req.method === 'POST') {
            const body = await readBody(req)
            const data = await httpJsonPostAll('/embed/config', body, 60000)
            if (data && data.ok) invalidatePanel()
            return send(res, data && data.ok ? 200 : 500, data || { ok: false, error: 'save failed' })
          }
          if (path === '/settings') {
            if (req.method === 'GET') {
              const settings = readSettings()
              return send(res, 200, {
                ok: true,
                sessions: readSessionSettings(),
                policy: settings.onSessionDelete || 'delete',
                autoAgentNote: settings.autoAgentNote === true,
              })
            }
            const body = await readBody(req)
            if (body.policy || body.autoAgentNote !== undefined) {
              const settings = readSettings()
              if (body.policy) settings.onSessionDelete = body.policy
              if (body.autoAgentNote !== undefined) settings.autoAgentNote = body.autoAgentNote === true
              const ok = writeJson(globalSettingsPath, settings)
              return send(res, ok ? 200 : 500, {
                ok: ok,
                policy: settings.onSessionDelete || 'delete',
                autoAgentNote: settings.autoAgentNote === true,
              })
            }
            if (!body.session) return send(res, 400, { ok: false, error: 'session required' })
            const all = readSessionSettings()
            all[body.session] = Object.assign({}, all[body.session] || {}, { autoCapture: body.autoCapture !== false })
            const ok = writeJson(settingsPath, all)
            invalidatePanel()
            return send(res, ok ? 200 : 500, { ok: ok })
          }
          if (path === '/batch' && req.method === 'POST') {
            const body = await readBody(req)
            const ids = Array.isArray(body.ids) ? body.ids.filter(Boolean) : []
            if (!ids.length) return send(res, 400, { ok: false, error: 'ids required' })
            let data
            if (body.action === 'delete') {
              purgeFromPanelCache(ids)
              data = await httpJsonPost('/delete', { ids }, 15000)
              if (!data || !data.ok) {
                data = await runCli(['rm', '--id', ...ids, '--yes'])
              }
              purgeFromPanelCache(ids)
            } else {
              const target = body.action === 'global' ? 'global' : 'project'
              batchUpdateInPanelCache(ids, { scope: target })
              data = await httpJsonPost('/batch', { ids: ids, action: target }, 15000)
              if (!data || !data.ok) {
                data = await runCli(['promote', '--id', ...ids, '--to', target, '--yes'])
              }
              batchUpdateInPanelCache(ids, { scope: target })
              refreshPanel().catch(function () {})
            }
            return send(res, (data && data.ok) ? 200 : 500, data || { ok: false })
          }
          if (path === '/current') {
            return send(res, 200, { ok: true, session: lastActiveSession })
          }
          if (path === '/panel') {
            if (archivedCache.at === 0 || titlesCache.at === 0) {
              await Promise.all([refreshHiddenSessions(), refreshProjectionTitles()])
            }
            // Never block the UI on the store: serve whatever we have and
            // refresh in the background. A busy store can take ~25s.
            if (!panelCache.data) {
              const disk = readPanelDiskCache()
              if (disk) {
                panelCache.data = disk
                panelCache.at = Number(disk.at) || 0
              }
            }
            if (panelCache.data) {
              const age = Date.now() - panelCache.at
              if (age > 12000) refreshPanel().catch(function () {})
              const cleanData = dropHidden(Object.assign({}, panelCache.data, {
                results: filterTombstones(applyActivePatches(panelCache.data.results)),
                titles: Object.assign({}, panelCache.data.titles, readProjectionTitles()),
                stale: age > 12000,
                cachedAgeMs: age,
              }))
              if (cleanData.stats && typeof cleanData.stats.total === 'number') {
                cleanData.stats.total = cleanData.results.length
              }
              return send(res, 200, withLiveSessions(cleanData))
            }
            await refreshPanel()
            if (panelCache.data) {
              const cleanData = dropHidden(Object.assign({}, panelCache.data, {
                results: filterTombstones(applyActivePatches(panelCache.data.results)),
                titles: Object.assign({}, panelCache.data.titles, readProjectionTitles()),
              }))
              if (cleanData.stats && typeof cleanData.stats.total === 'number') {
                cleanData.stats.total = cleanData.results.length
              }
              return send(res, 200, withLiveSessions(cleanData))
            }
            return send(res, 500, { ok: false, error: 'panel load failed' })
          }
          if (path === '/gc' && req.method === 'POST') {
            const data = await runCli(['gc', '--yes'])
            invalidatePanel()
            return send(res, data.ok ? 200 : 500, data)
          }
          if (path === '/sessions') {
            const data = await runCli(config.userId ? ['sessions', '--user', config.userId] : ['sessions'])
            return send(res, data.ok ? 200 : 500, data)
          }
          if (path === '/ingest' && req.method === 'POST') {
            const body = await readBody(req)
            if (!body.session) return send(res, 400, { ok: false, error: 'session required' })
            const args = ['ingest', '--session', String(body.session), '--max-turns', String(body.maxTurns || 5)]
            const data = await runCli(args)
            return send(res, data.ok ? 200 : 500, data)
          }
          if (path === '/list') {
            const params = new URLSearchParams()
            for (const key of ['project', 'contains', 'scope', 'about', 'session']) {
              const value = url.searchParams.get(key)
              if (value) params.set(key, value)
            }
            params.set('limit', url.searchParams.get('limit') || '200')
            const viaHttp = await httpJson('/list?' + params.toString(), 15000)
            if (viaHttp) {
              if (Array.isArray(viaHttp.results)) {
                viaHttp.results = filterTombstones(applyActivePatches(viaHttp.results))
                viaHttp.count = viaHttp.results.length
              }
              return send(res, 200, viaHttp)
            }
            const args = ['ls']
            if (config.userId) args.push('--user', config.userId)
            args.push('--limit', url.searchParams.get('limit') || '200')
            const project = url.searchParams.get('project')
            const contains = url.searchParams.get('contains')
            const scope = url.searchParams.get('scope')
            const about = url.searchParams.get('about')
            const session = url.searchParams.get('session')
            if (project) args.push('--project', project)
            if (contains) args.push('--contains', contains)
            if (scope) args.push('--scope', scope)
            if (about) args.push('--about', about)
            if (session) args.push('--session', session)
            const data = await runCli(args)
            if (data && Array.isArray(data.results)) {
              data.results = filterTombstones(applyActivePatches(data.results))
              data.count = data.results.length
            }
            return send(res, data.ok ? 200 : 500, data)
          }
          if (path === '/delete' && req.method === 'POST') {
            const body = await readBody(req)
            const ids = Array.isArray(body.ids) ? body.ids.filter(Boolean) : []
            if (!ids.length) return send(res, 200, { ok: true, deleted: 0 })
            // 先立即标记墓碑并清空缓存
            purgeFromPanelCache(ids)
            let result = await httpJsonPost('/delete', { ids }, 10000)
            if (!result || !result.ok) {
              result = await runCli(['rm', '--id', ...ids, '--yes'])
            }
            // 确保二次 purge 与墓碑加固
            purgeFromPanelCache(ids)
            return send(res, (result && result.ok) ? 200 : 500, { ok: !!(result && result.ok), deleted: ids.length })
          }
          if (path === '/set' && req.method === 'POST') {
            const body = await readBody(req)
            if (!body.id) return send(res, 400, { ok: false, error: 'id required' })
            const patch = {}
            if (body.text !== undefined) patch.memory = String(body.text)
            if (body.project) patch.project = String(body.project)
            if (body.scope) patch.scope = String(body.scope)
            if (body.about) patch.about = String(body.about)
            updateInPanelCache(String(body.id), patch)

            let data = await httpJsonPost('/set', body, 15000)
            if (!data || !data.ok) {
              const args = ['set', String(body.id)]
              if (body.text !== undefined) args.push('--text', String(body.text))
              if (body.project) args.push('--project', String(body.project))
              if (body.scope) args.push('--scope', String(body.scope))
              if (body.about) args.push('--about', String(body.about))
              data = await runCli(args)
            }
            updateInPanelCache(String(body.id), patch)
            refreshPanel().catch(function () {})
            return send(res, (data && data.ok) ? 200 : 500, data || { ok: false })
          }
          return send(res, 404, { ok: false, error: 'unknown endpoint' })
        } catch (error) {
          return send(res, 500, { ok: false, error: String(error) })
        }
      },
    }), 'dsh-mem0: memory api')
  })

  /**
   * Poll persona files and push changes into running agents. Works even when
   * a pre-step listener is not reached, and only injects when the composed
   * text actually changed.
   */
  function refreshPersonas(reason) {
    const agents = (() => {
      try {
        return (ctx.agents && ctx.agents.list()) || []
      } catch (error) {
        void error
        return []
      }
    })()
    for (const agent of agents) {
      try {
        const header = agent.session && agent.session.header
        if (!header) continue
        const statSig = [
          ...personaPaths(header.cwd, header.id, home).map(function (item) { return item.path }),
          personaFile('session', '', header.id, 'instructions'),
        ].map(function (file) {
          try { const st = statSync(file); return st.mtimeMs + ':' + st.size } catch (e) { return '0' }
        }).join('|')
        if (personaStatSigs.get(header.id) === statSig) continue
        personaStatSigs.set(header.id, statSig)
        const combined = buildContext(header)
        const hash = hashText(combined)
        if (personaHashes.get(header.id) === hash) continue
        personaHashes.set(header.id, hash)
        if (!combined) continue
        agent.inject(contextMessage(combined))
        debugLog('timer inject (' + reason + ') session=' + header.id + ' len=' + combined.length)
      } catch (error) {
        debugLog('timer failed: ' + String(error))
      }
    }
  }

  let refreshTimer = null
  try {
    refreshTimer = setInterval(function () { refreshPersonas('poll') }, 10000)
    if (refreshTimer && typeof refreshTimer.unref === 'function') refreshTimer.unref()
  } catch (error) {
    void error
  }
  ctx.effect(function () {
    return function () { if (refreshTimer) clearInterval(refreshTimer) }
  }, 'dsh-mem0: persona poll')

  ctx.on('agent/pre-step', async ({ agent }, next) => {
    try {
      writeLiveState(home, agent.session.header)
    } catch (error) { void error }
    const downstream = await next()
    if (!downstream || downstream.kind !== 'enter') return downstream
    try {
      const header = agent.session.header
      lastActiveSession = header.id
      const combined = buildContext(header)
      const hash = hashText(combined)
      const previous = personaHashes.get(header.id)
      if (!combined || previous === hash) return downstream
      personaHashes.set(header.id, hash)
      debugLog('pre-step inject session=' + header.id + ' len=' + combined.length + ' had=' + (previous ? 'yes' : 'no'))
      return Object.assign({}, downstream, { messages: [...(downstream.messages || []), contextMessage('[settings updated]\n' + combined)] })
    } catch (error) {
      debugLog('pre-step failed: ' + String(error))
      ctx.logger.warn('dsh-mem0: persona refresh failed: ' + String(error))
      return downstream
    }
  })

  ctx.on('agent/created', async ({ agent, source }) => {
    try {
      const kind = (source && source.kind) || 'unknown'
      debugLog('created session=' + (agent.session && agent.session.header && agent.session.header.id) + ' source=' + kind)
      const header = agent.session.header
      writeLiveState(home, header)
      const combined = buildContext(header)
      personaHashes.set(header.id, hashText(combined))
      debugLog('created persona len=' + combined.length + ' inject=' + (combined ? 'yes' : 'no'))
      if (!combined) return
      agent.inject(contextMessage(combined))
    } catch (error) {
      debugLog('created failed: ' + String(error))
      ctx.logger.warn('dsh-mem0: persona injection failed: ' + String(error))
    }
  })
}
