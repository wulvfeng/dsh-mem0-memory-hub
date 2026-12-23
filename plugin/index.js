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
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, promises as fsPromises, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'
import setup from './setup.cjs'
import cliRunner from './cli-runner.cjs'
import service from './service.cjs'
import recovery from './request-recovery.cjs'

export const name = 'dsh-mem0'
export const inject = ['tools']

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
  // Identity of the instance the current child represents (see startService).
  let serviceToken = ''
  // Last port verified for that instance. Kept so a missing/overwritten port
  // file cannot make a still-healthy child unreachable (startService hands it
  // back to service.ensureService, which re-verifies it by token).
  let servicePort = 0
  let serviceBackoffAt = 0
  const SERVICE_BACKOFF_MS = 5000

  function serviceCoolingDown() {
    return serviceBackoffAt > 0 && (Date.now() - serviceBackoffAt) < SERVICE_BACKOFF_MS
  }

  /**
   * Environment for every Python child process.
   *
   * Delegates to cli-runner so the exact same construction is exercised by the
   * tests: DSH_HOME must be set explicitly, because the Python side resolves
   * sessions, persona files and settings from it and a plugin configured
   * through config.home would otherwise read one directory while this process
   * writes another. MEM0_USER_ID keeps writes and reads on the same user id.
   */
  function childEnv(extra) {
    return cliRunner.buildChildEnv(process.env, home, config.userId, extra)
  }

  function startService(options) {
    const force = Boolean(options && options.force)
    // A running child is reused for the token of the instance it represents, so
    // callers always receive `{ child, pid, token }` and never a bare handle.
    if (mem0Child && !force) {
      return { child: mem0Child, pid: mem0Child.pid || 0, token: serviceToken || '', port: servicePort || 0 }
    }
    if (mem0Child && force) {
      // A restart was explicitly requested (the old port was proven dead) but
      // the child handle still looks alive. Handing it back would not spawn
      // anything, so the port file the caller just dropped would never be
      // rewritten. Replace the process instead.
      ctx.logger.warn('dsh-mem0: restarting memory service on request')
      try { mem0Child.kill() } catch (error) { void error }
      mem0Child = null
      invalidatePort()
      servicePort = 0
      serviceBackoffAt = 0
    }
    if (serviceCoolingDown()) return null
    if ((pythonLooksAbsolute && !existsSync(pythonPath)) || !existsSync(serverPath)) {
      ctx.logger.warn('dsh-mem0: mem0 runtime missing (python=' + pythonPath + ', server=' + serverPath + ')')
      return null
    }
    try {
      cachedPort = 0
      cachedPortAt = 0
      // A fresh identity for this spawn. The pid cannot serve as one: on
      // Windows `py.exe` and venv `python.exe` are launchers that exec a
      // different interpreter, so the pid Node spawned is not the pid that
      // answers /health. The token is handed to Python through the environment
      // and travels with the process no matter how many launcher layers there
      // are.
      const instanceToken = randomUUID()
      serviceToken = instanceToken
      servicePort = 0
      const child = spawn(pythonPath, [serverPath], {
        cwd: root,
        env: childEnv({
          MEM0_HTTP_ONLY: '1',
          MEM0_INSTANCE_TOKEN: instanceToken,
          MEM0_DIR: join(root, 'data', 'home'),
          ...(config.embedBaseUrl ? { MEM0_EMBED_BASE_URL: config.embedBaseUrl } : {}),
          ...(config.embedApiKey ? { MEM0_EMBED_API_KEY: config.embedApiKey } : {}),
          ...(config.embedModel ? { MEM0_EMBED_MODEL: config.embedModel } : {}),
          MEM0_TELEMETRY: 'False',
        }),
        stdio: 'ignore',
        windowsHide: true,
      })
      // A crashed service must not leave a dead handle behind: clear it so the
      // next request or poll can start a fresh process, and back off briefly so
      // a service that dies on every start does not spin.
      const died = function (reason) {
        if (mem0Child !== child) return
        mem0Child = null
        // The instance identity dies with the process: a later restart mints a
        // new token, and keeping this one would make the new service look like
        // the old one.
        serviceToken = ''
        servicePort = 0
        // The advertised port is meaningless now; leaving the file behind
        // made every later request reuse a port with nothing behind it.
        invalidatePort()
        serviceBackoffAt = Date.now()
        ctx.logger.warn('dsh-mem0: memory service exited (' + reason + '); will restart on next use')
      }
      child.on('error', function (error) {
        ctx.logger.warn('dsh-mem0: mem0 service failed to start: ' + String(error))
        died('spawn error')
      })
      child.on('exit', function (code, signal) {
        died('code=' + code + (signal ? ' signal=' + signal : ''))
      })
      child.unref()
      mem0Child = child
      ctx.logger.info('dsh-mem0: started loopback memory service')
      // The token is what proves /health came from THIS spawn; `pid` is kept
      // for logging only and must not be used for identity.
      return { child: child, pid: child.pid || 0, token: instanceToken, port: 0 }
    } catch (error) {
      ctx.logger.warn('dsh-mem0: mem0 service spawn failed: ' + String(error))
      return null
    }
  }

  let depTask = { status: 'idle', cancel: function () {} }
  let depStatus = { status: 'idle', backend: '', needed: [], error: '' }
  function beginDeps(targetBackend, onReady) {
    depTask = setup.ensureDepsAsync({
      root,
      backend: targetBackend,
      python: pythonPath,
      logger: ctx.logger,
      onReady: function (ok) {
        installingDeps = false
        depStatus = Object.assign({}, depStatus, {
          status: ok ? 'ready' : 'failed',
          backend: targetBackend,
          error: ok ? '' : (depStatus.error || 'dependency installation failed'),
        })
        if (ok) startService()
        if (typeof onReady === 'function') onReady(ok)
      },
    })
    depStatus = {
      status: depTask.status,
      backend: targetBackend,
      needed: depTask.needed || [],
      error: '',
    }
    installingDeps = depTask.status === 'installing'
    return depTask
  }
  try {
    beginDeps(setup.resolveBackend(root))
  } catch (error) {
    ctx.logger.warn('dsh-mem0: dependency setup failed: ' + String(error))
  }

  ctx.effect(function () {
    return function () {
      try { depTask.cancel() } catch (error) { void error }
      try { if (mem0Child) mem0Child.kill() } catch (error) { void error }
      // Do not leave a port file pointing at the child we are tearing down.
      invalidatePort()
      serviceToken = ''
      servicePort = 0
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
        // The wiki backend never embeds anything and answers with
        // { ok:false, skipped:true, backend:'wiki' }. That is a healthy state,
        // not a missing-embedding failure: do not warn about it on every launch.
        if (doc.skipped || doc.backend === 'wiki') {
          debugLog('embed probe skipped: backend=' + String(doc.backend || 'wiki'))
          return
        }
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

  const PORT_FILE = join(root, 'data', 'http-port.txt')

  // Port bookkeeping lives in service.cjs so the crash-recovery rules are the
  // ones the tests execute. cachedPort/cachedPortAt stay as mirrors for the
  // rest of this file (retry paths reference the port a request just used).
  const portState = service.createPortState({
    portFile: PORT_FILE,
    cooldownMs: SERVICE_BACKOFF_MS,
  })

  /**
   * Forget the port a dead service advertised.
   *
   * The file is written by the Python process and outlives it, so trusting it
   * made ensureService() hand back a port nothing was listening on - and a
   * restart never happened. Removing it plus clearing the cache is what makes
   * the next ensureService() actually start a process.
   */
  function invalidatePort() {
    portState.invalidate()
    cachedPort = 0
    cachedPortAt = 0
  }

  function memoryPort(forceFresh) {
    const port = portState.read(!!forceFresh)
    cachedPort = port
    cachedPortAt = port ? Date.now() : 0
    return port
  }

  function memoryRequest(path, payload) {
    if (installingDeps) {
      return Promise.resolve({ ok: false, error: 'mem0 Python dependencies are installing in the background; please retry shortly.' })
    }
    // Delegates to request-recovery.cjs: one request, one verified-port retry.
    // The retry uses the port recovery just proved healthy, even when it is the
    // same number (a service restarting in place is the common case), and never
    // invalidates that port again.
    return recovery.requestWithRecovery({
      path: path,
      method: 'POST',
      body: payload || {},
      timeoutMs: 30000,
      ensure: function () { return ensureReady() },
      recover: function (stalePort) { return recoverService(stalePort) },
    }).then(function (result) {
      if (result.ok && result.doc) return result.doc
      throw new Error(result.error || 'mem0 service is not ready')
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

  // Delegates to cli-runner so the shipped argument construction is the one
  // the tests execute. See buildCliArgs for why --user follows the subcommand.
  function runCli(args, cwd) {
    return cliRunner.runCliProcess({
      python: python,
      cliPath: cli,
      args: args,
      userId: config.userId,
      home: home,
      cwd: cwd || root,
      baseEnv: process.env,
    })
  }



  // Everything below reads the home the plugin was actually configured with.
  // Using process.env.DSH_HOME here made the panel write to one directory
  // while persona injection read from another.
  const settingsPath = join(home, 'mem0', 'session-settings.json')
  const globalSettingsPath = join(home, 'mem0', 'settings.json')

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
    const base = kind === 'instructions' ? 'instructions' : 'persona'
    if (scope === 'global') return join(home, 'mem0', base + '.global.md')
    if (scope === 'project') {
      // A project persona lives in the workspace itself, so the workspace has
      // to be one this plugin knows about; otherwise a caller could aim the
      // write at any directory.
      if (!validCwd(cwd)) return ''
      return join(String(cwd).replace(/[\\/]+$/, ''), '.dsh', base + '.md')
    }
    if (scope === 'session') {
      const id = safeSessionFileName(session)
      if (!id) return ''
      return join(home, 'mem0', base, id + '.md')
    }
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

  /**
   * Make sure a loopback service is listening, restarting it if it died.
   *
   * Every panel path goes through the httpJson* helpers, not just the memory
   * tools, so restarting only inside memoryRequest left the whole panel dead
   * after a crash. This is the single place that (re)starts it, with a short
   * cooldown so a service that cannot start does not spin.
   */
  /**
   * Make sure a loopback service is listening, restarting it if it died.
   *
   * Every panel path goes through the httpJson* helpers, not just the memory
   * tools, so restarting only inside memoryRequest left the whole panel dead
   * after a crash. `stalePort` is the port a failed request had just used; it
   * is dropped so the restart does not simply reuse it.
   */
  function ensureService(stalePort) {
    if (installingDeps) return 0
    if (stalePort) invalidatePort()
    const port = memoryPort(!!stalePort)
    if (port && !stalePort) return port
    if (serviceCoolingDown()) return 0
    try { startService() } catch (error) { void error }
    return memoryPort(true)
  }

  /**
   * Recovery used by the request paths after a connection failure.
   *
   * Unlike the synchronous ensureService() this verifies the advertised port
   * actually accepts connections (a port file outlives the process that wrote
   * it), then restarts through service.ensureService so the cooldown and probe
   * rules are the ones the test exercises.
   */
  // Serialize service recovery. Concurrent requests that both observe a dead
  // port used to race: each called startService(), the second force-restart
  // killed the child the first had just spawned, and the first request timed
  // out against a token that no longer existed.
  let serviceGate = Promise.resolve()
  function serializeService(task) {
    const run = serviceGate.then(task, task)
    serviceGate = run.then(function () {}, function () {})
    return run
  }

  function recoverService(stalePort) {
    return serializeService(async function () {
    if (installingDeps) return 0
    const next = await service.ensureService({
      state: portState,
      stalePort: stalePort || 0,
      // Identity comes from the per-spawn token that /health echoes, not from
      // the pid: on Windows py.exe and venv shims exec a different interpreter,
      // so the pid Node spawned never matches.
      //
      // expectToken is the token of the child we are ALREADY attached to, so an
      // existing port is reused only when it is that same instance. Anything
      // else on the port - an orphaned earlier process, or an unrelated local
      // service - is invalidated and replaced by a fresh child.
      verify: { timeoutMs: 2000, expectToken: serviceToken || '' },
      start: function (info) {
        // force=true only when a stale port was proven dead: then the running
        // child has to be replaced, otherwise it returns the old handle and no
        // new port file is ever written.
        try { return startService({ force: Boolean(info && info.force) }) } catch (error) { return null }
      },
    })
    cachedPort = next
    cachedPortAt = next ? Date.now() : 0
    if (next) servicePort = next
    serviceBackoffAt = portState.coolingDown() ? Date.now() : 0
    return next
    })
  }

  /**
   * Asynchronous first-port acquisition.
   *
   * The synchronous ensureService() starts a process and returns immediately,
   * but a just-spawned Python service has not written its port file yet, so it
   * usually returns 0. That made the first request after a crash fail and only
   * the second one succeed. Here the same start+wait+health loop that recovery
   * uses is applied, so a single request can wait out a cold start.
   */
  function ensureReady() {
    return serializeService(async function () {
    if (installingDeps) return 0
    const port = await service.ensureService({
      state: portState,
      stalePort: 0,
      // Same rule as recovery: only the instance we already own may be reused.
      // With no child (cold start) the token is empty, so identityMatches
      // rejects whatever sits on the port and a fresh child is started.
      verify: { timeoutMs: 2000, expectToken: serviceToken || '' },
      start: function () {
        try { return startService() } catch (error) { return null }
      },
    })
    cachedPort = port
    cachedPortAt = port ? Date.now() : 0
    if (port) servicePort = port
    return port
    })
  }

  /**
   * Shared GET helper.
   *
   * `raw` resolves the parsed body even when it reports ok:false; the
   * ok-filtering variant is what most callers want.
   *
   * A connection failure means the service died between choosing the port and
   * using it. That is retried exactly once, after invalidating the stale port
   * and restarting - the same recovery memoryRequest uses - so a crash does
   * not permanently break the panel.
   */
  // Both helpers delegate to request-recovery.cjs so the panel and the memory
  // tools share one retry rule: any verified port is retried once, including
  // the same number.
  function httpGetJson(path, timeoutMs, raw) {
    return recovery.requestWithRecovery({
      path: path,
      method: 'GET',
      timeoutMs: timeoutMs || 20000,
      ensure: function () { return ensureReady() },
      recover: function (stalePort) { return recoverService(stalePort) },
    }).then(function (result) {
      if (!result.ok || !result.doc) return null
      if (raw) return result.doc
      return result.doc.ok ? result.doc : null
    })
  }

  /** Shared POST helper with the same recovery semantics. */
  function httpPostJson(path, data, timeoutMs, raw) {
    return recovery.requestWithRecovery({
      path: path,
      method: 'POST',
      body: data || {},
      timeoutMs: timeoutMs || 20000,
      ensure: function () { return ensureReady() },
      recover: function (stalePort) { return recoverService(stalePort) },
    }).then(function (result) {
      if (!result.ok || !result.doc) return null
      if (raw) return result.doc
      return result.doc.ok ? result.doc : null
    })
  }

  // The four helpers below differ only in whether they filter by ok and in
  // the HTTP method; all of them go through ensureService so a crashed
  // service is restarted no matter which panel action notices it first.
  function httpJsonAll(path, timeoutMs) { return httpGetJson(path, timeoutMs, true) }
  function httpJson(path, timeoutMs) { return httpGetJson(path, timeoutMs, false) }
  function httpJsonPostAll(path, data, timeoutMs) { return httpPostJson(path, data, timeoutMs, true) }
  function httpJsonPost(path, data, timeoutMs) { return httpPostJson(path, data, timeoutMs, false) }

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
      // Same home the rest of the plugin uses: reading $DSH_HOME here made
      // titles disappear whenever the install was configured via config.home.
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
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    res.end(text)
  }

  // --- request safety ----------------------------------------------------
  //
  // /mem0/api is reachable from the DSH page, so every mutation has to be
  // distinguishable from a drive-by request made by some other page or a
  // local process. Three cheap checks cover that:
  //   1. a Host allowlist (a rebound DNS name never matches),
  //   2. an Origin/Referer check for state-changing methods (cross-site
  //      forms and fetches always carry a foreign Origin),
  //   3. a content-type and size cap on the body.
  // The route is registered with an auth function that applies rule 1 to the
  // whole prefix, so even reads from a foreign origin are refused.

  const MAX_BODY_BYTES = 512 * 1024

  function headerValue(req, name) {
    const raw = req.headers[name]
    return Array.isArray(raw) ? String(raw[0] || '') : String(raw || '')
  }

  function hostAllowed(req) {
    const host = headerValue(req, 'host').toLowerCase()
    if (!host) return false
    // Strip the port; IPv6 literals keep their brackets.
    const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]
    return name === '127.0.0.1' || name === 'localhost' || name === '[::1]' || name === '::1'
  }

  /** Same-origin check for state-changing requests. */
  function originAllowed(req) {
    const origin = headerValue(req, 'origin')
    if (origin) {
      try {
        const parsed = new URL(origin)
        return parsed.host.toLowerCase() === headerValue(req, 'host').toLowerCase()
      } catch {
        return false
      }
    }
    // No Origin: fall back to Referer, which a browser always sends for
    // cross-site <img>/<form> style requests we care about.
    const referer = headerValue(req, 'referer')
    if (referer) {
      try {
        const parsed = new URL(referer)
        return parsed.host.toLowerCase() === headerValue(req, 'host').toLowerCase()
      } catch {
        return false
      }
    }
    // Neither header: a non-browser caller (CLI, test) on loopback.
    return true
  }

  function readBody(req) {
    return new Promise((resolve) => {
      const type = headerValue(req, 'content-type').toLowerCase()
      // README documents "application/json only": a missing type is refused
      // too, not just a wrong one. Every caller in the panel sends JSON.
      if (!type.includes('application/json')) {
        resolve({ error: 'unsupported content-type (application/json required)', status: 415 })
        req.resume()
        return
      }
      let size = 0
      let raw = ''
      let failed = false
      req.on('data', (chunk) => {
        if (failed) return
        size += chunk.length
        if (size > MAX_BODY_BYTES) {
          failed = true
          resolve({ error: 'request body too large', status: 413 })
          req.destroy()
          return
        }
        raw += chunk
      })
      req.on('end', () => {
        if (failed) return
        let parsed
        try {
          parsed = raw ? JSON.parse(raw) : {}
        } catch {
          resolve({ error: 'invalid JSON body', status: 400 })
          return
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          resolve({ error: 'JSON object required', status: 400 })
          return
        }
        resolve(parsed)
      })
      req.on('error', () => {
        if (failed) return
        failed = true
        resolve({ error: 'request body read failed', status: 400 })
      })
    })
  }

  // --- path and identity validation --------------------------------------
  //
  // personaFile() builds a filesystem path out of caller-supplied values, so
  // each value is constrained before it can reach join(): a session must be a
  // known id, and a cwd must be a workspace DSH itself created a session in.

  const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

  /**
   * Sessions and workspaces recorded on disk, refreshed lazily.
   *
   * Validating only against active agents rejects historical sessions the
   * panel legitimately lists (an archived conversation, or a workspace no
   * longer open). The disk index is the same source the panel's session list
   * comes from, so both sides agree on what "known" means.
   */
  const diskKnown = { at: 0, sessions: new Map(), workspaces: [], pending: null }
  const DISK_KNOWN_TTL_MS = 30000

  async function refreshDiskKnown() {
    if (diskKnown.pending) return diskKnown.pending
    diskKnown.pending = (async function () {
      let data = null
      try {
        data = await runCli(['known'])
      } catch (error) { void error }
      if (!data || !data.ok) {
        // Fall back to the session titles projection so a broken CLI does not
        // disable persona editing entirely.
        const sessions = new Map()
        for (const id of Object.keys(readSessionTitles())) sessions.set(id, { cwd: '', project: '' })
        diskKnown.sessions = sessions
        diskKnown.workspaces = []
        diskKnown.at = Date.now()
        return diskKnown
      }
      const sessions = new Map()
      const workspaces = new Set()
      for (const [id, info] of Object.entries(data.sessions || {})) {
        sessions.set(String(id), {
          cwd: String((info && info.cwd) || ''),
          project: String((info && info.project) || ''),
        })
        if (info && info.cwd) workspaces.add(String(info.cwd).replace(/[\\/]+$/, ''))
      }
      diskKnown.sessions = sessions
      diskKnown.workspaces = [...workspaces]
      diskKnown.at = Date.now()
      return diskKnown
    })().finally(function () { diskKnown.pending = null })
    return diskKnown.pending
  }

  /** Ensure the disk view is warm; never throws. */
  async function warmDiskKnown() {
    if (Date.now() - diskKnown.at < DISK_KNOWN_TTL_MS) return diskKnown
    try { await refreshDiskKnown() } catch (error) { void error }
    return diskKnown
  }

  function knownSessions() {
    const ids = new Set(diskKnown.sessions.keys())
    try {
      for (const agent of (ctx.agents && ctx.agents.list()) || []) {
        const id = agent && agent.session && agent.session.header && agent.session.header.id
        if (id) ids.add(String(id))
      }
    } catch (error) { void error }
    if (lastActiveSession) ids.add(String(lastActiveSession))
    return ids
  }

  function knownCwds() {
    const dirs = new Set(diskKnown.workspaces)
    try {
      for (const agent of (ctx.agents && ctx.agents.list()) || []) {
        const header = agent && agent.session && agent.session.header
        if (header && header.cwd) dirs.add(String(header.cwd).replace(/[\\/]+$/, ''))
      }
    } catch (error) { void error }
    return dirs
  }

  /** Project names this plugin has seen, from active agents or disk sessions. */
  function knownProjects() {
    const names = new Set()
    try {
      for (const agent of (ctx.agents && ctx.agents.list()) || []) {
        const cwd = agent && agent.session && agent.session.header && agent.session.header.cwd
        if (cwd) names.add(String(cwd).replace(/[\\/]+$/, '').split(/[\\/]/).pop())
      }
    } catch (error) { void error }
    for (const entry of diskKnown.sessions.values()) {
      if (entry && entry.project) names.add(entry.project)
    }
    return names
  }

  /** The project of the session that most recently ran a step. */
  function currentProject() {
    try {
      for (const agent of (ctx.agents && ctx.agents.list()) || []) {
        const header = agent && agent.session && agent.session.header
        if (header && String(header.id) === String(lastActiveSession) && header.cwd) {
          return String(header.cwd).replace(/[\\/]+$/, '').split(/[\\/]/).pop()
        }
      }
    } catch (error) { void error }
    return ''
  }

  /** A session id may only be used when this plugin has seen that session. */
  function validSessionId(value) {
    const text = String(value || '')
    if (!SESSION_ID_RE.test(text)) return false
    return knownSessions().has(text)
  }

  /**
   * Weaker rule for reading a session's persona back for display: the id must
   * be syntactically safe (it becomes a file name), but it may belong to a
   * session that is no longer running - the panel still lists those.
   */
  function safeSessionFileName(value) {
    const text = String(value || '')
    return SESSION_ID_RE.test(text) ? text : ''
  }

  /** Only workspace roots DSH is actually running are writable. */
  function validCwd(value) {
    const text = String(value || '')
    if (!text || text.includes('\u0000')) return false
    if (text.split(/[\\/]/).includes('..')) return false
    const normalized = text.replace(/[\\/]+$/, '')
    const candidates = knownCwds()
    if (candidates.size === 0) return false
    for (const known of candidates) {
      if (normalized === known) return true
      // A subdirectory of a known workspace is still inside it.
      if (normalized.startsWith(known + '/') || normalized.startsWith(known + '\\')) {
        if (!normalized.split(/[\\/]/).includes('..')) return true
      }
    }
    return false
  }

  ctx.inject(['webServer'], (scope) => {
    scope.effect(() => scope.webServer.register({
      kind: 'prefix',
      path: '/mem0/api',
      // The webServer admits a request by asking this selector; a foreign
      // Host header (DNS rebinding) is refused before the handler runs.
      auth: function (request) {
        const headers = request && request.headers
        const host = headers && (typeof headers.get === 'function'
          ? String(headers.get('host') || '')
          : String(headers.host || ''))
        const name = host.toLowerCase()
        const bare = name.startsWith('[') ? name.slice(0, name.indexOf(']') + 1) : name.split(':')[0]
        const local = bare === '127.0.0.1' || bare === 'localhost' || bare === '[::1]' || bare === '::1'
        return local ? 'anonymous' : 'deny'
      },
      handler: async (req, res) => {
        try {
          const url = new URL(req.url, 'http://127.0.0.1')
          const path = url.pathname.replace(/^\/mem0\/api/, '')
          const method = String(req.method || 'GET').toUpperCase()
          // State-changing calls must come from the DSH page itself.
          if (method !== 'GET' && method !== 'HEAD' && !originAllowed(req)) {
            return send(res, 403, { ok: false, error: 'cross-origin request refused' })
          }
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
              // Backfill must run with the same home and user as the panel:
              // a detached process gets no other chance to learn them.
              const child = spawn(python, [cli, 'backfill'], {
                cwd: root,
                detached: true,
                stdio: 'ignore',
                windowsHide: true,
                env: childEnv(),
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
            if (body.error) return send(res, body.status || 400, { ok: false, error: body.error })
            if (!body.text) return send(res, 400, { ok: false, error: 'text required' })
            const args = ['add', String(body.text)]
            if (body.scope) args.push('--scope', String(body.scope))
            if (body.about) args.push('--about', String(body.about))
            if (body.project) args.push('--project', String(body.project))
            // Without an explicit session the store has to guess one from the
            // live marker, which can silently turn "this session only" into a
            // project-wide memory. The panel always knows the session, so use it.
            const session = body.session ? String(body.session) : (lastActiveSession || '')
            if (session) args.push('--session', session)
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
            if (body.error) return send(res, body.status || 400, { ok: false, error: body.error })
            if (!body.session) return send(res, 400, { ok: false, error: 'session required' })
            // Writing a persona is a mutation: the session must be one this
            // install has a record of (running now, or on disk from before).
            await warmDiskKnown()
            if (!validSessionId(body.session)) {
              return send(res, 400, { ok: false, error: 'unknown session' })
            }
            const writes = [
              [personaFile('session', '', body.session, 'persona'), String(body.persona || '')],
              [personaFile('session', '', body.session, 'instructions'), String(body.instructions || '')],
            ]
            let ok = true
            for (const [file, value] of writes) {
              if (!file) { ok = false; continue }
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
            if (body.error) return send(res, body.status || 400, { ok: false, error: body.error })
            // A project persona is written into a workspace directory, so the
            // directory must be one this install has a session for - including
            // projects that are no longer open.
            await warmDiskKnown()
            if (body.scope === 'project' && !validCwd(body.cwd)) {
              return send(res, 400, { ok: false, error: 'cwd is not a known workspace' })
            }
            if (body.scope === 'session' && !validSessionId(body.session)) {
              return send(res, 400, { ok: false, error: 'unknown session' })
            }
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
            if (body.error) return send(res, body.status || 400, { ok: false, error: body.error })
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
            if (body.error) return send(res, body.status || 400, { ok: false, error: body.error })
            if (body.policy || body.autoAgentNote !== undefined) {
              if (body.policy !== undefined && !['delete', 'delete-all', 'promote', 'keep'].includes(String(body.policy))) {
                return send(res, 400, { ok: false, error: 'bad policy' })
              }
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
            if (!SESSION_ID_RE.test(String(body.session))) return send(res, 400, { ok: false, error: 'bad session' })
            const all = readSessionSettings()
            all[body.session] = Object.assign({}, all[body.session] || {}, { autoCapture: body.autoCapture !== false })
            const ok = writeJson(settingsPath, all)
            invalidatePanel()
            return send(res, ok ? 200 : 500, { ok: ok })
          }
          if (path === '/batch' && req.method === 'POST') {
            const body = await readBody(req)
            if (body.error) return send(res, body.status || 400, { ok: false, error: body.error })
            if (body.action !== 'delete' && body.action !== 'global' && body.action !== 'project') {
              return send(res, 400, { ok: false, error: 'action must be delete, global or project' })
            }
            const ids = Array.isArray(body.ids) ? body.ids.filter(Boolean) : []
            if (!ids.length) return send(res, 400, { ok: false, error: 'ids required' })
            let data
            if (body.action === 'delete') {
              data = await httpJsonPostAll('/delete', { ids }, 15000)
              if (!data) {
                data = await runCli(['rm', '--id', ...ids, '--yes'])
              }
              if (data && data.ok) purgeFromPanelCache(ids)
            } else {
              const target = body.action === 'global' ? 'global' : 'project'
              const cachePatch = target === 'global' ? { scope: target, project: '' } : { scope: target }
              data = await httpJsonPostAll('/batch', { ids: ids, action: target }, 15000)
              if (!data) {
                data = await runCli(['promote', '--id', ...ids, '--to', target, '--yes'])
              }
              if (data && data.ok) {
                batchUpdateInPanelCache(ids, cachePatch)
                refreshPanel().catch(function () {})
              }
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
            if (body.error) return send(res, body.status || 400, { ok: false, error: body.error })
            if (!body.session) return send(res, 400, { ok: false, error: 'session required' })
            const args = ['ingest', '--session', String(body.session), '--max-turns', String(body.maxTurns || 5)]
            const data = await runCli(args)
            return send(res, data.ok ? 200 : 500, data)
          }
          if (path === '/list') {
            const params = new URLSearchParams()
            if (config.userId) params.set('user', config.userId)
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
            if (body.error) return send(res, body.status || 400, { ok: false, error: body.error })
            const ids = Array.isArray(body.ids) ? body.ids.filter(Boolean) : []
            if (!ids.length) return send(res, 200, { ok: true, deleted: 0 })
            let result = await httpJsonPostAll('/delete', { ids }, 10000)
            if (!result) {
              result = await runCli(['rm', '--id', ...ids, '--yes'])
            }
            if (result && result.ok) {
              purgeFromPanelCache(ids)
              const count = typeof result.deleted === 'number' ? result.deleted : ids.length
              return send(res, 200, { ok: true, deleted: count })
            }
            return send(res, 500, result || { ok: false, error: 'delete failed' })
          }
          if (path === '/set' && req.method === 'POST') {
            const body = await readBody(req)
            if (body.error) return send(res, body.status || 400, { ok: false, error: body.error })
            if (!body.id) return send(res, 400, { ok: false, error: 'id required' })
            if (body.scope !== undefined && !['session', 'project', 'global'].includes(String(body.scope))) {
              return send(res, 400, { ok: false, error: 'bad scope' })
            }
            if (body.about !== undefined && !['user', 'agent'].includes(String(body.about))) {
              return send(res, 400, { ok: false, error: 'bad about' })
            }
            const patch = {}
            if (body.text !== undefined) patch.memory = String(body.text)
            if (body.project) patch.project = String(body.project)
            if (body.scope) {
              patch.scope = String(body.scope)
              if (patch.scope === 'global') patch.project = ''
            }
            if (body.about) patch.about = String(body.about)
            let data = await httpJsonPostAll('/set', body, 15000)
            if (!data) {
              const args = ['set', String(body.id)]
              if (body.text !== undefined) args.push('--text', String(body.text))
              if (body.project) args.push('--project', String(body.project))
              if (body.scope) args.push('--scope', String(body.scope))
              if (body.about) args.push('--about', String(body.about))
              data = await runCli(args)
            }
            if (data && data.ok) {
              updateInPanelCache(String(body.id), patch)
              refreshPanel().catch(function () {})
              return send(res, 200, data)
            }
            const errText = String((data && data.error) || '')
            const status = /not found/i.test(errText) ? 404 : (data && data.error ? 400 : 500)
            return send(res, status, data || { ok: false, error: 'update failed' })
          }
          // --- wiki backend surface used by the panel --------------------
          //
          // These are thin proxies onto the loopback service, which owns the
          // backend switch, the vault and the transcript index. Reporting 404
          // here left the panel guessing: it fell back to "unknown backend",
          // hid the per-memory page/transcript buttons and could not switch.

          if (path === '/storage') {
            if (req.method === 'POST') {
              const body = await readBody(req)
              if (body.error) return send(res, body.status || 400, { ok: false, error: body.error })
              const target = String(body.backend || '').toLowerCase()
              if (target !== 'wiki' && target !== 'mem0') {
                return send(res, 400, { ok: false, error: 'backend must be wiki or mem0' })
              }
              // Switching to mem0 needs packages the wiki backend never
              // installed. Check them before flipping: a switch that reported
              // success while the store could not open would lose every write.
              if (target === 'mem0') {
                const plan = setup.planInstall({ root, pylibs: join(root, 'pylibs'), backend: 'mem0', python: pythonPath })
                if (!plan.ok) {
                  if (plan.status === 'missing-python') {
                    return send(res, 409, {
                      ok: false,
                      error: 'mem0 后端需要 Python 3.10+，当前没有可用的解释器',
                      needed: [], status: 'missing-python',
                    })
                  }
                  if (installingDeps) {
                    return send(res, 409, {
                      ok: false,
                      error: '正在安装 mem0 依赖，请稍候再切换',
                      needed: plan.needed, status: 'installing',
                    })
                  }
                  // Kick off the install and tell the panel exactly what and why.
                  beginDeps('mem0')
                  return send(res, 409, {
                    ok: false,
                    error: 'mem0 后端需要额外依赖，正在后台安装：'
                      + Object.values(plan.missing || {}).flat().join(', ')
                      + '。安装完成后再次切换即可。',
                    needed: plan.needed,
                    missing: plan.missing || {},
                    status: 'installing',
                    deps: depStatus,
                  })
                }
              }
              const data = await httpJsonPostAll('/storage', body, 30000)
              if (data && data.ok) invalidatePanel()
              return send(res, data ? 200 : 502, data || { ok: false, error: 'storage switch failed' })
            }
            const data = await httpJsonAll('/storage', 15000)
            const payload = data || { ok: false, error: 'storage unavailable' }
            payload.deps = depStatus
            payload.installing = installingDeps
            return send(res, data ? 200 : 502, payload)
          }
          if (path === '/migrate' && req.method === 'POST') {
            const body = await readBody(req)
            if (body.error) return send(res, body.status || 400, { ok: false, error: body.error })
            // Migration opens the old mem0 store; give it room to finish.
            const data = await httpJsonPostAll('/migrate', { force: body.force === true }, 120000)
            if (data && data.ok) invalidatePanel()
            return send(res, data ? 200 : 502, data || { ok: false, error: 'migration failed' })
          }
          if (path === '/wiki/page') {
            const id = url.searchParams.get('id') || ''
            if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) return send(res, 400, { ok: false, error: 'bad id' })
            const data = await httpJsonAll('/wiki/page?id=' + encodeURIComponent(id), 15000)
            return send(res, data ? 200 : 502, data || { ok: false, error: 'page unavailable' })
          }
          if (path === '/wiki/graph') {
            const id = url.searchParams.get('id') || ''
            if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) return send(res, 400, { ok: false, error: 'bad id' })
            const data = await httpJsonAll('/wiki/graph?id=' + encodeURIComponent(id), 15000)
            return send(res, data ? 200 : 502, data || { ok: false, error: 'graph unavailable' })
          }
          if (path === '/wiki/graph/all') {
            const focus = url.searchParams.get('focus') || ''
            if (focus && !/^[A-Za-z0-9_-]{4,64}$/.test(focus)) return send(res, 400, { ok: false, error: 'bad focus id' })
            const qs = new URLSearchParams()
            for (const key of ['project', 'scope', 'about', 'focus', 'hops', 'limit', 'links', 'tags', 'hierarchy', 'similar', 'orphans']) {
              const v = url.searchParams.get(key)
              if (v !== null && v !== '') qs.set(key, v)
            }
            const data = await httpJsonAll('/wiki/graph/all' + (qs.toString() ? '?' + qs.toString() : ''), 30000)
            return send(res, data ? 200 : 502, data || { ok: false, error: 'graph unavailable' })
          }
          if (path === '/wiki/graph/config') {
            if (req.method === 'POST') {
              const body = await readBody(req)
              if (body.error) return send(res, body.status || 400, { ok: false, error: body.error })
              const data = await httpJsonPostAll('/wiki/graph/config', body, 15000)
              return send(res, data ? (data.ok ? 200 : 400) : 502, data || { ok: false, error: 'save failed' })
            }
            const data = await httpJsonAll('/wiki/graph/config', 15000)
            return send(res, data ? 200 : 502, data || { ok: false, error: 'graph config unavailable' })
          }
          if (path === '/wiki/health') {
            const data = await httpJsonAll('/wiki/health', 30000)
            return send(res, data ? 200 : 502, data || { ok: false, error: 'health unavailable' })
          }
          if (path === '/cache') {
            const data = await httpJsonAll('/cache', 15000)
            return send(res, data ? 200 : 502, data || { ok: false, error: 'cache unavailable' })
          }
          if (path === '/transcript') {
            // The panel may only widen a transcript search to its own project.
            const passthrough = new URLSearchParams()
            for (const key of ['q', 'limit']) {
              const value = url.searchParams.get(key)
              if (value) passthrough.set(key, value)
            }
            const ownProject = currentProject()
            const requestedProject = url.searchParams.get('project') || ''
            const project = requestedProject && ownProject && requestedProject === ownProject ? requestedProject : ''
            if (project) passthrough.set('project', project)
            const includeAll = (url.searchParams.get('all') || '') === '1'
            if (includeAll && ownProject) {
              // Include every session of the current project, nothing else.
              passthrough.set('project', ownProject)
            } else if (!project) {
              // The panel's free transcript search sends neither session nor
              // project. Relying on the service-side live marker made it go
              // blank whenever the marker was older than 10 minutes; the host
              // already knows the active session.
              const requestedSession = url.searchParams.get('session') || ''
              let session = requestedSession || lastActiveSession || ''
              if (session && session !== lastActiveSession) {
                await warmDiskKnown()
                const info = diskKnown.sessions.get(session)
                if (!info || (ownProject && info.project && info.project !== ownProject)) session = ''
              }
              if (session) passthrough.set('session', session)
            }
            const data = await httpJsonAll('/transcript?' + passthrough.toString(), 30000)
            return send(res, data ? 200 : 502, data || { ok: false, error: 'transcript unavailable' })
          }
          if (path === '/provenance') {
            const id = url.searchParams.get('id') || ''
            if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) return send(res, 400, { ok: false, error: 'bad id' })
            const data = await httpJsonAll('/provenance?id=' + encodeURIComponent(id), 20000)
            return send(res, data ? 200 : 502, data || { ok: false, error: 'provenance unavailable' })
          }
          if (path === '/queries') {
            if (req.method === 'POST') {
              const body = await readBody(req)
              if (body.error) return send(res, body.status || 400, { ok: false, error: body.error })
              const data = await httpJsonPostAll('/queries', body, 30000)
              return send(res, data ? 200 : 502, data || { ok: false, error: 'save failed' })
            }
            const data = await httpJsonAll('/queries?limit=' + encodeURIComponent(url.searchParams.get('limit') || '50'), 15000)
            return send(res, data ? 200 : 502, data || { ok: false, error: 'queries unavailable' })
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
