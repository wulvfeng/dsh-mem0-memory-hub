/**
 * Packaging test: the shipped tarball must contain every manifest the runtime
 * looks for, and the copy extracted from that tarball must resolve them.
 *
 * Running against the source tree proves nothing here - the bug this guards
 * was that `npm pack` silently dropped the split manifests, so the installed
 * plugin answered "missing-req" and never started. This test therefore packs
 * for real, extracts the tarball into a temporary directory, and loads the
 * extracted setup.cjs.
 *
 *   node plugin/selftest_package.mjs
 */
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)
const require = createRequire(import.meta.url)

const failures = []
function check(name, cond, detail) {
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''))
  if (!cond) failures.push(name)
}

/** Locate the npm CLI without relying on a shell wrapper. */
function npmCliPath() {
  const candidates = [
    process.env.npm_execpath,
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate) && candidate.endsWith('.js')) return candidate
  }
  return ''
}

const work = mkdtempSync(join(ROOT, '.selftest-pack-'))
try {
  const npmCli = npmCliPath()
  check('npm CLI is available', Boolean(npmCli), npmCli)
  if (!npmCli) {
    console.log('')
    console.log('failures:', failures.length, failures)
    process.exit(1)
  }

  // --- dry run: which files npm intends to ship ---------------------------
  const dryRaw = JSON.parse(execFileSync(process.execPath, [npmCli, 'pack', '--dry-run', '--json'], {
    cwd: ROOT, encoding: 'utf8', timeout: 180000,
  }))
  // npm <= 11 returns an array of packuments; npm 12+ returns an object keyed
  // by package name. Accept both shapes instead of crashing on dry[0].files.
  const dryEntries = Array.isArray(dryRaw) ? dryRaw : Object.values(dryRaw || {})
  const dry = dryEntries[0] || {}
  const planned = Array.isArray(dry.files) ? dry.files.map((f) => String(f.path).replace(/\\/g, '/')) : []
  check('npm pack --dry-run reports a file list', planned.length > 0, Object.keys(dry))
  check('npm pack lists files', planned.length > 10, planned.length)

  for (const required of [
    'requirements.txt',
    'requirements-wiki.txt',
    'requirements-mem0.txt',
    'plugin/requirements.txt',
    'plugin/requirements-wiki.txt',
    'plugin/requirements-mem0.txt',
  ]) {
    check('tarball includes ' + required, planned.includes(required))
  }

  // --- real pack + extract ------------------------------------------------
  const tarball = execFileSync(process.execPath, [npmCli, 'pack', '--pack-destination', work], {
    cwd: ROOT, encoding: 'utf8', timeout: 300000,
  }).trim().split('\n').pop().trim()
  const tgz = join(work, tarball)
  check('tarball was produced', existsSync(tgz), tgz)

  // tar is available on Windows 10+ and on every POSIX system.
  const extractDir = join(work, 'extracted')
  mkdirSync(extractDir, { recursive: true })
  execFileSync('tar', ['-xzf', tgz, '-C', extractDir], { timeout: 120000 })
  const packed = join(extractDir, 'package')
  check('package/ exists after extraction', existsSync(packed), packed)

  const shipped = []
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? prefix + '/' + entry.name : entry.name
      if (entry.isDirectory()) walk(join(dir, entry.name), rel)
      else shipped.push(rel)
    }
  }
  walk(packed, '')
  for (const required of ['plugin/setup.cjs', 'plugin/index.js', 'server/mem0_mcp_server.py',
    'plugin/requirements-wiki.txt', 'plugin/requirements-mem0.txt',
    'plugin/cli-runner.cjs', 'plugin/service.cjs', 'plugin/request-recovery.cjs']) {
    check('extracted package contains ' + required, shipped.includes(required))
  }

  // index.js imports these at module load: a missing one breaks the plugin
  // before any request is served, which no runtime fallback can rescue.
  const indexSource = readFileSync(join(packed, 'plugin', 'index.js'), 'utf8')
  for (const [, local] of indexSource.matchAll(/from '\.\/([\w.-]+\.cjs)'/g)) {
    check('imported module is shipped: ' + local, shipped.includes('plugin/' + local), local)
  }

  // --- the extracted setup.cjs must resolve every manifest it needs ------
  const setup = require(join(packed, 'plugin', 'setup.cjs'))
  check('extracted setup.cjs loads', typeof setup.ensureDepsAsync === 'function')
  check('extracted setup exports resolveReq', typeof setup.resolveReq === 'function',
    Object.keys(setup))

  for (const backend of ['wiki', 'mem0']) {
    const names = setup.requirementsFor(backend)
    for (const name of names) {
      // This is the exact call the runtime makes; it used to point at a file
      // that was not in the package.
      const resolved = setup.resolveReq(packed, name)
      check('extracted ' + backend + ' manifest resolves: ' + name,
        existsSync(resolved), resolved)
      // It must resolve to the manifest actually shipped, not to some fallback.
      const normalized = resolved.replace(/\\/g, '/')
      check('extracted ' + backend + ' manifest path is the shipped one: ' + name,
        normalized.endsWith(name), normalized)
    }
  }

  // A pylibs-free install must report what it needs rather than pretend to be
  // ready: this is what decides whether the Python service ever starts.
  const emptyRoot = join(work, 'empty-root')
  mkdirSync(emptyRoot, { recursive: true })
  const plan = setup.planInstall({
    root: packed,
    pylibs: join(emptyRoot, 'pylibs'),
    backend: 'wiki',
  })
  check('planInstall on the extracted package is not missing-req',
    plan.status !== 'missing-req', plan.status)
  if (plan.status === 'missing') {
    check('planInstall names the wiki manifest',
      plan.needed.includes('requirements-wiki.txt'), plan.needed)
  }

  // A name that does not exist anywhere still falls back to the combined
  // manifest: a deliberate last resort so an older package layout stays
  // installable. Guard that the fallback points at a real file rather than a
  // path that would silently fail later.
  const bogus = setup.resolveReq(join(work, 'nope'), 'requirements-nonexistent.txt')
  check('an unknown manifest falls back to a readable file', existsSync(bogus), bogus)
  check('the fallback is the combined manifest',
    bogus.replace(/\\/g, '/').endsWith('requirements.txt'), bogus)
} finally {
  rmSync(work, { recursive: true, force: true })
}

console.log('')
console.log('failures:', failures.length, failures)
process.exit(failures.length ? 1 : 0)
