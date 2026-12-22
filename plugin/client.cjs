window.__ModuleLoader__.load({id:"dsh-mem0-memory-hub",factory:(require)=>{var module={exports:{}};var exports=module.exports;
const React = require('react')
const h = React.createElement
const { useState, useEffect, useCallback, useMemo, useRef } = React

const NS = 'mem0'
const DICT = { zh: { panel: '记忆' }, en: { panel: 'Memory' } }
const STORE_KEY = 'dsh-mem0:open'
const CACHE_KEY = 'dsh-mem0:cache'

const C = {
  blue: '#4f80ff',
  blueLight: 'rgba(79, 128, 255, 0.12)',
  blueBorder: 'rgba(79, 128, 255, 0.32)',
  green: '#10b981',
  greenLight: 'rgba(16, 185, 129, 0.12)',
  amber: '#f59e0b',
  amberLight: 'rgba(245, 158, 11, 0.12)',
  red: '#ef4444',
  redLight: 'rgba(239, 68, 68, 0.12)',
  border: 'rgba(128, 128, 128, 0.14)',
  borderStrong: 'rgba(128, 128, 128, 0.24)',
  bgCard: 'rgba(128, 128, 128, 0.035)',
  shadowSm: '0 1px 3px rgba(0, 0, 0, 0.05)',
  shadowMd: '0 4px 12px rgba(0, 0, 0, 0.07)',
}

const S = {
  root: {
    display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, color: 'inherit',
    fontFamily: 'var(--dsw-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif)',
    WebkitFontSmoothing: 'antialiased',
  },
  head: {
    padding: '16px 20px 12px', display: 'flex', flexDirection: 'column', gap: '11px',
    borderBottom: '1px solid ' + C.border, background: 'rgba(128, 128, 128, 0.015)',
  },
  titleRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  title: { fontSize: '16px', fontWeight: 650, margin: 0, letterSpacing: '-0.02em', display: 'flex', alignItems: 'center', gap: '6px' },
  summary: { fontSize: '12px', opacity: 0.55, fontWeight: 400 },
  spacer: { flex: 1 },
  btn: {
    fontSize: '11.5px', padding: '4px 10px', borderRadius: '7px',
    border: '1px solid ' + C.borderStrong, background: 'rgba(128, 128, 128, 0.04)',
    color: 'inherit', cursor: 'pointer', opacity: 0.9, transition: 'all 0.15s ease',
    fontWeight: 500, boxShadow: C.shadowSm,
  },
  bar: {
    display: 'flex', height: '4px', borderRadius: '999px', overflow: 'hidden',
    background: 'rgba(128, 128, 128, 0.12)', boxShadow: 'inset 0 1px 2px rgba(0, 0, 0, 0.08)',
  },
  segB: { background: C.blue, transition: 'width 0.3s ease' },
  segG: { background: C.green, transition: 'width 0.3s ease' },
  segA: { background: C.amber, transition: 'width 0.3s ease' },
  tabs: {
    display: 'flex', gap: '3px', padding: '3px', borderRadius: '9px',
    background: 'rgba(128, 128, 128, 0.08)', border: '1px solid rgba(128, 128, 128, 0.06)', width: 'fit-content',
    alignItems: 'center',
  },
  tab: {
    fontSize: '12px', padding: '4px 12px', borderRadius: '7px', border: 'none',
    background: 'transparent', color: 'inherit', cursor: 'pointer', opacity: 0.65,
    fontWeight: 500, whiteSpace: 'nowrap', transition: 'all 0.15s ease',
  },
  tabOn: {
    background: 'var(--dsw-surface, rgba(255, 255, 255, 0.14))',
    opacity: 1, fontWeight: 600, boxShadow: '0 1px 4px rgba(0, 0, 0, 0.12)',
  },
  filters: { display: 'flex', gap: '8px', alignItems: 'center' },
  input: {
    flex: 1, minWidth: 0, fontSize: '12.5px', padding: '7px 11px', borderRadius: '8px',
    border: '1px solid ' + C.borderStrong, background: 'rgba(128, 128, 128, 0.04)',
    color: 'inherit', outline: 'none', transition: 'border-color 0.15s ease, box-shadow 0.15s ease',
  },
  select: {
    fontSize: '12px', padding: '7px 10px', borderRadius: '8px',
    border: '1px solid ' + C.borderStrong, background: 'rgba(128, 128, 128, 0.04)',
    color: 'inherit', maxWidth: '170px', outline: 'none', cursor: 'pointer',
    transition: 'border-color 0.15s ease',
  },
  body: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '14px 20px 28px' },
  groupHead: { display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 2px', cursor: 'pointer', userSelect: 'none' },
  chevron: { width: 12, fontSize: '9px', opacity: 0.5, transition: 'transform 150ms cubic-bezier(0.4, 0, 0.2, 1)', display: 'inline-block' },
  dot: { width: 7, height: 7, borderRadius: '50%', flex: 'none' },
  groupName: { fontSize: '13px', fontWeight: 650, letterSpacing: '-0.01em' },
  muted: { fontSize: '11px', opacity: 0.5 },
  pill: {
    fontSize: '10.5px', padding: '2px 8px', borderRadius: '999px',
    background: 'rgba(128, 128, 128, 0.1)', border: '1px solid rgba(128, 128, 128, 0.1)',
    opacity: 0.9, fontWeight: 500, letterSpacing: '0.02em',
  },
  card: {
    border: '1px solid ' + C.border, borderRadius: '12px', overflow: 'hidden',
    marginBottom: '14px', background: C.bgCard, boxShadow: C.shadowSm,
  },
  subHead: {
    display: 'flex', alignItems: 'center', gap: '8px', padding: '7px 14px',
    borderTop: '1px solid ' + C.border, fontSize: '11.5px', opacity: 0.85,
    cursor: 'pointer', userSelect: 'none', background: 'rgba(128, 128, 128, 0.04)', fontWeight: 550,
  },
  mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace', fontSize: '11px' },
  row: {
    padding: '10px 14px', borderTop: '1px solid ' + C.border, display: 'flex',
    flexDirection: 'column', gap: '6px', transition: 'background 0.12s ease',
  },
  text: { fontSize: '13px', lineHeight: 1.6, wordBreak: 'break-word', letterSpacing: '0.01em' },
  mark: { background: 'rgba(245, 158, 11, 0.28)', color: 'inherit', borderRadius: '3px', padding: '1px 3px' },
  meta: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px', opacity: 0.55, flexWrap: 'wrap' },
  actions: { display: 'flex', gap: '6px', justifyContent: 'flex-end', marginTop: '2px' },
  tiny: {
    fontSize: '11px', padding: '3px 8px', borderRadius: '6px',
    border: '1px solid ' + C.borderStrong, background: 'rgba(128, 128, 128, 0.04)',
    color: 'inherit', cursor: 'pointer', opacity: 0.9, fontWeight: 500,
    transition: 'all 0.15s ease',
  },
  danger: { borderColor: 'rgba(239, 68, 68, 0.45)', color: '#ef4444', background: 'rgba(239, 68, 68, 0.08)', opacity: 1 },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(270px, 1fr))', gap: '10px', paddingBottom: '6px' },
  gcard: {
    border: '1px solid ' + C.border, borderRadius: '12px', padding: '12px 14px',
    display: 'flex', flexDirection: 'column', gap: '8px', background: C.bgCard,
    boxShadow: C.shadowSm, transition: 'all 0.15s ease',
  },
  editor: {
    width: '100%', fontSize: '12.5px', lineHeight: 1.6, padding: '8px 10px',
    borderRadius: '8px', border: '1px solid ' + C.borderStrong, background: 'rgba(128, 128, 128, 0.05)',
    color: 'inherit', resize: 'vertical', minHeight: '58px', boxSizing: 'border-box', outline: 'none',
  },
  empty: { fontSize: '12.5px', opacity: 0.5, padding: '36px 2px', textAlign: 'center' },
  assistCard: {
    border: '1px solid ' + C.border, borderRadius: '12px', padding: '14px 16px',
    display: 'flex', flexDirection: 'column', gap: '8px', background: C.bgCard,
    boxShadow: C.shadowSm, transition: 'all 0.18s cubic-bezier(0.16, 1, 0.3, 1)',
  },
  memRow: {
    display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '8px 11px',
    border: '1px solid ' + C.border, borderRadius: '8px', background: 'rgba(128, 128, 128, 0.03)',
    transition: 'background 0.12s ease',
  },
  selBar: {
    position: 'sticky', top: 0, zIndex: 10, display: 'flex', alignItems: 'center', gap: '8px',
    padding: '9px 14px', marginBottom: '12px', borderRadius: '10px',
    border: '1px solid rgba(79, 128, 255, 0.35)', background: 'var(--dsw-alias-bg-overlay, #1c202a)',
    fontSize: '12px', fontWeight: 500, boxShadow: '0 4px 16px rgba(0, 0, 0, 0.18)',
  },
  overlay: {
    position: 'fixed', inset: 0, background: 'rgba(0, 0, 0, 0.65)', display: 'flex',
    alignItems: 'center', justifyContent: 'center', zIndex: 50,
  },
  modal: {
    width: 'min(660px, 92vw)', maxHeight: '88vh', overflow: 'hidden', display: 'flex',
    flexDirection: 'column', background: 'var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-base, #1e1f23))',
    color: 'inherit', border: '1px solid var(--dsw-alias-settings-card-stroke, rgba(255, 255, 255, 0.12))',
    borderRadius: '16px', boxShadow: '0 24px 80px rgba(0, 0, 0, 0.5), 0 4px 20px rgba(0, 0, 0, 0.25)',
  },
  modalHead: { display: 'flex', alignItems: 'center', gap: '8px', padding: '16px 22px', borderBottom: '1px solid ' + C.border },
  modalTitle: { margin: 0, fontSize: '15px', fontWeight: 650, letterSpacing: '-0.01em' },
  modalBody: { padding: '18px 22px 26px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '16px' },
  section: { display: 'flex', flexDirection: 'column', gap: '8px' },
  sectionTitle: { fontSize: '12.5px', fontWeight: 650, opacity: 0.95, letterSpacing: '0.01em', display: 'flex', alignItems: 'center', gap: '6px' },
  sectionRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  hint: { fontSize: '11.5px', opacity: 0.5, lineHeight: 1.5 },
  notice: { fontSize: '11.5px', color: C.green, fontWeight: 500 },
  check: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', cursor: 'pointer', userSelect: 'none' },
  divider: { height: '1px', background: 'rgba(128, 128, 128, 0.12)', margin: '4px 0' },
  selectWide: {
    width: '100%', fontSize: '12.5px', padding: '8px 12px', borderRadius: '8px',
    border: '1px solid ' + C.borderStrong, background: 'rgba(128, 128, 128, 0.04)',
    color: 'inherit', outline: 'none', cursor: 'pointer',
  },
  btnPrimary: {
    fontSize: '12px', padding: '6px 16px', borderRadius: '8px',
    border: '1px solid rgba(255, 255, 255, 0.15)', background: 'linear-gradient(135deg, #4f80ff 0%, #3a68e8 100%)',
    color: '#fff', cursor: 'pointer', fontWeight: 600, boxShadow: '0 2px 8px rgba(79, 128, 255, 0.3)',
    transition: 'all 0.15s ease',
  },
  textarea: {
    width: '100%', minHeight: '96px', fontSize: '12.5px', lineHeight: 1.6, padding: '10px 12px',
    borderRadius: '10px', border: '1px solid ' + C.borderStrong, background: 'rgba(128, 128, 128, 0.05)',
    color: 'inherit', resize: 'vertical', boxSizing: 'border-box', outline: 'none',
    transition: 'border-color 0.15s ease',
  },
}

function Icon() {
  return h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' },
    h('path', { d: 'M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z' }),
    h('path', { d: 'M4 7v10c0 1.7 3.6 3 8 3s8-1.3 8-3V7' }),
    h('path', { d: 'M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3' }))
}

function get(path) {
  return fetch('/mem0/api' + path).then(function (r) { return r.json() })
    .catch(function (e) { return { ok: false, error: String(e) } })
}
function post(path, body) {
  return fetch('/mem0/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(function (r) { return r.json() }).catch(function (e) { return { ok: false, error: String(e) } })
}

function loadOpen() {
  try {
    const raw = window.localStorage.getItem(STORE_KEY)
    return raw ? JSON.parse(raw) : {}
  } catch (error) { return {} }
}

function highlight(text, query) {
  const q = (query || '').trim()
  if (!q) return text
  const lower = String(text).toLowerCase()
  const needle = q.toLowerCase()
  const parts = []
  let index = 0
  let found = lower.indexOf(needle, index)
  let key = 0
  while (found !== -1) {
    if (found > index) parts.push(String(text).slice(index, found))
    parts.push(h('mark', { key: 'm' + key++, style: S.mark }, String(text).slice(found, found + needle.length)))
    index = found + needle.length
    found = lower.indexOf(needle, index)
  }
  if (index < String(text).length) parts.push(String(text).slice(index))
  return parts
}

function sessionLabel(item, titles) {
  const title = titles && titles[item.id]
  if (title) return title
  const when = item.modified ? new Date(item.modified * 1000) : null
  const stamp = when
    ? (when.getMonth() + 1) + '-' + String(when.getDate()).padStart(2, '0') + ' ' + String(when.getHours()).padStart(2, '0') + ':' + String(when.getMinutes()).padStart(2, '0')
    : ''
  const project = item.project || '未命名'
  return project + (stamp ? ' · ' + stamp : '')
}

function Row(props) {
  const row = props.row
  const editing = props.editingId === row.id
  const pending = props.pending === row.id
  return h('div', { style: S.row },
    h('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-start' } },
      h('input', {
        type: 'checkbox', checked: !!(props.selected && props.selected[row.id]), title: '选择',
        onChange: function () { props.onSelect(row.id) },
        style: { marginTop: '4px', cursor: 'pointer', accentColor: C.blue, width: '14px', height: '14px' },
      }),
      h('div', { style: { flex: 1, minWidth: 0 } },
      editing
      ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
          h('textarea', {
            style: S.editor, value: props.draft,
            onChange: function (e) { props.onDraft(e.target.value) },
          }),
          h('div', { style: S.actions },
            h('button', { style: S.tiny, onClick: props.onCancel }, '取消'),
            h('button', { style: S.tiny, onClick: props.onSave }, '保存')
          )
        )
      : h('div', { style: S.text }, highlight(row.memory, props.query))
      )
    ),
    editing ? null : h('div', { style: S.meta },
      h('span', null, row.source || '手动'),
      h('span', null, '·'),
      h('span', null, String(row.created_at || '').slice(0, 10)),
      row.scope ? h('span', { style: S.pill }, row.scope) : null
    ),
    editing ? null : h('div', { style: S.actions },
      props.onPage ? h('button', { style: S.tiny, onClick: function () { props.onPage(row.id) } }, '页面') : null,
      props.onTranscript ? h('button', { style: S.tiny, onClick: function () { props.onTranscript(row.id) } }, '原文') : null,
      h('button', { style: S.tiny, onClick: function () { props.onEdit(row) } }, '编辑'),
      h('button', {
        style: S.tiny,
        onClick: function () {
          try { navigator.clipboard.writeText(String(row.memory)) } catch (error) { void error }
        },
      }, '复制'),
      row.scope === 'session' ? h('button', { style: S.tiny, onClick: function () { props.onPromote(row.id, 'project') } }, '提升为项目级') : null,
      row.scope !== 'global' ? h('button', { style: S.tiny, onClick: function () { props.onPromote(row.id, 'global') } }, '提升为全局') : null,
      h('button', {
        style: S.tiny,
        onClick: function () { props.onAbout(row.id, row.about === 'agent' ? 'user' : 'agent') },
      }, row.about === 'agent' ? '转为关于我' : '记为笔记'),
      h('button', {
        style: pending ? Object.assign({}, S.tiny, S.danger) : S.tiny,
        onClick: function () { props.onRemove(row.id) },
      }, pending ? '确认删除？' : '删除')
    )
  )
}

