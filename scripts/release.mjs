/**
 * Automated release helper for dsh-mem0:
 *   1. Bumps version in package.json & plugin/package.json
 *   2. Commits release changes to obtain the exact 40-char commit SHA
 *   3. Updates root index.json (DSH plugin market format 1) with inline icon & pinned SHA
 *   4. Commits index.json and optionally pushes to origin
 *
 * Usage:
 *   node scripts/release.mjs [patch|minor|major|x.y.z] [--push] [--index-only]
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const REPO_HTTPS = 'https://github.com/wulvfeng/dsh-mem0-memory-hub.git'
const HOMEPAGE = 'https://github.com/wulvfeng/dsh-mem0-memory-hub'

function git(args) {
  return execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim()
}

function bumpSemver(cur, spec) {
  if (/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(spec)) return spec
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(cur)
  if (!m) throw new Error('Invalid current version: ' + cur)
  let [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (spec === 'major') return `${major + 1}.0.0`
  if (spec === 'minor') return `${major}.${minor + 1}.0`
  if (spec === 'patch') return `${major}.${minor}.${patch + 1}`
  throw new Error('Unknown version bump spec: ' + spec)
}

function readJson(rel) {
  return JSON.parse(readFileSync(join(ROOT, rel), 'utf8'))
}

function writeJson(rel, value) {
  writeFileSync(join(ROOT, rel), JSON.stringify(value, null, 2) + '\n', 'utf8')
}

function inlineSvgDataUrl(rel) {
  const svg = readFileSync(join(ROOT, rel))
  return 'data:image/svg+xml;base64,' + svg.toString('base64')
}

function buildIndexDocument(pkg, sha, prevVersions) {
  const existing = Array.isArray(prevVersions) ? prevVersions : []
  // Drop versions before package rename so DSH update checks stay consistent.
  const filtered = existing.filter((v) => v && v.version !== pkg.version)
  const entry = {
    version: pkg.version,
    publishTimestamp: Math.floor(Date.now() / 1000),
    source: {
      type: 'git',
      url: REPO_HTTPS,
      commit: sha,
    },
    engines: {
      dsh: (pkg.engines && pkg.engines.dsh) || '^0.3.0-rc.1 || ^0.4.0-rc.1',
    },
  }
  return {
    format: 1,
    title: {
      en: 'LLM Wiki & mem0 Memory Hub',
      zh: 'LLM Wiki + mem0 长期记忆中心',
    },
    description: {
      en: 'Markdown LLM Wiki (default) with optional mem0 vector backend, three-tier memory scopes, layered personas, and a sidebar manager for DeepSeek Harness.',
      zh: '默认本地 Markdown LLM Wiki、可选 mem0 向量后端，支持会话/项目/全局三层记忆隔离、分层人设注入与侧边栏百科和记忆管理面板。',
    },
    metadata: {
      categories: {
        memory: { title: { en: 'Memory & Persona', zh: '记忆与人设' } },
      },
      labels: {
        localFirst: { title: { en: 'Local Markdown & SQLite', zh: '本地 Markdown 存储' } },
        autoDistill: { title: { en: 'Auto Distill', zh: '自动提炼' } },
      },
    },
    plugins: [
      {
        name: pkg.name,
        title: {
          en: 'LLM Wiki & mem0 Long-Term Memory',
          zh: 'LLM Wiki + mem0 长期记忆',
        },
        description: {
          en: pkg.description,
          zh: 'Markdown LLM Wiki（默认）与可选 mem0 向量记忆，支持三层作用域隔离、主题百科与冲突合并、原文溯源、分层人设与侧边栏管理面板。',
        },
        icon: inlineSvgDataUrl('plugin/icon.svg'),
        author: 'wulvfeng',
        homepage: HOMEPAGE,
        repository: { url: REPO_HTTPS },
        metadata: {
          category: 'memory',
          keywords: ['llmwiki', 'wiki', 'mem0', 'memory', 'markdown', 'qdrant', 'persona', 'long-term-memory'],
          labels: ['localFirst', 'autoDistill'],
        },
        versions: [entry, ...filtered],
      },
    ],
  }
}

const args = process.argv.slice(2)
const shouldPush = args.includes('--push')
const indexOnly = args.includes('--index-only')
const targetArg = args.find((a) => !a.startsWith('--')) || 'patch'

const rootPkg = readJson('package.json')
const plugPkg = readJson('plugin/package.json')

if (!indexOnly) {
  const nextVer = bumpSemver(rootPkg.version, targetArg)
  rootPkg.version = nextVer
  plugPkg.version = nextVer
  writeJson('package.json', rootPkg)
  writeJson('plugin/package.json', plugPkg)
  git(['add', '-A'])
  git(['commit', '-m', `release: v${nextVer}`])
  console.log(`Committed release v${nextVer}`)
}

const codeSha = git(['rev-parse', 'HEAD'])
const currentPkg = readJson('package.json')
let prevVersions = []
if (existsSync(join(ROOT, 'index.json'))) {
  try {
    const oldIndex = readJson('index.json')
    const oldPlugin = oldIndex.plugins && oldIndex.plugins[0]
    if (oldPlugin && oldPlugin.name === currentPkg.name) {
      prevVersions = oldPlugin.versions || []
    }
  } catch (e) { void e }
}
const nextIndex = buildIndexDocument(currentPkg, codeSha, prevVersions)
writeJson('index.json', nextIndex)
git(['add', 'index.json'])
git(['commit', '-m', `chore: update market index for v${currentPkg.version}`])
console.log(`Updated index.json -> v${currentPkg.version} @ ${codeSha}`)

if (shouldPush) {
  git(['push', 'origin', 'master'])
  console.log('Pushed origin/master')
}
