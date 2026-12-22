/**
 * Process-level helpers shared by the host plugin and its tests.
 *
 * These live outside index.js so they can be loaded and executed directly.
 * The previous round copied the argument construction into the test file,
 * which meant the test kept passing after the real implementation drifted -
 * exactly the bug it was supposed to catch.
 *
 * No DSH or Cordis imports here: this must load in a plain Node process.
 */
'use strict'

const { spawn } = require('node:child_process')

/**
 * Build the argv for one mem0_cli.py invocation.
 *
 * `--user` is declared on each *subcommand*, so it must follow the subcommand
 * and precede the subcommand's own arguments: `add --user alice "text"`.
 * Putting it before the subcommand (`--user alice stats`) makes argparse treat
 * the user name as the command and exit 2.
 */
function buildCliArgs(cliPath, args, userId) {
  const argv = [cliPath]
  const list = Array.isArray(args) ? args.slice() : []
  if (list.length === 0) return argv
  const [subcommand, ...rest] = list
  argv.push(subcommand)
  if (userId && list.indexOf('--user') === -1) argv.push('--user', String(userId))
  argv.push(...rest)
  return argv
}

/**
 * Environment for every Python child process.
 *
 * DSH_HOME is set explicitly because the Python side resolves sessions,
 * persona files and settings from it: a plugin configured through config.home
 * would otherwise read one directory while this process writes another.
 */
function buildChildEnv(baseEnv, home, userId, extra) {
  const env = Object.assign({}, baseEnv || {}, {
    DSH_HOME: home,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
  })
  if (userId) env.MEM0_USER_ID = String(userId)
  return Object.assign(env, extra || {})
}

/** Parse the JSON body a CLI subcommand prints, tolerating leading noise. */
function parseCliOutput(text) {
  const at = String(text || '').indexOf('{')
  if (at === -1) return null
  try {
    return JSON.parse(String(text).slice(at))
  } catch (error) {
    return null
  }
}

/**
 * Run one CLI subcommand and resolve its parsed JSON.
 *
 * Resolves (never rejects) with `{ ok: false, error }` on failure so callers
 * can report a diagnosable reason instead of throwing into a request handler.
 */
function runCliProcess(options) {
  const {
    python, cliPath, args, userId, home, cwd, baseEnv, timeoutMs,
  } = options || {}
  const argv = buildCliArgs(cliPath, args, userId)
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(python, argv, {
        cwd: cwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: buildChildEnv(baseEnv, home, userId),
      })
    } catch (error) {
      return resolve({ ok: false, error: String(error), argv })
    }
    let out = ''
    let err = ''
    const timer = setTimeout(function () {
      try { child.kill() } catch (error) { void error }
    }, timeoutMs || 90000)
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ ok: false, error: String(error), argv })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const parsed = parseCliOutput(out)
      if (!parsed) {
        const tail = String(err || '').trim().split('\n').slice(-3).join(' ')
        return resolve({
          ok: false,
          error: 'no json from cli' + (code ? ' (exit ' + code + ')' : '') + (tail ? ': ' + tail : ''),
          argv,
        })
      }
      resolve(parsed)
    })
  })
}

module.exports = { buildCliArgs, buildChildEnv, parseCliOutput, runCliProcess }