function GlobalCard(props) {
  const row = props.row
  const editing = props.editingId === row.id
  return h('div', { style: S.gcard },
    h('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-start' } },
      h('input', {
        type: 'checkbox', checked: !!props.selected, title: '选择',
        onChange: function () { props.onSelect(row.id) },
        style: { marginTop: '4px', cursor: 'pointer', accentColor: C.blue, width: '14px', height: '14px' },
      }),
      h('div', { style: { flex: 1, minWidth: 0 } },
    editing
      ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
          h('textarea', {
            style: S.editor, value: props.draft,
            onChange: function (e) { props.onDraft(e.target.value) },
          }),
          h('div', { style: S.actions },
            h('button', { style: S.tiny, onClick: props.onCancel }, '取消'),
            h('button', { style: S.tiny, onClick: props.onSave }, '保存')
          )
        )
      : h('div', { style: S.text }, highlight(row.memory, props.query))
      )
    ),
    editing ? null : h('div', { style: S.meta }, h('span', null, row.source || '手动'), h('span', null, String(row.created_at || '').slice(0, 10))),
    editing ? null : h('div', { style: S.actions },
      h('button', { style: S.tiny, onClick: function () { props.onEdit(row) } }, '编辑'),
      h('button', {
        style: props.pending === row.id ? Object.assign({}, S.tiny, S.danger) : S.tiny,
        onClick: function () { props.onRemove(row.id) },
      }, props.pending === row.id ? '确认删除？' : '删除')
    )
  )
}

