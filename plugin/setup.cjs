/**
 * dsh-mem0 Python dependency setup.
 *
 * Prepares the Python side by installing mem0/zstandard/qdrant into
 * <root>/pylibs using `uv pip install` when available (10x faster resolution)
 * or `python -m pip install --prefer-binary --no-compile` as fallback.
 *
 * Two entry points:
 *  1. ensureDepsAsync() imported by index.js — non-blocking background setup
 *     on first plugin load if pylibs/mem0 is missing (0ms no-op once ready).
 *  2. `node plugin/setup.cjs` — synchronous CLI entry for manual pre-setup.
 *
 * Design rules: zero deps (Node built-ins only), idempotent, best-effort.
 */
'use strict'

const { existsSync, readdirSync } = require('node:fs')
const { spawn, spawnSync } = require('node:child_process')
const { homedir } = require('node:os')
const { dirname, join } = require('node:path')

const consoleLogger = {
  info: (m) => console.log('[dsh-mem0 setup] ' + m),
  warn: (m) => console.warn('[dsh-mem0 setup] ' + m),
}

const PIP_MIRRORS = [
  { id: 'auto', label: '自动（国内源优先：清华 → 阿里云 → PyPI）', url: '' },
  { id: 'tsinghua', label: '清华大学镜像源（TUNA）', url: 'https://pypi.tuna.tsinghua.edu.cn/simple' },
  { id: 'aliyun', label: '阿里云镜像源', url: 'https://mirrors.aliyun.com/pypi/simple/' },
  { id: 'tencent', label: '腾讯云镜像源', url: 'https://mirrors.cloud.tencent.com/pypi/simple' },
  { id: 'ustc', label: '中科大镜像源（USTC）', url: 'https://pypi.mirrors.ustc.edu.cn/simple' },
  { id: 'pypi', label: '官方 PyPI', url: 'https://pypi.org/simple' },
  { id: 'custom', label: '自定义镜像源', url: '' },
]

function trustedHostFromUrl(urlStr) {
  if (!urlStr) return ''
  try {
    const u = new URL(String(urlStr))
    return u.hostname || ''
  } catch (error) {
    void error
    return ''
  }
}

function resolveMirrorChain(options = {}) {
  const envUrl = String(process.env.MEM0_PIP_INDEX || '').trim()
  const optUrl = String(options.indexUrl || '').trim()
  const hasOptMirror = options.mirror !== undefined && String(options.mirror || '').trim() !== ''
  const mode = String(options.mirror || process.env.MEM0_PIP_MIRROR || 'auto').trim().toLowerCase()
  // Use custom URL when env forces it, when mode is 'custom', or when no named preset was selected.
  const explicitUrl = envUrl || ((mode === 'custom' || !hasOptMirror) ? optUrl : '')
  if (explicitUrl) {
    const host = trustedHostFromUrl(explicitUrl) || '自定义源'
    return [{ id: 'custom', label: '自定义源（' + host + '）', url: explicitUrl }]
  }
  if (mode && mode !== 'auto' && mode !== 'custom') {
    const preset = PIP_MIRRORS.find((m) => m.id === mode && m.url)
    if (preset) return [preset]
  }
  // Default auto chain: fast China mirrors first, then official PyPI fallback.
  return [
    PIP_MIRRORS.find((m) => m.id === 'tsinghua'),
    PIP_MIRRORS.find((m) => m.id === 'aliyun'),
    PIP_MIRRORS.find((m) => m.id === 'pypi'),
  ].filter(Boolean)
}

function summarizeInstallError(output, timedOut, exitCode) {
  if (timedOut) return '下载或安装超时（网络较慢或当前镜像源不可达），建议切换国内镜像源重试'
  const lines = String(output || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (/^(ERROR|error|fatal|Could not|No matching distribution|ReadTimeoutError|ConnectTimeoutError|ProxyError|SSLError|PermissionError|OSError)/i.test(line)) {
      return line.slice(0, 260)
    }
  }
  if (lines.length) return lines[lines.length - 1].slice(0, 260)
  return 'pip/uv 退出码 ' + String(exitCode)
}

