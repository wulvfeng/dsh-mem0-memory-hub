/**
 * Payload rules for the "new memory" dialog.
 *
 * The bug this guards: the else-branch covered both project and global, so on
 * an empty vault (no projects known) choosing "global" still demanded a project
 * and failed, and choosing "project" had no control to pick one from.
 *
 * The rules live in buildAddPayload inside client.cjs; the module is loaded
 * with a minimal window shim so the real code runs, not a copy.
 *
 *   node plugin/selftest_client_payload.mjs
 */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const failures = []
function check(name, cond, detail) {
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''))
  if (!cond) failures.push(name)
}

// client.cjs is a web bundle: it registers itself on window.__ModuleLoader__
// and requires react. Provide just enough of both to evaluate it.
let exported = null
globalThis.window = {
  __ModuleLoader__: {
    load: ({ factory }) => {
      const stubReact = {
        createElement: () => null,
        useState: (v) => [v, () => {}],
        useEffect: () => {},
        useCallback: (f) => f,
        useMemo: (f) => f(),
        useRef: (v) => ({ current: v }),
      }
      exported = factory((name) => (name === 'react' ? stubReact : {}))
    },
  },
  localStorage: { getItem: () => null, setItem: () => {} },
}

const clientPath = join(HERE, 'client.cjs')
// Evaluate as CommonJS-ish: the bundle ends with `return module.exports`.
const source = require('node:fs').readFileSync(clientPath, 'utf8')
new Function('require', 'module', 'exports', source)(require, { exports: {} }, {})

check('client bundle loaded', exported !== null)
const build = exported && exported.buildAddPayload
check('buildAddPayload is exported', typeof build === 'function', exported && Object.keys(exported))

if (typeof build === 'function') {
  // --- an empty vault: nothing is known yet -------------------------------
  const globalOnEmpty = build({ text: '一条全局记忆', scope: 'global', about: 'user', project: '', session: '' })
  check('global needs no project on an empty vault', !globalOnEmpty.error, globalOnEmpty.error)
  check('global payload carries no project',
    globalOnEmpty.payload && globalOnEmpty.payload.project === undefined, globalOnEmpty.payload)
  check('global payload keeps scope and text',
    globalOnEmpty.payload && globalOnEmpty.payload.scope === 'global'
    && globalOnEmpty.payload.text === '一条全局记忆', globalOnEmpty.payload)

  const projectTyped = build({ text: '一条项目记忆', scope: 'project', about: 'user', project: 'typed-project', session: '' })
  check('project payload carries the typed project',
    projectTyped.payload && projectTyped.payload.project === 'typed-project', projectTyped.payload)

  const projectMissing = build({ text: 'x', scope: 'project', about: 'user', project: '', session: '' })
  check('project without a name reports a reason', Boolean(projectMissing.error), projectMissing.error)

  // --- session scope ------------------------------------------------------
  const sessionWithId = build({ text: '会话记忆', scope: 'session', about: 'user', project: 'ignored', session: 'sess-1' })
  check('session payload carries the session',
    sessionWithId.payload && sessionWithId.payload.session === 'sess-1', sessionWithId.payload)
  check('session payload never carries a project',
    sessionWithId.payload && sessionWithId.payload.project === undefined, sessionWithId.payload)

  const sessionMissing = build({ text: 'x', scope: 'session', about: 'user', project: 'p', session: '' })
  check('session without an id reports a reason', Boolean(sessionMissing.error), sessionMissing.error)

  // --- shared rules -------------------------------------------------------
  const blank = build({ text: '   ', scope: 'global', about: 'user' })
  check('blank text is rejected', Boolean(blank.error), blank.error)
  const aboutAgent = build({ text: '笔记', scope: 'global', about: 'agent' })
  check('about is forwarded', aboutAgent.payload && aboutAgent.payload.about === 'agent', aboutAgent.payload)
  const trimmed = build({ text: '  空格  ', scope: 'global', about: 'user' })
  check('text is trimmed', trimmed.payload && trimmed.payload.text === '空格', trimmed.payload && trimmed.payload.text)
}

console.log('')
console.log('failures:', failures.length, failures)
process.exit(failures.length ? 1 : 0)