function AssistView(props) {
  const { cards, titles, project, currentSession, onConfigure } = props
  return h('div', null,
    h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '12px' } },
      h('span', { style: S.hint }, cards.length + ' 个定制助理 · 点击卡片即可编辑人设与专属记忆')
    ),
    h('div', { style: S.grid },
      cards.map(function (item) {
        const title = sessionLabel(item, titles)
        const total = item.userCount + item.agentCount
        const isCurrent = item.id === currentSession
        return h('div', {
          key: item.id,
          style: Object.assign({}, S.assistCard, { cursor: 'pointer', userSelect: 'none' }, isCurrent ? {
            borderColor: C.blueBorder,
            background: 'rgba(79, 128, 255, 0.04)',
            boxShadow: '0 2px 12px rgba(79, 128, 255, 0.08)'
          } : {}),
          onClick: function () { onConfigure(item.id) },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
            isCurrent
              ? h('span', { style: { width: 7, height: 7, borderRadius: '50%', background: C.green, boxShadow: '0 0 6px ' + C.green, flex: 'none' }, title: '当前会话' })
              : null,
            h('span', { style: { fontSize: '13px', fontWeight: 650, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', letterSpacing: '-0.01em' } }, title),
            h('span', { style: S.pill }, total + ' 条')
          ),
          h('div', { style: S.meta },
            h('span', { style: { opacity: 0.85, fontWeight: 500 } }, item.project || '未标注'),
            h('span', null, '·'),
            h('span', null, '我 ' + item.userCount),
            h('span', null, '·'),
            h('span', null, '助手 ' + item.agentCount)
          ),
          h('div', { style: {
            fontSize: '11.5px', opacity: 0.85, lineHeight: 1.5, minHeight: '26px',
            padding: '5px 8px', borderRadius: '6px',
            background: 'rgba(128, 128, 128, 0.05)',
            borderLeft: '2.5px solid ' + C.blue,
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
          } },
            '🎭 人设：' + item.personaHint
          ),
          h('div', { style: S.actions },
            h('button', {
              style: Object.assign({}, S.tiny, {
                padding: '4px 12px',
                fontWeight: 550,
                color: C.blue,
                borderColor: C.blueBorder,
                background: 'rgba(79, 128, 255, 0.06)'
              }),
              onClick: function (e) {
                e.stopPropagation()
                onConfigure(item.id)
              }
            }, '编辑人设')
          )
        )
      })
    )
  )
}

function SessionsView(props) {
  const { sessions, titles, counts, onIngest, ingesting, currentSession, onConfigure } = props
  const currentProject = (sessions.filter(function (item) { return item.id === currentSession })[0] || {}).project || ''
  const [project, setProject] = useState(currentProject)
  const byProject = {}
  for (const session of sessions) {
    const name = session.project || '未标注项目'
    if (!byProject[name]) byProject[name] = []
    byProject[name].push(session)
  }
  const allNames = Object.keys(byProject).sort(function (a, b) {
    const sum = function (list) { return list.reduce(function (n, s) { return n + s.count }, 0) }
    return sum(byProject[b]) - sum(byProject[a])
  })
  const names = project ? allNames.filter(function (name) { return name === project }) : allNames
  return h('div', null,
    h('div', { style: { display: 'flex', gap: '8px', marginBottom: '12px' } },
      h('select', {
        style: Object.assign({}, S.select, { maxWidth: '240px' }),
        value: project,
        onChange: function (e) { setProject(e.target.value) },
      },
        h('option', { value: '' }, '全部项目'),
        allNames.map(function (name) {
          return h('option', { key: name, value: name }, name + (name === currentProject ? '（当前）' : '') + '（' + byProject[name].length + '）')
        })
      ),
      h('span', { style: S.hint }, sessions.length + ' 个会话 · 点击可配置人设与记忆')
    ),
    names.map(function (name) {
      const list = byProject[name]
      return h('div', { key: name, style: { marginBottom: '14px' } },
        h('div', { style: S.groupHead },
          h('span', { style: Object.assign({}, S.dot, { background: C.green }) }),
          h('span', { style: S.groupName }, name),
          h('span', { style: S.pill }, list.length + ' 个会话 · ' + list.reduce(function (n, s) { return n + s.count }, 0) + ' 条记忆')
        ),
        h('div', { style: S.card },
          list.map(function (session, index) {
            const title = sessionLabel(session, titles)
            const when = new Date(session.modified * 1000)
            return h('div', {
              key: session.id,
              style: Object.assign({}, index === 0 ? Object.assign({}, S.row, { borderTop: 'none' }) : S.row, { cursor: 'pointer' }),
              onClick: function () { if (onConfigure) onConfigure(session.id) },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                session.live ? h('span', { style: { width: 6, height: 6, borderRadius: '50%', background: C.green, flex: 'none' }, title: '进行中' }) : null,
                h('span', { style: { fontSize: '12.5px', fontWeight: 560, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, title),
                h('span', { style: S.pill }, session.count + ' 条'),
                h('button', {
                  style: S.tiny,
                  onClick: function (e) {
                    e.stopPropagation()
                    if (onConfigure) onConfigure(session.id)
                  }
                }, '配置'),
                session.count === 0
                  ? h('button', {
                      style: S.tiny,
                      disabled: ingesting === session.id,
                      onClick: function (e) {
                        e.stopPropagation()
                        onIngest(session.id)
                      },
                    }, ingesting === session.id ? '提炼中…' : '立即提炼')
                  : null
              ),
              h('div', { style: S.meta },
                h('span', { style: S.mono }, session.id.replace('session-', '').slice(0, 12)),
                h('span', null, when.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }))
              )
            )
          })
        )
      )
    })
  )
}



/**
 * Build the /add request body for one scope.
 *
 * Kept as a pure function so the rules can be tested without a DOM:
 * - session: sends `session` only; the store derives the project from it.
 * - project: requires and sends `project`.
 * - global: sends neither - a global memory belongs to no project, and
 *   demanding one made the dialog unusable on an empty vault.
 */
function buildAddPayload(input) {
  const text = String((input && input.text) || '').trim()
  const scope = String((input && input.scope) || 'project')
  const about = String((input && input.about) || 'user')
  const project = String((input && input.project) || '')
  const session = String((input && input.session) || '')
  if (!text) return { error: '请先填写记忆内容' }
  if (scope === 'session') {
    if (!session) return { error: '没有可用的当前会话，请先打开一个会话，或改选「本项目」/「全局」' }
    return { payload: { text: text, scope: scope, about: about, session: session } }
  }
  if (scope === 'global') {
    return { payload: { text: text, scope: scope, about: about } }
  }
  if (!project) return { error: '请选择项目，或改选「全局」' }
  return { payload: { text: text, scope: scope, about: about, project: project } }
}

function AddDialog(props) {
  const [text, setText] = useState('')
  const [scope, setScope] = useState('project')
  const [about, setAbout] = useState('user')
  const [project, setProject] = useState(props.projects[0] || '')
  // Which session a "this session only" memory belongs to. Sent explicitly so
  // the store never has to guess from the live marker: with two sessions open
  // the guess could file the memory under the other one - or downgrade it to
  // a project-wide memory.
  const [session, setSession] = useState(props.currentSession || '')
  const [busy, setBusy] = useState(false)
  // Errors must be visible inside the dialog: the previous version only set a
  // parent state that nothing rendered, so a failure looked like a no-op.
  const [error, setError] = useState('')

  useEffect(function () {
    if (!session && props.currentSession) setSession(props.currentSession)
  }, [props.currentSession, session])

  const save = useCallback(function () {
    if (!text.trim()) return
    setError('')
    // Scope decides what the request may carry:
    //   session -> only the session; the store derives the project from it
    //   project -> requires and sends a project
    //   global  -> sends neither (it belongs to no project)
    const built = buildAddPayload({ text: text, scope: scope, about: about, project: project, session: session })
    if (built.error) {
      setError(built.error)
      return
    }
    const payload = built.payload
    setBusy(true)
    post('/add', payload).then(function (res) {
      setBusy(false)
      if (res && res.ok) {
        props.onSaved()
        props.onClose()
        return
      }
      const reason = (res && (res.error || (res.status ? 'HTTP ' + res.status : ''))) || '保存失败'
      setError(String(reason))
      if (props.onError) props.onError(String(reason))
    })
  }, [text, scope, about, project, session, props])

  return h('div', { style: S.overlay, onClick: function () { props.onClose() } },
    h('div', { style: Object.assign({}, S.modal, { width: 'min(520px, 92vw)' }), onClick: function (e) { e.stopPropagation() } },
      h('div', { style: S.modalHead },
        h('h3', { style: S.modalTitle }, '新建记忆'),
        h('span', { style: S.spacer }),
        h('button', { style: S.btn, onClick: function () { props.onClose() } }, '关闭')
      ),
      h('div', { style: S.modalBody },
        h('div', { style: S.section },
          h('textarea', {
            style: Object.assign({}, S.textarea, { minHeight: '110px' }),
            value: text,
            placeholder: '写一条值得长期记住的事实，例如：生产服务器是 10.110.62.106。',
            onChange: function (e) { setText(e.target.value) },
          })
        ),
        h('div', { style: S.section },
          h('div', { style: S.sectionRow },
            h('select', { style: S.select, value: scope, onChange: function (e) { setScope(e.target.value) } },
              h('option', { value: 'session' }, '仅本会话'),
              h('option', { value: 'project' }, '本项目'),
              h('option', { value: 'global' }, '全局')
            ),
            // Always offer a project when one is required: on an empty vault
            // props.projects is empty, and hiding the control left the user
            // unable to save a project-level memory at all.
            scope === 'project'
              ? (props.projects.length
                ? h('select', { style: S.select, value: project, onChange: function (e) { setProject(e.target.value) } },
                    props.projects.map(function (name) { return h('option', { key: name, value: name }, name) })
                  )
                : h('input', {
                    style: S.input, value: project, placeholder: '项目名，如 dsh-mem0-memory-hub',
                    onChange: function (e) { setProject(e.target.value) },
                  }))
              : null,
            h('select', { style: S.select, value: about, onChange: function (e) { setAbout(e.target.value) } },
              h('option', { value: 'user' }, '关于我'),
              h('option', { value: 'agent' }, '关于助手')
            )
          ),
          h('div', { style: S.hint }, '「关于助手」会原文入库，不经过提炼。'),
          scope === 'session'
            ? h('div', { style: S.hint }, session
                ? '这条记忆只属于当前会话，落盘时沿用该会话所在的项目。'
                : '当前没有打开中的会话，无法写入会话级记忆。')
            : null
        ),
        error
          ? h('div', {
              style: {
                fontSize: '12px', color: '#ef4444', lineHeight: 1.5,
                background: 'rgba(239, 68, 68, 0.08)', border: '1px solid rgba(239, 68, 68, 0.35)',
                borderRadius: '8px', padding: '8px 10px', wordBreak: 'break-word',
              },
            }, error)
          : null,
        h('div', { style: S.sectionRow },
          h('span', { style: S.spacer }),
          h('button', { style: S.btnPrimary, onClick: save }, busy ? '保存中…' : '保存')
        )
      )
    )
  )
}

function MemoryGroup(props) {
  const list = props.items
  return h('div', { style: S.section },
    h('div', { style: S.sectionRow },
      h('span', { style: S.sectionTitle }, props.title),
      h('span', { style: S.pill }, list.length + ' 条'),
      h('span', { style: S.hint }, props.hint)
    ),
    list.length
      ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '160px', overflowY: 'auto' } },
          list.map(function (item) {
            return h('div', { key: item.id, style: S.memRow },
              h('span', { style: { flex: 1, minWidth: 0, fontSize: '12px', lineHeight: 1.5, wordBreak: 'break-word' } }, item.memory),
              h('button', { style: S.tiny, onClick: function () { props.onRemove(item.id) } }, '✕')
            )
          })
        )
      : h('div', { style: S.hint }, '还没有'),
    h('div', { style: S.sectionRow },
      h('input', {
        style: Object.assign({}, S.textarea, { minHeight: '0', padding: '6px 9px', flex: 1 }),
        placeholder: props.placeholder,
        value: props.draft,
        onChange: function (e) { props.onDraft(e.target.value) },
        onKeyDown: function (e) { if (e.key === 'Enter') props.onAdd() },
      }),
      h('button', { style: S.btn, onClick: props.onAdd }, '添加')
    )
  )
}

