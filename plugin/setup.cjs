/**
 * dsh-mem0 postinstall: prepare the Python side automatically.
 *
 * `dsh plugin add` installs the npm bundle with pnpm and runs this script.
 * pnpm only handles JavaScript packages, so the Python dependencies (mem0,
 * zstandard, qdrant, ...) must be installed separately. This script does that
 * with the user's own Python via `pip install --target <root>/pylibs`, so the
 * plugin is usable right after install without a manual setup step.
 *
 * Design rules:
 *  - Zero dependencies: plain Node built-ins only.
 *  - Best-effort: NEVER fail the plugin install. All errors are warnings with
 *    exit code 0. A broken/missing Python must not break bundle installation.
 *  - Idempotent: skip when pylibs already contains mem0, unless MEM0_FORCE=1.
 *  - Opt-out: set MEM0_SKIP_SETUP=1 to disable (e.g. offline installs).
 */
'use strict'

const { existsSync } = require('node:fs')
const { spawnSync } = require('node:child_process')
const { dirname, join } = require('node:path')

const warn = (msg) => console.warn('[dsh-mem0 setup] ' + msg)
const info = (msg) => console.log('[dsh-mem0 setup] ' + msg)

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
    const probe = run(name, ['--version'])
    if (probe.status === 0) return name
  }
  return ''
}

function main() {
  if (process.env.MEM0_SKIP_SETUP === '1') {
    info('MEM0_SKIP_SETUP=1, skipping Python dependency setup.')
    return
  }
  const root = resolveRoot()
  const pylibs = join(root, 'pylibs')
  // Prefer the copy bundled with the plugin package; fall back to the repo root.
  const req = existsSync(join(__dirname, 'requirements.txt'))
    ? join(__dirname, 'requirements.txt')
    : join(root, 'requirements.txt')
  const force = process.env.MEM0_FORCE === '1'

  // Idempotent: mem0 present -> already set up.
  if (!force && existsSync(join(pylibs, 'mem0'))) {
    info('Python deps already present at ' + pylibs + ' (set MEM0_FORCE=1 to reinstall).')
    return
  }
  if (!existsSync(req)) {
    warn('requirements.txt not found at ' + req + '; skipping. Put it next to server/.')
    return
  }
  const python = findPython(root)
  if (!python) {
    warn('No Python found on PATH and no bundled runtime. Install Python 3.10+ and rerun, '
      + 'or set MEM0_PYTHON to your interpreter. Plugin installed; memory tools will stay inactive until then.')
    return
  }

  info('Installing Python deps into ' + pylibs + ' using ' + python + ' ...')
  const res = run(python, ['-m', 'pip', 'install', '--disable-pip-version-check',
    '--target', pylibs, '-r', req])
  const output = ((res.stdout || '') + '\n' + (res.stderr || '')).trim()
  if (res.error) {
    warn('pip launch failed: ' + res.error.message)
  } else if (res.status !== 0) {
    warn('pip exited with code ' + res.status + '. Memory tools may be inactive. Output:\n' + output.slice(-2000))
    warn('Tip: if your pip mirror is unreachable, use an index you trust, e.g. '
      + python + ' -m pip install --target "' + pylibs + '" -r "' + req + '" -i https://pypi.org/simple')
  } else {
    info('Python dependencies ready.')
  }
  // Intentionally always exit 0: dependency setup must not break plugin install.
}

try {
  main()
} catch (err) {
  warn('unexpected error: ' + (err && err.message ? err.message : String(err)))
}
