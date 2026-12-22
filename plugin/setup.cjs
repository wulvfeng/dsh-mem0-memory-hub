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

const { existsSync } = require('node:fs')
const { spawn, spawnSync } = require('node:child_process')
const { homedir } = require('node:os')
const { dirname, join } = require('node:path')

const consoleLogger = {
  info: (m) => console.log('[dsh-mem0 setup] ' + m),
  warn: (m) => console.warn('[dsh-mem0 setup] ' + m),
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

function findPython(root) {
  if (process.env.MEM0_PYTHON) return process.env.MEM0_PYTHON
  const bundled = join(root, 'runtime', 'python', process.platform === 'win32' ? 'python.exe' : 'python')
  if (existsSync(bundled)) return bundled
  for (const name of (process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'])) {
    try {
      if (run(name, ['--version']).status === 0) return name
    } catch (error) { void error }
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

function resolveReq(root) {
  return existsSync(join(__dirname, 'requirements.txt'))
    ? join(__dirname, 'requirements.txt')
    : join(root, 'requirements.txt')
}

function buildInstallCommand(uv, python, pylibs, req) {
  const indexUrl = process.env.MEM0_PIP_INDEX || ''
  if (uv) {
    const args = ['pip', 'install', '--python', python, '--target', pylibs, '--no-compile', '-r', req]
    if (indexUrl) args.push('--index-url', indexUrl)
    return { cmd: uv, args, label: 'uv' }
  }
  const args = [
    '-m', 'pip', 'install',
    '--disable-pip-version-check',
    '--prefer-binary',
    '--no-compile',
    '--no-warn-script-location',
    '--target', pylibs,
    '-r', req,
  ]
  if (indexUrl) args.push('-i', indexUrl)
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
function resolveBackend(root) {
  const env = String(process.env.MEM0_BACKEND || '').trim().toLowerCase()
  if (env === 'wiki' || env === 'mem0') return env
  try {
    const saved = JSON.parse(require('node:fs').readFileSync(join(root, 'data', 'storage.json'), 'utf8'))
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
  const pylibs = join(root, 'pylibs')
  const req = resolveReq(root)
  const force = options.force != null ? options.force : process.env.MEM0_FORCE === '1'
  const skip = options.skip != null ? options.skip : process.env.MEM0_SKIP_SETUP === '1'
  const backend = options.backend || resolveBackend(root)
  return { log, root, pylibs, req, force, skip, backend }
}

function ensureDeps(options = {}) {
  const { log, root, pylibs, req, force, skip } = prepareContext(options)
  if (skip) {
    log.info('MEM0_SKIP_SETUP=1, skipping Python dependency setup.')
    return existsSync(join(pylibs, 'mem0'))
  }
  if (!force && existsSync(join(pylibs, 'mem0'))) return true
  if (!existsSync(req)) {
    log.warn('requirements.txt not found at ' + req + '; skipping Python deps.')
    return false
  }
  const python = findPython(root)
  if (!python) {
    log.warn('No Python found on PATH and no bundled runtime. Install Python 3.10+ or set '
      + 'MEM0_PYTHON. Memory tools stay inactive until Python deps are installed.')
    return false
  }
  const uv = findUv()
  const plan = buildInstallCommand(uv, python, pylibs, req)
  log.info('Installing Python deps into ' + pylibs + ' (using ' + plan.label + ': ' + plan.cmd + ') ...')
  let res
  try {
    res = run(plan.cmd, plan.args)
  } catch (err) {
    log.warn(plan.label + ' launch failed: ' + (err && err.message ? err.message : String(err)))
    return false
  }
  const output = ((res.stdout || '') + '\n' + (res.stderr || '')).trim()
  if (res.error) {
    log.warn(plan.label + ' launch failed: ' + res.error.message)
    return false
  }
  if (res.status !== 0) {
    log.warn(plan.label + ' exited with code ' + res.status + '. Output:\n' + output.slice(-1500))
    return false
  }
  log.info('Python dependencies ready.')
  return existsSync(join(pylibs, 'mem0')) || true
}

/**
 * Non-blocking setup for plugin apply(): returns immediately if ready or
 * spawns installation in the background and calls onReady(ok) when finished.
 */
function ensureDepsAsync(options = {}) {
  const { log, root, pylibs, req, force, skip, backend } = prepareContext(options)
  const onReady = typeof options.onReady === 'function' ? options.onReady : function () {}
  if (backend === 'wiki' && !force) {
    // The wiki store is Markdown + stdlib sqlite3: nothing to install. The
    // service still needs an interpreter, which findPython reports on.
    const python = findPython(root)
    if (!python) {
      log.warn('No Python found. Install Python 3.10+ or set MEM0_PYTHON; '
        + 'the memory service stays inactive until then.')
      return { status: 'missing-python', cancel: function () {} }
    }
    log.info('Storage backend is "wiki": no Python packages are needed.')
    onReady(true)
    return { status: 'ready', cancel: function () {} }
  }
  if (skip) {
    const ready = existsSync(join(pylibs, 'mem0'))
    if (ready) onReady(true)
    return { status: ready ? 'ready' : 'skipped', cancel: function () {} }
  }
  if (!force && existsSync(join(pylibs, 'mem0'))) {
    onReady(true)
    return { status: 'ready', cancel: function () {} }
  }
  if (!existsSync(req)) {
    log.warn('requirements.txt not found at ' + req + '; skipping Python deps.')
    return { status: 'missing-req', cancel: function () {} }
  }
  const python = findPython(root)
  if (!python) {
    log.warn('No Python found on PATH and no bundled runtime. Install Python 3.10+ or set '
      + 'MEM0_PYTHON. Memory tools stay inactive until Python deps are installed.')
    return { status: 'missing-python', cancel: function () {} }
  }
  const uv = findUv()
  const plan = buildInstallCommand(uv, python, pylibs, req)
  log.info('Installing Python deps in background into ' + pylibs + ' (using ' + plan.label + ') ...')
  let child = null
  let cancelled = false
  let output = ''
  try {
    child = spawn(plan.cmd, plan.args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (err) {
    log.warn(plan.label + ' spawn failed: ' + (err && err.message ? err.message : String(err)))
    return { status: 'failed', cancel: function () {} }
  }
  const timer = setTimeout(function () {
    try { if (child) child.kill() } catch (error) { void error }
  }, 10 * 60 * 1000)
  if (typeof timer.unref === 'function') timer.unref()
  const collect = (chunk) => {
    output += String(chunk || '')
    if (output.length > 4000) output = output.slice(-4000)
  }
  if (child.stdout) child.stdout.on('data', collect)
  if (child.stderr) child.stderr.on('data', collect)
  child.on('error', function (err) {
    clearTimeout(timer)
    if (!cancelled) {
      log.warn(plan.label + ' failed: ' + (err && err.message ? err.message : String(err)))
      onReady(false)
    }
  })
  child.on('close', function (code) {
    clearTimeout(timer)
    if (cancelled) return
    if (code === 0) {
      log.info('Python dependencies ready.')
      onReady(existsSync(join(pylibs, 'mem0')) || true)
    } else {
      log.warn(plan.label + ' exited with code ' + code + '. Output:\n' + output.trim().slice(-1500))
      onReady(false)
    }
  })
  return {
    status: 'installing',
    cancel: function () {
      cancelled = true
      clearTimeout(timer)
      try { if (child) child.kill() } catch (error) { void error }
    },
  }
}

module.exports = { ensureDeps, ensureDepsAsync, resolveRoot, findPython, findUv, resolveBackend }

if (require.main === module) {
  try {
    ensureDeps()
  } catch (err) {
    consoleLogger.warn('unexpected error: ' + (err && err.message ? err.message : String(err)))
  }
}