function Settings(props) {
  const initialPreset = useMemo(function () {
    if (!props.initialSession) return null
    return props.sessions.filter(function (item) { return item.id === props.initialSession })[0] || null
  }, [props.initialSession, props.sessions])

  const [project, setProject] = useState((initialPreset && initialPreset.project) || (props.sessions[0] || {}).project || '')
  const [session, setSession] = useState(props.initialSession || (props.sessions[0] || {}).id || '')
  const [currentSession, setCurrentSession] = useState('')
  const [persona, setPersona] = useState('')
  const [instructions, setInstructions] = useState('')
  const [autoCapture, setAutoCapture] = useState(true)
  const [notice, setNotice] = useState('')
  const [globalPersona, setGlobalPersona] = useState('')
  const [showGlobal, setShowGlobal] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [showScope, setShowScope] = useState(false)
  const [gcNotice, setGcNotice] = useState('')
  const [memories, setMemories] = useState([])
  const [visible, setVisible] = useState({ project: [], global: [] })
  const [draftUser, setDraftUser] = useState('')
  const [draftAgent, setDraftAgent] = useState('')
  const [policy, setPolicy] = useState('delete')
  const [autoAgentNote, setAutoAgentNote] = useState(false)
  const [embed, setEmbed] = useState(null)
  const [embedBase, setEmbedBase] = useState('')
  const [embedModel, setEmbedModel] = useState('bge-m3')
  const [embedKey, setEmbedKey] = useState('')
  const [embedMsg, setEmbedMsg] = useState('')
  const [showEmbedForm, setShowEmbedForm] = useState(false)
  const [storage, setStorage] = useState(null)
  const [storageMsg, setStorageMsg] = useState('')
  const [migrating, setMigrating] = useState(false)
  const deletedMemories = useRef(new Set())

  const grouped = useMemo(function () {
    const map = {}
    for (const item of props.sessions) {
      const name = item.project || '未命名项目'
      if (!map[name]) map[name] = []
      map[name].push(item)
    }
    return Object.keys(map).sort().map(function (name) {
      return { name: name, items: map[name].sort(function (a, b) { return b.modified - a.modified }) }
    })
  }, [props.sessions])

  const activeGroup = grouped.filter(function (group) { return group.name === project })[0]
  const projectSessions = activeGroup ? activeGroup.items : []

  const loadEmbed = useCallback(function () {
    setEmbedMsg('检测中…')
    get('/embed/status').then(function (res) {
      if (!res) { setEmbedMsg('检测失败'); return }
      setEmbed(res)
      setEmbedMsg('')
      if (res.saved && res.saved.baseUrl) setEmbedBase(res.saved.baseUrl)
      if (res.saved && res.saved.model) setEmbedModel(res.saved.model)
    })
  }, [])

  const loadStorage = useCallback(function () {
    get('/storage').then(function (res) {
      if (res && res.ok) setStorage(res)
    })
  }, [])

  const wikiActive = !!(storage && storage.backend === 'wiki')

  useEffect(function () { loadEmbed() }, [loadEmbed])
  useEffect(function () { loadStorage() }, [loadStorage])

  const switchStorage = useCallback(function (backend) {
    if (backend === (storage && storage.backend)) return
    setStorageMsg('切换中…')
    post('/storage', { backend: backend }).then(function (res) {
      if (!res || !res.ok) { setStorageMsg((res && res.error) || '切换失败'); return }
      setStorage(res)
      setStorageMsg(backend === 'wiki' ? '已切换到 Markdown 记忆库' : '已切换到 mem0 向量库')
    })
  }, [storage])

  const runMigrate = useCallback(function () {
    setMigrating(true)
    setStorageMsg('迁移中…')
    post('/migrate', { force: true }).then(function (res) {
      setMigrating(false)
      if (!res || !res.ok) { setStorageMsg((res && res.error) || '迁移失败'); return }
      setStorageMsg('迁移完成：' + (res.migrated || 0) + ' 条已导入，跳过 ' + (res.skipped || 0) + ' 条')
      loadStorage()
    })
  }, [loadStorage])

  const saveEmbed = useCallback(function () {
    if (!embedBase) { setEmbedMsg('请填写接口地址'); return }
    setEmbedMsg('保存中…')
    post('/embed/config', { baseUrl: embedBase, model: embedModel, apiKey: embedKey }).then(function (res) {
      if (!res || !res.ok) { setEmbedMsg((res && res.error) || '保存失败'); return }
      setEmbedKey('')
      // Refresh the status without letting the transient "检测中" hide the outcome.
      get('/embed/status').then(function (next) {
        if (next) setEmbed(next)
        setEmbedMsg('已保存并生效')
      })
    })
  }, [embedBase, embedModel, embedKey])

  const loadSession = useCallback(function (id) {
    if (!id) return
    setNotice('')
    get('/session-config?session=' + encodeURIComponent(id)).then(function (res) {
      if (!res || !res.ok) return
      setPersona(res.persona || '')
      setInstructions(res.instructions || '')
      setAutoCapture(res.autoCapture !== false)
    })
  }, [])

  const loadMemories = useCallback(function (id) {
    if (!id) { setMemories([]); return }
    get('/list?session=' + encodeURIComponent(id) + '&limit=200').then(function (res) {
      if (res && res.ok) {
        setMemories((res.results || []).filter(function (m) { return !deletedMemories.current.has(m.id) }))
      }
    })
  }, [])

  const loadVisible = useCallback(function (projectName, sessionId) {
    if (!projectName) { setVisible({ project: [], global: [] }); return }
    Promise.all([
      get('/list?project=' + encodeURIComponent(projectName) + '&scope=project&limit=100'),
      get('/list?scope=global&limit=100'),
    ]).then(function (res) {
      const own = sessionId || ''
      setVisible({
        project: ((res[0] && res[0].ok && res[0].results) || []).filter(function (item) { return !own || item.session !== own }),
        global: (res[1] && res[1].ok && res[1].results) || [],
      })
    })
  }, [])

  useEffect(function () {
    if (props.initialSession) {
      const preset = props.sessions.filter(function (item) { return item.id === props.initialSession })[0]
      if (preset) {
        setProject(preset.project || '')
        setSession(preset.id)
      } else {
        setSession(props.initialSession)
      }
      return
    }
    get('/current').then(function (res) {
      if (!res || !res.ok || !res.session) return
      const target = props.sessions.filter(function (item) { return item.id === res.session })[0]
      if (!target) return
      setCurrentSession(target.id)
      setProject(target.project || '')
      setSession(target.id)
    })
  }, [])

  useEffect(function () {
    get('/settings').then(function (res) {
      if (!res || !res.ok) return
      setPolicy(res.policy || 'delete')
      setAutoAgentNote(res.autoAgentNote === true)
    })
    get('/persona?scope=global').then(function (res) {
      if (res && res.ok) setGlobalPersona(res.text || '')
    })
  }, [])

  useEffect(function () {
    if (!projectSessions.length) return
    const exists = projectSessions.some(function (item) { return item.id === session })
    if (!exists) setSession(projectSessions[0].id)
  }, [project, props.sessions])

  useEffect(function () {
    loadSession(session)
    loadMemories(session)
  }, [session, loadSession, loadMemories])

  useEffect(function () {
    if (!showScope || !session) return
    const picked = props.sessions.filter(function (item) { return item.id === session })[0]
    loadVisible(picked ? (picked.project || '') : '', session)
  }, [session, showScope, loadVisible, props.sessions])

  const save = useCallback(function () {
    if (!session) { setNotice('先选一个会话'); return }
    post('/session-config', {
      session: session, persona: persona, instructions: instructions, autoCapture: autoCapture,
    }).then(function (res) {
      setNotice(res && res.ok ? '已保存 · 下一步生效' : '保存失败')
      if (res && res.ok && props.onSaved) props.onSaved()
    })
  }, [session, persona, instructions, autoCapture, props])

  const changePolicy = useCallback(function (value) {
    setPolicy(value)
    post('/settings', { policy: value })
  }, [])

  const toggleAutoNote = useCallback(function (value) {
    setAutoAgentNote(value)
    post('/settings', { autoAgentNote: value })
  }, [])

  const runGc = useCallback(function () {
    setGcNotice('清理中…')
    post('/gc', {}).then(function (res) {
      setGcNotice(res && res.ok ? '已清理 ' + (res.deleted || 0) + ' 条' : '清理失败')
      if (res && res.ok && props.onSaved) props.onSaved()
    })
  }, [props])

  const saveGlobal = useCallback(function () {
    post('/persona', { scope: 'global', kind: 'persona', text: globalPersona }).then(function (res) {
      setNotice(res && res.ok ? '全局人设已保存' : '保存失败')
      if (res && res.ok && props.onSaved) props.onSaved()
    })
  }, [globalPersona, props])

  const addMemory = useCallback(function (about) {
    const text = (about === 'agent' ? draftAgent : draftUser).trim()
    if (!text || !session) return
    const target = props.sessions.filter(function (item) { return item.id === session })[0]
    post('/add', {
      text: text, scope: 'session', about: about, session: session,
      project: target ? (target.project || '') : '',
    }).then(function () {
      if (about === 'agent') setDraftAgent(''); else setDraftUser('')
      loadMemories(session)
      if (props.onSaved) props.onSaved()
    })
  }, [draftUser, draftAgent, session, loadMemories, props])

  const removeMemory = useCallback(function (id) {
    deletedMemories.current.add(id)
    setMemories(function (prev) { return prev.filter(function (m) { return m.id !== id }) })
    try {
      const raw = window.localStorage.getItem(CACHE_KEY)
      if (raw) {
        const doc = JSON.parse(raw)
        if (Array.isArray(doc.rows)) {
          doc.rows = doc.rows.filter(function (r) { return r.id !== id })
          window.localStorage.setItem(CACHE_KEY, JSON.stringify(doc))
        }
      }
    } catch (e) { void e }
    post('/delete', { ids: [id] }).then(function () {
      loadMemories(session)
      if (props.onSaved) props.onSaved()
    })
  }, [session, loadMemories, props])

  const label = function (item) {
    return sessionLabel(item, props.titles) + '（' + item.count + ' 条）'
  }

  const pickedSession = props.sessions.filter(function (item) { return item.id === session })[0]

  return h('div', { style: S.overlay, onClick: function () { props.onClose() } },
    h('div', { style: S.modal, onClick: function (e) { e.stopPropagation() } },
      h('div', { style: S.modalHead },
        h('h3', { style: S.modalTitle }, '设置'),
        h('span', { style: S.spacer }),
        h('button', { style: S.btn, onClick: function () { props.onClose() } }, '关闭')
      ),
      h('div', { style: S.modalBody },

        h('div', { style: S.section },
          h('div', { style: S.sectionTitle }, '会话'),
          h('div', { style: { display: 'flex', gap: '8px' } },
            h('select', {
              style: Object.assign({}, S.selectWide, { flex: '0 0 40%' }),
              value: project,
              onChange: function (e) { setProject(e.target.value) },
            },
              h('option', { value: '' }, '选择项目…'),
              grouped.map(function (group) {
                return h('option', { key: group.name, value: group.name }, group.name + '（' + group.items.length + '）')
              })
            ),
            h('select', {
              style: Object.assign({}, S.selectWide, { flex: 1 }),
              value: session,
              onChange: function (e) { setSession(e.target.value) },
            },
              h('option', { value: '' }, '选择会话…'),
              projectSessions.map(function (item) {
                return h('option', { key: item.id, value: item.id }, (item.id === currentSession ? '● ' : '') + label(item))
              })
            )
          ),
          pickedSession
            ? h('div', { style: S.hint },
                (pickedSession.id === currentSession ? '● 当前会话 · ' : '') +
                '上次活动 ' + new Date(pickedSession.modified * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) +
                ' · ' + pickedSession.count + ' 条记忆 · ' + sessionLabel(pickedSession, props.titles))
            : h('div', { style: S.hint }, '先选项目，再选会话')
        ),

        h('div', { style: S.section },
          h('div', { style: S.sectionTitle }, '人设'),
          h('textarea', {
            style: S.textarea, value: persona, placeholder: '这个会话里助手是谁、什么语气、边界在哪…',
            onChange: function (e) { setPersona(e.target.value) },
          })
        ),

        h('div', { style: S.section },
          h('div', { style: S.sectionTitle }, '指令'),
          h('textarea', {
            style: S.textarea, value: instructions, placeholder: '必须遵守的规则，例如：先给结论；只改我点名的文件…',
            onChange: function (e) { setInstructions(e.target.value) },
          })
        ),

        h('div', { style: S.sectionRow },
          notice ? h('span', { style: S.notice }, notice) : null,
          h('span', { style: S.spacer }),
          h('button', { style: S.btnPrimary, onClick: save }, '保存本会话')
        ),

        h('div', { style: S.divider }),

        h(MemoryGroup, {
          title: '关于我', hint: '这个助手对你的了解',
          items: memories.filter(function (item) { return (item.about || 'user') === 'user' }),
          draft: draftUser, onDraft: setDraftUser, onAdd: function () { addMemory('user') },
          onRemove: removeMemory, placeholder: '例如：我在做多模态检索，偏好 pnpm',
        }),

        h(MemoryGroup, {
          title: '关于它自己', hint: '它的笔记、决定、工作状态',
          items: memories.filter(function (item) { return item.about === 'agent' }),
          draft: draftAgent, onDraft: setDraftAgent, onAdd: function () { addMemory('agent') },
          onRemove: removeMemory, placeholder: '例如：先看参考文献再动笔',
        }),

        h('div', { style: S.divider }),

        h('div', { style: S.sectionRow, cursor: 'pointer', onClick: function () { setShowScope(!showScope) } },
          h('span', { style: S.sectionTitle }, '它还能看到'),
          h('span', { style: S.pill }, '项目 ' + visible.project.length),
          h('span', { style: S.pill }, '全局 ' + visible.global.length),
          h('span', { style: S.hint }, '其他会话与全局贡献的只读记忆'),
          h('span', { style: S.spacer }),
          h('span', { style: S.hint }, showScope ? '收起' : '展开')
        ),
        showScope
          ? h('div', { style: S.section },
              h('div', { style: S.hint }, '本项目（来自其他会话）'),
              visible.project.length
                ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '140px', overflowY: 'auto' } },
                    visible.project.map(function (item) {
                      return h('div', { key: item.id, style: S.memRow },
                        h('span', { style: { flex: 1, minWidth: 0, fontSize: '12px', lineHeight: 1.5, wordBreak: 'break-word' } }, item.memory),
                        h('span', { style: Object.assign({}, S.mono, { opacity: 0.4 }) }, (item.session || '').replace('session-', '').slice(0, 6))
                      )
                    })
                  )
                : h('div', { style: S.hint }, '没有'),
              h('div', { style: S.hint }, '全局'),
              visible.global.length
                ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '140px', overflowY: 'auto' } },
                    visible.global.map(function (item) {
                      return h('div', { key: item.id, style: S.memRow },
                        h('span', { style: { flex: 1, minWidth: 0, fontSize: '12px', lineHeight: 1.5, wordBreak: 'break-word' } }, item.memory)
                      )
                    })
                  )
                : h('div', { style: S.hint }, '没有')
            )
          : null,

        h('div', { style: S.divider }),

        h('div', { style: S.sectionRow, cursor: 'pointer', onClick: function () { setShowAdvanced(!showAdvanced) } },
          h('span', { style: S.sectionTitle }, '高级'),
          h('span', { style: S.hint }, '记忆自动提炼，通常不用改'),
          h('span', { style: S.spacer }),
          h('span', { style: S.hint }, showAdvanced ? '收起' : '展开')
        ),

        showAdvanced
          ? h('div', { style: S.section },
              h('div', { style: S.sectionRow },
                h('label', { style: S.check },
                  h('input', { type: 'checkbox', checked: autoCapture, onChange: function (e) { setAutoCapture(e.target.checked) } }),
                  '自动提炼这个会话'
                ),
                h('span', { style: S.spacer }),
                h('button', { style: S.btn, onClick: save }, '保存')
              ),
              h('div', { style: S.hint }, '关闭后 sweeper 和回填都会跳过这个会话；已有的记忆保留。'),

              h('div', { style: S.sectionRow },
                h('label', { style: S.check },
                  h('input', { type: 'checkbox', checked: autoAgentNote, onChange: function (e) { toggleAutoNote(e.target.checked) } }),
                  '每轮自动记一条工作笔记（写在「关于它自己」）'
                )
              ),
              h('div', { style: S.hint }, '不额外调用 LLM，笔记内容是每轮提问的前 80 字。'),

              h('div', { style: S.divider }),

              h('div', { style: S.sectionRow },
                h('span', { style: S.sectionTitle }, '会话删除后'),
                h('select', {
                  style: Object.assign({}, S.select, { maxWidth: '260px' }),
                  value: policy,
                  onChange: function (e) { changePolicy(e.target.value) },
                },
                  h('option', { value: 'delete' }, '删除会话级记忆（保留已提升的）'),
                  h('option', { value: 'delete-all' }, '全部删除（含已提升为项目的）'),
                  h('option', { value: 'promote' }, '自动提升为项目级（保留知识）'),
                  h('option', { value: 'keep' }, '保留不动（只隐藏会话）')
                )
              ),
              h('div', { style: S.hint }, '检测到会话被删除/归档后，按这个策略处理它的会话级记忆。'),

              h('div', { style: S.divider }),

              h('div', { style: S.sectionRow },
                h('span', { style: S.sectionTitle }, '存储后端'),
                h('span', { style: S.muted }, storage
                  ? (wikiActive
                    ? 'Markdown 记忆库 · 全文检索，无需向量化 · ' + ((storage.stats || {}).total || 0) + ' 条'
                    : 'mem0 · Qdrant 向量库 · 语义检索')
                  : '读取中…'),
                h('span', { style: S.spacer }),
                h('button', {
                  style: Object.assign({}, S.btn, wikiActive ? {} : S.btnPrimary),
                  onClick: function () { switchStorage('wiki') },
                }, 'Markdown 记忆库'),
                h('button', {
                  style: Object.assign({}, S.btn, wikiActive ? S.btnPrimary : {}),
                  onClick: function () { switchStorage('mem0') },
                }, 'mem0 向量库')
              ),
              h('div', { style: S.hint }, wikiActive
                ? '每条记忆是一个 Markdown 文件，可以直接用编辑器打开、用 git 管理；检索走 SQLite FTS5 全文索引，中文按子串匹配，不需要 embedding 接口。'
                : 'mem0 后端把记忆写进本地 Qdrant，写入和检索都要调用一次 embedding 接口，需要下面「向量化」可用。'),
              wikiActive
                ? h('div', { style: S.sectionRow },
                    h('span', { style: Object.assign({}, S.hint, { flex: 1 }) }, storage && storage.vault ? '目录：' + storage.vault : ''),
                    (storage && storage.migration && storage.migration.migrated)
                      ? h('span', { style: S.muted }, '已从 mem0 迁移 ' + storage.migration.migrated + ' 条')
                      : null,
                    h('button', { style: S.btn, disabled: migrating, onClick: runMigrate }, migrating ? '迁移中…' : '从 mem0 导入记忆')
                  )
                : null,
              storageMsg ? h('div', { style: S.hint }, storageMsg) : null,

              h('div', { style: S.divider }),

              h('div', { style: S.sectionRow },
                h('span', { style: S.sectionTitle }, '向量化（Embedding）'),
                h('span', { style: S.muted }, embed === null
                  ? '检测中…'
                  : (embed.ok
                    ? '已就绪 · ' + ((function () { const w = (embed.candidates || []).filter(function (c) { return c.ok })[0] || {}; return (w.provider || '') + ' · ' + embed.model + ' · ' + (w.dims || '?') + ' 维' })())
                    : (wikiActive ? '当前后端不需要（仅 mem0 使用）' : '不可用，记忆无法写入'))),
                h('span', { style: S.spacer }),
                h('button', { style: S.btn, onClick: function () { setShowEmbedForm(!showEmbedForm) } }, showEmbedForm ? '收起' : '修改'),
                h('button', { style: S.btn, onClick: loadEmbed }, '重新检测')
              ),
              embed && (!embed.ok || showEmbedForm)
                ? h('div', { style: S.section },
                    h('div', { style: S.hint }, '记忆写入前必须先做向量化。当前对话网关不提供 /v1/embeddings，请填一个支持它的地址（例如本地 Ollama：http://127.0.0.1:11434/v1，模型 bge-m3）。'),
                    h('input', {
                      style: S.input, value: embedBase, placeholder: '接口地址，如 http://127.0.0.1:11434/v1',
                      onChange: function (e) { setEmbedBase(e.target.value) },
                    }),
                    h('input', {
                      style: S.input, value: embedModel, placeholder: '模型名，如 bge-m3',
                      onChange: function (e) { setEmbedModel(e.target.value) },
                    }),
                    h('input', {
                      style: S.input, type: 'password', value: embedKey, placeholder: 'API Key（留空则用 DSH 已保存的凭据）',
                      onChange: function (e) { setEmbedKey(e.target.value) },
                    }),
                    h('div', { style: S.sectionRow },
                      h('span', { style: S.hint }, embedMsg),
                      h('span', { style: S.spacer }),
                      h('button', { style: S.btn, onClick: saveEmbed }, '保存并生效')
                    )
                  )
                : (embedMsg ? h('div', { style: S.hint }, embedMsg) : null),

              h('div', { style: S.divider }),

              h('div', { style: S.sectionRow },
                h('span', { style: S.sectionTitle }, '清理'),
                h('span', { style: S.hint }, '已删除/归档会话的会话级记忆'),
                h('span', { style: S.spacer }),
                h('button', { style: S.btn, onClick: runGc }, gcNotice || '立即清理')
              ),

              h('div', { style: S.divider }),

              h('div', { style: S.sectionRow },
                h('span', { style: S.sectionTitle }, '同步'),
                h('span', { style: S.muted }, props.backfill.state === 'running'
                  ? '回填中 · ' + (props.backfill.doneSessions || 0) + '/' + (props.backfill.sessions || '?') + ' 会话 · ' + (props.backfill.turns || 0) + ' 轮'
                  : '未在回填'),
                h('span', { style: S.spacer }),
                props.backfill.state === 'running'
                  ? h('button', { style: Object.assign({}, S.btn, S.danger), onClick: props.onStop }, '停止')
                  : h('button', { style: S.btn, onClick: props.onStart }, '开始全量回填')
              ),
              h('div', { style: S.hint }, '把所有历史会话里未处理的轮次提炼成记忆，后台运行，可随时停止。'),

              h('div', { style: S.divider }),

              h('div', { style: S.sectionRow, cursor: 'pointer', onClick: function () { setShowGlobal(!showGlobal) } },
                h('span', { style: S.sectionTitle }, '全局默认人设'),
                h('span', { style: S.hint }, '所有新会话都会带上'),
                h('span', { style: S.spacer }),
                h('span', { style: S.hint }, showGlobal ? '收起' : '展开')
              ),
              showGlobal
                ? h('div', { style: S.section },
                    h('textarea', {
                      style: S.textarea, value: globalPersona, placeholder: '跨项目通用的人设…',
                      onChange: function (e) { setGlobalPersona(e.target.value) },
                    }),
                    h('div', { style: S.sectionRow },
                      h('span', { style: S.spacer }),
                      h('button', { style: S.btn, onClick: saveGlobal }, '保存全局人设')
                    )
                  )
                : null
            )
          : null
      )
    )
  )
}

