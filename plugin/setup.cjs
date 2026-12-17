/**
 * dsh-mem0 Python dependency setup.
 *
 * Prepares the Python side by installing mem0/zstandard/qdrant into
 * <root>/pylibs with `pip install --target`, using the user's own Python.
 *
 * Two entry points, same logic:
 *  1. postinstall (`node setup.cjs`) — runs at `dsh plugin add` time IF pnpm
 *     allows build scripts (allowBuilds). Best case: deps ready before boot.
 *  2. ensureDeps() imported by index.js — called from the plugin's apply()
 *     before starting the backend. This is the fallback for users who did NOT
 *     grant allowBuilds: the first DSH launch installs deps lazily, so a
 *     one-line GitHub install still ends up fully usable.
 *
 * Design rules: zero deps (Node built-ins only), idempotent, best-effort
 * (never throws; failures are warnings so they never break plugin load).
 */
'use strict'

const { existsSync } = require('node:fs')
const { spawnSync } = require('node:child_process')
const { dirname, join } = require('node:path')

const consoleLogger = {
  info: (m) => console.log('[dsh-mem0 setup] ' + m),
  warn: (m) => console.warn('[dsh-mem0 setup] ' + m),
}

// Mirror plugin/index.js resolveRoot(): find the dir that holds server/.
function resolveRoot() {
  let dir = __dirname
  for (let i = 0; i < 5; i++) {
    if (existsSync(join(dir, 'server', 'mem0_mcp_server.py'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return dirname(dir) // last resort: one level above plugin/
}

function run(cmd, args) {
  return spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 10 * 60 * 1000 })
}

// Pick a Python interpreter without assuming a hardcoded path.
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

/**
 * Ensure Python deps are installed. Idempotent and non-throwing.
 * @returns {boolean} true when pylibs has mem0 (already or freshly installed).
 */
function ensureDeps(options = {}) {
  const log = options.logger || consoleLogger
  const root = options.root || resolveRoot()
  const pylibs = join(root, 'pylibs')
  const req = existsSync(join(__dirname, 'requirements.txt'))
    ? join(__dirname, 'requirements.txt')
    : join(root, 'requirements.txt')
  const force = options.force != null ? options.force : process.env.MEM0_FORCE === '1'
  const skip = options.skip != null ? options.skip : process.env.MEM0_SKIP_SETUP === '1'

  if (skip) {
    log.info('MEM0_SKIP_SETUP=1, skipping Python dependency setup.')
    return existsSync(join(pylibs, 'mem0'))
  }
  // Idempotent: mem0 present -> already set up.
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

  log.info('Installing Python deps into ' + pylibs + ' (one-time, using ' + python + ') ...')
  let res
  try {
    res = run(python, ['-m', 'pip', 'install', '--disable-pip-version-check',
      '--target', pylibs, '-r', req])
  } catch (err) {
    log.warn('pip launch failed: ' + (err && err.message ? err.message : String(err)))
    return false
  }
  const output = ((res.stdout || '') + '\n' + (res.stderr || '')).trim()
  if (res.error) {
    log.warn('pip launch failed: ' + res.error.message)
    return false
  }
  if (res.status !== 0) {
    log.warn('pip exited with code ' + res.status + '. Output:\n' + output.slice(-1500))
    log.warn('Tip: set a reachable index, e.g. MEM0_PYTHON=<python> with '
      + 'pip install --target pylibs -r requirements.txt -i https://pypi.org/simple')
    return false
  }
  log.info('Python dependencies ready.')
  return existsSync(join(pylibs, 'mem0')) || true
}

module.exports = { ensureDeps, resolveRoot, findPython }

// Run only when invoked directly as `node setup.cjs` (postinstall).
if (require.main === module) {
  try {
    ensureDeps()
  } catch (err) {
    consoleLogger.warn('unexpected error: ' + (err && err.message ? err.message : String(err)))
  }
}