function resolveRoot() {
  let dir = __dirname
  for (let i = 0; i < 5; i++) {
    if (existsSync(join(dir, 'server', 'mem0_mcp_server.py'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return dirname(dir)
}

function run(cmd, args) {
  return spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 10 * 60 * 1000 })
}

function isExecutablePython(cmd) {
  if (!cmd) return false
  if (/[\\/]/.test(cmd) && !existsSync(cmd)) return false
  try {
    const probe = spawnSync(cmd, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
    return Boolean(probe && probe.status === 0)
  } catch (error) {
    void error
    return false
  }
}

/**
 * Locate Python interpreters bundled with DeepSeek Harness itself.
 *
 * DSH Desktop ships an offline Python distribution under
 * `<resourcesPath>/runtime/primary-runtime` and extracts it to
 * `<DSH_HOME>/dsh-runtimes/dsh-primary-runtime` on first workspace-deps use.
 * Checking both lets marketplace installs work out of the box even when the
 * host OS has no system Python (or only the Windows Store alias).
 */
function findDshRuntimePythons(options = {}) {
  const platform = options.platform || process.platform
  const home = options.home || process.env.DSH_HOME || join(homedir(), '.dsh')
  const resourcesPath = options.resourcesPath !== undefined ? options.resourcesPath : (process.resourcesPath || '')
  const relPaths = platform === 'win32'
    ? [['dependencies', 'python', 'python.exe']]
    : [['dependencies', 'python', 'bin', 'python3'], ['dependencies', 'python', 'bin', 'python']]
  const roots = []
  if (home) {
    const runtimesDir = join(home, 'dsh-runtimes')
    roots.push(join(runtimesDir, 'dsh-primary-runtime'))
    try {
      if (existsSync(runtimesDir)) {
        const entries = readdirSync(runtimesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
        for (const entry of entries) {
          if (!entry.isDirectory() || entry.name === 'dsh-primary-runtime') continue
          roots.push(join(runtimesDir, entry.name))
        }
      }
    } catch (error) { void error }
  }
  if (resourcesPath) {
    roots.push(join(resourcesPath, 'runtime', 'primary-runtime'))
  }
  const seen = new Set()
  const found = []
  for (const rtRoot of roots) {
    for (const rel of relPaths) {
      const candidate = join(rtRoot, ...rel)
      if (seen.has(candidate)) continue
      seen.add(candidate)
      if (existsSync(candidate)) found.push(candidate)
    }
  }
  return found
}

function findPython(root, options = {}) {
  if (!options.ignoreEnv && process.env.MEM0_PYTHON) return process.env.MEM0_PYTHON
  const platform = options.platform || process.platform
  const bundledRel = platform === 'win32'
    ? [['runtime', 'python', 'python.exe']]
    : [['runtime', 'python', 'bin', 'python3'], ['runtime', 'python', 'python']]
  if (root) {
    for (const rel of bundledRel) {
      const bundled = join(root, ...rel)
      if (existsSync(bundled)) return bundled
    }
  }
  const pathCandidates = options.pathCandidates !== undefined
    ? options.pathCandidates
    : (platform === 'win32' ? ['python', 'py'] : ['python3', 'python'])
  for (const name of pathCandidates) {
    if (isExecutablePython(name)) return name
  }
  for (const candidate of findDshRuntimePythons(options)) {
    if (options.skipProbe || isExecutablePython(candidate)) return candidate
  }
  return ''
}

function findUv() {
  const candidates = []
  if (process.env.MEM0_UV) candidates.push(process.env.MEM0_UV)
  candidates.push('uv')
  const home = homedir()
  if (process.platform === 'win32') {
    candidates.push(join(home, '.local', 'bin', 'uv.exe'))
    candidates.push(join(home, '.cargo', 'bin', 'uv.exe'))
  } else {
    candidates.push(join(home, '.local', 'bin', 'uv'))
    candidates.push(join(home, '.cargo', 'bin', 'uv'))
  }
  for (const cmd of candidates) {
    if (!cmd) continue
    if (/[\/]/.test(cmd) && !existsSync(cmd)) continue
    try {
      const probe = spawnSync(cmd, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 4000 })
      if (probe && probe.status === 0) return cmd
    } catch (error) { void error }
  }
  return ''
}

/**
 * Locate a requirements manifest in a way that works both in a checkout and in
 * an installed package.
 *
 * `plugin/*.txt` is part of the npm `files` whitelist, so the split manifests
 * are shipped next to this file; the repository root also holds a copy for
 * `pip install -r` use. The combined `requirements.txt` is the last resort so
 * an older package layout still resolves to something installable.
 */
function resolveReq(root, name) {
  const candidates = [
    join(__dirname, name),
    join(root, name),
    join(__dirname, 'requirements.txt'),
    join(root, 'requirements.txt'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  // Nothing on disk: return the most preferred path so the caller can report
  // exactly what is missing instead of silently skipping.
  return join(__dirname, name)
}

/** Every manifest path the given backend will look for, for packaging checks. */
function requiredManifests(backend) {
  return requirementsFor(backend).map((name) => name)
}

/**
 * Import-name probes for each requirement set.
 *
 * A file existing in pylibs/ is not proof the import works, so readiness is
 * decided by actually importing the module. The last one of these that is
 * missing decides whether the set is usable.
 */
const PROBES = {
  'requirements-wiki.txt': ['zstandard'],
  'requirements-mem0.txt': ['mem0', 'qdrant_client', 'openai'],
}

/**
 * What each backend needs installed.
 *
 * - wiki: zstandard only. The Markdown store is standard library, but DSH
 *   session logs are zstd-compressed, so without it the sweeper, backfill,
 *   ingest and transcript index all fail while manual memory tools still work.
 * - mem0: the wiki set plus mem0ai / qdrant-client / openai.
 */
const BACKEND_REQS = {
  wiki: ['requirements-wiki.txt'],
  mem0: ['requirements-wiki.txt', 'requirements-mem0.txt'],
}

function requirementsFor(backend) {
  return BACKEND_REQS[backend === 'mem0' ? 'mem0' : 'wiki']
}

/** Probe a requirement set inside the target interpreter. */
function missingModules(python, pylibs, reqName, dataDir) {
  const probes = PROBES[reqName] || []
  if (!probes.length || !python) return probes.slice()
  // Really import each module, not just locate it: a package whose files are
  // present but whose import raises (missing native extension, ABI mismatch,
  // broken dependency) is not usable, and find_spec would happily report it as
  // installed. Anything that fails to import counts as missing.
  // The probe must run under the same conditions as the long-lived service,
  // otherwise a healthy install is reported as missing (and reinstalled on
  // every switch attempt):
  //   - mem0 writes/reads <dataDir>/home/config.json at import time via
  //     MEM0_DIR. Without it, import touches ~/.mem0 (which may be read-only or
  //     sandboxed) and fails / hangs while the service would have succeeded;
  //   - telemetry must stay off, exactly like the service environment;
  //   - pywin32 modules live in pylibs/win32 and pylibs/win32/lib and their
  //     DLLs in pylibs/pywin32_system32, which the service adds explicitly.
  const win32 = pylibs + '/win32'
  const win32lib = pylibs + '/win32/lib'
  const root = dirname(pylibs)
  const stateDir = dataDir || join(root, 'data')
  const mem0Dir = join(stateDir, 'home')
  const script = [
    'import os, sys, json, importlib',
    'os.environ["MEM0_DIR"] = ' + JSON.stringify(mem0Dir.replace(/\\/g, '/')),
    'os.environ["MEM0_TELEMETRY"] = "False"',
    'for entry in (' + JSON.stringify(win32lib.replace(/\\/g, '/')) + ', ' + JSON.stringify(win32.replace(/\\/g, '/')) + ', ' + JSON.stringify(pylibs.replace(/\\/g, '/')) + '):',
    '    if entry not in sys.path:',
    '        sys.path.insert(0, entry)',
    '_dll = []',
    'if hasattr(os, "add_dll_directory"):',
    '    try:',
    '        _dll.append(os.add_dll_directory(' + JSON.stringify(pylibs.replace(/\\/g, '/') + '/pywin32_system32') + '))',
    '    except OSError:',
    '        pass',
    'missing = []',
    'for name in ' + JSON.stringify(probes) + ':',
    '    try:',
    '        importlib.import_module(name)',
    '    except Exception:',
    '        missing.append(name)',
    'print("__MEM0_PROBE__" + json.dumps(missing))',
  ].join('\n')
  try {
    const res = spawnSync(python, ['-c', script], { encoding: 'utf8', windowsHide: true, timeout: 120000 })
    if (res.status !== 0) return probes.slice()
    const lines = String(res.stdout || '').split(/\r?\n/)
    let marker = null
    for (const line of lines) {
      if (line.startsWith('__MEM0_PROBE__')) marker = line.slice('__MEM0_PROBE__'.length)
    }
    if (marker === null) return probes.slice()
    try {
      const reported = JSON.parse(marker)
      return Array.isArray(reported) ? reported.filter((name) => probes.includes(name)) : probes.slice()
    } catch (error) {
      return probes.slice()
    }
  } catch (error) {
    return probes.slice()
  }
}

/** Modules required by a backend but not importable yet. */
function missingForBackend(python, pylibs, backend, dataDir) {
  const missing = {}
  for (const reqName of requirementsFor(backend)) {
    const absent = missingModules(python, pylibs, reqName, dataDir)
    if (absent.length) missing[reqName] = absent
  }
  return missing
}

function buildInstallCommand(uv, python, pylibs, req, indexUrlOverride) {
  const rawUrl = indexUrlOverride != null ? indexUrlOverride : (process.env.MEM0_PIP_INDEX || '')
  const indexUrl = String(rawUrl || '').trim()
  const host = trustedHostFromUrl(indexUrl)
  if (uv) {
    const args = ['pip', 'install', '--python', python, '--target', pylibs, '--no-compile', '-r', req]
    if (indexUrl) {
      args.push('--index-url', indexUrl)
      if (host && /^http:\/\//i.test(indexUrl)) args.push('--allow-insecure-host', host)
    }
    return { cmd: uv, args, label: 'uv' }
  }
  const args = [
    '-m', 'pip', 'install',
    '--disable-pip-version-check',
    '--prefer-binary',
    '--no-compile',
    '--no-warn-script-location',
    '--timeout', '30',
    '--retries', '2',
    '--target', pylibs,
    '-r', req,
  ]
  if (indexUrl) {
    args.push('-i', indexUrl)
    if (host) args.push('--trusted-host', host)
  }
  return { cmd: python, args, label: 'pip' }
}

/**
 * Which storage backend this install will actually use.
 *
 * The wiki backend needs only the Python standard library (sqlite3), so the
 * mem0/qdrant dependencies must not gate it: that mismatch is what made a
 * fresh install fail despite the README promising no extra dependencies.
 * Resolution order mirrors the Python side: env > data/storage.json > config.
 */
function resolveBackend(root, dataDir) {
  const env = String(process.env.MEM0_BACKEND || '').trim().toLowerCase()
  if (env === 'wiki' || env === 'mem0') return env
  const stateDir = dataDir || join(root, 'data')
  try {
    const saved = JSON.parse(require('node:fs').readFileSync(join(stateDir, 'storage.json'), 'utf8'))
    const value = String((saved && saved.backend) || '').trim().toLowerCase()
    if (value === 'wiki' || value === 'mem0') return value
  } catch (error) { void error }
  try {
    const cfg = JSON.parse(require('node:fs').readFileSync(join(root, 'server', 'mem0_config.json'), 'utf8'))
    const value = String(((cfg || {}).storage || {}).backend || '').trim().toLowerCase()
    if (value === 'wiki' || value === 'mem0') return value
  } catch (error) { void error }
  return 'wiki'
}

function prepareContext(options = {}) {
  const log = options.logger || consoleLogger
  const root = options.root || resolveRoot()
  const home = options.home || process.env.DSH_HOME || join(homedir(), '.dsh')
  const resourcesPath = options.resourcesPath
  const dataDir = options.dataDir || join(root, 'data')
  const pylibs = join(root, 'pylibs')
  const force = options.force != null ? options.force : process.env.MEM0_FORCE === '1'
  const skip = options.skip != null ? options.skip : process.env.MEM0_SKIP_SETUP === '1'
  const backend = options.backend || resolveBackend(root, dataDir)
  const distro = options.distro || 'auto'
  // An explicit interpreter (plugin config.pythonPath / resolved pythonPath)
  // must be the one probed and installed into: probing PATH instead made the
  // setup check and the running service disagree about which Python owns
  // pylibs.
  const python = options.python || ''
  const mirror = options.mirror || ''
  const indexUrl = options.indexUrl || ''
  return { log, root, home, resourcesPath, dataDir, pylibs, force, skip, backend, distro, python, mirror, indexUrl }
}

/**
 * Decide what, if anything, must be installed for a backend.
 *
 * Returns the list of requirement files still needed; an empty list means the
 * backend is ready. This is the single source of truth shared by the startup
 * path (ensureDepsAsync) and the manual entry point (ensureDeps).
 */
function planInstall(ctx) {
  let python = ctx.python || findPython(ctx.root, { home: ctx.home, resourcesPath: ctx.resourcesPath })
  if (ctx.python && /[\\/]/.test(ctx.python) && !existsSync(ctx.python)) python = ''
  if (!python) return { ok: false, status: 'missing-python', python: '', needed: [] }
  const missing = missingForBackend(python, ctx.pylibs, ctx.backend, ctx.dataDir)
  const needed = Object.keys(missing)
  return { ok: needed.length === 0, status: needed.length ? 'missing' : 'ready', python, needed, missing }
}

function installPlan(ctx, python, reqName, mirrorItem, cachedUv) {
  const req = resolveReq(ctx.root, reqName)
  if (!existsSync(req)) return { ok: false, status: 'missing-req', req }
  const uv = cachedUv !== undefined ? cachedUv : (ctx.distro === 'pip' ? '' : findUv())
  const url = mirrorItem && mirrorItem.url != null ? mirrorItem.url : undefined
  const mirrorLabel = (mirrorItem && mirrorItem.label) || ''
  return Object.assign({ ok: true, req, mirrorLabel, mirrorUrl: url || '' }, buildInstallCommand(uv, python, ctx.pylibs, req, url))
}

function ensureDeps(options = {}) {
  const ctx = prepareContext(options)
  const { log, pylibs, force, skip, backend } = ctx
  if (skip) {
    log.info('MEM0_SKIP_SETUP=1, skipping Python dependency setup.')
    return planInstall(ctx).ok
  }
  const plan = planInstall(ctx)
  if (plan.status === 'missing-python') {
    log.warn('No Python found on PATH and no bundled runtime. Install Python 3.10+ or set '
      + 'MEM0_PYTHON. Memory tools stay inactive until Python deps are installed.')
    return false
  }
  if (plan.ok && !force) return true
  const targets = force ? requirementsFor(backend) : plan.needed
  const mirrors = resolveMirrorChain({ mirror: ctx.mirror, indexUrl: ctx.indexUrl })
  const cachedUv = ctx.distro === 'pip' ? '' : findUv()
  log.info('Storage backend is "' + backend + '"; installing ' + targets.join(', '))
  let allOk = true
  for (const reqName of targets) {
    let reqOk = false
    for (const mirrorItem of mirrors) {
      const step = installPlan(ctx, plan.python, reqName, mirrorItem, cachedUv)
      if (!step.ok) {
        log.warn(step.status + ': ' + reqName + ' not found; skipping.')
        break
      }
      log.info('Installing ' + reqName + ' into ' + pylibs + ' via ' + (step.mirrorLabel || 'default') + ' (' + step.label + ') ...')
      let res
      try {
        res = run(step.cmd, step.args)
      } catch (err) {
        log.warn(step.label + ' launch failed: ' + (err && err.message ? err.message : String(err)))
        continue
      }
      const output = ((res.stdout || '') + '\n' + (res.stderr || '')).trim()
      if (res.error) {
        log.warn(step.label + ' launch failed via ' + (step.mirrorLabel || 'default') + ': ' + res.error.message)
        continue
      }
      if (res.status === 0) {
        reqOk = true
        break
      }
      log.warn(step.label + ' exited with code ' + res.status + ' via ' + (step.mirrorLabel || 'default') + '. Output:\n' + output.slice(-1500))
    }
    if (!reqOk) allOk = false
  }
  const after = planInstall(ctx)
  if (after.ok) log.info('Python dependencies ready for the "' + backend + '" backend.')
  else log.warn('Python dependencies still incomplete for "' + backend + '": '
    + JSON.stringify(after.missing || {}))
  return after.ok && allOk
}

/**
 * Non-blocking setup for plugin apply(): returns immediately if ready or
 * spawns installation in the background and calls onReady(ok) when finished.
 *
 * Only the packages the active backend actually imports are installed, and
 * `backend` can be passed to prepare a switch (the panel uses this before
 * flipping to mem0).
 */
function ensureDepsAsync(options = {}) {
  const ctx = prepareContext(options)
  const { log, pylibs, force, skip, backend } = ctx
  const onReady = typeof options.onReady === 'function' ? options.onReady : function () {}
  if (skip) {
    const ready = planInstall(ctx).ok
    if (ready) onReady(true, { ok: true, error: '', mirror: '', outputTail: '' })
    return { status: ready ? 'ready' : 'skipped', backend, cancel: function () {} }
  }
  const plan = planInstall(ctx)
  const missingFlat = Object.values(plan.missing || {}).flat()
  if (plan.status === 'missing-python') {
    log.warn('No Python found. Install Python 3.10+ or set MEM0_PYTHON; '
      + 'the memory service stays inactive until then.')
    return { status: 'missing-python', backend, needed: [], missing: missingFlat, cancel: function () {} }
  }
  if (plan.ok && !force) {
    onReady(true, { ok: true, error: '', mirror: '', outputTail: '' })
    return { status: 'ready', backend, needed: [], missing: [], cancel: function () {} }
  }
  const targets = force ? requirementsFor(backend) : plan.needed
  // Missing requirement manifests are a configuration problem, not a retry.
  for (const reqName of targets) {
    if (!existsSync(resolveReq(ctx.root, reqName))) {
      log.warn(reqName + ' not found; cannot install the "' + backend + '" dependencies.')
      return { status: 'missing-req', backend, needed: targets, missing: missingFlat, cancel: function () {} }
    }
  }
  const mirrors = resolveMirrorChain({ mirror: ctx.mirror, indexUrl: ctx.indexUrl })
  const cachedUv = ctx.distro === 'pip' ? '' : findUv()

  log.info('Installing ' + targets.join(', ') + ' for the "' + backend + '" backend into ' + pylibs + ' ...')
  let reqIndex = 0
  let mirrorIndex = 0
  let cancelled = false
  let output = ''
  let lastError = ''
  let timedOut = false
  let timer = null
  const started = []
  const state = {
    status: 'installing',
    backend,
    needed: targets,
    missing: missingFlat,
    currentMirror: mirrors[0] ? mirrors[0].label : '',
    error: '',
    outputTail: '',
    pid: 0,
    cancel: function () {},
    onExit: null,
  }

  let settled = false
  const finish = function (ok, errText) {
    if (cancelled || settled) return
    settled = true
    if (!ok && errText) state.error = errText
    state.outputTail = output.trim().slice(-1000)
    onReady(ok, { ok: Boolean(ok), error: state.error || '', mirror: state.currentMirror || '', outputTail: state.outputTail })
  }

  const startStep = function () {
    if (cancelled) return
    if (reqIndex >= targets.length) {
      // Verify by import rather than trusting the installer's exit code.
      const after = planInstall(ctx)
      if (after.ok) log.info('Python dependencies ready for the "' + backend + '" backend.')
      else log.warn('Dependencies for "' + backend + '" are still missing: ' + JSON.stringify(after.missing || {}))
      state.status = after.ok ? 'ready' : 'failed'
      const missingDesc = after.ok ? '' : ('安装结束但模块仍无法导入：' + Object.values(after.missing || {}).flat().join(', '))
      finish(after.ok, missingDesc)
      return
    }
    const reqName = targets[reqIndex]
    const mirrorItem = mirrors[mirrorIndex] || mirrors[0]
    const step = installPlan(ctx, plan.python, reqName, mirrorItem, cachedUv)
    state.currentMirror = step.mirrorLabel || ''
    output = ''
    log.info('Installing ' + reqName + ' via ' + (step.mirrorLabel || 'default') + ' (' + step.label + ') ...')
    let child = null
    try {
      child = spawn(step.cmd, step.args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (err) {
      log.warn(step.label + ' spawn failed: ' + (err && err.message ? err.message : String(err)))
      state.status = 'failed'
      return finish(false, '启动安装进程失败：' + (err && err.message ? err.message : String(err)))
    }
    started.push(child)
    state.pid = child.pid || 0
    timedOut = false
    // Keep per-mirror timeout bounded so fallback mirrors get a chance promptly.
    const perAttemptMs = mirrors.length > 1 ? (4 * 60 * 1000) : (8 * 60 * 1000)
    timer = setTimeout(function () {
      timedOut = true
      try { child.kill() } catch (error) { void error }
    }, perAttemptMs)
    if (typeof timer.unref === 'function') timer.unref()
    const collect = (chunk) => {
      output += String(chunk || '')
      if (output.length > 4000) output = output.slice(-4000)
    }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    child.on('error', function (err) {
      clearTimeout(timer)
      if (cancelled || settled) return
      state.status = 'failed'
      log.warn(step.label + ' failed: ' + (err && err.message ? err.message : String(err)))
      finish(false, '安装进程异常：' + (err && err.message ? err.message : String(err)))
    })
    child.on('close', function (code) {
      clearTimeout(timer)
      if (cancelled || settled) return
      if (code !== 0) {
        const why = timedOut ? 'timed out' : 'exited with code ' + code
        const brief = summarizeInstallError(output, timedOut, code)
        lastError = (step.mirrorLabel ? ('[' + step.mirrorLabel + '] ') : '') + brief
        log.warn(step.label + ' ' + why + ' via ' + (step.mirrorLabel || 'default') + ' while installing ' + step.req + '. Output:\n' + output.trim().slice(-1500))
        if (mirrorIndex + 1 < mirrors.length) {
          mirrorIndex += 1
          log.info('Retrying ' + reqName + ' with fallback mirror: ' + mirrors[mirrorIndex].label)
          return startStep()
        }
        state.status = timedOut ? 'timeout' : 'failed'
        return finish(false, lastError)
      }
      reqIndex += 1
      // Keep mirrorIndex pinned to the mirror that just succeeded so subsequent
      // manifests do not waste minutes re-trying an earlier broken mirror.
      startStep()
    })
  }

  state.pidTimer = null
  state.cancel = function () {
    cancelled = true
    state.status = 'cancelled'
    if (timer) clearTimeout(timer)
    for (const child of started) {
      try { child.kill() } catch (error) { void error }
    }
  }
  // Start on the next tick so the caller can attach to the returned handle.
  setImmediate(startStep)
  return state
}

module.exports = {
  ensureDeps,
  ensureDepsAsync,
  PIP_MIRRORS,
  resolveMirrorChain,
  buildInstallCommand,
  summarizeInstallError,
  resolveRoot,
  resolveReq,
  findPython,
  findDshRuntimePythons,
  findUv,
  resolveBackend,
  requirementsFor,
  missingForBackend,
  missingModules,
  planInstall,
}

if (require.main === module) {
  try {
    ensureDeps()
  } catch (err) {
    consoleLogger.warn('unexpected error: ' + (err && err.message ? err.message : String(err)))
  }
}