/**
 * Raw conversation viewer. Two modes: provenance for one memory (the turn it
 * was distilled from) and a free search over the transcript index. The
 * transcripts themselves live in DSH's session logs; this reads the index.
 */
function TranscriptView(props) {
  const [turns, setTurns] = useState([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [memory, setMemory] = useState(null)

  const load = useCallback(function (q) {
    setLoading(true)
    setError('')
    if (props.memoryId) {
      get('/provenance?id=' + encodeURIComponent(props.memoryId)).then(function (res) {
        setLoading(false)
        if (!res || !res.ok) { setError((res && res.error) || '读取失败'); return }
        setMemory(res.memory || null)
        setTurns(res.turns || [])
      })
      return
    }
    get('/transcript?limit=40' + (q ? '&q=' + encodeURIComponent(q) : '')).then(function (res) {
      setLoading(false)
      if (!res || !res.ok) { setError((res && res.error) || '读取失败'); return }
      setTurns(res.results || [])
    })
  }, [props.memoryId])

  useEffect(function () { load('') }, [load])

  const turnCard = function (turn) {
    return h('div', { key: turn.id || turn.turn, style: Object.assign({}, S.gcard, { marginBottom: '10px' }) },
      h('div', { style: S.meta },
        h('span', { style: S.pill }, '第 ' + turn.turn + ' 轮'),
        turn.project ? h('span', { style: S.pill }, turn.project) : null,
        h('span', null, String(turn.created_at || '').slice(0, 19)),
        h('span', { style: S.spacer }),
        h('span', { style: S.muted }, '来自 ' + (turn.source || '对话'))
      ),
      h('div', { style: Object.assign({}, S.text, { fontSize: '12.5px' }) },
        h('strong', null, '👤 用户：'), ' ' + String(turn.user || '（空）')),
      h('div', { style: Object.assign({}, S.text, { fontSize: '12.5px', opacity: 0.85 }) },
        h('strong', null, '🤖 助手：'), ' ' + String(turn.assistant || '（空）'))
    )
  }

  return h('div', { style: S.overlay, onClick: function (e) { if (e.target === e.currentTarget) props.onClose() } },
    h('div', { style: S.modal },
      h('div', { style: S.modalHead },
        h('h3', { style: S.modalTitle }, props.memoryId ? '这条记忆的原始对话' : '原始对话'),
        h('span', { style: S.spacer }),
        h('button', { style: S.btn, onClick: props.onClose }, '关闭')
      ),
      h('div', { style: S.modalBody },
        memory
          ? h('div', { style: S.section },
              h('div', { style: S.sectionTitle }, memory.memory),
              h('div', { style: S.meta },
                h('span', { style: S.pill }, memory.metadata.scope),
                memory.metadata.project ? h('span', { style: S.pill }, memory.metadata.project) : null,
                h('span', null, '来源 ' + (memory.metadata.source || '手动')),
                String(memory.created_at || '') ? h('span', null, String(memory.created_at).slice(0, 19)) : null
              )
            )
          : null,
        props.memoryId
          ? null
          : h('div', { style: S.sectionRow },
              h('input', {
                style: S.input, value: query, placeholder: '🔍 搜索原始对话…',
                onChange: function (e) { setQuery(e.target.value) },
                onKeyDown: function (e) { if (e.key === 'Enter') load(query) },
              }),
              h('button', { style: S.btn, onClick: function () { load(query) } }, '搜索')
            ),
        error ? h('div', { style: { fontSize: '12px', color: C.red } }, error) : null,
        loading ? h('div', { style: S.empty }, '加载中…') : null,
        (!loading && !error && turns.length === 0)
          ? h('div', { style: S.empty },
              props.memoryId
                ? '这条记忆没有关联的原始对话（手动写入或不是从对话提炼的）'
                : '还没有索引到对话。开启自动提炼后，每轮结束会记录一条。')
          : null,
        turns.map(turnCard)
      )
    )
  )
}

/**
 * Wiki page inspector: the raw Markdown of one memory plus its outgoing
 * [[links]] and backlinks. This is the part a vector store cannot offer -
 * memories are files, and the links between them are browsable.
 */
function PageView(props) {
  const [page, setPage] = useState(null)
  const [graph, setGraph] = useState(null)
  const [health, setHealth] = useState(null)
  const [error, setError] = useState('')

  useEffect(function () {
    setPage(null)
    setGraph(null)
    setHealth(null)
    get('/wiki/page?id=' + encodeURIComponent(props.id)).then(function (res) {
      if (!res || !res.ok) { setError((res && res.error) || '读取失败'); return }
      setError('')
      setPage(res)
    })
    get('/wiki/graph?id=' + encodeURIComponent(props.id)).then(function (res) {
      if (res && res.ok) setGraph(res)
    })
    get('/wiki/health').then(function (res) {
      if (res && res.ok) setHealth(res)
    })
  }, [props.id])

  const [queries, setQueries] = useState([])
  const [cache, setCache] = useState(null)
  useEffect(function () {
    get('/queries?limit=10').then(function (res) {
      if (res && res.ok) setQueries(res.results || [])
    })
    get('/cache').then(function (res) {
      if (res && res.ok) setCache(res)
    })
  }, [])

  return h('div', { style: S.overlay, onClick: function (e) { if (e.target === e.currentTarget) props.onClose() } },
    h('div', { style: S.modal },
      h('div', { style: S.modalHead },
        h('h3', { style: S.modalTitle }, '记忆页面'),
        h('span', { style: S.hint }, page ? String(page.path || '').split(/[\\/]/).slice(-3).join(' / ') : ''),
        h('span', { style: S.spacer }),
        h('button', { style: S.btn, onClick: props.onClose }, '关闭')
      ),
      h('div', { style: S.modalBody },
        error ? h('div', { style: { fontSize: '12px', color: C.red } }, error) : null,
        page && page.page
          ? h('div', { style: S.section },
              h('div', { style: S.sectionTitle }, page.page.memory),
              h('div', { style: S.meta },
                h('span', { style: S.pill }, page.page.metadata.scope),
                page.page.metadata.project ? h('span', { style: S.pill }, page.page.metadata.project) : null,
                h('span', { style: S.pill }, page.page.metadata.about === 'agent' ? '助手笔记' : '关于我'),
                h('span', null, String(page.page.created_at || '').slice(0, 19))
              )
            )
          : null,
        page && page.markdown
          ? h('div', { style: S.section },
              h('div', { style: S.sectionTitle }, 'Markdown 原文'),
              h('pre', {
                style: Object.assign({}, S.editor, {
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                  fontSize: '11.5px', whiteSpace: 'pre-wrap', minHeight: '140px', margin: 0,
                }),
              }, page.markdown),
              h('div', { style: S.sectionRow },
                h('span', { style: S.spacer }),
                h('button', {
                  style: S.btn,
                  onClick: function () { try { navigator.clipboard.writeText(page.markdown) } catch (error) { void error } },
                }, '复制原文')
              )
            )
          : null,
        graph
          ? h('div', { style: S.section },
              h('div', { style: S.sectionTitle }, '链接'),
              h('div', { style: S.hint }, (graph.links || []).length
                ? '此页面指向：' + graph.links.join('、')
                : '此页面没有 [[双链]]。在记忆正文里写 [[目标]] 就能把两条记忆连起来。'),
              h('div', { style: S.hint }, (graph.backlinks || []).length
                ? '被这些记忆引用：'
                : '还没有其他记忆引用它。'),
              (graph.backlinks || []).map(function (item) {
                return h('div', { style: S.memRow, key: item.id },
                  h('span', { style: Object.assign({}, S.dot, { background: C.blue, marginTop: '6px' }) }),
                  h('span', { style: Object.assign({}, S.text, { fontSize: '12.5px', flex: 1 }) }, item.memory)
                )
              })
            )
          : null,
        health
          ? h('div', { style: S.section },
              h('div', { style: S.sectionTitle }, '记忆库健康'),
              h('div', { style: S.hint },
                (health.total || 0) + ' 个页面 · 有效链接 ' + (health.edges || 0) +
                ' 条 · 断链 ' + (health.deadLinks || []).length +
                ' 处 · 孤立页面 ' + (health.orphans || []).length + ' 个'),
              (health.deadLinks || []).length
                ? h('div', { style: S.hint }, '断链目标：' + health.deadLinks.map(function (d) { return d.target }).join('、'))
                : null,
              cache
                ? h('div', { style: S.hint },
                    '检索缓存 ' + cache.size + '/' + cache.maxsize + ' 条 · 命中率 ' +
                    (Math.round((cache.hitRate || 0) * 100)) + '%')
                : null
            )
          : null,
        queries && queries.length
          ? h('div', { style: S.section },
              h('div', { style: S.sectionTitle }, '保存的问答'),
              queries.map(function (item) {
                return h('div', { style: S.memRow, key: item.id },
                  h('span', { style: Object.assign({}, S.dot, { background: C.amber, marginTop: '6px' }) }),
                  h('div', { style: { flex: 1, minWidth: 0 } },
                    h('div', { style: S.text }, item.question),
                    h('div', { style: S.meta }, String(item.created_at || '').slice(0, 19))
                  )
                )
              })
            )
          : null
      )
    )
  )
}

function MemoryPanel() {
  const [rows, setRows] = useState([])
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState('all')
  const [project, setProject] = useState('')
  const [pending, setPending] = useState('')
  const [editingId, setEditingId] = useState('')
  const [draft, setDraft] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(loadOpen)
  const [titles, setTitles] = useState({})
  const [sessions, setSessions] = useState([])
  const [ingesting, setIngesting] = useState('')
  const [backfill, setBackfill] = useState({ state: 'idle' })
  const [showSettings, setShowSettings] = useState(false)
  const [settingsFor, setSettingsFor] = useState('')
  const [selected, setSelected] = useState({})
  const [currentSession, setCurrentSession] = useState('')
  const [showAdd, setShowAdd] = useState(false)
  const [addError, setAddError] = useState('')
  const [about, setAbout] = useState('all')
  const [storage, setStorage] = useState(null)
  const [pageFor, setPageFor] = useState('')
  const [transcriptFor, setTranscriptFor] = useState(null)
  const initialized = useRef(false)
  const deletedSet = useRef(new Set())
  const pendingPatches = useRef(new Map())

  const retries = useRef(0)

  const loadStorage = useCallback(function () {
    get('/storage').then(function (res) {
      if (res && res.ok) setStorage(res)
    })
  }, [])

  useEffect(function () { loadStorage() }, [loadStorage])

  const wikiActive = !!(storage && storage.backend === 'wiki')

  const load = useCallback(function (silent) {
    if (!silent) setLoading(true)
    setError('')
    get('/panel').then(function (res) {
      if (!res || !res.ok) { setError((res && res.error) || '加载失败'); return }
      if (res.stale && retries.current < 3) {
        retries.current += 1
        setTimeout(function () { load(true) }, 1500)
      } else if (!res.stale) {
        retries.current = 0
      }
      const now = Date.now()
      const allRows = (res.results || []).filter(function (r) {
        return !deletedSet.current.has(r.id)
      }).map(function (r) {
        const p = pendingPatches.current.get(r.id)
        if (p) {
          if (now > p.expire) {
            pendingPatches.current.delete(r.id)
          } else {
            return Object.assign({}, r, p.patch)
          }
        }
        return r
      })
      setRows(allRows)
      setSessions(res.sessions || [])
      if (res.titles) setTitles(res.titles)
      try {
        window.localStorage.setItem(CACHE_KEY, JSON.stringify({
          rows: allRows, sessions: res.sessions || [], titles: res.titles || {},
        }))
      } catch (error) { void error }
      const known = res.titles || {}
      const unknownSet = {}
      for (const item of res.sessions || []) {
        if (item.modified > 0 && !known[item.id]) unknownSet[item.id] = 1
      }
      for (const row of res.results || []) {
        if (row.session && !known[row.session]) unknownSet[row.session] = 1
      }
      const unknown = Object.keys(unknownSet).slice(0, 30)
      if (unknown.length) {
        get('/titles?ids=' + encodeURIComponent(unknown.join(','))).then(function (extra) {
          if (extra && extra.ok && extra.titles) {
            setTitles(function (prev) { return Object.assign({}, prev, extra.titles) })
          }
        })
      }
    }).finally(function () { if (!silent) setLoading(false) })
  }, [])

  useEffect(function () {
    try {
      const raw = window.localStorage.getItem(CACHE_KEY)
      if (!raw) return
      const doc = JSON.parse(raw)
      const now = Date.now()
      if (Array.isArray(doc.rows) && doc.rows.length) {
        setRows(doc.rows.filter(function (r) {
          return !deletedSet.current.has(r.id)
        }).map(function (r) {
          const p = pendingPatches.current.get(r.id)
          return (p && now <= p.expire) ? Object.assign({}, r, p.patch) : r
        }))
      }
      if (Array.isArray(doc.sessions) && doc.sessions.length) setSessions(doc.sessions)
      if (doc.titles) setTitles(doc.titles)
    } catch (error) { void error }
  }, [])

  useEffect(function () { load() }, [load])

  useEffect(function () {
    const tick = function () {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      load(true)
    }
    const timer = setInterval(tick, 5000)
    return function () { clearInterval(timer) }
  }, [load])

  useEffect(function () {
    get('/current').then(function (res) { if (res && res.ok && res.session) setCurrentSession(res.session) })
  }, [])

  useEffect(function () {
    get('/backfill/status').then(function (res) {
      if (res && res.ok && res.state === 'running') setBackfill(res)
    })
  }, [])

  useEffect(function () {
    try { window.localStorage.setItem(STORE_KEY, JSON.stringify(open)) } catch (error) { void error }
  }, [open])

  useEffect(function () {
    if (backfill.state !== 'running') return
    const timer = setInterval(function () {
      get('/backfill/status').then(function (res) {
        if (!res || !res.ok) return
        setBackfill(res)
        if (res.state !== 'running') {
          clearInterval(timer)
          load()
        }
      })
    }, 3000)
    return function () { clearInterval(timer) }
  }, [backfill.state, load])

  const startBackfill = useCallback(function () {
    post('/backfill', {}).then(function () {
      setBackfill({ state: 'running', sessions: 0, doneSessions: 0, turns: 0 })
    })
  }, [])

  const stopBackfill = useCallback(function () {
    post('/backfill/stop', {}).then(function () {})
  }, [])

  const isOpen = useCallback(function (key, fallback) {
    return open[key] === undefined ? fallback : open[key]
  }, [open])

  const toggle = useCallback(function (key, fallback) {
    setOpen(function (previous) {
      const current = previous[key] === undefined ? fallback : previous[key]
      const next = Object.assign({}, previous)
      next[key] = !current
      return next
    })
  }, [])

  const expandAll = useCallback(function (keys) {
    const next = Object.assign({}, open)
    for (const key of keys) next[key] = true
    setOpen(next)
  }, [open])

  const collapseAll = useCallback(function (keys) {
    const next = Object.assign({}, open)
    for (const key of keys) next[key] = false
    setOpen(next)
  }, [open])

  const filtered = useMemo(function () {
    const q = query.trim().toLowerCase()
    return rows.filter(function (row) {
      if (about !== 'all' && (row.about || 'user') !== about) return false
      if (project && (row.project || '') !== project) return false
      if (q && String(row.memory || '').toLowerCase().indexOf(q) === -1) return false
      return true
    })
  }, [rows, project, query, about])

  const counts = useMemo(function () {
    const out = { all: rows.length, global: 0, project: 0, session: 0 }
    for (const row of rows) {
      const key = row.scope || 'project'
      if (out[key] !== undefined) out[key] += 1
    }
    return out
  }, [rows])

  const tree = useMemo(function () {
    const byDate = function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')) }
    const globals = []
    const projects = {}
    for (const row of filtered) {
      const name = row.project || '未标注项目'
      if (row.scope === 'global') { globals.push(row); continue }
      if (!projects[name]) projects[name] = { name: name, level: [], sessions: {} }
      if (row.scope === 'session') {
        const sid = (row.session || '未知会话')
        if (!projects[name].sessions[sid]) projects[name].sessions[sid] = []
        projects[name].sessions[sid].push(row)
      } else {
        projects[name].level.push(row)
      }
    }
    const projectList = Object.keys(projects).map(function (name) {
      const p = projects[name]
      p.level.sort(byDate)
      p.sessionList = Object.keys(p.sessions).map(function (sid) {
        return { id: sid, items: p.sessions[sid].sort(byDate) }
      }).sort(function (a, b) { return b.items.length - a.items.length })
      p.count = p.level.length + p.sessionList.reduce(function (n, s) { return n + s.items.length }, 0)
      return p
    }).sort(function (a, b) { return b.count - a.count })
    globals.sort(byDate)
    return { globals: globals, projects: projectList }
  }, [filtered])

  const sessionMap = useMemo(function () {
    const map = {}
    for (const item of sessions) {
      if (item && item.id) map[item.id] = item
    }
    return map
  }, [sessions])

  const totalConfiguredAssists = useMemo(function () {
    return sessions.filter(function (item) {
      return Boolean(item.personaHint && item.personaHint.trim())
    }).length
  }, [sessions])

  const assistCards = useMemo(function () {
    const stats = {}
    for (const row of rows) {
      if (!row.session) continue
      const cell = stats[row.session] || (stats[row.session] = { user: 0, agent: 0 })
      if (row.about === 'agent') cell.agent += 1
      else cell.user += 1
    }
    const q = query.trim().toLowerCase()
    const list = sessions
      .filter(function (item) {
        const hasPersona = Boolean(item.personaHint && item.personaHint.trim())
        if (!hasPersona) return false
        if (project && (item.project || '') !== project) return false
        const cell = stats[item.id] || { user: 0, agent: 0 }
        if (about === 'user' && cell.user === 0 && cell.agent > 0) return false
        if (about === 'agent' && cell.agent === 0 && cell.user > 0) return false
        if (q) {
          const t = String(titles[item.id] || '').toLowerCase()
          const p = String(item.project || '').toLowerCase()
          const hint = String(item.personaHint || '').toLowerCase()
          if (t.indexOf(q) === -1 && p.indexOf(q) === -1 && hint.indexOf(q) === -1) return false
        }
        return true
      })
      .map(function (item) {
        const cell = stats[item.id] || { user: 0, agent: 0 }
        return Object.assign({}, item, { userCount: cell.user, agentCount: cell.agent })
      })
    list.sort(function (a, b) {
      if (a.id === currentSession) return -1
      if (b.id === currentSession) return 1
      return (b.modified || 0) - (a.modified || 0)
    })
    return list
  }, [rows, sessions, project, currentSession, query, about, titles])

  const projectNames = useMemo(function () {
    const names = {}
    // Memory rows are the primary source, but a brand-new vault has none while
    // its sessions still belong to real projects. Include those so a project
    // can be chosen before the first memory exists.
    for (const row of rows) if (row.project) names[row.project] = (names[row.project] || 0) + 1000
    for (const item of sessions) {
      if (item && item.project) names[item.project] = (names[item.project] || 0) + 1
    }
    return Object.keys(names).sort(function (a, b) { return names[b] - names[a] })
  }, [rows, sessions])

  const allKeys = useMemo(function () {
    const keys = tree.globals.length ? ['global'] : []
    for (const p of tree.projects) {
      keys.push('p:' + p.name)
      if (p.level.length) keys.push('pl:' + p.name)
      for (const s of p.sessionList) keys.push('s:' + p.name + ':' + s.id)
    }
    return keys
  }, [tree])

  useEffect(function () {
    if (initialized.current || rows.length === 0) return
    initialized.current = true
    const next = Object.assign({}, open)
    if (next.global === undefined) next.global = true
    tree.projects.forEach(function (p, index) {
      const key = 'p:' + p.name
      if (next[key] === undefined) next[key] = index === 0
      if (next['pl:' + p.name] === undefined) next['pl:' + p.name] = true
      p.sessionList.forEach(function (s, sIndex) {
        const sk = 's:' + p.name + ':' + s.id
        if (next[sk] === undefined) next[sk] = sIndex === 0
      })
    })
    setOpen(next)
  }, [rows.length, tree])

  const ingest = useCallback(function (sessionId) {
    setIngesting(sessionId)
    post('/ingest', { session: sessionId, maxTurns: 5 }).then(function () {
      setIngesting('')
      load()
    })
  }, [load])

  const toggleSelect = useCallback(function (id) {
    setSelected(function (prev) {
      const next = Object.assign({}, prev)
      if (next[id]) delete next[id]
      else next[id] = true
      return next
    })
  }, [])

  const clearSelection = useCallback(function () { setSelected({}) }, [])

  const runBatch = useCallback(function (action) {
    const ids = Object.keys(selected)
    if (!ids.length) return
    const idSet = new Set(ids)
    if (action === 'delete') {
      ids.forEach(function (id) { deletedSet.current.add(id) })
      setRows(function (prev) { return prev.filter(function (r) { return !idSet.has(r.id) }) })
      try {
        const raw = window.localStorage.getItem(CACHE_KEY)
        if (raw) {
          const doc = JSON.parse(raw)
          if (Array.isArray(doc.rows)) {
            doc.rows = doc.rows.filter(function (r) { return !idSet.has(r.id) })
            window.localStorage.setItem(CACHE_KEY, JSON.stringify(doc))
          }
        }
      } catch (e) { void e }
    } else if (action === 'global' || action === 'project') {
      const exp = Date.now() + 60000
      ids.forEach(function (id) {
        pendingPatches.current.set(id, { patch: { scope: action }, expire: exp })
      })
      setRows(function (prev) {
        return prev.map(function (r) { return idSet.has(r.id) ? Object.assign({}, r, { scope: action }) : r })
      })
      try {
        const raw = window.localStorage.getItem(CACHE_KEY)
        if (raw) {
          const doc = JSON.parse(raw)
          if (Array.isArray(doc.rows)) {
            doc.rows = doc.rows.map(function (r) { return idSet.has(r.id) ? Object.assign({}, r, { scope: action }) : r })
            window.localStorage.setItem(CACHE_KEY, JSON.stringify(doc))
          }
        }
      } catch (e) { void e }
    }
    post('/batch', { ids: ids, action: action }).then(function () {
      setSelected({})
      load()
    })
  }, [selected, load])

  const toggleAbout = useCallback(function (id, nextAbout) {
    pendingPatches.current.set(id, { patch: { about: nextAbout }, expire: Date.now() + 60000 })
    setRows(function (prev) {
      return prev.map(function (r) { return r.id === id ? Object.assign({}, r, { about: nextAbout }) : r })
    })
    try {
      const raw = window.localStorage.getItem(CACHE_KEY)
      if (raw) {
        const doc = JSON.parse(raw)
        if (Array.isArray(doc.rows)) {
          doc.rows = doc.rows.map(function (r) { return r.id === id ? Object.assign({}, r, { about: nextAbout }) : r })
          window.localStorage.setItem(CACHE_KEY, JSON.stringify(doc))
        }
      }
    } catch (e) { void e }
    post('/set', { id: id, about: nextAbout }).then(load)
  }, [load])

  const remove = useCallback(function (id) {
    if (pending !== id) { setPending(id); return }
    setPending('')
    deletedSet.current.add(id)
    setRows(function (prev) { return prev.filter(function (r) { return r.id !== id }) })
    try {
      const raw = window.localStorage.getItem(CACHE_KEY)
      if (raw) {
        const doc = JSON.parse(raw)
        if (Array.isArray(doc.rows)) {
          doc.rows = doc.rows.filter(function (r) { return r.id !== id })
          window.localStorage.setItem(CACHE_KEY, JSON.stringify(doc))
        }
      }
    } catch (e) { void e }
    post('/delete', { ids: [id] }).then(load)
  }, [pending, load])

  const promote = useCallback(function (id, nextScope) {
    pendingPatches.current.set(id, { patch: { scope: nextScope }, expire: Date.now() + 60000 })
    setRows(function (prev) {
      return prev.map(function (r) { return r.id === id ? Object.assign({}, r, { scope: nextScope }) : r })
    })
    try {
      const raw = window.localStorage.getItem(CACHE_KEY)
      if (raw) {
        const doc = JSON.parse(raw)
        if (Array.isArray(doc.rows)) {
          doc.rows = doc.rows.map(function (r) { return r.id === id ? Object.assign({}, r, { scope: nextScope }) : r })
          window.localStorage.setItem(CACHE_KEY, JSON.stringify(doc))
        }
      }
    } catch (e) { void e }
    post('/set', { id: id, scope: nextScope }).then(load)
  }, [load])

  const startEdit = useCallback(function (row) {
    setEditingId(row.id)
    setDraft(String(row.memory || ''))
  }, [])

  const saveEdit = useCallback(function () {
    if (!editingId) return
    const currentId = editingId
    const currentDraft = draft
    pendingPatches.current.set(currentId, { patch: { memory: currentDraft }, expire: Date.now() + 60000 })
    setRows(function (prev) {
      return prev.map(function (r) { return r.id === currentId ? Object.assign({}, r, { memory: currentDraft }) : r })
    })
    try {
      const raw = window.localStorage.getItem(CACHE_KEY)
      if (raw) {
        const doc = JSON.parse(raw)
        if (Array.isArray(doc.rows)) {
          doc.rows = doc.rows.map(function (r) { return r.id === currentId ? Object.assign({}, r, { memory: currentDraft }) : r })
          window.localStorage.setItem(CACHE_KEY, JSON.stringify(doc))
        }
      }
    } catch (e) { void e }
    setEditingId('')
    setDraft('')
    post('/set', { id: currentId, text: currentDraft }).then(load)
  }, [editingId, draft, load])

  const rowProps = {
    pending: pending, editingId: editingId, draft: draft, query: query,
    selected: selected, onSelect: toggleSelect, onAbout: toggleAbout,
    onRemove: remove, onPromote: promote, onEdit: startEdit,
    onDraft: setDraft, onCancel: function () { setEditingId(''); setDraft('') }, onSave: saveEdit,
    onPage: wikiActive ? function (id) { setPageFor(id) } : null,
    onTranscript: wikiActive ? function (id) { setTranscriptFor(id) } : null,
  }

  const tab = function (id, label, count) {
    return h('button', {
      key: id,
      style: scope === id ? Object.assign({}, S.tab, S.tabOn) : S.tab,
      onClick: function () { setScope(id) },
    }, label + ' ' + count)
  }

  const chevron = function (isOpenNow) {
    return h('span', { style: Object.assign({}, S.chevron, { transform: isOpenNow ? 'rotate(90deg)' : 'none' }) }, '▶')
  }

  const globalOpen = isOpen('global', true)
  const globalSection = tree.globals.length
    ? h('div', null,
        h('div', { style: S.groupHead, onClick: function () { toggle('global', true) } },
          chevron(globalOpen),
          h('span', { style: Object.assign({}, S.dot, { background: C.blue }) }),
          h('span', { style: S.groupName }, '全局'),
          h('span', { style: S.pill }, tree.globals.length + ' 条'),
          h('span', { style: S.muted }, '所有项目都可见')
        ),
        globalOpen ? h('div', { style: S.grid },
          tree.globals.map(function (row) {
            return h(GlobalCard, Object.assign({ key: row.id, row: row }, rowProps))
          })
        ) : null
      )
    : null

  const projectSections = tree.projects.map(function (p) {
    const key = 'p:' + p.name
    const projectOpen = isOpen(key, false)
    const levelKey = 'pl:' + p.name
    const levelOpen = isOpen(levelKey, true)
    return h('div', { key: p.name },
      h('div', { style: S.groupHead, onClick: function () { toggle(key, false) } },
        chevron(projectOpen),
        h('span', { style: Object.assign({}, S.dot, { background: C.green }) }),
        h('span', { style: S.groupName }, p.name),
        h('span', { style: S.pill }, p.count + ' 条'),
        h('span', { style: S.muted }, p.sessionList.length + ' 个会话 · ' + p.level.length + ' 条项目级'),
        h('span', { style: S.spacer }),
        h('button', {
          style: Object.assign({}, S.tiny, { padding: '2px 8px', fontSize: '11px', opacity: 0.9 }),
          title: '配置此项目下属会话的人设与记忆',
          onClick: function (e) {
            e.stopPropagation()
            const targetId = (p.sessionList[0] || {}).id || ''
            setSettingsFor(targetId)
            setShowSettings(true)
          }
        }, '配置')
      ),
      projectOpen ? h('div', { style: S.card },
        p.level.length
          ? h('div', null,
              h('div', { style: S.subHead, onClick: function () { toggle(levelKey, true) } },
                chevron(levelOpen),
                h('span', { style: Object.assign({}, S.dot, { background: C.green }) }),
                h('span', null, '项目级'),
                h('span', { style: S.pill }, p.level.length + ' 条')
              ),
              levelOpen ? p.level.map(function (row) {
                return h(Row, Object.assign({ key: row.id, row: row }, rowProps))
              }) : null
            )
          : null,
        p.sessionList.map(function (session) {
          const sk = 's:' + p.name + ':' + session.id
          const sessionOpen = isOpen(sk, false)
          const sessionMeta = sessionMap[session.id] || {}
          const hasPersona = Boolean(sessionMeta.personaHint && sessionMeta.personaHint.trim())
          const isCurrent = session.id === currentSession || sessionMeta.live
          return h('div', { key: session.id },
            h('div', { style: S.subHead, onClick: function () { toggle(sk, false) } },
              chevron(sessionOpen),
              h('span', { style: Object.assign({}, S.dot, { background: isCurrent ? C.green : C.amber }) }),
              isCurrent ? h('span', { style: { width: 6, height: 6, borderRadius: '50%', background: C.green, flex: 'none', boxShadow: '0 0 6px ' + C.green }, title: '当前活跃会话' }) : null,
              h('span', { style: { fontSize: '12.5px', fontWeight: 560 } }, titles[session.id] || ('会话 ' + session.id.replace('session-', '').slice(0, 8))),
              h('span', { style: Object.assign({}, S.mono, { opacity: 0.4 }) }, titles[session.id] ? session.id.replace('session-', '').slice(0, 8) : ''),
              hasPersona
                ? h('span', {
                    style: Object.assign({}, S.pill, {
                      background: C.blueLight, color: C.blue, borderColor: C.blueBorder, fontSize: '10px', padding: '1px 6px',
                    }),
                    title: '已配置助理人设：' + sessionMeta.personaHint,
                  }, '🎭 已设人设')
                : null,
              h('span', { style: S.pill }, session.items.length + ' 条'),
              h('span', { style: S.spacer }),
              h('button', {
                style: Object.assign({}, S.tiny, {
                  padding: '2px 8px', fontSize: '11px', opacity: 0.9, fontWeight: 550,
                  color: hasPersona ? C.blue : 'inherit',
                  borderColor: hasPersona ? C.blueBorder : C.borderStrong,
                  background: hasPersona ? C.blueLight : 'rgba(128, 128, 128, 0.04)',
                }),
                title: '配置此会话的人设、指令与记忆',
                onClick: function (e) {
                  e.stopPropagation()
                  setSettingsFor(session.id)
                  setShowSettings(true)
                }
              }, '配置')
            ),
            sessionOpen ? session.items.map(function (row) {
              return h(Row, Object.assign({ key: row.id, row: row }, rowProps))
            }) : null
          )
        })
      ) : null
    )
  })

  const total = counts.all || 1
  const bar = h('div', { style: S.bar },
    h('div', { style: Object.assign({ width: (counts.global / total * 100) + '%' }, S.segB) }),
    h('div', { style: Object.assign({ width: (counts.project / total * 100) + '%' }, S.segG) }),
    h('div', { style: Object.assign({ width: (counts.session / total * 100) + '%' }, S.segA) })
  )

  return h('div', { style: S.root },
    h('div', { style: S.head },
      h('div', { style: S.titleRow },
        h('h2', { style: S.title }, '长期记忆'),
        h('span', { style: S.summary }, counts.all + ' 条记忆 · ' + sessions.length + ' 个助理'),
        h('span', { style: S.spacer }),
        backfill.state === 'running'
          ? h('button', { style: Object.assign({}, S.btn, S.danger), onClick: stopBackfill }, '停止回填')
          : h('button', { style: S.btn, onClick: startBackfill }, '全量回填'),
        storage
          ? h('span', {
              style: Object.assign({}, S.pill, wikiActive
                ? { color: C.green, borderColor: 'rgba(16, 185, 129, 0.35)', background: C.greenLight }
                : { color: C.blue, borderColor: C.blueBorder, background: C.blueLight }),
              title: wikiActive ? 'Markdown 记忆库（全文检索，无需向量化）' : 'mem0 向量库（语义检索）',
            }, wikiActive ? 'wiki · 全文' : 'mem0 · 向量')
          : null,
        wikiActive
          ? h('button', { style: S.btn, title: '查看原始对话记录', onClick: function () { setTranscriptFor('') } }, '原始对话')
          : null,
        scope === 'all' ? h('button', { style: S.btn, onClick: function () { expandAll(allKeys) } }, '全部展开') : null,
        scope === 'all' ? h('button', { style: S.btn, onClick: function () { collapseAll(allKeys) } }, '全部折叠') : null,
        h('button', { style: S.btn, onClick: load, disabled: loading }, loading ? '加载中…' : '刷新'),
        h('button', { style: Object.assign({}, S.btn, { background: C.blueLight, borderColor: C.blueBorder, color: C.blue, fontWeight: 550 }), onClick: function () { setShowAdd(true) } }, '+ 新建'),
        h('button', { style: S.btn, onClick: function () { setSettingsFor(''); setShowSettings(true) }, title: '设置' }, '⚙')
      ),
      bar,
      backfill.state === 'running'
        ? h('div', { style: { fontSize: '11.5px', color: C.amber } },
            '正在回填：' + (backfill.doneSessions || 0) + '/' + (backfill.sessions || '?') + ' 个会话 · 已提炼 ' + (backfill.turns || 0) + ' 轮')
        : null,
      h('div', { style: S.tabs },
        tab('all', '📚 全部记忆', counts.all),
        tab('assist', '🤖 会话助理', totalConfiguredAssists)
      ),
      h('div', { style: S.filters },
        h('input', { style: S.input, value: query, placeholder: scope === 'assist' ? '🔍 搜索助理名称或人设…' : '🔍 搜索记忆内容…', onChange: function (e) { setQuery(e.target.value) } }),
        scope === 'all' ? h('select', { style: S.select, value: about, onChange: function (e) { setAbout(e.target.value) } },
          h('option', { value: 'all' }, '全部归属'),
          h('option', { value: 'user' }, '👤 关于我'),
          h('option', { value: 'agent' }, '🤖 助手笔记')
        ) : null,
        h('select', { style: S.select, value: project, onChange: function (e) { setProject(e.target.value) } },
          h('option', { value: '' }, '全部项目'),
          projectNames.map(function (name) { return h('option', { key: name, value: name }, name) })
        )
      )
    ),
    h('div', { style: S.body },
      Object.keys(selected).length
        ? h('div', { style: S.selBar },
            h('span', null, '已选 ' + Object.keys(selected).length + ' 条'),
            h('button', { style: S.tiny, onClick: function () { runBatch('project') } }, '提升为项目级'),
            h('button', { style: S.tiny, onClick: function () { runBatch('global') } }, '提升为全局'),
            h('button', { style: Object.assign({}, S.tiny, S.danger), onClick: function () { runBatch('delete') } }, '删除'),
            h('span', { style: S.spacer }),
            h('button', { style: S.tiny, onClick: clearSelection }, '取消选择')
          )
        : null,
      error ? h('div', { style: { fontSize: '12px', color: C.red, padding: '8px 0' } }, error) : null,
      (loading && rows.length === 0) ? h('div', { style: S.empty }, '加载中…') : null,
      (!loading && scope === 'all' && filtered.length === 0)
        ? h('div', { style: S.empty }, '没有匹配的记忆')
        : null,
      (!loading && scope === 'assist' && assistCards.length === 0)
        ? h('div', { style: S.empty },
            totalConfiguredAssists === 0
              ? '暂无定制助理（仅设置了「人设」的会话才作为助理展示；可在设置 ⚙ 中为会话配置人设）'
              : '没有匹配的助理'
          )
        : null,
      scope === 'assist' ? h(AssistView, {
        cards: assistCards, titles: titles,
        project: project,
        currentSession: currentSession,
        onConfigure: function (id) { setSettingsFor(id); setShowSettings(true) },
      }) : null,
      scope === 'all' ? globalSection : null,
      scope === 'all' ? projectSections : null
    ),
    showAdd ? h(AddDialog, {
      projects: projectNames, onClose: function () { setShowAdd(false) },
      onSaved: load, onError: setAddError,
      currentSession: currentSession,
    }) : null,
    showSettings ? h(Settings, {
      sessions: sessions, titles: titles, backfill: backfill, initialSession: settingsFor,
      onStart: startBackfill, onStop: stopBackfill,
      onSaved: load,
      onClose: function () { setShowSettings(false) },
    }) : null,
    pageFor ? h(PageView, { id: pageFor, onClose: function () { setPageFor('') } }) : null,
    transcriptFor !== null
      ? h(TranscriptView, {
          memoryId: transcriptFor || '',
          onClose: function () { setTranscriptFor(null) },
        })
      : null
  )
}

exports.name = 'dsh-mem0'
exports.inject = ['slots', 'locale']
// Exported for the payload tests: the scope rules must be verified as code,
// not by grepping the bundle.
exports.buildAddPayload = buildAddPayload

exports.apply = function apply(ctx) {
  ctx.effect(function () { return ctx.locale.register(NS, DICT) }, 'dsh-mem0: locale')
  const t = ctx.locale.bind(NS)
  ctx.effect(function () {
    return ctx.slots.inject('main', function () {
      return ctx.slots.register({ name: 'main', key: 'mem0-memory', locale: NS }, MemoryPanel)
    })
  }, 'dsh-mem0: memory panel')
  ctx.effect(function () {
    return ctx.slots.inject('sidebar.panellist', function () {
      return ctx.slots.register({
        name: 'sidebar.panellist', id: 'mem0-memory', order: 60,
        label: function () { return t('panel') }, locale: NS,
      }, Icon)
    })
  }, 'dsh-mem0: sidebar entry')
}

return module.exports;}})
