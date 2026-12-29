window.__ModuleLoader__.load({id:"dsh-llmwiki-mem0",factory:(require)=>{var module={exports:{}};var exports=module.exports;
const React = require('react')
const h = React.createElement
const { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } = React
const memo = typeof React.memo === 'function' ? React.memo : function (c) { return c }

const NS = 'mem0'
const DICT = { zh: { panel: '记忆', dot: '助理' }, en: { panel: 'Memory', dot: 'Dot' } }
const STORE_KEY = 'dsh-mem0:open'
const CACHE_KEY = 'dsh-mem0:cache'

/**
 * Visual language
 * ===============
 *
 * Every colour is a CSS custom property declared in <StyleSheet>, so the panel
 * follows the host theme: DSH defines --dsw-* variables, and each token below
 * layers a dark- and a light-theme fallback under it. Hard-coded hex values in
 * component code were why the old panel looked wrong in one of the two themes
 * and could not be tuned in one place.
 *
 * Layering, from the most to the least structural:
 *   tokens   var(--mem0-*)  colour, spacing, radius, shadow
 *   atoms    Icon / Button / Chip / Badge / Field / Toggle / Segmented / Switch row
 *   surface  card, list row, empty state, grouping header
 */
const T = {
  bg: 'var(--mem0-bg)',
  surface: 'var(--mem0-surface)',
  raised: 'var(--mem0-raised)',
  surfaceHover: 'var(--mem0-surface-hover)',
  surfaceActive: 'var(--mem0-surface-active)',
  sunken: 'var(--mem0-sunken)',
  border: 'var(--mem0-border)',
  borderStrong: 'var(--mem0-border-strong)',
  text: 'var(--mem0-text)',
  textSoft: 'var(--mem0-text-soft)',
  dim: 'var(--mem0-dim)',
  faint: 'var(--mem0-faint)',
  accent: 'var(--mem0-accent)',
  accentSoft: 'var(--mem0-accent-soft)',
  accentLine: 'var(--mem0-accent-line)',
  success: 'var(--mem0-success)',
  successSoft: 'var(--mem0-success-soft)',
  warn: 'var(--mem0-warn)',
  warnSoft: 'var(--mem0-warn-soft)',
  danger: 'var(--mem0-danger)',
  dangerSoft: 'var(--mem0-danger-soft)',
  dangerLine: 'var(--mem0-danger-line)',
  onAccent: 'var(--mem0-on-accent)',
  shadowSm: 'var(--mem0-shadow-sm)',
  shadowMd: 'var(--mem0-shadow-md)',
  shadowLg: 'var(--mem0-shadow-lg)',
}

const S = {
  root: {
    position: 'relative',
    display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0,
    color: T.text, background: T.bg,
    fontFamily: 'var(--dsw-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif)',
    fontSize: '13px', lineHeight: 1.5, WebkitFontSmoothing: 'antialiased',
  },
  head: {
    padding: '15px 18px 11px', display: 'flex', flexDirection: 'column', gap: '10px',
    borderBottom: '1px solid ' + T.border, background: T.surface,
  },
  titleRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  title: { fontSize: '15px', fontWeight: 650, margin: 0, letterSpacing: '-0.015em', display: 'flex', alignItems: 'center', gap: '7px' },
  summary: { fontSize: '11.5px', color: T.dim, fontWeight: 450 },
  spacer: { flex: 1 },
  // soft square icon button used in headers
  ghost: {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '5px',
    height: '26px', minWidth: '26px', padding: '0 7px', borderRadius: '7px',
    border: '1px solid transparent', background: 'transparent', color: T.textSoft,
    cursor: 'pointer', fontSize: '11.5px', fontWeight: 500,
    transition: 'background .14s ease, color .14s ease, border-color .14s ease',
  },
  ghostActive: { background: T.surfaceActive, color: T.text, borderColor: T.border },
  primary: {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '5px',
    height: '28px', padding: '0 12px', borderRadius: '8px', border: '1px solid transparent',
    background: T.accent, color: T.onAccent, fontSize: '12px', fontWeight: 600, cursor: 'pointer',
    boxShadow: '0 1px 2px rgba(0, 0, 0, 0.14)', transition: 'filter .14s ease, transform .1s ease',
  },
  statRow: { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '6px' },
  statCard: {
    display: 'flex', flexDirection: 'column', gap: '1px', padding: '7px 10px 8px',
    borderRadius: '9px', border: '1px solid ' + T.border, background: T.surface,
    cursor: 'pointer', transition: 'border-color .14s ease, background .14s ease', textAlign: 'left',
  },
  statValue: { fontSize: '16px', fontWeight: 680, letterSpacing: '-0.02em', lineHeight: 1.25, fontVariantNumeric: 'tabular-nums' },
  statLabel: { fontSize: '10.5px', color: T.dim, fontWeight: 500, display: 'flex', alignItems: 'center', gap: '4px' },
  searchWrap: { position: 'relative', display: 'flex', alignItems: 'center', flex: 1, minWidth: 0 },
  searchIcon: { position: 'absolute', left: '9px', display: 'flex', color: T.faint, pointerEvents: 'none' },
  search: {
    width: '100%', height: '30px', fontSize: '12.5px', padding: '0 28px 0 30px', boxSizing: 'border-box',
    borderRadius: '8px', border: '1px solid ' + T.borderStrong, background: T.sunken,
    color: 'inherit', outline: 'none', transition: 'border-color .14s ease, box-shadow .14s ease',
  },
  clearSearch: {
    position: 'absolute', right: '5px', width: '20px', height: '20px', display: 'flex',
    alignItems: 'center', justifyContent: 'center', border: 'none', borderRadius: '5px',
    background: 'transparent', color: T.faint, cursor: 'pointer',
  },
  filters: { display: 'flex', gap: '6px', alignItems: 'center' },
  select: {
    height: '30px', fontSize: '12px', padding: '0 8px', borderRadius: '8px', maxWidth: '150px',
    border: '1px solid ' + T.borderStrong, background: T.sunken, color: 'inherit',
    outline: 'none', cursor: 'pointer',
  },
  tabs: {
    display: 'flex', gap: '2px', padding: '2px', borderRadius: '9px',
    background: T.sunken, border: '1px solid ' + T.border, width: 'fit-content',
  },
  tab: {
    display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', height: '24px',
    padding: '0 11px', borderRadius: '7px', border: 'none', background: 'transparent',
    color: T.dim, cursor: 'pointer', fontWeight: 500, whiteSpace: 'nowrap',
    transition: 'background .15s ease, color .15s ease',
  },
  tabOn: { background: T.surfaceActive, color: T.text, fontWeight: 620, boxShadow: T.shadowSm },
  body: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '14px 18px 32px' },
  groupHead: {
    display: 'flex', alignItems: 'center', gap: '8px', padding: '7px 6px 7px 4px',
    cursor: 'pointer', userSelect: 'none', borderRadius: '8px',
  },
  chevron: {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: T.faint,
    transition: 'transform 160ms cubic-bezier(.4, 0, .2, 1)',
  },
  dot: { width: '6px', height: '6px', borderRadius: '50%', flex: 'none' },
  groupName: { fontSize: '12.5px', fontWeight: 650, letterSpacing: '-0.01em', color: T.text },
  muted: { fontSize: '11px', color: T.faint },
  card: {
    border: '1px solid ' + T.border, borderRadius: '12px', overflow: 'hidden',
    marginBottom: '12px', background: T.surface, boxShadow: T.shadowSm,
  },
  subHead: {
    display: 'flex', alignItems: 'center', gap: '7px', padding: '7px 11px',
    borderTop: '1px solid ' + T.border, fontSize: '11.5px', color: T.textSoft,
    cursor: 'pointer', userSelect: 'none', background: T.sunken, fontWeight: 550,
  },
  mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace', fontSize: '10.5px', letterSpacing: '0' },
  row: {
    padding: '10px 11px 10px 12px', borderTop: '1px solid ' + T.border, display: 'flex',
    flexDirection: 'column', gap: '6px', transition: 'background .12s ease', background: T.surface,
  },
  text: { fontSize: '12.8px', lineHeight: 1.62, wordBreak: 'break-word', color: T.text, letterSpacing: '0.002em' },
  mark: {
    background: T.warnSoft, color: T.warn, borderRadius: '3px', padding: '0 2px',
    boxShadow: 'inset 0 -1px 0 ' + T.warn + '55', fontWeight: 600,
  },
  meta: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '10.8px', color: T.faint, flexWrap: 'wrap' },
  actions: { display: 'flex', gap: '4px', justifyContent: 'flex-end', marginTop: '1px', flexWrap: 'wrap' },
  grid: {
    display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
    gap: '10px', padding: '4px 0 12px',
  },
  gridBox: {
    display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
    gap: '10px', padding: '10px 12px 12px', background: T.sunken,
    borderTop: '1px solid ' + T.border,
  },
  gcard: {
    border: '1px solid ' + T.border, borderRadius: '11px', padding: '11px 12px',
    display: 'flex', flexDirection: 'column', gap: '7px', background: T.surface,
    boxShadow: T.shadowSm, transition: 'border-color .15s ease, box-shadow .15s ease, transform .15s ease',
  },
  editor: {
    width: '100%', fontSize: '12.5px', lineHeight: 1.62, padding: '8px 10px',
    borderRadius: '8px', border: '1px solid ' + T.borderStrong, background: T.sunken,
    color: 'inherit', resize: 'vertical', minHeight: '58px', boxSizing: 'border-box',
    outline: 'none', fontFamily: 'inherit', transition: 'border-color .14s ease, box-shadow .14s ease',
  },
  empty: { fontSize: '12.5px', color: T.faint, padding: '32px 8px', textAlign: 'center', lineHeight: 1.7 },
  emptyTitle: { fontSize: '13px', fontWeight: 600, color: T.textSoft, marginBottom: '3px' },
  assistCard: {
    border: '1px solid ' + T.border, borderRadius: '11px', padding: '12px 13px',
    display: 'flex', flexDirection: 'column', gap: '7px', background: T.surface,
    boxShadow: T.shadowSm, transition: 'border-color .15s ease, box-shadow .15s ease, transform .15s ease',
  },
  memRow: {
    display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '7px 10px',
    border: '1px solid ' + T.border, borderRadius: '8px', background: T.surface,
    transition: 'background .12s ease, border-color .12s ease',
  },
  selBar: {
    position: 'sticky', top: 0, zIndex: 10, display: 'flex', alignItems: 'center', gap: '6px',
    padding: '7px 10px', marginBottom: '10px', borderRadius: '9px',
    border: '1px solid ' + T.accentLine, background: T.accentSoft, color: T.accent,
    fontSize: '11.5px', fontWeight: 550, boxShadow: T.shadowSm,
  },
  overlay: {
    position: 'fixed', inset: 0, background: 'var(--mem0-scrim)', display: 'flex',
    alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '24px',
    animation: 'mem0-fade-in .14s ease-out',
  },
  modal: {
    width: 'min(680px, 94vw)', maxHeight: '88vh', overflow: 'hidden', display: 'flex',
    flexDirection: 'column', background: T.surface, color: T.text,
    border: '1px solid ' + T.borderStrong, borderRadius: '14px', boxShadow: T.shadowLg,
    animation: 'mem0-pop-in .18s cubic-bezier(.2, .9, .3, 1)',
    outline: 'none',
  },
  modalHead: {
    display: 'flex', alignItems: 'center', gap: '8px', padding: '13px 18px',
    borderBottom: '1px solid ' + T.border, background: T.surface, flex: 'none',
  },
  modalTitle: { margin: 0, fontSize: '14px', fontWeight: 650, letterSpacing: '-0.01em' },
  modalBody: { flex: 1, minHeight: 0, padding: '16px 18px 18px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '14px' },
  section: { display: 'flex', flexDirection: 'column', gap: '7px' },
  sectionTitle: { fontSize: '12px', fontWeight: 650, color: T.text, letterSpacing: '0.005em', display: 'flex', alignItems: 'center', gap: '5px' },
  sectionRow: { display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' },
  hint: { fontSize: '11.5px', color: T.dim, lineHeight: 1.55 },
  notice: { fontSize: '11.5px', color: T.success, fontWeight: 550, display: 'inline-flex', alignItems: 'center', gap: '4px' },
  divider: { height: '1px', background: T.border, margin: '3px 0' },
  selectWide: {
    width: '100%', height: '32px', fontSize: '12.5px', padding: '0 10px', borderRadius: '8px',
    border: '1px solid ' + T.borderStrong, background: T.sunken, color: 'inherit',
    outline: 'none', cursor: 'pointer', boxSizing: 'border-box',
  },
  input: {
    flex: 1, minWidth: 0, height: '30px', fontSize: '12.5px', padding: '0 10px',
    borderRadius: '8px', border: '1px solid ' + T.borderStrong, background: T.sunken,
    color: 'inherit', outline: 'none', boxSizing: 'border-box',
    transition: 'border-color .14s ease, box-shadow .14s ease',
  },
  textarea: {
    width: '100%', minHeight: '88px', fontSize: '12.5px', lineHeight: 1.62, padding: '9px 11px',
    borderRadius: '9px', border: '1px solid ' + T.borderStrong, background: T.sunken,
    color: 'inherit', resize: 'vertical', boxSizing: 'border-box', outline: 'none',
    fontFamily: 'inherit', transition: 'border-color .14s ease, box-shadow .14s ease',
  },
  btnPrimary: {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '5px',
    height: '30px', padding: '0 14px', borderRadius: '8px', border: '1px solid transparent',
    background: T.accent, color: T.onAccent, fontSize: '12px', fontWeight: 600, cursor: 'pointer',
    boxShadow: '0 1px 2px rgba(0, 0, 0, 0.14)', transition: 'filter .14s ease',
  },
  btnDisabled: { opacity: 0.55, cursor: 'default', filter: 'none' },
  errorBox: {
    fontSize: '11.5px', color: T.danger, lineHeight: 1.55, background: T.dangerSoft,
    border: '1px solid ' + T.dangerLine, borderRadius: '8px', padding: '8px 10px',
    wordBreak: 'break-word', display: 'flex', alignItems: 'flex-start', gap: '6px',
  },
}

/** Feather-style 24×24 outline glyphs, sized by the caller. */
const ICONS = {
  database: ['M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z', 'M4 7v10c0 1.7 3.6 3 8 3s8-1.3 8-3V7', 'M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3'],
  search: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'M20 20l-3.5-3.5'],
  plus: ['M12 5v14', 'M5 12h14'],
  refresh: ['M20 11a8 8 0 1 0-.6 4', 'M20 5v6h-6'],
  gear: ['M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 9 19.4a1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 4.6 9a1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z'],
  globe: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M3 12h18', 'M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18z'],
  folder: ['M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2h8.5A1.5 1.5 0 0 1 21 9.5v8A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z'],
  message: ['M21 11.5a8 8 0 0 1-11.6 7.1L4 20l1.4-4.4A8 8 0 1 1 21 11.5z'],
  chevron: ['M9 6l6 6-6 6'],
  x: ['M6 6l12 12', 'M18 6L6 18'],
  check: ['M4 12.5l5 5L20 6.5'],
  edit: ['M4 20h4l10-10-4-4L4 16z', 'M14 6l4 4'],
  copy: ['M9 9h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1z', 'M15 9V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h3'],
  trash: ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 13h10l1-13', 'M9 7V4h6v3'],
  arrowUp: ['M12 19V5', 'M6 11l6-6 6 6'],
  file: ['M13 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V8z', 'M13 3v5h5'],
  history: ['M12 7v5l3 2', 'M3.5 12a8.5 8.5 0 1 0 2.6-6.1', 'M3 4v4h4'],
  user: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M4.5 20a7.5 7.5 0 0 1 15 0'],
  bot: ['M7 8h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2z', 'M12 4v4', 'M9.5 13h.01', 'M14.5 13h.01'],
  sparkles: ['M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z', 'M18 15l.9 2.1 2.1.9-2.1.9L18 21l-.9-2.1-2.1-.9 2.1-.9z'],
  alert: ['M12 8v5', 'M12 17h.01', 'M10.3 4.2L2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z'],
  info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 11v5', 'M12 8h.01'],
  layers: ['M12 3l9 5-9 5-9-5z', 'M3 13l9 5 9-5', 'M3 17l9 5 9-5'],
  link: ['M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1', 'M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1'],
  sliders: ['M4 7h9', 'M17 7h3', 'M4 17h3', 'M11 17h9', 'M15 4.5v5', 'M8 14.5v5'],
  cpu: ['M7 7h10v10H7z', 'M9.5 4v3', 'M14.5 4v3', 'M9.5 17v3', 'M14.5 17v3', 'M4 9.5h3', 'M4 14.5h3', 'M17 9.5h3', 'M17 14.5h3'],
  broom: ['M14 4l6 6', 'M9 9l6 6', 'M12.5 12.5L5 20l-1-1 7.5-7.5z', 'M18 2l4 4'],
  rotate: ['M3 12a9 9 0 1 0 3-6.7', 'M3 4v5h5'],
  archive: ['M3 8h18v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z', 'M2 4h20v4H2z', 'M10 12h4'],
  pin: ['M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z', 'M12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  server: ['M4 5h16v6H4z', 'M4 13h16v6H4z', 'M7.5 8h.01', 'M7.5 16h.01'],
  graph: ['M6 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z', 'M18 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z', 'M12 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z', 'M8.2 6.6l7.6-1.2', 'M7.4 7.6l3.4 9', 'M16.6 7.6l-3.4 9'],
  eye: ['M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
  book: ['M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16.5H6.5A2.5 2.5 0 0 0 4 21z', 'M4 5.5V21', 'M8 7h8', 'M8 11h6'],
  code: ['M8.5 7L3.5 12l5 5', 'M15.5 7l5 5-5 5', 'M13.5 5l-3 14'],
  shield: ['M12 3l7 3v5c0 4.8-3 8.5-7 10-4-1.5-7-5.2-7-10V6l7-3z', 'M9.5 12.2l1.8 1.8 3.7-3.8'],
  download: ['M12 4v11', 'M7 11l5 5 5-5', 'M5 19h14'],
}

function Icon(props) {
  const size = props.size || 14
  const paths = ICONS[props.name] || []
  return h('svg', {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: props.stroke || 1.8,
    strokeLinecap: 'round', strokeLinejoin: 'round',
    style: Object.assign({ flex: 'none', display: 'block', opacity: props.soft ? 0.9 : 1 }, props.style || {}),
    'aria-hidden': 'true',
  }, paths.map(function (d, index) { return h('path', { key: index, d: d }) }))
}

/** Sidebar entry glyph, kept as its own name for the slot registration. */
function Icon_sidebar() {
  return h(Icon, { name: 'database', size: 18, stroke: 1.7 })
}

/** Independent sidebar glyph for the Dot Global Project Assistant. */
function Icon_dot_sidebar() {
  return h('svg', {
    width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
    style: { flex: 'none', display: 'block' }, 'aria-hidden': 'true',
  },
    h('circle', { cx: 12, cy: 12, r: 8.5, opacity: 0.45 }),
    h('circle', { cx: 12, cy: 12, r: 4, fill: 'currentColor', stroke: 'none' }))
}

/**
 * Theme tokens, as one stylesheet per shadow root.
 *
 * DSH renders host slots inside a shadow root, so a stylesheet must be rebuilt
 * for every root the panel is mounted into - hence a function that returns a
 * <style> element instead of a global injection.
 *
 * The `:where()` guards keep every selector at the specificity of a bare class
 * or attribute, so the inline styles on atoms always win without !important.
 */
// Built once at module load instead of rebuilding the stylesheet string on every render.
const STYLE_CSS = [
    ':host, :where(.mem0-root) {',
    '  --mem0-bg: var(--dsw-alias-bg-base, Canvas);',
    '  --mem0-surface: var(--dsw-alias-bg-layer-1, Canvas);',
    '  --mem0-raised: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1, Canvas));',
    '  --mem0-sunken: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.06));',
    '  --mem0-surface-hover: color-mix(in srgb, var(--mem0-surface) 92%, var(--mem0-text));',
    '  --mem0-surface-active: color-mix(in srgb, var(--mem0-surface) 84%, var(--mem0-text));',
    '  --mem0-border: var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.2));',
    '  --mem0-border-strong: var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.35));',
    '  --mem0-text: var(--dsw-alias-label-primary, CanvasText);',
    '  --mem0-text-soft: var(--dsw-alias-label-secondary, GrayText);',
    '  --mem0-dim: color-mix(in srgb, var(--mem0-text) 62%, var(--mem0-bg));',
    '  --mem0-faint: color-mix(in srgb, var(--mem0-text) 44%, var(--mem0-bg));',
    '  --mem0-accent: var(--dsw-alias-brand-primary, #4f6ef7);',
    '  --mem0-accent-soft: color-mix(in srgb, var(--mem0-accent) 12%, var(--mem0-surface));',
    '  --mem0-accent-line: color-mix(in srgb, var(--mem0-accent) 38%, var(--mem0-border));',
    '  --mem0-success: var(--dsw-alias-state-success-primary, #0f9d6e);',
    '  --mem0-success-soft: color-mix(in srgb, var(--mem0-success) 14%, var(--mem0-surface));',
    '  --mem0-warn: var(--dsw-alias-state-warn-primary, #b7791f);',
    '  --mem0-warn-soft: color-mix(in srgb, var(--mem0-warn) 20%, var(--mem0-surface));',
    '  --mem0-danger: var(--dsw-alias-state-error-primary, #d92d20);',
    '  --mem0-danger-soft: color-mix(in srgb, var(--mem0-danger) 11%, var(--mem0-surface));',
    '  --mem0-danger-line: color-mix(in srgb, var(--mem0-danger) 34%, var(--mem0-border));',
    '  --mem0-on-accent: #ffffff;',
    '  --mem0-scrim: color-mix(in srgb, var(--dsw-alias-bg-base, #000) 55%, transparent);',
    '  --mem0-shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.06);',
    '  --mem0-shadow-md: 0 4px 14px rgba(0, 0, 0, 0.12);',
    '  --mem0-shadow-lg: 0 24px 64px rgba(0, 0, 0, 0.28), 0 2px 8px rgba(0, 0, 0, 0.1);',
    '}',
    // Focus rings live in CSS: the :focus-visible pseudo-class cannot be
    // expressed in an inline style object.
    'input:focus-visible, textarea:focus-visible, select:focus-visible {',
    '  border-color: var(--mem0-accent) !important;',
    '  box-shadow: 0 0 0 3px var(--mem0-accent-soft) !important;',
    '}',
    'button:focus-visible { outline: 2px solid var(--mem0-accent); outline-offset: 1px; }',
    // A modal must own keyboard focus: without this, Tab walks the page behind
    // the scrim while it is open.
    '.mem0-modal { position: relative; }',
    // The row menu is a fixed layer anchored to a measured point, so an
    // overflow or contain on the panel body can never clip it.
    '.mem0-menu { animation: mem0-pop-in .12s ease-out; }',
    '.mem0-btn { transition: background .14s ease, color .14s ease, border-color .14s ease; }',
    '.mem0-btn:not(:disabled):hover { background: var(--mem0-surface-hover) !important; color: var(--mem0-text) !important; }',
    '.mem0-primary:not(:disabled):hover { filter: brightness(1.07); }',
    '.mem0-ghost:hover { background: var(--mem0-surface-active) !important; color: var(--mem0-text) !important; }',
    '.mem0-row:hover { background: var(--mem0-surface-hover) !important; }',
    '.mem0-ghostrow:hover { background: var(--mem0-surface-hover) !important; }',
    '.mem0-card-hover:hover { border-color: var(--mem0-accent-line) !important; box-shadow: var(--mem0-shadow-md) !important; }',
    '.mem0-scroll { scrollbar-width: thin; scrollbar-color: var(--mem0-border-strong) transparent; }',
    '.mem0-scroll::-webkit-scrollbar { width: 8px; height: 8px; }',
    '.mem0-scroll::-webkit-scrollbar-thumb { background: var(--mem0-border-strong); border-radius: 8px; border: 2px solid transparent; background-clip: content-box; }',
    '.mem0-scroll::-webkit-scrollbar-track { background: transparent; }',
    '@keyframes mem0-fade-in { from { opacity: 0 } to { opacity: 1 } }',
    '@keyframes mem0-pop-in { from { opacity: 0; transform: translateY(6px) scale(.985) } to { opacity: 1; transform: none } }',
    '@keyframes mem0-slide-in { from { opacity: 0; transform: translateX(14px) } to { opacity: 1; transform: none } }',
    '@keyframes mem0-backend-pulse { 0% { box-shadow: 0 0 0 0 var(--mem0-accent-line); } 50% { box-shadow: 0 0 0 6px var(--mem0-accent-soft); } 100% { box-shadow: 0 0 0 0 transparent; } }',
    '@keyframes mem0-spin { from { transform: rotate(0deg) } to { transform: rotate(360deg) } }',
    '@keyframes mem0-progress-indet { 0% { transform: translateX(-110%) } 100% { transform: translateX(260%) } }',
    '@keyframes mem0-check-pop { 0% { opacity: 0; transform: scale(.45) rotate(-18deg) } 65% { opacity: 1; transform: scale(1.16) rotate(4deg) } 100% { opacity: 1; transform: scale(1) rotate(0deg) } }',
    '@keyframes mem0-shimmer-sweep { 0% { transform: translateX(-130%) } 100% { transform: translateX(230%) } }',
    '@keyframes mem0-toast-in { 0% { opacity: 0; transform: translate(-50%, 14px) scale(.95) } 100% { opacity: 1; transform: translate(-50%, 0) scale(1) } }',
    '@keyframes mem0-chip-flash { 0% { transform: scale(.92); box-shadow: 0 0 0 0 var(--mem0-accent-line) } 45% { transform: scale(1.07); box-shadow: 0 0 0 6px var(--mem0-accent-soft) } 100% { transform: scale(1); box-shadow: 0 0 0 0 transparent } }',
    '.mem0-switch-fx { animation: mem0-pop-in .28s cubic-bezier(.22,1,.36,1); }',
    '.mem0-spin { animation: mem0-spin .85s linear infinite; }',
    '.mem0-check-pop { animation: mem0-check-pop .4s cubic-bezier(.22,1,.36,1); }',
    '.mem0-chip-flash { animation: mem0-chip-flash .75s cubic-bezier(.22,1,.36,1); }',
    '.mem0-progress-track { position: relative; height: 3px; border-radius: 999px; background: var(--mem0-border); overflow: hidden; }',
    '.mem0-progress-bar { position: absolute; inset: 0 auto 0 0; width: 42%; border-radius: 999px; background: var(--mem0-accent); animation: mem0-progress-indet 1.05s cubic-bezier(.4,0,.2,1) infinite; }',
    '.mem0-backend-banner { position: relative; overflow: hidden; animation: mem0-pop-in .28s cubic-bezier(.22,1,.36,1), mem0-backend-pulse .9s ease-out; }',
    '.mem0-backend-banner::after { content: ""; position: absolute; inset: 0; width: 45%; background: linear-gradient(90deg, transparent, rgba(255,255,255,.22), transparent); pointer-events: none; animation: mem0-shimmer-sweep .95s ease-out 1 both; }',
    '.mem0-switch-toast { position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: 30; animation: mem0-toast-in .28s cubic-bezier(.22,1,.36,1), mem0-backend-pulse .95s ease-out; }',
    // Markdown typography shared by WikiView, PageView, MemoryDrawer, and expanded home cards.
    '.mem0-md { font-size: 12.8px; line-height: 1.68; color: var(--mem0-text); word-break: break-word; }',
    '.mem0-md > :first-child { margin-top: 0 !important; }',
    '.mem0-md > :last-child { margin-bottom: 0 !important; }',
    '.mem0-md h1 { font-size: 16.5px; font-weight: 700; margin: 14px 0 8px; padding-bottom: 5px; border-bottom: 1px solid var(--mem0-border); letter-spacing: -0.015em; }',
    '.mem0-md h2 { font-size: 14.2px; font-weight: 660; margin: 14px 0 6px; padding-bottom: 4px; border-bottom: 1px solid var(--mem0-border); color: var(--mem0-text); }',
    '.mem0-md h3 { font-size: 13.2px; font-weight: 640; margin: 11px 0 5px; color: var(--mem0-text); }',
    '.mem0-md h4 { font-size: 12.5px; font-weight: 620; margin: 9px 0 4px; color: var(--mem0-text-soft); }',
    '.mem0-md p { margin: 0 0 8px; }',
    '.mem0-md ul, .mem0-md ol { margin: 0 0 9px; padding-left: 19px; }',
    '.mem0-md li { margin: 3px 0; }',
    '.mem0-md li > p { margin: 0; }',
    '.mem0-md blockquote { margin: 8px 0; padding: 6px 11px; border-left: 3px solid var(--mem0-accent); background: var(--mem0-sunken); border-radius: 0 7px 7px 0; color: var(--mem0-text-soft); }',
    '.mem0-md code { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 0.9em; padding: 1px 5px; border-radius: 4px; background: var(--mem0-sunken); border: 1px solid var(--mem0-border); }',
    '.mem0-md pre { margin: 8px 0; padding: 9px 11px; border-radius: 8px; background: var(--mem0-sunken); border: 1px solid var(--mem0-border); overflow-x: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11.5px; line-height: 1.55; }',
    '.mem0-md pre code { padding: 0; border: none; background: transparent; font-size: inherit; }',
    '.mem0-md hr { border: none; border-top: 1px solid var(--mem0-border); margin: 11px 0; }',
    '.mem0-md table { width: 100%; border-collapse: collapse; margin: 8px 0; font-size: 12px; }',
    '.mem0-md th, .mem0-md td { border: 1px solid var(--mem0-border); padding: 5px 8px; text-align: left; vertical-align: top; }',
    '.mem0-md th { background: var(--mem0-sunken); font-weight: 620; }',
    '.mem0-md a { color: var(--mem0-accent); text-decoration: none; }',
    '.mem0-md a:hover { text-decoration: underline; }',
    '.mem0-md details { margin: 6px 0; padding: 6px 10px; border-radius: 8px; border: 1px solid var(--mem0-border); background: var(--mem0-sunken); }',
    '.mem0-md summary { cursor: pointer; font-size: 11.5px; font-weight: 600; color: var(--mem0-text-soft); user-select: none; }',
    '.mem0-md-compact { font-size: 12.2px; line-height: 1.58; }',
    '.mem0-md-compact h1 { font-size: 14px; margin: 8px 0 4px; }',
    '.mem0-md-compact h2 { font-size: 13px; margin: 8px 0 4px; }',
    '.mem0-md-compact h3, .mem0-md-compact h4 { font-size: 12.3px; margin: 6px 0 3px; }',
    '.mem0-md-compact p, .mem0-md-compact ul, .mem0-md-compact ol { margin-bottom: 5px; }',
    '.mem0-wikilink { display: inline-flex; align-items: center; gap: 3px; padding: 0 6px; margin: 0 1px; border-radius: 5px; border: 1px solid var(--mem0-accent-line); background: var(--mem0-accent-soft); color: var(--mem0-accent); font-size: 0.92em; font-weight: 560; line-height: 1.45; font-family: inherit; vertical-align: baseline; }',
    'button.mem0-wikilink { cursor: pointer; transition: filter .12s ease, background .12s ease; }',
    'button.mem0-wikilink:hover { filter: brightness(1.06); }',
    '.mem0-wikilink-ref { border-color: var(--mem0-border); background: var(--mem0-sunken); color: var(--mem0-dim); font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 0.84em; font-weight: 500; }',
    'button.mem0-wikilink-ref:hover { color: var(--mem0-accent); border-color: var(--mem0-accent-line); }',
    '.mem0-expand-btn { display: inline-flex; align-items: center; gap: 3px; border: none; background: transparent; color: var(--mem0-accent); font-size: 11.2px; font-weight: 560; font-family: inherit; padding: 1px 4px; margin-left: 4px; border-radius: 4px; cursor: pointer; }',
    '.mem0-expand-btn:hover { background: var(--mem0-accent-soft); }',
    '.mem0-memcard { transition: border-color .16s ease, box-shadow .16s ease, background .16s ease; }',
    '.mem0-memcard:hover { border-color: var(--mem0-accent-line) !important; box-shadow: var(--mem0-shadow-md) !important; }',
    '.mem0-memcard .mem0-card-tools { opacity: 0.58; transition: opacity .15s ease; }',
    '.mem0-memcard:hover .mem0-card-tools, .mem0-memcard:focus-within .mem0-card-tools { opacity: 1; }',
    '.mem0-clamp-3 { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; text-overflow: ellipsis; }',
    '.mem0-detail-btn { display: inline-flex; align-items: center; gap: 3px; height: 22px; padding: 0 8px; border-radius: 6px; border: 1px solid var(--mem0-accent-line); background: var(--mem0-accent-soft); color: var(--mem0-accent); font-size: 11px; font-weight: 580; font-family: inherit; cursor: pointer; transition: filter .14s ease, background .14s ease; flex: none; }',
    '.mem0-detail-btn:hover { filter: brightness(1.07); }',
    '@keyframes mem0DotPulse { 0%, 100% { box-shadow: 0 0 0 0 rgba(59, 130, 246, .35); } 50% { box-shadow: 0 0 0 6px rgba(59, 130, 246, 0); } }',
    '@keyframes mem0DotPulseOk { 0%, 100% { box-shadow: 0 0 0 0 rgba(34, 197, 94, .38); } 50% { box-shadow: 0 0 0 6px rgba(34, 197, 94, 0); } }',
    '@keyframes mem0DotPulseWarn { 0%, 100% { box-shadow: 0 0 0 0 rgba(245, 158, 11, .42); } 50% { box-shadow: 0 0 0 6px rgba(245, 158, 11, 0); } }',
    '.mem0-dot-orb { width: 11px; height: 11px; border-radius: 50%; flex: none; display: inline-block; }',
    '.mem0-dot-orb-accent { background: var(--mem0-accent); animation: mem0DotPulse 2.4s ease-in-out infinite; }',
    '.mem0-dot-orb-ok { background: var(--mem0-success); animation: mem0DotPulseOk 2.4s ease-in-out infinite; }',
    '.mem0-dot-orb-warn { background: var(--mem0-warn); animation: mem0DotPulseWarn 2s ease-in-out infinite; }',
    '.mem0-dot-orb-idle { background: var(--mem0-faint); }',
    '.mem0-dot-report { transition: border-color .15s ease, background .15s ease; }',
    '.mem0-dot-report:hover { border-color: var(--mem0-border-strong) !important; background: var(--mem0-surface-hover) !important; }',
    '@keyframes mem0CursorBlink { 0%, 49% { opacity: 1; } 50%, 100% { opacity: 0; } }',
    '.mem0-stream-cursor { display: inline-block; width: 6px; height: 13px; border-radius: 2px; background: var(--mem0-accent); margin-left: 3px; vertical-align: -2px; animation: mem0CursorBlink .9s steps(2, start) infinite; }',
    '@media (prefers-reduced-motion: reduce) {',
    '  * { animation-duration: .01ms !important; transition-duration: .01ms !important; }',
    '}',
  ].join('\n')

function StyleSheet() {
  return h('style', { key: 'mem0-style' }, STYLE_CSS)
}
const MemoStyleSheet = memo(StyleSheet)

/**
 * Escape closes exactly ONE layer: the topmost one.
 *
 * Every modal used to add its own window keydown listener, so one Escape
 * closed all open layers at once - the drawer took the settings dialog with
 * it, and the panel's own selection reset ran too. Layers now push themselves
 * onto a shared stack and only the last one reacts.
 */
const ESCAPE_STACK = []

function useEscape(handler, active) {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(function () {
    if (active === false) return undefined
    const token = { run: function () { ref.current && ref.current() } }
    ESCAPE_STACK.push(token)
    const onKey = function (event) {
      if (event.key !== 'Escape') return
      if (ESCAPE_STACK[ESCAPE_STACK.length - 1] !== token) return
      event.stopPropagation()
      token.run()
    }
    window.addEventListener('keydown', onKey, true)
    return function () {
      window.removeEventListener('keydown', onKey, true)
      const index = ESCAPE_STACK.indexOf(token)
      if (index !== -1) ESCAPE_STACK.splice(index, 1)
    }
  }, [active])
}

/**
 * Keep Tab inside an open modal and hand focus back when it closes.
 *
 * DSH's practices note that a plugin replacing a modal must keep the
 * behaviour users rely on, including focus handling.
 */
function useModalFocus(active, node) {
  // The element that opened this layer, recorded once on the first render.
  // This has to happen during render, before the modal is committed: React's
  // autoFocus on an input runs in the child's layout phase, ahead of the
  // parent's layout effects, so an effect-based capture reads the modal's own
  // textarea as the "previous" element (and restoring it after unmount is a
  // no-op). Render is still synchronous with activeElement, so the trigger is
  // read here.
  const previousRef = useRef(null)
  const captured = useRef(false)
  if (!captured.current && active !== false) {
    captured.current = true
    try {
      const current = document.activeElement
      if (current && current !== document.body) previousRef.current = current
    } catch (error) { void error }
  }

  // Focus goes back inside a layout effect's destroy, which React runs while
  // the modal is still attached. A passive cleanup runs after removal, when
  // the browser has already reset focus to <body>, so the restore was a no-op.
  useLayoutEffect(function () {
    if (active === false) return undefined
    return function () {
      const previous = previousRef.current
      const root = previous && typeof previous.getRootNode === 'function' ? previous.getRootNode() : document
      const stillMounted = previous && (previous.isConnected || (root && typeof root.contains === 'function' && root.contains(previous)))
      if (stillMounted && typeof previous.focus === 'function') previous.focus()
    }
  }, [active])

  useEffect(function () {
    if (active === false || !node) return undefined
    const root = typeof node.getRootNode === 'function' ? node.getRootNode() : document
    const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    const items = function () { return Array.prototype.slice.call(node.querySelectorAll(FOCUSABLE)) }
    // First focus: the autoFocus control if marked, else the dialog container itself
    // (avoiding focusing the top-right close button, where Enter/Space would dismiss immediately).
    const auto = node.querySelector('[autofocus]')
    const first = auto || node
    if (first && typeof first.focus === 'function') first.focus()
    // Keep Tab inside the dialog.
    const onKey = function (event) {
      if (event.key !== 'Tab' || event.defaultPrevented) return
      const dialogs = (root && typeof root.querySelectorAll === 'function' ? root : document).querySelectorAll('.mem0-modal')
      if (dialogs.length && dialogs[dialogs.length - 1] !== node) return
      const list = items()
      if (!list.length) return
      const activeNow = (root && root.activeElement) || document.activeElement
      if (!node.contains(activeNow)) {
        event.preventDefault()
        list[0].focus()
        return
      }
      const head = list[0]
      const tail = list[list.length - 1]
      if (!event.shiftKey && activeNow === tail) {
        event.preventDefault()
        head.focus()
      } else if (event.shiftKey && activeNow === head) {
        event.preventDefault()
        tail.focus()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return function () { window.removeEventListener('keydown', onKey, true) }
  }, [active, node])
}

/**
 * Reusable modal shell: scrim, pop animation, Escape, focus trap.
 *
 * Centralising it is what keeps the focus and escape rules identical across
 * the six overlays instead of being re-implemented (and forgotten) per view.
 */
function Modal(props) {
  const [modalNode, setModalNode] = useState(null)
  useEscape(props.onClose, props.escape !== false)
  // One callback ref both places the node and hands it to the focus trap, so
  // neither first focus nor the Tab trap can silently lose its target.
  useModalFocus(true, modalNode)
  return h('div', {
    style: S.overlay,
    onClick: function (event) { if (event.target === event.currentTarget) props.onClose() },
  },
    h('div', {
      ref: setModalNode,
      tabIndex: -1,
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': props.label || '记忆面板',
      className: 'mem0-modal',
      style: Object.assign({}, S.modal, props.style || {}),
      onClick: function (event) { event.stopPropagation() },
    },
      h('div', { style: S.modalHead },
        props.icon ? h(Icon, { name: props.icon, size: 14, style: { color: T.dim } }) : null,
        h('h3', { style: S.modalTitle }, props.title),
        props.headExtra || null,
        h('span', { style: S.spacer }),
        props.headActions || null,
        h(Button, { kind: 'ghost', size: 'sm', icon: 'close', title: '关闭（Esc）', onClick: props.onClose })),
      h('div', { className: 'mem0-scroll', style: props.bodyStyle ? Object.assign({}, S.modalBody, props.bodyStyle) : S.modalBody }, props.children)))
}

// --- atoms ---------------------------------------------------------------

/**
 * One button, four kinds.
 *
 *   primary  the single affirmative action of a view
 *   default  secondary actions
 *   ghost    header/toolbar actions that should not draw attention
 *   danger   destructive, only turns red on the confirming second click
 */
function Button(props) {
  const kind = props.kind || 'default'
  const size = props.size || 'md'
  const disabled = Boolean(props.disabled)
  const metrics = size === 'sm'
    ? { height: '24px', padding: '0 9px', fontSize: '11.5px', borderRadius: '7px', gap: '4px' }
    : size === 'xs'
      ? { height: '21px', padding: '0 7px', fontSize: '11px', borderRadius: '6px', gap: '3px' }
      : { height: '30px', padding: '0 13px', fontSize: '12px', borderRadius: '8px', gap: '5px' }
  const skins = {
    primary: { background: T.accent, color: T.onAccent, borderColor: 'transparent', boxShadow: '0 1px 2px rgba(0, 0, 0, 0.14)', fontWeight: 600 },
    default: { background: T.surface, color: T.textSoft, borderColor: T.borderStrong, boxShadow: T.shadowSm, fontWeight: 520 },
    ghost: { background: 'transparent', color: T.dim, borderColor: 'transparent', fontWeight: 520 },
    danger: props.confirming
      ? { background: T.danger, color: T.onAccent, borderColor: 'transparent', fontWeight: 600 }
      : { background: 'transparent', color: T.danger, borderColor: T.dangerLine, fontWeight: 520 },
  }
  const skin = skins[kind] || skins.default
  const style = Object.assign({
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    cursor: disabled ? 'default' : 'pointer', whiteSpace: 'nowrap', userSelect: 'none',
    fontFamily: 'inherit', lineHeight: 1,
  }, metrics, skin, disabled ? { opacity: 0.5 } : null, props.style || {})
  const cls = 'mem0-btn' + (kind === 'primary' ? ' mem0-primary' : '') + (kind === 'ghost' ? ' mem0-ghost' : '')
  return h('button', {
    type: 'button', className: cls, style: style, disabled: disabled,
    ref: props.ref,
    title: props.title || undefined, onClick: props.onClick,
  },
    props.icon ? h(Icon, { name: props.icon, size: size === 'xs' ? 11 : 13 }) : null,
    props.children)
}

/** Small static label: scope, counts, provenance. */
function Chip(props) {
  const tones = {
    neutral: { background: T.sunken, color: T.dim, borderColor: T.border },
    accent: { background: T.accentSoft, color: T.accent, borderColor: T.accentLine },
    success: { background: T.successSoft, color: T.success, borderColor: 'transparent' },
    warn: { background: T.warnSoft, color: T.warn, borderColor: 'transparent' },
    danger: { background: T.dangerSoft, color: T.danger, borderColor: T.dangerLine },
  }
  const tone = tones[props.tone || 'neutral']
  return h('span', {
    title: props.title || undefined,
    style: Object.assign({
      display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '10px',
      height: '17px', padding: '0 6px', borderRadius: '999px', border: '1px solid transparent',
      fontWeight: 550, letterSpacing: '0.01em', whiteSpace: 'nowrap', flex: 'none',
    }, tone, props.style || {}),
  }, props.children)
}

/** A label + value pair, for the compact fact strips. */
function StatCard(props) {
  const active = Boolean(props.active)
  return h('button', {
    type: 'button',
    className: 'mem0-btn',
    style: Object.assign({}, S.statCard, {
      borderColor: active ? T.accentLine : T.border,
      background: active ? T.accentSoft : T.surface,
    }),
    title: props.title || undefined,
    onClick: props.onClick,
  },
    h('span', { style: Object.assign({}, S.statValue, { color: props.color || T.text }) }, String(props.value)),
    h('span', { style: S.statLabel }, props.icon ? h(Icon, { name: props.icon, size: 10 }) : null, props.label))
}

/** Section heading used inside the settings workbench. */
function SectionHead(props) {
  return h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', marginBottom: '2px' } },
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px', minWidth: 0 } },
      h('div', { style: { fontSize: '13px', fontWeight: 650, letterSpacing: '-0.01em' } }, props.title),
      props.hint ? h('div', { style: S.hint }, props.hint) : null),
    h('span', { style: S.spacer }),
    props.actions || null)
}

/**
 * A settings row: title + description on the left, control on the right.
 *
 * Every switch and select in the settings view uses this so the label and the
 * explanation are never separated from the control that changes them.
 */
function SettingRow(props) {
  return h('div', {
    style: {
      display: 'flex', alignItems: 'center', gap: '14px', padding: '11px 13px',
      border: '1px solid ' + T.border, borderRadius: '10px', background: T.surface,
    },
  },
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0, flex: 1 } },
      h('div', { style: { fontSize: '12.5px', fontWeight: 570, display: 'flex', alignItems: 'center', gap: '5px' } },
        props.icon ? h(Icon, { name: props.icon, size: 12, style: { color: T.dim } }) : null,
        props.title),
      props.hint ? h('div', { style: S.hint }, props.hint) : null),
    props.children)
}

/** iOS-style switch; the whole row is the hit target when used in SettingRow. */
function Toggle(props) {
  const on = Boolean(props.checked)
  return h('button', {
    type: 'button', role: 'switch', 'aria-checked': on ? 'true' : 'false',
    disabled: props.disabled,
    onClick: function () { if (!props.disabled && props.onChange) props.onChange(!on) },
    style: {
      position: 'relative', width: '34px', height: '20px', flex: 'none', padding: 0,
      borderRadius: '999px', cursor: props.disabled ? 'default' : 'pointer',
      border: '1px solid ' + (on ? 'transparent' : T.borderStrong),
      background: on ? T.accent : T.sunken,
      transition: 'background .18s ease, border-color .18s ease',
      opacity: props.disabled ? 0.5 : 1,
    },
  }, h('span', {
    style: {
      position: 'absolute', top: '2px', left: on ? '16px' : '2px', width: '14px', height: '14px',
      borderRadius: '50%', background: on ? '#fff' : T.faint,
      boxShadow: '0 1px 2px rgba(0, 0, 0, 0.25)', transition: 'left .18s cubic-bezier(.4, 0, .2, 1)',
    },
  }))
}

/** Two-and-more option segmented control, replacing loose button pairs. */
function Segmented(props) {
  const sliding = Boolean(props.sliding && props.options && props.options.length > 0)
  const activeIdx = sliding ? props.options.findIndex(function (opt) { return opt.value === props.value }) : -1
  const count = props.options ? props.options.length : 0
  return h('div', {
    style: Object.assign({
      display: 'inline-flex', gap: '2px', padding: '2px', borderRadius: '9px',
      background: T.sunken, border: '1px solid ' + T.border,
      position: sliding ? 'relative' : undefined,
      boxSizing: 'border-box',
    }, props.style || {}),
  },
    (sliding && activeIdx >= 0)
      ? h('div', {
          'aria-hidden': 'true',
          className: 'mem0-seg-thumb',
          style: {
            position: 'absolute', top: '2px', bottom: '2px', left: '2px',
            width: 'calc((100% - 4px) / ' + count + ')',
            borderRadius: '7px', background: T.surface, boxShadow: T.shadowSm,
            border: '1px solid ' + T.border,
            transform: 'translateX(' + (activeIdx * 100) + '%)',
            transition: 'transform .28s cubic-bezier(.22, 1, .36, 1)',
            pointerEvents: 'none', zIndex: 0, boxSizing: 'border-box',
          },
        })
      : null,
    props.options.map(function (option) {
    const on = option.value === props.value
    return h('button', {
      key: option.value, type: 'button',
      className: 'mem0-btn',
      disabled: option.disabled,
      title: option.title || undefined,
      'aria-pressed': on ? 'true' : 'false',
      onClick: function () { if (!option.disabled && props.onChange) props.onChange(option.value) },
      style: {
        display: 'inline-flex', alignItems: 'center', justifyContent: sliding ? 'center' : undefined, gap: '5px',
        flex: sliding ? '1 1 0' : undefined, minWidth: sliding ? 0 : undefined,
        position: sliding ? 'relative' : undefined, zIndex: sliding ? 1 : undefined,
        height: sliding ? '28px' : '24px', padding: '0 10px',
        borderRadius: '7px', border: 'none', fontSize: '11.5px', fontFamily: 'inherit',
        cursor: option.disabled ? 'default' : 'pointer', whiteSpace: 'nowrap',
        background: sliding ? 'transparent' : (on ? T.surface : 'transparent'),
        color: on ? T.text : T.dim, fontWeight: on ? 620 : 500,
        boxShadow: sliding ? 'none' : (on ? T.shadowSm : 'none'),
        opacity: option.disabled && !option.loading ? 0.55 : 1,
        transition: 'color .2s ease, opacity .2s ease',
      },
    }, option.loading
      ? h('span', { className: 'mem0-spin', style: { display: 'inline-flex', color: T.accent } }, h(Icon, { name: 'rotate', size: 11 }))
      : (option.icon ? h(Icon, { name: option.icon, size: 11 }) : null), option.label)
  }))
}

/** Centred empty state with one call to action. */
function EmptyState(props) {
  return h('div', { style: S.empty },
    props.icon ? h('div', { style: { display: 'flex', justifyContent: 'center', marginBottom: '7px', color: T.faint, opacity: 0.8 } },
      h(Icon, { name: props.icon, size: 22, stroke: 1.5 })) : null,
    h('div', { style: S.emptyTitle }, props.title),
    props.hint ? h('div', null, props.hint) : null,
    props.action ? h('div', { style: { marginTop: '10px' } }, props.action) : null)
}

/** Inline error banner; used wherever an action can fail. */
function ErrorBox(props) {
  return h('div', { style: S.errorBox },
    h(Icon, { name: 'alert', size: 13, style: { marginTop: '1px' } }),
    h('span', { style: { flex: 1 } }, props.children))
}

/**
 * Decode one API response without losing the reason a request failed.
 *
 * The old helpers called r.json() directly. An HTML/text error page (a proxy
 * 502, an auth redirect, an empty body) then surfaced as "SyntaxError:
 * Unexpected token <" and every HTTP error without a JSON body looked like a
 * crash instead of a readable status. Non-2xx responses are also forced to
 * ok:false so a malformed/proxy response can never be mistaken for success.
 */
function decodeResponse(r) {
  return r.text().then(function (text) {
    let data = null
    if (text) {
      try { data = JSON.parse(text) } catch (error) { data = null }
    }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      const snippet = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160)
      return {
        ok: false,
        status: r.status,
        error: r.ok ? (snippet ? '响应格式异常：' + snippet : '响应为空') : ('HTTP ' + r.status + (snippet ? '：' + snippet : '')),
      }
    }
    if (!r.ok) {
      data.ok = false
      if (data.status === undefined) data.status = r.status
      if (!data.error) data.error = 'HTTP ' + r.status
    }
    return data
  })
}

function get(path) {
  return fetch('/mem0/api' + path).then(decodeResponse)
    .catch(function (e) { return { ok: false, error: String((e && e.message) || e) } })
}
function post(path, body) {
  return fetch('/mem0/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(decodeResponse).catch(function (e) { return { ok: false, error: String((e && e.message) || e) } })
}

function streamDotChat(question, project, handlers) {
  const onDelta = handlers && handlers.onDelta ? handlers.onDelta : function () {}
  const onDone = handlers && handlers.onDone ? handlers.onDone : function () {}
  const onError = handlers && handlers.onError ? handlers.onError : function () {}
  const payload = { question: question, project: project || '' }
  const fallbackNonStream = function () {
    return post('/assistant/chat', payload).then(function (doc) {
      if (!doc || !doc.ok) { onError(errorText(doc, '请稍后重试')); return }
      onDone(doc)
    })
  }
  return fetch('/mem0/api/assistant/chat/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify(payload),
  }).then(function (res) {
    if (!res) return fallbackNonStream()
    if (res.status === 404) return fallbackNonStream()
    if (!res.ok) {
      return decodeResponse(res).then(function (doc) {
        onError(errorText(doc, 'HTTP ' + res.status))
      })
    }
    const ctype = (res.headers && typeof res.headers.get === 'function') ? String(res.headers.get('content-type') || '').toLowerCase() : ''
    const canStream = Boolean(res.body && typeof res.body.getReader === 'function' && (!ctype || ctype.includes('text/event-stream')))
    if (!canStream) {
      return decodeResponse(res).then(function (doc) {
        if (!doc || !doc.ok) { onError(errorText(doc, '请稍后重试')); return }
        onDone(doc)
      })
    }
    const reader = res.body.getReader()
    const decoder = typeof TextDecoder === 'function' ? new TextDecoder('utf-8') : null
    let buffer = ''
    let finished = false
    const handleBlock = function (block) {
      const lines = block.split(/\r?\n/)
      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line.startsWith('data:')) continue
        const jsonStr = line.slice(5).trim()
        if (!jsonStr || jsonStr === '[DONE]') continue
        let ev = null
        try { ev = JSON.parse(jsonStr) } catch (err) { continue }
        if (!ev || typeof ev !== 'object') continue
        if (ev.type === 'delta' && typeof ev.text === 'string' && ev.text) {
          onDelta(ev.text)
        } else if (ev.type === 'done') {
          finished = true
          onDone(ev)
        } else if (ev.type === 'error') {
          finished = true
          onError(ev.error || '流式回答失败')
        }
      }
    }
    const pump = function () {
      return reader.read().then(function (step) {
        if (step.value) {
          buffer += decoder ? decoder.decode(step.value, { stream: !step.done }) : String(step.value)
          const parts = buffer.split(/\r?\n\r?\n/)
          buffer = parts.pop() || ''
          for (const part of parts) handleBlock(part)
        }
        if (step.done) {
          if (buffer.trim()) handleBlock(buffer)
          if (!finished) onDone({ ok: true })
          return
        }
        return pump()
      })
    }
    return pump()
  }).catch(function (err) {
    onError(String((err && err.message) || err || '网络异常'))
  })
}

/** Readable reason for a failed response, never just "undefined". */
function errorText(res, fallback) {
  if (res && res.error) return String(res.error)
  if (res && res.status) return 'HTTP ' + res.status
  return fallback || '未知错误'
}

/** Clipboard write that reports failure asynchronously instead of silently. */
function copyText(text) {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(String(text))
    }
  } catch (error) { return Promise.reject(error) }
  return Promise.reject(new Error('当前环境不支持剪贴板'))
}

/**
 * What the embedding card should say for a given backend and probe result.
 *
 * The wiki backend answers /embed/status with { ok:false, skipped:true,
 * backend:'wiki' } on purpose: it never embeds anything. Treating that as a
 * failed probe showed a red "不可用" badge and an Ollama setup form on a
 * perfectly healthy Markdown vault, so the skipped state is explicit here and
 * exported for the payload self-test.
 */
function embedInfo(embed, wikiActive, backendKnown, hybridVector) {
  // backendKnown=true means /storage answered authoritatively: a stale wiki
  // probe result left over from before a switch to mem0 must not pin the card
  // to "wiki needs no embedding" once the backend really is mem0 again.
  const wiki = backendKnown
    ? Boolean(wikiActive)
    : Boolean(wikiActive) || Boolean(embed && (embed.skipped === true || embed.backend === 'wiki'))
  const hybrid = Boolean(hybridVector || (embed && embed.hybridVector))
  if (wiki) {
    if (embed && embed.ok) {
      return {
        wiki: true, state: 'ready', label: '已就绪', tone: 'success', formVisible: false, configurable: true,
        hint: hybrid ? '已就绪：LLM Wiki 混合向量检索（hybridVector）与切换到 mem0 均可用。' : '已配置可用 Embedding：随时可开启混合向量检索或切换到 mem0 向量库。',
      }
    }
    const wikiFailed = Boolean(embed && embed.error && !embed.model && !embed.backend && !embed.saved && !Array.isArray(embed.candidates))
    if (wikiFailed) {
      return {
        wiki: true, state: 'error', label: '检测失败', tone: 'danger', formVisible: true, configurable: true,
        hint: '检测向量化配置失败：' + String(embed.error),
      }
    }
    if (hybrid) {
      if (embed === null || embed === undefined) {
        return { wiki: true, state: 'checking', label: '检测中…', tone: 'neutral', formVisible: false, configurable: true, hint: '' }
      }
      return {
        wiki: true, state: 'unavailable', label: '需配置', tone: 'warn', formVisible: true, configurable: true,
        hint: '已开启混合向量检索（hybridVector），请配置可用的 Embedding 接口（如本地 Ollama http://127.0.0.1:11434/v1，模型 bge-m3）以启用语义向量召回。',
      }
    }
    if (embed && embed.skipped === false && embed.ok === false) {
      return {
        wiki: true, state: 'unavailable', label: '未就绪', tone: 'warn', formVisible: false, configurable: true,
        hint: '当前未检测到可用的 Embedding 接口；默认 FTS5 全文检索不受影响，如需开启混合向量检索或切换到 mem0，请点「手动配置」。',
      }
    }
    return {
      wiki: true, state: 'skipped', label: '可选配置', tone: 'neutral', formVisible: false, configurable: true,
      hint: '当前使用 Markdown wiki 后端，默认走 SQLite FTS5 全文索引；如需开启混合向量检索（hybridVector）或切换到 mem0 向量库，可先在此配置 Embedding。',
    }
  }
  if (embed === null || embed === undefined) {
    return { wiki: wiki, state: 'checking', label: '检测中…', tone: 'neutral', formVisible: false, configurable: true, hint: '' }
  }
  const failed = Boolean(embed.error && !embed.model && !embed.backend && !embed.saved && !Array.isArray(embed.candidates))
  if (failed) {
    return {
      wiki: wiki, state: 'error', label: '检测失败', tone: 'danger', formVisible: true, configurable: true,
      hint: '检测向量化配置失败：' + String(embed.error),
    }
  }
  if (embed.ok) {
    return { wiki: false, state: 'ready', label: '已就绪', tone: 'success', formVisible: false, configurable: true, hint: '' }
  }
  return {
    wiki: false, state: 'unavailable', label: '不可用', tone: 'danger', formVisible: true, configurable: true,
    hint: '当前对话网关不提供 /v1/embeddings。可指向一个支持它的地址，例如本地 Ollama：http://127.0.0.1:11434/v1，模型 bge-m3；维度必须与记忆库一致。',
  }
}

const DEFAULT_GRAPH_CONFIG = {
  layout: 'force',
  limit: 120,
  hops: 2,
  showOrphans: true,
  theme: 'auto',
  edges: { links: true, tags: true, hierarchy: true, similar: false },
}

function normalizeGraphConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const e = src.edges && typeof src.edges === 'object' ? src.edges : {}
  const layout = src.layout === 'cluster' ? 'cluster' : 'force'
  const rawTheme = String(src.theme || DEFAULT_GRAPH_CONFIG.theme).trim().toLowerCase()
  const theme = (rawTheme === 'light' || rawTheme === 'dark' || rawTheme === 'auto') ? rawTheme : 'auto'
  const limitRaw = Number(src.limit)
  const limit = Number.isFinite(limitRaw) ? Math.max(20, Math.min(500, Math.round(limitRaw))) : DEFAULT_GRAPH_CONFIG.limit
  const hopsRaw = Number(src.hops)
  const hops = Number.isFinite(hopsRaw) ? Math.max(1, Math.min(3, Math.round(hopsRaw))) : DEFAULT_GRAPH_CONFIG.hops
  return {
    layout: layout,
    limit: limit,
    hops: hops,
    showOrphans: src.showOrphans === undefined ? DEFAULT_GRAPH_CONFIG.showOrphans : Boolean(src.showOrphans),
    theme: theme,
    edges: {
      links: e.links === undefined ? DEFAULT_GRAPH_CONFIG.edges.links : Boolean(e.links),
      tags: e.tags === undefined ? DEFAULT_GRAPH_CONFIG.edges.tags : Boolean(e.tags),
      hierarchy: e.hierarchy === undefined ? DEFAULT_GRAPH_CONFIG.edges.hierarchy : Boolean(e.hierarchy),
      similar: e.similar === undefined ? DEFAULT_GRAPH_CONFIG.edges.similar : Boolean(e.similar),
    },
  }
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

const HEX_ID_RE = /^[a-f0-9]{16,32}$/i

function isHexId(value) {
  return HEX_ID_RE.test(String(value || '').trim())
}

/** Strip inline Markdown punctuation for clean single-line subtitles/cards. */
function stripMdInline(text) {
  return String(text || '')
    .replace(/<details>[\s\S]*?<\/details>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\[\[([^\]]+)\]\]/g, function (_, t) { return isHexId(t) ? '' : t })
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|\s)\*([^*\s][^*]*?)\*(?=\s|$|[.,;:!?，。；：！？])/g, '$1$2')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Extract a concise preview for compact home-list cards while reporting
 * whether the full entry contains long or multi-block Markdown content.
 */
function summarizeMarkdown(raw, maxChars) {
  const limit = maxChars || 160
  const src = String(raw || '').replace(/\r\n?/g, '\n')
  const withoutFront = src.replace(/^---\n[\s\S]*?\n---\n?/, '')
  const hasDetails = /<details>[\s\S]*?<\/details>/i.test(withoutFront)
  const clean = withoutFront.replace(/<details>[\s\S]*?<\/details>/gi, '').trim()
  const lines = clean.split('\n')
  const nonEmpty = lines.filter(function (l) { return l.trim().length > 0 })
  const hasBlockMd = hasDetails || /(?:^|\n)\s*(?:#{1,4}\s+|```|>\s+|[-*+]\s+|\d+[.)]\s+|\|[^\n]+\|)/.test(clean)
  // Pick the first substantive paragraph/list lead (skip bare headings & reference footers).
  const picked = []
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim()
    if (!t) {
      if (picked.length) break
      continue
    }
    if (/^#{1,6}\s+/.test(t)) {
      if (picked.length) break
      continue
    }
    if (/^参考来源[:：]/.test(t) || /^---+$/.test(t) || /^```/.test(t)) {
      if (picked.length) break
      continue
    }
    picked.push(t.replace(/^[-*+]\s+/, '').replace(/^\d+[.)]\s+/, '').replace(/^>\s?/, ''))
    if (picked.join(' ').length >= limit) break
  }
  let lead = picked.join(' ').trim()
  if (!lead) lead = stripMdInline(clean)
  let truncated = false
  if (lead.length > limit) {
    lead = lead.slice(0, limit).replace(/\s+\S*$/, function (m) { return m.length < 18 ? '' : m }) + '…'
    truncated = true
  } else if (clean.length > lead.length + 18 || hasDetails || nonEmpty.length > picked.length) {
    truncated = true
  }
  return {
    text: lead,
    truncated: truncated,
    charCount: withoutFront.trim().length,
    lineCount: nonEmpty.length,
    hasBlockMd: hasBlockMd,
  }
}

/** Safe, zero-dependency inline Markdown renderer using React elements. */
function renderInlineMd(text, opts, keyPrefix) {
  const str = String(text || '')
  if (!str) return null
  const options = opts || {}
  const prefix = keyPrefix || 'in'
  const tokenRe = /`([^`\n]+)`|\[\[([^\]\n]+)\]\]|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|~~([^~\n]+?)~~|\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*/g
  const out = []
  let last = 0
  let idx = 0
  let m
  while ((m = tokenRe.exec(str)) !== null) {
    if (m.index > last) {
      out.push(highlight(str.slice(last, m.index), options.query))
    }
    const k = prefix + '-' + (idx++)
    if (m[1] !== undefined) {
      out.push(h('code', { key: k }, highlight(m[1], options.query)))
    } else if (m[2] !== undefined) {
      const target = m[2].trim()
      const isRef = isHexId(target)
      const label = isRef ? ('#' + target.slice(0, 6)) : target
      const cls = isRef ? 'mem0-wikilink mem0-wikilink-ref' : 'mem0-wikilink'
      if (typeof options.onWikiLink === 'function') {
        out.push(h('button', {
          key: k, type: 'button', className: cls,
          title: isRef ? ('查看引用记忆：' + target) : ('跳转到主题：' + target),
          onClick: function (e) { e.stopPropagation(); options.onWikiLink(target, isRef) },
        }, isRef ? null : h(Icon, { name: 'link', size: 9 }), label))
      } else {
        out.push(h('span', { key: k, className: cls, title: target }, label))
      }
    } else if (m[3] !== undefined && m[4] !== undefined) {
      out.push(h('a', { key: k, href: m[4], target: '_blank', rel: 'noopener noreferrer', onClick: function (e) { e.stopPropagation() } }, highlight(m[3], options.query)))
    } else if (m[5] !== undefined || m[6] !== undefined) {
      const inner = m[5] !== undefined ? m[5] : m[6]
      out.push(h('strong', { key: k }, renderInlineMd(inner, options, k + 'b')))
    } else if (m[7] !== undefined) {
      out.push(h('del', { key: k }, renderInlineMd(m[7], options, k + 'd')))
    } else if (m[8] !== undefined) {
      out.push(h('em', { key: k }, renderInlineMd(m[8], options, k + 'i')))
    }
    last = tokenRe.lastIndex
  }
  if (last < str.length) {
    out.push(highlight(str.slice(last), options.query))
  }
  return out.length === 1 ? out[0] : out
}

function parseMdTableRow(line) {
  return String(line || '').trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) { return c.trim() })
}

function renderMdBlocks(src, opts, keyPrefix) {
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n')
  const blocks = []
  let i = 0
  let bk = 0
  const nextKey = function (tag) { return (keyPrefix || 'md') + '-' + tag + '-' + (bk++) }
  const isTableSep = function (line) {
    return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(String(line || '').trim())
  }
  const isBlockStart = function (line, nextLine) {
    const t = String(line || '').trim()
    if (!t) return true
    if (/^```/.test(t)) return true
    if (/^#{1,4}\s+/.test(t)) return true
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) return true
    if (/^>\s?/.test(t)) return true
    if (/^[-*+]\s+/.test(t)) return true
    if (/^\d+[.)]\s+/.test(t)) return true
    if (t.indexOf('|') !== -1 && isTableSep(nextLine)) return true
    return false
  }

  while (i < lines.length) {
    const rawLine = lines[i]
    const trimmed = rawLine.trim()
    if (!trimmed) { i++; continue }

    // Fenced code block
    if (/^```/.test(trimmed)) {
      const lang = trimmed.slice(3).trim()
      const codeLines = []
      i++
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      blocks.push(h('pre', { key: nextKey('pre'), 'data-lang': lang || undefined }, h('code', null, codeLines.join('\n'))))
      continue
    }

    // Headings H1..H4
    const hm = trimmed.match(/^(#{1,4})\s+(.+)$/)
    if (hm) {
      const tag = 'h' + hm[1].length
      const k = nextKey(tag)
      blocks.push(h(tag, { key: k }, renderInlineMd(hm[2], opts, k)))
      i++
      continue
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(h('hr', { key: nextKey('hr') }))
      i++
      continue
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const qLines = []
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''))
        i++
      }
      const k = nextKey('bq')
      blocks.push(h('blockquote', { key: k }, renderMdBlocks(qLines.join('\n'), opts, k)))
      continue
    }

    // Pipe table
    if (trimmed.indexOf('|') !== -1 && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const headers = parseMdTableRow(rawLine)
      i += 2
      const rows = []
      while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') !== -1) {
        rows.push(parseMdTableRow(lines[i]))
        i++
      }
      const k = nextKey('tbl')
      blocks.push(h('table', { key: k },
        h('thead', null, h('tr', null, headers.map(function (c, ci) { return h('th', { key: ci }, renderInlineMd(c, opts, k + 'h' + ci)) }))),
        h('tbody', null, rows.map(function (r, ri) {
          return h('tr', { key: ri }, headers.map(function (_, ci) { return h('td', { key: ci }, renderInlineMd(r[ci] || '', opts, k + 'r' + ri + 'c' + ci)) }))
        }))))
      continue
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(rawLine)) {
      const items = []
      while (i < lines.length) {
        const lm = lines[i].match(/^\s*[-*+]\s+(.+)$/)
        if (lm) {
          items.push(lm[1])
          i++
        } else if (items.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*\d+[.)]\s+/.test(lines[i])) {
          items[items.length - 1] += '\n' + lines[i].trim()
          i++
        } else {
          break
        }
      }
      const k = nextKey('ul')
      blocks.push(h('ul', { key: k }, items.map(function (it, ii) {
        const parts = it.split('\n')
        return h('li', { key: ii }, parts.map(function (pt, pi) {
          return pi === 0 ? renderInlineMd(pt, opts, k + 'i' + ii + 'p' + pi) : [h('br', { key: 'br' + pi }), renderInlineMd(pt, opts, k + 'i' + ii + 'p' + pi)]
        }))
      })))
      continue
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(rawLine)) {
      const items = []
      while (i < lines.length) {
        const lm = lines[i].match(/^\s*\d+[.)]\s+(.+)$/)
        if (lm) {
          items.push(lm[1])
          i++
        } else if (items.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*[-*+]\s+/.test(lines[i])) {
          items[items.length - 1] += '\n' + lines[i].trim()
          i++
        } else {
          break
        }
      }
      const k = nextKey('ol')
      blocks.push(h('ol', { key: k }, items.map(function (it, ii) {
        const parts = it.split('\n')
        return h('li', { key: ii }, parts.map(function (pt, pi) {
          return pi === 0 ? renderInlineMd(pt, opts, k + 'i' + ii + 'p' + pi) : [h('br', { key: 'br' + pi }), renderInlineMd(pt, opts, k + 'i' + ii + 'p' + pi)]
        }))
      })))
      continue
    }

    // Paragraph
    const pLines = []
    while (i < lines.length) {
      if (pLines.length && isBlockStart(lines[i], lines[i + 1])) break
      pLines.push(lines[i])
      i++
    }
    const pk = nextKey('p')
    blocks.push(h('p', { key: pk }, pLines.map(function (pl, pi) {
      return pi === 0 ? renderInlineMd(pl, opts, pk + 'l' + pi) : [h('br', { key: 'br' + pi }), renderInlineMd(pl, opts, pk + 'l' + pi)]
    })))
  }
  return blocks
}

/** Full Markdown block + inline renderer (with native <details> support). */
function MarkdownView(props) {
  const raw = String(props.text || '')
  const opts = { query: props.query, onWikiLink: props.onWikiLink }
  const cls = 'mem0-md' + (props.compact ? ' mem0-md-compact' : '') + (props.className ? (' ' + props.className) : '')
  if (!raw.trim()) return h('div', { className: cls, style: props.style }, null)
  const parts = []
  const detRe = /<details>\s*(?:<summary>([\s\S]*?)<\/summary>)?([\s\S]*?)<\/details>/gi
  let last = 0
  let idx = 0
  let m
  while ((m = detRe.exec(raw)) !== null) {
    if (m.index > last) {
      parts.push(h('div', { key: 'seg-' + idx++ }, renderMdBlocks(raw.slice(last, m.index), opts, 's' + idx)))
    }
    const sumText = (m[1] || '展开详情').trim()
    const bodyText = (m[2] || '').trim()
    parts.push(h('details', { key: 'det-' + idx++ },
      h('summary', null, sumText),
      h('div', { style: { marginTop: '6px' } }, renderMdBlocks(bodyText, opts, 'd' + idx))))
    last = detRe.lastIndex
  }
  if (last < raw.length) {
    parts.push(h('div', { key: 'seg-' + idx++ }, renderMdBlocks(raw.slice(last), opts, 's' + idx)))
  }
  return h('div', { className: cls, style: props.style }, parts)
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

/** Scope → tone/label, shared by every view that renders a memory. */
const SCOPE_META = {
  global: { label: '全局', tone: 'accent', icon: 'globe' },
  project: { label: '项目', tone: 'success', icon: 'folder' },
  session: { label: '会话', tone: 'warn', icon: 'message' },
}

/** `source` is an internal token ("sweep", "autosave"); show it in Chinese. */
const SOURCE_LABEL = {
  sweep: '自动提炼', autosave: '自动保存', backfill: '回填', ingest: '手动提炼',
  migrated: '迁移导入', query: '问答', test: '测试',
}

function sourceLabel(source) {
  return SOURCE_LABEL[source] || source || '手动'
}

function ScopeChip(props) {
  const meta = SCOPE_META[props.scope]
  if (!meta) return null
  return h(Chip, { tone: meta.tone, title: '可见范围：' + props.title },
    h(Icon, { name: meta.icon, size: 9 }), meta.label)
}

/**
 * A memory row.
 *
 * The old row put eight equal-weight buttons under every memory, which made
 * a list of memories read as a wall of buttons. Here the content leads, two
 * frequent actions sit beside it as quiet icon buttons, and everything else
 * (page, transcript, scope, about, delete) moves into one overflow menu that
 * is only open for one row at a time.
 */
function MemoryRow(props) {
  const row = props.row
  const pending = typeof props.pending === 'boolean' ? props.pending : (props.pending === row.id)
  const menuOpen = typeof props.menuOpen === 'boolean' ? props.menuOpen : (props.menuFor === row.id)
  const selected = typeof props.selected === 'boolean' ? props.selected : Boolean(props.selected && props.selected[row.id])
  // Callback refs, not useRef: the placement effect has to run on the real DOM
  // node, and a callback ref fires exactly when React attaches or detaches it.
  const [menuNode, setMenuNode] = useState(null)
  const [moreNode, setMoreNode] = useState(null)
  const [menuPos, setMenuPos] = useState(null)

  // The menu is a fixed layer placed from the button's measured position.
  // Rendering it inside the row (position:absolute) broke in two ways: the
  // panel body scrolls, so it was clipped at the bottom edge, and the document
  // click handler that closes it also fired on clicks inside the modal - the
  // user had to click twice to act.
  useEffect(function () {
    if (!menuOpen) { setMenuPos(null); return }
    const place = function () {
      const button = moreNode
      if (!button || typeof button.getBoundingClientRect !== 'function') return
      const rect = button.getBoundingClientRect()
      // Count what the menu will actually render. A global row also shows
      // "页面 / 原文" on the wiki backend (5 entries, not 4), so the old
      // underestimate let the bottom entry fall off-screen near the edge.
      const count = (props.onPage ? 1 : 0) + (props.onTranscript ? 1 : 0)
        + (row.scope !== 'project' ? 1 : 0) + (row.scope !== 'global' ? 1 : 0) + 2
      const height = count * 27 + 20
      const below = rect.bottom + 4
      const openUp = below + height > window.innerHeight
      setMenuPos({
        top: openUp ? Math.max(8, rect.top - height - 4) : below,
        right: Math.max(8, window.innerWidth - rect.right),
      })
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return function () {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [menuOpen, moreNode])
  // A click inside the menu must not reach the document-level "close" rule.
  useEffect(function () {
    if (!menuOpen) return undefined
    const node = menuNode
    if (!node) return undefined
    const stop = function (event) { event.stopPropagation() }
    node.addEventListener('mousedown', stop)
    return function () { node.removeEventListener('mousedown', stop) }
  }, [menuOpen, menuNode])

  const actions = []
  if (row.kind === 'topic' && props.onOpenWiki) actions.push({ key: 'wiki', label: '在百科中阅读', icon: 'book', run: function () { props.onOpenWiki(row) } })
  if (props.onPage) actions.push({ key: 'page', label: '页面', icon: 'file', run: function () { props.onPage(row.id) } })
  if (props.onTranscript) actions.push({ key: 'raw', label: '原文', icon: 'history', run: function () { props.onTranscript(row.id) } })
  if (row.scope !== 'project') {
    actions.push({ key: 'toProject', label: '提升为项目级', icon: 'arrowUp', run: function () { props.onPromote(row.id, 'project') } })
  }
  if (row.scope !== 'global') {
    actions.push({ key: 'toGlobal', label: '提升为全局', icon: 'arrowUp', run: function () { props.onPromote(row.id, 'global') } })
  }
  actions.push({
    key: 'about',
    label: row.about === 'agent' ? '改为关于我' : '记为助手笔记',
    icon: row.about === 'agent' ? 'user' : 'bot',
    run: function () { props.onAbout(row.id, row.about === 'agent' ? 'user' : 'agent') },
  })
  actions.push({
    key: 'delete',
    label: pending ? '再次点击确认删除' : '删除',
    icon: 'trash',
    danger: true,
    confirming: pending,
    keepOpen: !pending,
    run: function () { props.onRemove(row.id) },
  })

  const isTopic = row.kind === 'topic'
  const summary = useMemo(function () {
    return summarizeMarkdown(row.memory, 180)
  }, [row.memory, isTopic])
  const isLong = isTopic || summary.truncated || summary.hasBlockMd || summary.lineCount > 3
  const qLower = String(props.query || '').trim().toLowerCase()
  const queryInTail = Boolean(qLower && isLong && summary.text.toLowerCase().indexOf(qLower) === -1 && String(row.memory || '').toLowerCase().indexOf(qLower) !== -1)
  const mdOpts = { query: props.query, onWikiLink: props.onWikiLink }
  const rowTags = Array.isArray(row.tags) ? row.tags : []

  const cardStyle = {
    position: 'relative',
    height: '150px',
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    padding: '11px 12px 9px',
    borderRadius: '11px',
    border: '1px solid ' + (selected ? T.accent : (isTopic ? T.accentLine : T.border)),
    background: selected
      ? T.accentSoft
      : (isTopic ? 'color-mix(in srgb, var(--mem0-accent) 4%, var(--mem0-surface))' : T.surface),
    boxShadow: isTopic ? ('inset 0 2px 0 ' + T.accent + ', ' + T.shadowSm) : T.shadowSm,
    overflow: 'hidden',
  }

  return h('div', {
    className: 'mem0-memcard',
    style: cardStyle,
  },
    // Top header: fixed single row (checkbox + title/scope + subtle tool icons)
    h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', minHeight: '22px', flex: 'none' } },
      h('input', {
        type: 'checkbox', checked: selected, title: '选择这条记忆',
        onClick: function (e) { e.stopPropagation() },
        onChange: function () { props.onSelect(row.id) },
        style: { margin: 0, cursor: 'pointer', accentColor: T.accent, width: '13px', height: '13px', flex: 'none' },
      }),
      isTopic
        ? h('button', {
            type: 'button',
            onClick: function (e) { e.stopPropagation(); if (props.onOpenWiki) props.onOpenWiki(row); else if (props.onEdit) props.onEdit(row) },
            title: (row.title || '主题百科') + '（点击打开主题百科）',
            style: {
              display: 'inline-flex', alignItems: 'center', gap: '5px', padding: 0, border: 'none',
              background: 'transparent', color: T.accent, fontSize: '12.6px', fontWeight: 660,
              fontFamily: 'inherit', cursor: 'pointer', textAlign: 'left', flex: 1, minWidth: 0,
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            },
          },
            h(Icon, { name: 'book', size: 12, style: { flex: 'none' } }),
            h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.title || '主题百科'))
        : h('div', { style: { display: 'flex', alignItems: 'center', gap: '5px', flex: 1, minWidth: 0, overflow: 'hidden' } },
            h(ScopeChip, { scope: row.scope }),
            row.about === 'agent' ? h(Chip, { tone: 'neutral' }, '助手笔记') : null,
            row.status === 'superseded' ? h(Chip, { tone: 'warn', title: row.superseded_by ? ('已被 ' + row.superseded_by + ' 替代') : '已被更新的事实替代' }, '已过时') : null,
            row.strength !== undefined && row.recalled
              ? h(Chip, { tone: 'neutral', title: '遗忘曲线强度，越接近 1 越新鲜' }, '强度 ' + row.strength)
              : null),
      h('div', { className: 'mem0-card-tools', style: { display: 'flex', gap: '2px', flex: 'none', alignItems: 'center' } },
        (row.status === 'superseded' && props.onRestore)
          ? h(Button, { kind: 'ghost', size: 'xs', icon: 'rotate', title: '恢复为生效记忆', onClick: function () { props.onRestore(row.id) } }, '恢复')
          : null,
        h(Button, {
          kind: 'ghost', size: 'xs', icon: 'copy', title: '复制内容',
          onClick: function () { copyText(String(row.memory)).catch(function () {}) },
        }),
        h(Button, {
          kind: 'ghost', size: 'xs', title: '更多操作', icon: 'sliders',
          ref: setMoreNode,
          style: menuOpen ? { background: T.surfaceActive, color: T.text } : null,
          onClick: function (e) { e.stopPropagation(); props.onMenu(menuOpen ? '' : row.id) },
        }))),
    // Middle body: strictly clamped 3-line rendered summary so every card has identical height
    h('div', {
      className: 'mem0-clamp-3',
      style: Object.assign({}, S.text, {
        flex: 1, minHeight: 0, fontSize: '12.4px', lineHeight: 1.58,
        color: row.status === 'superseded' ? T.dim : T.text,
        textDecoration: row.status === 'superseded' ? 'line-through' : 'none',
      }),
    }, renderInlineMd(isLong ? summary.text : row.memory, mdOpts, 'row-' + row.id)),
    // Bottom footer: aligned metadata + 百科 / 详细 action buttons
    h('div', {
      style: {
        display: 'flex', alignItems: 'center', gap: '6px', paddingTop: '7px',
        borderTop: '1px solid ' + T.border, flex: 'none', minHeight: '22px',
      },
    },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '5px', flex: 1, minWidth: 0, overflow: 'hidden', fontSize: '10.6px', color: T.faint, whiteSpace: 'nowrap' } },
        isTopic ? h(Chip, { tone: 'accent' }, '主题页') : null,
        (isTopic && rowTags.length) ? h(Chip, { tone: 'neutral' }, '#' + rowTags[0]) : null,
        !isTopic ? h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, sourceLabel(row.source)) : null,
        !isTopic ? h('span', { style: { opacity: 0.45 } }, '·') : null,
        h('span', { style: { fontVariantNumeric: 'tabular-nums', flex: 'none' } }, String(row.created_at || '').slice(0, 10))),
      (isTopic && props.onOpenWiki)
        ? h(Button, { kind: 'ghost', size: 'xs', icon: 'book', title: '在主题百科中阅读', onClick: function (e) { e.stopPropagation(); props.onOpenWiki(row) } }, '百科')
        : null,
      h('button', {
        type: 'button', className: 'mem0-detail-btn',
        title: '查看完整渲染内容（共 ' + summary.charCount + ' 字）',
        onClick: function (e) { e.stopPropagation(); if (props.onEdit) props.onEdit(row) },
      }, h(Icon, { name: 'eye', size: 10 }), queryInTail ? '命中 · 详细' : '详细')),
    menuOpen
      ? h('div', {
          ref: setMenuNode,
          role: 'menu',
          className: 'mem0-menu',
          style: {
            position: 'fixed',
            top: menuPos ? menuPos.top : -9999,
            right: menuPos ? menuPos.right : 8,
            visibility: menuPos ? 'visible' : 'hidden',
            zIndex: 1100, minWidth: '168px',
            padding: '4px', borderRadius: '10px', border: '1px solid ' + T.borderStrong,
            background: T.raised, boxShadow: T.shadowMd,
          },
        }, actions.map(function (action) {
          const isConfirming = Boolean(action.confirming)
          return h('button', {
            key: action.key, type: 'button', role: 'menuitem',
            className: isConfirming ? 'mem0-primary' : 'mem0-ghostrow',
            onMouseDown: function (e) { e.preventDefault() },
            onClick: function (e) {
              e.stopPropagation()
              if (!action.keepOpen) props.onMenu('')
              action.run()
            },
            style: {
              display: 'flex', alignItems: 'center', gap: '7px', width: '100%', height: '27px',
              padding: '0 8px', border: 'none', borderRadius: '6px',
              background: isConfirming ? T.danger : 'transparent',
              color: isConfirming ? T.onAccent : (action.danger ? T.danger : T.textSoft),
              fontWeight: isConfirming ? 600 : 400,
              fontSize: '11.5px', fontFamily: 'inherit', cursor: 'pointer', textAlign: 'left',
            },
          }, h(Icon, { name: action.icon, size: 11 }), action.label)
        }))
      : null)
}
const MemoMemoryRow = memo(MemoryRow)

const DOT_STYLE_PRESETS = [
  {
    id: 'chief',
    label: '精炼幕僚',
    hint: '先给结论，短要点汇报，不废话',
    persona: '你是我的全局研发幕僚 Dot。回答和汇报始终先给结论，按项目分条列出关键成果、风险与待办，语言精炼直接，不说客套话。',
    instructions: '先给结论再给要点；涉及代码改动或验证结果必须基于真实记录，禁止编造。',
  },
  {
    id: 'pm',
    label: '项目经理',
    hint: '关注进度里程碑、卡点与下一步',
    persona: '你是我的项目进度助理 Dot。重点追踪每个项目的里程碑完成度、阻塞原因和下一步行动项，帮我一眼把握全局节奏。',
    instructions: '按【已完成 / 进行中 / 有阻塞】清晰归类，突出需要我决策或拍板的事项。',
  },
  {
    id: 'buddy',
    label: '技术搭子',
    hint: '偏工程视角，交代改动模块与测试',
    persona: '你是我的技术搭子 Dot。汇报项目进展时用工程师视角交代改动了哪些模块、做了什么技术取舍、测试是否通过，语气自然轻松。',
    instructions: '保留关键文件名、版本与测试结果，遗留坑点直接指出来。',
  },
]

function isProjectWatchedByDot(projectName, cfg) {
  const name = String(projectName || '').trim()
  if (!cfg) return true
  const mode = String(cfg.scopeMode || 'all')
  const list = Array.isArray(cfg.projects) ? cfg.projects : []
  if (mode === 'include') return Boolean(name) && list.indexOf(name) !== -1
  if (mode === 'exclude') return list.indexOf(name) === -1
  return true
}

function DotConfigModal(props) {
  const {
    overview, reportsData, sessions, titles, initialTab, onSaved, onClose,
  } = props
  const [tab, setTab] = useState(initialTab || 'projects')
  const [cfg, setCfg] = useState(function () {
    return Object.assign({
      enabled: true, mode: 'realtime', scopeMode: 'all', projects: [],
      minTurns: 2, idleSeconds: 90, detailLevel: 'standard', toastNotify: true, provider: '', model: '',
    }, (reportsData && reportsData.config) || (overview && overview.monitor) || {})
  })
  const [models, setModels] = useState(function () {
    return (overview && overview.models) || { activeProvider: '', activeModel: '', providers: [] }
  })
  const [globalPersona, setGlobalPersona] = useState(function () {
    return (overview && overview.global && overview.global.persona) || ''
  })
  const [globalInstructions, setGlobalInstructions] = useState(function () {
    return (overview && overview.global && overview.global.instructions) || ''
  })
  const [projList, setProjList] = useState(function () {
    return (overview && Array.isArray(overview.projects)) ? overview.projects : []
  })
  const [expandedProj, setExpandedProj] = useState('')
  const [projPersonaDraft, setProjPersonaDraft] = useState('')
  const [projInstDraft, setProjInstDraft] = useState('')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [err, setErr] = useState('')

  // Session custom tab state
  const sessList = Array.isArray(sessions) ? sessions : []
  const [pickedSess, setPickedSess] = useState(function () { return (sessList[0] && sessList[0].id) || '' })
  const [sessPersona, setSessPersona] = useState('')
  const [sessInst, setSessInst] = useState('')
  const [sessLoaded, setSessLoaded] = useState(false)

  useEffect(function () {
    get('/assistant/overview').then(function (res) {
      if (!res || !res.ok) return
      if (res.global) {
        setGlobalPersona(res.global.persona || '')
        setGlobalInstructions(res.global.instructions || '')
      }
      if (Array.isArray(res.projects)) setProjList(res.projects)
      if (res.monitor) setCfg(function (prev) { return Object.assign({}, prev, res.monitor) })
      if (res.models) setModels(res.models)
    })
  }, [])

  useEffect(function () {
    if (tab !== 'session' || !pickedSess) return
    setSessLoaded(false)
    get('/session-config?session=' + encodeURIComponent(pickedSess)).then(function (res) {
      setSessLoaded(true)
      if (!res || !res.ok) return
      setSessPersona(res.persona || '')
      setSessInst(res.instructions || '')
    })
  }, [tab, pickedSess])

  const allProjects = useMemo(function () {
    const map = {}
    for (const p of projList) {
      if (p && p.project) map[p.project] = Object.assign({}, p)
    }
    for (const s of sessList) {
      if (s && s.project && !map[s.project]) {
        map[s.project] = { project: s.project, cwd: '', persona: '', instructions: '', configured: false, sessionCount: 0 }
      }
    }
    const summaryList = (reportsData && Array.isArray(reportsData.projectSummary)) ? reportsData.projectSummary : []
    for (const ps of summaryList) {
      if (ps && ps.project && !map[ps.project]) {
        map[ps.project] = { project: ps.project, cwd: '', persona: '', instructions: '', configured: false, sessionCount: 0 }
      }
    }
    return Object.keys(map).sort().map(function (k) { return map[k] })
  }, [projList, sessList, reportsData])

  const flashNotice = function (msg) {
    setNotice(msg)
    setErr('')
    setTimeout(function () { setNotice(function (cur) { return cur === msg ? '' : cur }) }, 2400)
  }

  const toggleProjectWatch = function (projectName, wantOn) {
    const names = allProjects.map(function (p) { return p.project })
    const offList = names.filter(function (n) {
      return n === projectName ? !wantOn : !isProjectWatchedByDot(n, cfg)
    })
    const nextPatch = offList.length === 0
      ? { scopeMode: 'all', projects: [] }
      : { scopeMode: 'exclude', projects: offList }
    const nextCfg = Object.assign({}, cfg, nextPatch)
    setCfg(nextCfg)
    post('/assistant/config', nextCfg).then(function (res) {
      if (!res || !res.ok) { setErr('保存关注状态失败：' + errorText(res, '请稍后重试')); return }
      if (res.config) setCfg(res.config)
      flashNotice(wantOn ? ('已开始关注 ' + projectName) : ('已忽略 ' + projectName))
      if (onSaved) onSaved()
    })
  }

  const openProjectStyle = function (item) {
    if (expandedProj === item.project) { setExpandedProj(''); return }
    setExpandedProj(item.project)
    setProjPersonaDraft(item.persona || '')
    setProjInstDraft(item.instructions || '')
  }

  const saveProjectStyle = function (item) {
    if (!item || !item.cwd) {
      setErr('该项目暂无本地目录记录，先在该项目下聊一轮即可定制。')
      return
    }
    setSaving(true)
    post('/assistant/persona', {
      scope: 'project', cwd: item.cwd, persona: projPersonaDraft, instructions: projInstDraft,
    }).then(function (res) {
      setSaving(false)
      if (!res || !res.ok) { setErr('保存项目偏好失败：' + errorText(res, '请稍后重试')); return }
      setProjList(function (prev) {
        return prev.map(function (p) {
          return p.project === item.project
            ? Object.assign({}, p, { persona: projPersonaDraft, instructions: projInstDraft, configured: Boolean(projPersonaDraft.trim() || projInstDraft.trim()) })
            : p
        })
      })
      flashNotice('已保存「' + item.project + '」专属偏好')
      if (onSaved) onSaved()
    })
  }

  const saveStyleAndMonitor = function () {
    setSaving(true)
    setErr('')
    Promise.all([
      post('/assistant/persona', { scope: 'global', persona: globalPersona, instructions: globalInstructions }),
      post('/assistant/config', cfg),
    ]).then(function (results) {
      setSaving(false)
      const r1 = results[0]
      const r2 = results[1]
      if (!r1 || !r1.ok) { setErr('保存风格失败：' + errorText(r1, '请稍后重试')); return }
      if (!r2 || !r2.ok) { setErr('保存汇报设置失败：' + errorText(r2, '请稍后重试')); return }
      if (r2.config) setCfg(r2.config)
      flashNotice('Dot 配置已保存并生效')
      if (onSaved) onSaved()
    })
  }

  const saveSessionStyle = function () {
    if (!pickedSess) return
    setSaving(true)
    post('/assistant/persona', {
      scope: 'session', session: pickedSess, persona: sessPersona, instructions: sessInst,
    }).then(function (res) {
      setSaving(false)
      if (!res || !res.ok) { setErr('保存会话定制失败：' + errorText(res, '请稍后重试')); return }
      flashNotice('该会话的定制已保存')
      if (onSaved) onSaved()
    })
  }

  const modeChoices = [
    { value: 'realtime', title: '有阶段成果就自动汇报', desc: '检测到某项目完成阶段任务或遇阻时，自动整理一条简报。' },
    { value: 'manual', title: '只在我点刷新或提问时总结', desc: '后台不主动打扰，需要时点「刷新」或直接问 Dot。' },
    { value: 'off', title: '暂停自动汇报', desc: '暂时关闭后台监测，随时可重新开启。' },
  ]

  return h(Modal, {
    title: '配置 Dot 助理', icon: 'sliders', label: '配置 Dot 助理',
    style: { width: 'min(640px, 94vw)', maxHeight: '86vh' },
    onClose: onClose,
    headExtra: notice ? h(Chip, { tone: 'success', icon: 'check' }, notice) : null,
  },
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
      h(Segmented, {
        value: tab, onChange: setTab, sliding: true,
        options: [
          { value: 'projects', label: '关注的项目', icon: 'folder' },
          { value: 'style', label: '汇报与性格', icon: 'sparkles' },
          { value: 'session', label: '单会话定制', icon: 'message' },
        ],
      }),
      err ? h(ErrorBox, null, err) : null,

      tab === 'projects'
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
            h('div', { style: S.hint }, '打开开关，Dot 就会持续关注这个项目，并在有阶段成果时向你汇报；关掉开关则会忽略该项目。'),
            allProjects.length === 0
              ? h('div', { style: { padding: '18px', borderRadius: '10px', background: T.sunken, textAlign: 'center', fontSize: '12px', color: T.dim } }, '暂时还没有检测到本地项目，在任意项目里开始对话后会自动出现在这里。')
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                  allProjects.map(function (item) {
                    const watched = isProjectWatchedByDot(item.project, cfg)
                    const isExp = expandedProj === item.project
                    return h('div', {
                      key: item.project,
                      style: {
                        borderRadius: '10px', border: '1px solid ' + (watched ? T.borderStrong : T.border),
                        background: watched ? T.surface : T.sunken, padding: '9px 11px',
                        display: 'flex', flexDirection: 'column', gap: '8px',
                      },
                    },
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                        h('span', { style: Object.assign({}, S.dot, { background: watched ? T.success : T.faint }) }),
                        h('span', { style: { fontSize: '12.5px', fontWeight: 620, color: watched ? T.text : T.dim, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.project),
                        item.configured ? h(Chip, { tone: 'accent' }, '已定制') : null,
                        item.sessionCount ? h('span', { style: { fontSize: '11px', color: T.faint } }, item.sessionCount + ' 会话') : null,
                        item.cwd
                          ? h(Button, { kind: 'ghost', size: 'xs', onClick: function () { openProjectStyle(item) } }, isExp ? '收起' : '专属偏好')
                          : null,
                        h(Toggle, {
                          checked: watched,
                          onChange: function (v) { toggleProjectWatch(item.project, v) },
                        })),
                      isExp
                        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px', paddingTop: '6px', borderTop: '1px solid ' + T.border } },
                            h('div', { style: S.hint }, '给「' + item.project + '」加一句专属偏好，写完后该项目下的新旧对话都会生效：'),
                            h(Textarea, {
                              value: projPersonaDraft, style: { minHeight: '64px' },
                              placeholder: '例如：这是核心生产后端项目，汇报时重点强调接口变更与回归测试结果。',
                              onChange: function (e) { setProjPersonaDraft(e.target.value) },
                            }),
                            h(Textarea, {
                              value: projInstDraft, style: { minHeight: '52px' },
                              placeholder: '该项目下必须遵守的规则（可选），例如：禁止修改生产配置。',
                              onChange: function (e) { setProjInstDraft(e.target.value) },
                            }),
                            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '6px' } },
                              h(Button, { kind: 'ghost', size: 'xs', onClick: function () { setExpandedProj('') } }, '取消'),
                              h(Button, { kind: 'primary', size: 'xs', icon: 'check', disabled: saving, onClick: function () { saveProjectStyle(item) } }, '保存偏好')))
                        : null)
                  })))
        : null,

      tab === 'style'
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
              h('div', { style: { fontSize: '12px', fontWeight: 640, color: T.text } }, '1. 希望 Dot 怎么跟你汇报与对话'),
              h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
                DOT_STYLE_PRESETS.map(function (preset) {
                  return h('button', {
                    key: preset.id, type: 'button',
                    title: preset.hint,
                    onClick: function () { setGlobalPersona(preset.persona); setGlobalInstructions(preset.instructions) },
                    style: {
                      display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '5px 10px', borderRadius: '999px',
                      border: '1px solid ' + T.borderStrong, background: T.surface, color: T.textSoft,
                      fontSize: '11.5px', fontWeight: 560, cursor: 'pointer', fontFamily: 'inherit',
                    },
                  }, h(Icon, { name: 'sparkles', size: 11, style: { color: T.accent } }), preset.label)
                })),
              h(Textarea, {
                value: globalPersona, style: { minHeight: '72px' },
                placeholder: '用自然语言描述你希望 Dot 的性格与汇报风格（留空也可直接使用）',
                onChange: function (e) { setGlobalPersona(e.target.value) },
              }),
              h(Textarea, {
                value: globalInstructions, style: { minHeight: '54px' },
                placeholder: '全局硬性规则（可选），例如：始终使用简体中文，先给结论再给细节。',
                onChange: function (e) { setGlobalInstructions(e.target.value) },
              })),

            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
              h('div', { style: { fontSize: '12px', fontWeight: 640, color: T.text } }, '2. 什么时候主动汇报'),
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                modeChoices.map(function (mc) {
                  const curMode = cfg.enabled === false ? 'off' : (cfg.mode || 'realtime')
                  const picked = curMode === mc.value
                  return h('button', {
                    key: mc.value, type: 'button',
                    onClick: function () {
                      setCfg(Object.assign({}, cfg, { mode: mc.value, enabled: mc.value !== 'off' }))
                    },
                    style: {
                      display: 'flex', alignItems: 'center', gap: '10px', textAlign: 'left', padding: '9px 11px',
                      borderRadius: '10px', fontFamily: 'inherit', cursor: 'pointer',
                      border: '1px solid ' + (picked ? T.accentLine : T.border),
                      background: picked ? T.accentSoft : T.surface,
                    },
                  },
                    h('span', {
                      style: {
                        width: '14px', height: '14px', borderRadius: '50%', flex: 'none', boxSizing: 'border-box',
                        border: picked ? ('4px solid ' + T.accent) : ('1.5px solid ' + T.borderStrong),
                      },
                    }),
                    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px' } },
                      h('span', { style: { fontSize: '12px', fontWeight: 620, color: T.text } }, mc.title),
                      h('span', { style: { fontSize: '11px', color: T.dim } }, mc.desc)))
                }))),

            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px 12px', borderRadius: '10px', background: T.sunken, border: '1px solid ' + T.border } },
              h(SettingRow, {
                title: '有新进展时底部弹窗提醒',
                hint: '在面板内弹出一条轻量提示条，点击即可查看。',
              }, h(Toggle, {
                checked: cfg.toastNotify !== false,
                onChange: function (v) { setCfg(Object.assign({}, cfg, { toastNotify: v })) },
              })),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                h('span', { style: { fontSize: '12px', fontWeight: 580, color: T.text, flex: '1 1 130px' } }, '整理汇报与对话所用模型'),
                h('select', {
                  style: Object.assign({}, S.selectWide, { flex: '1 1 220px', width: 'auto' }),
                  value: cfg.provider && cfg.model ? (cfg.provider + '::' + cfg.model) : '',
                  onChange: function (e) {
                    const val = e.target.value
                    if (!val) { setCfg(Object.assign({}, cfg, { provider: '', model: '' })); return }
                    const parts = val.split('::')
                    setCfg(Object.assign({}, cfg, { provider: parts[0] || '', model: parts.slice(1).join('::') || '' }))
                  },
                },
                  h('option', { value: '' }, '跟随 DSH 默认模型' + (models.activeModel ? ('（' + models.activeModel + '）') : '')),
                  (models.providers || []).map(function (prov) {
                    return (prov.models || []).map(function (m) {
                      return h('option', { key: prov.id + '::' + m.id, value: prov.id + '::' + m.id }, (prov.displayName || prov.id) + ' / ' + (m.name || m.id))
                    })
                  })))),

            h('div', null,
              h('button', {
                type: 'button', onClick: function () { setShowAdvanced(!showAdvanced) },
                style: { border: 'none', background: 'transparent', color: T.dim, fontSize: '11.5px', cursor: 'pointer', padding: '2px 0', display: 'inline-flex', alignItems: 'center', gap: '4px', fontFamily: 'inherit' },
              }, h(Icon, { name: 'chevron', size: 11, style: { transform: showAdvanced ? 'rotate(90deg)' : 'none', transition: 'transform .14s ease' } }), '高级选项（触发灵敏度与篇幅）'),
              showAdvanced
                ? h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '8px', padding: '9px 11px', borderRadius: '9px', background: T.sunken, border: '1px solid ' + T.border } },
                    h('div', { style: { flex: '1 1 130px', display: 'flex', flexDirection: 'column', gap: '4px' } },
                      h('span', { style: S.hint }, '汇报篇幅'),
                      h('select', { style: S.selectWide, value: cfg.detailLevel || 'standard', onChange: function (e) { setCfg(Object.assign({}, cfg, { detailLevel: e.target.value })) } },
                        h('option', { value: 'brief' }, '简洁（1 句话）'),
                        h('option', { value: 'standard' }, '标准（结论 + 要点 + 待办）'))),
                    h('div', { style: { flex: '1 1 110px', display: 'flex', flexDirection: 'column', gap: '4px' } },
                      h('span', { style: S.hint }, '最少对话轮次'),
                      h('select', { style: S.selectWide, value: String(cfg.minTurns || 2), onChange: function (e) { setCfg(Object.assign({}, cfg, { minTurns: Number(e.target.value) || 2 })) } },
                        h('option', { value: '1' }, '1 轮'),
                        h('option', { value: '2' }, '2 轮（推荐）'),
                        h('option', { value: '3' }, '3 轮'),
                        h('option', { value: '5' }, '5 轮'))),
                    h('div', { style: { flex: '1 1 120px', display: 'flex', flexDirection: 'column', gap: '4px' } },
                      h('span', { style: S.hint }, '空闲多久视为阶段完成'),
                      h('select', { style: S.selectWide, value: String(cfg.idleSeconds || 90), onChange: function (e) { setCfg(Object.assign({}, cfg, { idleSeconds: Number(e.target.value) || 90 })) } },
                        h('option', { value: '30' }, '30 秒'),
                        h('option', { value: '90' }, '90 秒（推荐）'),
                        h('option', { value: '180' }, '3 分钟'),
                        h('option', { value: '300' }, '5 分钟'))))
                : null),

            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', paddingTop: '4px' } },
              h(Button, { kind: 'ghost', onClick: onClose }, '关闭'),
              h(Button, { kind: 'primary', icon: 'check', disabled: saving, onClick: saveStyleAndMonitor }, saving ? '保存中…' : '保存配置')))
        : null,

      tab === 'session'
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
            h('div', { style: S.hint }, '只给某一条具体会话单独改人设或指令，不影响其他对话（平时不需要改这里）。'),
            h('select', {
              style: S.selectWide, value: pickedSess,
              onChange: function (e) { setPickedSess(e.target.value) },
            },
              sessList.length === 0 ? h('option', { value: '' }, '暂无可选会话') : null,
              sessList.map(function (s) {
                const title = (titles && titles[s.id]) || ('会话 ' + String(s.id).replace('session-', '').slice(0, 8))
                return h('option', { key: s.id, value: s.id }, (s.project ? '[' + s.project + '] ' : '') + title)
              })),
            h(Textarea, {
              value: sessLoaded ? sessPersona : '', style: { minHeight: '72px' },
              placeholder: sessLoaded ? '这个会话里的专属人设（留空则继承项目与全局）' : '正在读取…',
              onChange: function (e) { setSessPersona(e.target.value) },
            }),
            h(Textarea, {
              value: sessLoaded ? sessInst : '', style: { minHeight: '58px' },
              placeholder: '这个会话里的专属规则（可选）',
              onChange: function (e) { setSessInst(e.target.value) },
            }),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
              h(Button, { kind: 'ghost', onClick: onClose }, '关闭'),
              h(Button, { kind: 'primary', icon: 'check', disabled: !pickedSess || !sessLoaded || saving, onClick: saveSessionStyle }, '保存会话定制')))
        : null))
}

function AssistView(props) {
  const {
    project, overview, reportsData, scanning,
    chatMessages, chatBusy, chatError,
    onOpenConfig, onScanReports, onMarkReportRead, onMarkAllReportsRead,
    onPromoteReport, onDeleteReport, onOpenTranscript,
    onSendChat, onClearChat,
  } = props
  const [projFilter, setProjFilter] = useState(project || '')
  const [expandedMap, setExpandedMap] = useState({})
  const [showAllReports, setShowAllReports] = useState(false)
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [draft, setDraft] = useState('')
  const chatListRef = useRef(null)
  useEffect(function () { setProjFilter(project || '') }, [project])
  useEffect(function () { setShowAllReports(false) }, [projFilter, unreadOnly])

  const monitorCfg = (reportsData && reportsData.config) || (overview && overview.monitor) || { enabled: true, mode: 'realtime', scopeMode: 'all', projects: [] }
  const allReports = (reportsData && Array.isArray(reportsData.reports)) ? reportsData.reports : []
  const unreadCount = (reportsData && typeof reportsData.unreadCount === 'number') ? reportsData.unreadCount : 0
  const projectSummary = (reportsData && Array.isArray(reportsData.projectSummary)) ? reportsData.projectSummary : []
  const overviewProjects = (overview && Array.isArray(overview.projects)) ? overview.projects : []
  const messages = Array.isArray(chatMessages) ? chatMessages : []

  // Merge watched projects from both overview and reports into one clean pulse strip.
  const watchedProjects = useMemo(function () {
    const summaryByProj = {}
    for (const ps of projectSummary) {
      if (ps && ps.project) summaryByProj[ps.project] = ps
    }
    const names = []
    const seen = {}
    for (const ps of projectSummary) {
      if (ps && ps.project && !seen[ps.project] && isProjectWatchedByDot(ps.project, monitorCfg)) {
        seen[ps.project] = true
        names.push(ps.project)
      }
    }
    for (const p of overviewProjects) {
      if (p && p.project && !seen[p.project] && isProjectWatchedByDot(p.project, monitorCfg)) {
        seen[p.project] = true
        names.push(p.project)
      }
    }
    return names.map(function (name) {
      const ps = summaryByProj[name]
      return {
        project: name,
        status: ps ? ps.status : 'quiet',
        headline: ps ? ps.headline : '',
        unread: ps ? (ps.unread || 0) : 0,
        count: ps ? (ps.count || 0) : 0,
      }
    })
  }, [projectSummary, overviewProjects, monitorCfg])

  const visibleReports = useMemo(function () {
    return allReports.filter(function (r) {
      if (projFilter && (r.project || '') !== projFilter) return false
      if (unreadOnly && r.read) return false
      return true
    })
  }, [allReports, projFilter, unreadOnly])

  const DEFAULT_REPORT_LIMIT = 3
  const displayedReports = useMemo(function () {
    return showAllReports ? visibleReports.slice(0, 30) : visibleReports.slice(0, DEFAULT_REPORT_LIMIT)
  }, [visibleReports, showAllReports])
  const hiddenReportCount = Math.max(0, visibleReports.length - DEFAULT_REPORT_LIMIT)

  const lastMsgText = messages.length ? String((messages[messages.length - 1] || {}).text || '') : ''
  useEffect(function () {
    const el = chatListRef.current
    if (el && typeof el.scrollHeight === 'number') {
      el.scrollTop = el.scrollHeight
    }
  }, [messages.length, lastMsgText, chatBusy])

  const isPaused = monitorCfg.enabled === false || monitorCfg.mode === 'off'
  const latestReport = visibleReports[0] || allReports[0] || null
  const hasBlocked = watchedProjects.some(function (p) { return p.status === 'blocked' })
  const orbClass = isPaused
    ? 'mem0-dot-orb mem0-dot-orb-idle'
    : (hasBlocked ? 'mem0-dot-orb mem0-dot-orb-warn' : (latestReport && latestReport.status === 'completed' ? 'mem0-dot-orb mem0-dot-orb-ok' : 'mem0-dot-orb mem0-dot-orb-accent'))

  const statusColor = function (st) {
    if (st === 'completed') return T.success
    if (st === 'blocked') return T.warn
    if (st === 'in_progress') return T.accent
    return T.faint
  }
  const statusText = function (st) {
    if (st === 'completed') return '已完成'
    if (st === 'blocked') return '有阻塞'
    if (st === 'in_progress') return '进行中'
    return '安静'
  }
  const fmtTime = function (ts) {
    if (!ts) return ''
    const diff = Math.max(0, Math.floor(Date.now() / 1000) - Number(ts))
    if (diff < 60) return '刚刚'
    if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前'
    if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前'
    try { return new Date(ts * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) } catch (e) { return '' }
  }

  const watchSummary = watchedProjects.length > 0
    ? ('正在关注 ' + watchedProjects.length + ' 个项目')
    : '正在关注全部项目'
  const dotHeadline = isPaused
    ? '自动汇报已暂停 · 随时可点右上角「刷新」或直接问我'
    : (latestReport
        ? (watchSummary + ' · 最新：【' + (latestReport.project || '项目') + '】' + latestReport.headline)
        : (watchSummary + ' · 哪个项目有阶段进展会直接向你汇报'))

  const toggleExpand = function (id) {
    setExpandedMap(function (prev) {
      const next = Object.assign({}, prev)
      next[id] = !next[id]
      return next
    })
  }

  const submitChat = function (textOverride) {
    const q = String(textOverride !== undefined ? textOverride : draft).trim()
    if (!q || chatBusy) return
    if (textOverride === undefined) setDraft('')
    if (onSendChat) onSendChat(q, projFilter)
  }

  const quickPrompts = ['今日各项目汇总', '刚才完成了什么', '还有哪些待办或卡点']

  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', maxWidth: '880px', margin: '0 auto', width: '100%' } },
    // --- 1. Minimal Dot Status Header --------------------------------------
    h('div', {
      style: {
        display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap',
        padding: '11px 14px', borderRadius: '12px', background: T.surface, border: '1px solid ' + T.border,
      },
    },
      h('span', { className: orbClass, title: isPaused ? '已暂停' : '运行中' }),
      h('div', { style: { flex: '1 1 220px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
          h('span', { style: { fontSize: '13.5px', fontWeight: 680, color: T.text, letterSpacing: '-0.01em' } }, 'Dot · 项目助理'),
          unreadCount > 0 ? h(Chip, { tone: 'accent' }, unreadCount + ' 条新汇报') : null),
        h('div', { style: { fontSize: '11.5px', color: T.dim, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: dotHeadline }, dotHeadline)),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flex: 'none' } },
        h(Button, { size: 'xs', icon: 'refresh', disabled: scanning, onClick: function () { if (onScanReports) onScanReports(projFilter) } }, scanning ? '整理中…' : '刷新'),
        h(Button, { kind: 'ghost', size: 'xs', icon: 'sliders', onClick: function () { if (onOpenConfig) onOpenConfig('projects') } }, '配置'))),

    // --- 2. Project Pulse Strip --------------------------------------------
    watchedProjects.length > 0
      ? h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } },
          h('button', {
            type: 'button',
            onClick: function () { setProjFilter('') },
            style: {
              display: 'inline-flex', alignItems: 'center', gap: '5px', height: '26px', padding: '0 10px',
              borderRadius: '999px', fontSize: '11.5px', fontFamily: 'inherit', cursor: 'pointer',
              border: '1px solid ' + (!projFilter ? T.accentLine : T.border),
              background: !projFilter ? T.accentSoft : T.surface,
              color: !projFilter ? T.accent : T.textSoft, fontWeight: !projFilter ? 620 : 500,
            },
          }, '全部项目'),
          watchedProjects.map(function (ps) {
            const active = projFilter === ps.project
            return h('button', {
              key: ps.project, type: 'button',
              title: ps.headline ? (ps.project + ' · ' + ps.headline) : ps.project,
              onClick: function () { setProjFilter(active ? '' : ps.project) },
              style: {
                display: 'inline-flex', alignItems: 'center', gap: '6px', height: '26px', padding: '0 10px',
                borderRadius: '999px', fontSize: '11.5px', fontFamily: 'inherit', cursor: 'pointer',
                border: '1px solid ' + (active ? T.accentLine : T.border),
                background: active ? T.accentSoft : T.surface,
                color: active ? T.text : T.textSoft, fontWeight: active ? 620 : 500,
              },
            },
              h('span', { style: Object.assign({}, S.dot, { background: statusColor(ps.status) }) }),
              h('span', null, ps.project),
              ps.unread > 0 ? h('span', { style: { fontSize: '10px', color: T.accent, fontWeight: 700 } }, '+' + ps.unread) : null)
          }))
      : null,

    // --- 3. Clean Collapsible Reports Stream -------------------------------
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '0 2px', flexWrap: 'wrap' } },
        h('span', { style: { fontSize: '12px', fontWeight: 640, color: T.textSoft } }, projFilter ? ('「' + projFilter + '」最新汇报') : '最新汇报'),
        visibleReports.length > 0 ? h('span', { style: { fontSize: '11px', color: T.faint } }, '共 ' + visibleReports.length + ' 条') : null,
        h('span', { style: S.spacer }),
        unreadCount > 0
          ? h(Button, { kind: unreadOnly ? 'primary' : 'ghost', size: 'xs', onClick: function () { setUnreadOnly(!unreadOnly) } }, unreadOnly ? '看全部' : ('仅看未读 (' + unreadCount + ')'))
          : null,
        unreadCount > 0 ? h(Button, { kind: 'ghost', size: 'xs', icon: 'check', onClick: onMarkAllReportsRead }, '全部已读') : null),
      visibleReports.length === 0
        ? h('div', {
            style: {
              padding: '14px 16px', borderRadius: '11px', border: '1px dashed ' + T.borderStrong,
              background: T.sunken, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap',
            },
          },
            h('span', { style: { fontSize: '12px', color: T.dim } },
              unreadOnly ? '当前没有未读汇报，点「看全部」可查看历史记录。' : (projFilter ? ('项目「' + projFilter + '」暂时没有新汇报，点刷新可立即整理，或直接在下面问我。') : '暂时还没有项目汇报，点右上角「刷新」立即整理近期对话，或直接在下面问我。')),
            unreadOnly
              ? h(Button, { size: 'xs', onClick: function () { setUnreadOnly(false) } }, '查看全部汇报')
              : h(Button, { size: 'xs', icon: 'refresh', disabled: scanning, onClick: function () { if (onScanReports) onScanReports(projFilter) } }, scanning ? '整理中…' : '立即整理'))
        : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
            h('div', {
              className: showAllReports ? 'mem0-scroll' : undefined,
              style: Object.assign({ display: 'flex', flexDirection: 'column', gap: '5px' }, showAllReports ? { maxHeight: '260px', overflowY: 'auto', paddingRight: '3px' } : {}),
            },
              displayedReports.map(function (rep) {
                const unread = !rep.read
                const expanded = Boolean(expandedMap[rep.id])
                const dotCol = statusColor(rep.status)
                return h('div', {
                  key: rep.id,
                  className: 'mem0-dot-report',
                  style: {
                    borderRadius: '10px', background: T.surface,
                    border: '1px solid ' + (unread ? T.accentLine : T.border),
                    overflow: 'hidden', flex: 'none',
                  },
                },
                  h('div', {
                    onClick: function () { toggleExpand(rep.id) },
                    style: {
                      display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 11px', cursor: 'pointer',
                    },
                  },
                    h('span', { style: Object.assign({}, S.dot, { background: dotCol }), title: statusText(rep.status) }),
                    rep.project
                      ? h('span', { style: { fontSize: '11px', fontWeight: 620, color: T.dim, padding: '1px 7px', borderRadius: '6px', background: T.sunken, flex: 'none' } }, rep.project)
                      : null,
                    h('span', { style: { fontSize: '12px', fontWeight: unread ? 650 : 540, color: T.text, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: expanded ? 'normal' : 'nowrap' } }, rep.headline),
                    unread ? h('span', { title: '未读', style: { width: '6px', height: '6px', borderRadius: '50%', background: T.accent, flex: 'none' } }) : null,
                    h('span', { style: { fontSize: '10.5px', color: T.faint, flex: 'none' } }, fmtTime(rep.createdAt)),
                    h(Icon, { name: 'chevron', size: 11, style: { color: T.faint, flex: 'none', transform: expanded ? 'rotate(90deg)' : 'none', transition: 'transform .14s ease' } })),
                  expanded
                    ? h('div', { style: { padding: '0 12px 11px 28px', display: 'flex', flexDirection: 'column', gap: '7px', borderTop: '1px solid ' + T.border, paddingTop: '9px' } },
                        rep.summary ? h('div', { style: { fontSize: '12px', color: T.textSoft, lineHeight: 1.65 } }, rep.summary) : null,
                        Array.isArray(rep.highlights) && rep.highlights.length > 0
                          ? h('ul', { style: { margin: 0, paddingLeft: '16px', fontSize: '11.5px', color: T.textSoft, lineHeight: 1.55 } },
                              rep.highlights.map(function (hl, idx) { return h('li', { key: idx }, hl) }))
                          : null,
                        Array.isArray(rep.nextSteps) && rep.nextSteps.length > 0
                          ? h('div', { style: { fontSize: '11px', color: T.dim, padding: '5px 8px', borderRadius: '7px', background: T.sunken } },
                              '后续待办：' + rep.nextSteps.join(' · '))
                          : null,
                        rep.sessionTitle ? h('div', { style: { fontSize: '11px', color: T.faint } }, '来源对话：' + rep.sessionTitle) : null,
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', paddingTop: '2px' } },
                          unread ? h(Button, { kind: 'ghost', size: 'xs', icon: 'check', onClick: function () { if (onMarkReportRead) onMarkReportRead(rep.id) } }, '标为已读') : null,
                          rep.savedToMemory
                            ? h(Chip, { tone: 'success', icon: 'check' }, '已存为记忆')
                            : h(Button, { kind: 'ghost', size: 'xs', icon: 'arrowUp', onClick: function () { if (onPromoteReport) onPromoteReport(rep.id) } }, '存为记忆'),
                          onOpenTranscript ? h(Button, { kind: 'ghost', size: 'xs', icon: 'history', onClick: function () { onOpenTranscript(rep.sessionId, rep.sessionTitle) } }, '回看原对话') : null,
                          h('span', { style: S.spacer }),
                          h(Button, { kind: 'ghost', size: 'xs', icon: 'trash', onClick: function () { if (onDeleteReport) onDeleteReport(rep.id) } }, '删除')))
                    : null)
              })),
            hiddenReportCount > 0
              ? h('button', {
                  type: 'button',
                  onClick: function () { setShowAllReports(!showAllReports) },
                  style: {
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px', width: '100%',
                    height: '28px', borderRadius: '8px', border: '1px dashed ' + T.borderStrong,
                    background: 'transparent', color: T.dim, fontSize: '11.5px', fontWeight: 560,
                    cursor: 'pointer', fontFamily: 'inherit',
                  },
                },
                  h(Icon, { name: 'chevron', size: 11, style: { transform: showAllReports ? 'rotate(-90deg)' : 'rotate(90deg)', transition: 'transform .14s ease' } }),
                  showAllReports ? ('收起至最新 ' + DEFAULT_REPORT_LIMIT + ' 条') : ('展开更多汇报（还有 ' + hiddenReportCount + ' 条）'))
              : null)),

    // --- 4. Direct Conversation with Dot -----------------------------------
    h('div', {
      style: {
        display: 'flex', flexDirection: 'column', gap: '9px',
        padding: '12px 13px', borderRadius: '12px', background: T.surface, border: '1px solid ' + T.border,
      },
    },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' } },
        h(Icon, { name: 'sparkles', size: 12, style: { color: T.accent } }),
        h('span', { style: { fontSize: '12px', fontWeight: 640, color: T.text } }, '直接问 Dot'),
        h(Chip, { tone: projFilter ? 'accent' : 'neutral' }, projFilter ? ('聚焦：' + projFilter) : '全部项目'),
        h('span', { style: S.spacer }),
        messages.length > 0 && onClearChat ? h(Button, { kind: 'ghost', size: 'xs', onClick: onClearChat }, '清空对话') : null),
      messages.length > 0
        ? h('div', { ref: chatListRef, className: 'mem0-scroll', style: { display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '340px', overflowY: 'auto', paddingRight: '3px' } },
            messages.slice(-16).map(function (msg) {
              const isUser = msg.role === 'user'
              const isStreaming = Boolean(msg.streaming)
              return h('div', {
                key: msg.id || (msg.role + '-' + msg.createdAt),
                style: { display: 'flex', justifyContent: isUser ? 'flex-end' : 'flex-start' },
              },
                h('div', {
                  style: {
                    maxWidth: isUser ? '82%' : '94%', padding: '8px 11px', borderRadius: '10px',
                    fontSize: '12px', lineHeight: 1.6,
                    background: isUser ? T.accentSoft : T.sunken,
                    border: '1px solid ' + (isUser ? T.accentLine : T.border),
                    color: T.text,
                  },
                }, isUser
                  ? msg.text
                  : (isStreaming && !msg.text
                      ? h('span', { style: { fontSize: '11.5px', color: T.dim, display: 'inline-flex', alignItems: 'center', gap: '7px' } },
                          h('span', { className: 'mem0-spinner' }), 'Dot 正在汇总你的项目进展…')
                      : h('div', null,
                          h(MarkdownView, { text: msg.text || '' }),
                          isStreaming ? h('span', { className: 'mem0-stream-cursor', 'aria-hidden': 'true' }) : null))))
            }),
            chatBusy && !messages.some(function (m) { return Boolean(m && m.streaming) })
              ? h('div', { style: { display: 'flex', justifyContent: 'flex-start' } },
                  h('div', { style: { padding: '8px 11px', borderRadius: '10px', background: T.sunken, border: '1px solid ' + T.border, fontSize: '11.5px', color: T.dim, display: 'inline-flex', alignItems: 'center', gap: '7px' } },
                    h('span', { className: 'mem0-spinner' }), 'Dot 正在汇总你的项目进展…'))
              : null)
        : (chatBusy
            ? h('div', { style: { padding: '8px 11px', borderRadius: '10px', background: T.sunken, border: '1px solid ' + T.border, fontSize: '11.5px', color: T.dim, display: 'inline-flex', alignItems: 'center', gap: '7px' } },
                h('span', { className: 'mem0-spinner' }), 'Dot 正在汇总你的项目进展…')
            : null),
      chatError ? h(ErrorBox, null, chatError) : null,
      h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
        quickPrompts.map(function (qp) {
          return h('button', {
            key: qp, type: 'button', disabled: chatBusy,
            onClick: function () { submitChat(qp) },
            style: {
              height: '24px', padding: '0 9px', borderRadius: '999px', fontSize: '11px', fontFamily: 'inherit',
              border: '1px solid ' + T.borderStrong, background: T.sunken, color: T.textSoft,
              cursor: chatBusy ? 'default' : 'pointer',
            },
          }, qp)
        })),
      h('div', { style: { display: 'flex', gap: '7px', alignItems: 'center' } },
        h('input', {
          type: 'text',
          value: draft,
          disabled: chatBusy,
          placeholder: projFilter ? ('问问 Dot 关于「' + projFilter + '」的进展…') : '直接问 Dot，比如：今天各项目分别完成了什么？',
          onChange: function (e) { setDraft(e.target.value) },
          onKeyDown: function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitChat() } },
          style: {
            flex: 1, height: '34px', padding: '0 11px', borderRadius: '9px', fontSize: '12.5px',
            border: '1px solid ' + T.borderStrong, background: T.sunken, color: 'inherit', outline: 'none', fontFamily: 'inherit',
          },
        }),
        h(Button, { kind: 'primary', size: 'sm', icon: 'sparkles', disabled: chatBusy || !draft.trim(), onClick: function () { submitChat() } }, chatBusy ? '思考中' : '发送'))))
}
function SessionsView(props) {
  const { sessions, titles, counts, onIngest, ingesting, currentSession, onConfigure } = props
  const currentProject = (sessions.filter(function (item) { return item.id === currentSession })[0] || {}).project || ''
  // Every hook must run before any early return. The hook is declared first so
  // the derived lists below may read it; a return (or throw) placed before a
  // hook would change the hook order between renders and React rejects the tree.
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
          h(Icon, { name: 'folder', size: 12, style: { color: T.success } }),
          h('span', { style: S.groupName }, name),
          h(Chip, { tone: 'neutral' }, list.length + ' 个会话 · ' + list.reduce(function (n, s) { return n + s.count }, 0) + ' 条记忆')
        ),
        h('div', { style: S.card },
          list.map(function (session, index) {
            const title = sessionLabel(session, titles)
            const when = new Date(session.modified * 1000)
            return h('div', {
              key: session.id,
              className: 'mem0-row',
              style: Object.assign({}, index === 0 ? Object.assign({}, S.row, { borderTop: 'none' }) : S.row, { cursor: 'pointer' }),
              onClick: function () { if (onConfigure) onConfigure(session.id) },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px' } },
                h(Icon, { name: 'message', size: 11, style: { color: session.live ? T.success : T.faint } }),
                h('span', { style: { fontSize: '12.3px', fontWeight: 560, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, title),
                session.live ? h(Chip, { tone: 'success' }, '进行中') : null,
                h(Chip, { tone: 'neutral' }, session.count + ' 条'),
                h(Button, {
                  kind: 'ghost', size: 'xs', icon: 'gear',
                  onClick: function (e) {
                    e.stopPropagation()
                    if (onConfigure) onConfigure(session.id)
                  }
                }, '配置'),
                session.count === 0
                  ? h(Button, {
                      kind: 'ghost', size: 'xs', icon: 'sparkles',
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
                h('span', null, when.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })),
                h('span', null, '·'),
                h('span', null, session.project || '未标注项目')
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

  // The project list may arrive after the dialog opened (cold panel load):
  // pick its first entry then, otherwise the select shows no value and Save
  // reports "请选择项目" even though options are visible.
  useEffect(function () {
    if (!project && props.projects && props.projects.length) setProject(props.projects[0])
  }, [props.projects, project])

  const save = useCallback(function () {
    if (busy) return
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
      const reason = errorText(res, '保存失败')
      setError(String(reason))
      if (props.onError) props.onError(String(reason))
    })
  }, [busy, text, scope, about, project, session, props])

  // Scope explains itself: "where will this be visible" is the only thing a
  // person actually has to decide here, so it is a labelled control group
  // instead of a bare dropdown.
  const scopeNote = {
    session: session ? '只属于当前会话；落盘时沿用该会话所在的项目。' : '当前没有打开中的会话，无法写入会话级记忆。',
    project: '本项目所有会话都能看到。',
    global: '所有项目都能看到，适合身份、语言、机器配置这类通用事实。',
  }[scope]

  return h(Modal, {
    title: '新建记忆', icon: 'sparkles', label: '新建记忆',
    style: { width: 'min(540px, 94vw)' }, onClose: props.onClose,
  },
        h('div', { style: S.section },
          h(Textarea, {
            style: { minHeight: '104px' },
            value: text,
            placeholder: '写一条值得长期记住的事实，例如：生产服务器是 10.110.62.106。',
            autoFocus: true,
            onChange: function (e) { setText(e.target.value) },
            onKeyDown: function (e) {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save()
            },
          }),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
            h('span', { style: S.hint }, 'Ctrl + Enter 保存'),
            h('span', { style: S.spacer }),
            h('span', { style: Object.assign({}, S.hint, { fontVariantNumeric: 'tabular-nums' }) }, text.trim().length + ' 字'))),

        h('div', { style: S.section },
          h('div', { style: S.sectionTitle }, '保存到'),
          h(Segmented, {
            value: scope,
            onChange: setScope,
            style: { width: '100%' },
            options: [
              { value: 'session', label: '仅本会话', icon: 'message' },
              { value: 'project', label: '本项目', icon: 'folder' },
              { value: 'global', label: '全局', icon: 'globe' },
            ],
          }),
          h('div', { style: S.hint }, scopeNote),
          // Always offer a project when one is required: on an empty vault
          // props.projects is empty, and hiding the control left the user
          // unable to save a project-level memory at all.
          scope === 'project'
            ? (props.projects.length
              ? h('select', { style: S.selectWide, value: project, onChange: function (e) { setProject(e.target.value) } },
                  props.projects.map(function (name) { return h('option', { key: name, value: name }, name) })
                )
              : h('input', {
                  style: Object.assign({}, S.input, { width: '100%', height: '32px' }),
                  value: project, placeholder: '项目名，如 my-project',
                  onChange: function (e) { setProject(e.target.value) },
                }))
            : null),

        h('div', { style: S.section },
          h('div', { style: S.sectionTitle }, '关于谁'),
          h(Segmented, {
            value: about,
            onChange: setAbout,
            style: { width: '100%' },
            options: [
              { value: 'user', label: '关于我（事实与偏好）', icon: 'user' },
              { value: 'agent', label: '助手自己的笔记', icon: 'bot' },
            ],
          }),
          h('div', { style: S.hint }, '「关于我」会经过模型提炼；「助手笔记」原文入库，写什么存什么。')),

        error ? h(ErrorBox, null, error) : null,

        h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', paddingTop: '2px' } },
          h('span', { style: S.spacer }),
          h(Button, { onClick: function () { props.onClose() } }, '取消'),
          h(Button, { kind: 'primary', icon: 'check', disabled: busy, onClick: save }, busy ? '保存中…' : '保存记忆')))
}

/**
 * Textarea with the shared look. Kept as a component so the style, the resize
 * behaviour and the focus ring stay identical everywhere one is used.
 */
function Textarea(props) {
  return h('textarea', {
    className: 'mem0-scroll',
    style: Object.assign({}, S.textarea, props.style || {}),
    value: props.value === undefined ? '' : props.value,
    placeholder: props.placeholder,
    onChange: props.onChange,
    onKeyDown: props.onKeyDown,
    autoFocus: props.autoFocus,
  })
}

/**
 * Memory detail drawer.
 *
 * The settings pane used to "edit" a memory in place with the same controls
 * that were needed to read it, so any edit meant losing the overview. The
 * drawer keeps the memory in context and groups what can change about it:
 * text, visibility, whose memory it is - plus its provenance.
 */
function MemoryDrawer(props) {
  const row = props.row
  const initialOf = function (item) {
    return {
      text: String((item && item.memory) || ''),
      scope: (item && item.scope) || 'project',
      about: (item && item.about) || 'user',
    }
  }
  const initial = initialOf(row)
  const [text, setText] = useState(initial.text)
  const [scope, setScope] = useState(initial.scope)
  const [about, setAbout] = useState(initial.about)
  // What the server is known to hold. Comparing against the original row prop
  // kept the form dirty after a successful save (the prop is a snapshot), so a
  // second Save re-sent the same patch. It also let clearing the text hit the
  // old falsy "no change" branch.
  const [saved, setSaved] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [previewMode, setPreviewMode] = useState(true)

  const rowId = row && row.id
  useEffect(function () {
    const next = initialOf(props.row)
    setText(next.text)
    setScope(next.scope)
    setAbout(next.about)
    setSaved(next)
    setBusy(false)
    setMessage('')
    setError('')
    setConfirming(false)
    setPreviewMode(true)
  }, [rowId])

  const dirty = Boolean(row) && (text !== saved.text || scope !== saved.scope || about !== saved.about)

  const editText = function (value) { setText(value); setMessage(''); setError('') }
  const editScope = function (value) { setScope(value); setMessage(''); setError('') }
  const editAbout = function (value) { setAbout(value); setMessage(''); setError('') }

  const saveAll = useCallback(function () {
    if (!row) return
    if (!text.trim()) { setError('记忆内容不能为空'); setMessage(''); return }
    setBusy(true)
    setError('')
    setMessage('')
    const body = { id: row.id }
    if (text !== saved.text) body.text = text
    if (scope !== saved.scope) body.scope = scope
    if (about !== saved.about) body.about = about
    if (Object.keys(body).length === 1) { setBusy(false); setMessage('没有改动'); return }
    post('/set', body).then(function (res) {
      setBusy(false)
      if (!res || !res.ok) { setError('保存失败：' + errorText(res, '请稍后重试')); return }
      setSaved({ text: text, scope: scope, about: about })
      setMessage('已保存')
      if (props.onChanged) props.onChanged()
    })
  }, [row, text, scope, about, saved, props])

  const removeIt = useCallback(function () {
    if (!row) return
    if (!confirming) { setConfirming(true); return }
    setBusy(true)
    setError('')
    setMessage('')
    post('/delete', { ids: [row.id] }).then(function (res) {
      setBusy(false)
      if (!res || !res.ok) {
        setConfirming(false)
        setError('删除失败：' + errorText(res, '请稍后重试'))
        return
      }
      if (props.onChanged) props.onChanged()
      props.onClose()
    })
  }, [confirming, row, props])

  if (!row) return null
  return h(Modal, {
    title: (row.kind === 'topic' && row.title) ? row.title : '记忆详情',
    icon: row.kind === 'topic' ? 'book' : 'eye',
    label: '记忆详情',
    style: { width: 'min(740px, 94vw)' }, onClose: props.onClose,
  },
        h('div', { style: S.section },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
            h('div', { style: S.sectionTitle }, previewMode ? '内容预览' : '编辑内容（支持 Markdown 与 [[双链]]）'),
            h(Segmented, {
              value: previewMode ? 'preview' : 'edit',
              onChange: function (v) { setPreviewMode(v === 'preview') },
              options: [
                { value: 'preview', label: '预览', icon: 'eye' },
                { value: 'edit', label: '编辑', icon: 'edit' },
              ],
            })),
          previewMode
            ? h('div', { className: 'mem0-scroll', style: { minHeight: '140px', maxHeight: '420px', overflowY: 'auto', padding: '12px 14px', borderRadius: '9px', border: '1px solid ' + T.border, background: T.sunken } },
                h(MarkdownView, { text: text, onWikiLink: props.onWikiLink }))
            : h(Textarea, {
                value: text, autoFocus: true, style: { minHeight: '220px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace', fontSize: '12px', lineHeight: 1.6 },
                onChange: function (e) { editText(e.target.value) },
              })),
        h('div', { style: S.section },
          h('div', { style: S.sectionTitle }, '可见范围'),
          h(Segmented, {
            value: scope, onChange: editScope, style: { width: '100%' },
            options: [
              { value: 'session', label: '仅本会话', icon: 'message' },
              { value: 'project', label: '本项目', icon: 'folder' },
              { value: 'global', label: '全局', icon: 'globe' },
            ],
          })),
        h('div', { style: S.section },
          h('div', { style: S.sectionTitle }, '关于谁'),
          h(Segmented, {
            value: about, onChange: editAbout, style: { width: '100%' },
            options: [
              { value: 'user', label: '关于我', icon: 'user' },
              { value: 'agent', label: '助手笔记', icon: 'bot' },
            ],
          })),
        h('div', {
          style: {
            display: 'flex', flexDirection: 'column', gap: '4px', padding: '9px 11px',
            borderRadius: '9px', background: T.sunken, border: '1px solid ' + T.border,
          },
        },
          h('div', { style: S.meta },
            h('span', null, '来源 ' + sourceLabel(row.source)),
            row.created_at ? h('span', null, '· 创建 ' + String(row.created_at).slice(0, 16)) : null,
            row.updated_at ? h('span', null, '· 更新 ' + String(row.updated_at).slice(0, 16)) : null),
          row.project ? h('div', { style: S.meta }, h('span', { style: S.mono }, '项目 ' + row.project)) : null,
          h('div', { style: S.meta }, h('span', { style: Object.assign({}, S.mono, { wordBreak: 'break-all' }) }, 'id ' + row.id))),
        error ? h(ErrorBox, null, error) : null,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
          h(Button, {
            kind: 'ghost', size: 'sm', icon: 'copy',
            onClick: function () {
              copyText(text).then(function () { setMessage('已复制'); setError('') },
                function () { setMessage(''); setError('复制失败，请手动选择文本复制') })
            },
          }, '复制'),
          h(Button, {
            kind: 'danger', size: 'sm', icon: 'trash', confirming: confirming, disabled: busy,
            onClick: removeIt,
          }, confirming ? '确认删除？' : '删除'),
          h('span', { style: S.spacer }),
          message ? h('span', { style: S.notice }, h(Icon, { name: 'check', size: 11 }), message) : null,
          h(Button, { kind: 'primary', disabled: busy || !dirty, onClick: saveAll }, busy ? '保存中…' : '保存改动')))
}

/**
 * A short list of memories with a quick-add box.
 *
 * Used for "关于我" / "关于助手笔记", where the point is to write one more fact
 * without leaving the pane. Reading and editing happens here too - the drawer
 * is only opened when a row is actually clicked.
 */
function MemoryGroup(props) {
  const list = props.items
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' } },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
      h(Icon, { name: props.icon || 'layers', size: 12, style: { color: T.dim } }),
      h('span', { style: { fontSize: '12px', fontWeight: 600 } }, props.title),
      h(Chip, { tone: 'neutral' }, list.length + ' 条'),
      h('span', { style: S.spacer }),
      h('span', { style: S.hint }, props.hint)),
    list.length
      ? h('div', { className: 'mem0-scroll', style: { display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '190px', overflowY: 'auto' } },
          list.map(function (item) {
            const s = summarizeMarkdown(item.memory, 110)
            return h('div', { key: item.id, className: 'mem0-row', style: Object.assign({}, S.memRow, { alignItems: 'center' }) },
              h('span', { style: { flex: 1, minWidth: 0, fontSize: '12px', lineHeight: 1.55, wordBreak: 'break-word' } },
                item.kind === 'topic' && item.title ? h('strong', { style: { color: T.accent, marginRight: '5px' } }, '【百科】' + item.title) : null,
                renderInlineMd(s.text, {}, 'mg-' + item.id)),
              h(Button, { kind: 'ghost', size: 'xs', icon: 'eye', title: '查看详情 / 编辑', onClick: function () { props.onEdit(item) } }),
              h(Button, { kind: 'ghost', size: 'xs', icon: 'x', title: '删除', onClick: function () { props.onRemove(item.id) } }))
          }))
      : h('div', { style: Object.assign({}, S.hint, { padding: '10px 11px', borderRadius: '8px', background: T.sunken, border: '1px dashed ' + T.border }) },
          props.emptyText || '还没有'),
    h('div', { style: { display: 'flex', gap: '6px' } },
      h('input', {
        className: 'mem0-scroll',
        style: Object.assign({}, S.input, { height: '30px' }),
        placeholder: props.placeholder,
        value: props.draft,
        disabled: Boolean(props.disabled),
        onChange: function (e) { props.onDraft(e.target.value) },
        onKeyDown: function (e) { if (e.key === 'Enter' && !props.busy && !props.disabled) props.onAdd() },
      }),
      h(Button, { icon: 'plus', disabled: Boolean(props.busy) || Boolean(props.disabled) || !String(props.draft || '').trim(), onClick: props.onAdd }, props.busy ? '添加中…' : '添加')))
}

/* --- settings workbench: small presentational blocks ---------------------- */

/** Section title + description + optional right-aligned actions. */
function Card(props) {
  return h('div', {
    style: {
      border: '1px solid ' + T.border, borderRadius: '12px', background: T.surface,
      padding: '13px 14px', display: 'flex', flexDirection: 'column', gap: '10px',
    },
  },
    h(SectionHead, { title: props.title, hint: props.hint, actions: props.actions }),
    props.children)
}

/** Left rail entry in the settings workbench. */
function NavItem(props) {
  const on = props.active
  return h('button', {
    type: 'button', className: 'mem0-btn',
    onClick: props.onClick,
    style: {
      display: 'flex', alignItems: 'center', gap: '7px', width: '100%', padding: '7px 9px',
      borderRadius: '8px', border: '1px solid ' + (on ? T.accentLine : 'transparent'),
      background: on ? T.accentSoft : 'transparent',
      color: on ? T.accent : T.textSoft, fontSize: '12px', fontWeight: on ? 620 : 520,
      fontFamily: 'inherit', cursor: 'pointer', textAlign: 'left',
    },
  },
    h(Icon, { name: props.icon, size: 13 }),
    h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, props.label),
    props.badge ? h('span', {
      style: Object.assign({}, S.mono, {
        fontSize: '10px', padding: '0 5px', height: '15px', lineHeight: '15px', borderRadius: '999px',
        background: on ? T.surface : T.sunken, color: on ? T.accent : T.faint,
      }),
    }, String(props.badge)) : null)
}

/** A collapsible block of read-only memories the session can see. */
function VisibleBlock(props) {
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
      h(Icon, { name: props.icon, size: 11, style: { color: T.faint } }),
      h('span', { style: { fontSize: '11.5px', fontWeight: 600, color: T.textSoft } }, props.title),
      h(Chip, { tone: 'neutral' }, props.items.length + ' 条')),
    props.items.length
      ? h('div', { className: 'mem0-scroll', style: { display: 'flex', flexDirection: 'column', gap: '3px', maxHeight: '150px', overflowY: 'auto' } },
          props.items.map(function (item) {
            return h('div', { key: item.id, style: Object.assign({}, S.memRow, { alignItems: 'center', padding: '5px 9px' }) },
              h('span', { style: { flex: 1, minWidth: 0, fontSize: '11.5px', lineHeight: 1.5, wordBreak: 'break-word', color: T.textSoft } }, item.memory),
              item.session
                ? h('span', { style: Object.assign({}, S.mono, { color: T.faint }) }, '…' + (item.session || '').replace('session-', '').slice(-6))
                : null)
          }))
      : h('div', { style: S.hint }, '没有'))
}

/**
 * Settings, as a workbench.
 *
 * The previous version was one very long modal: session picker, two personas,
 * two memory lists, storage backend, embeddings, cleanup, backfill and the
 * global persona, all stacked with divider rules. Everything was reachable and
 * nothing was findable. This splits it into six panes behind a left rail, so
 * each pane is short enough to read in one glance and the danger zone is never
 * one scroll away from a text field.
 *
 * Every endpoint, payload and request body is unchanged - this is a view
 * rewrite only.
 */
function Settings(props) {
  const initialPreset = useMemo(function () {
    if (!props.initialSession) return null
    return props.sessions.filter(function (item) { return item.id === props.initialSession })[0] || null
  }, [props.initialSession, props.sessions])

  // 'overview' was a leftover pane name: no nav item matched it, so opening
  // Settings from the gear showed the assistant pane with nothing selected.
  const [tab, setTab] = useState(props.initialTab || 'assistant')
  const [assistTier, setAssistTier] = useState(props.initialTier || 'session')
  const [project, setProject] = useState((initialPreset && (initialPreset.project || '未命名项目')) || ((props.sessions[0] || {}).project || '未命名项目'))
  const [session, setSession] = useState(props.initialSession || (props.sessions[0] || {}).id || '')
  const [currentSession, setCurrentSession] = useState('')
  const [persona, setPersona] = useState('')
  const [instructions, setInstructions] = useState('')
  const [autoCapture, setAutoCapture] = useState(true)
  const [notice, setNotice] = useState('')
  const [globalPersona, setGlobalPersona] = useState('')
  const [globalInstructions, setGlobalInstructions] = useState('')
  const [projectAssistList, setProjectAssistList] = useState([])
  const [pickedProjName, setPickedProjName] = useState(props.initialProjectName || '')
  const [projPersona, setProjPersona] = useState('')
  const [projInstructions, setProjInstructions] = useState('')
  const [projNotice, setProjNotice] = useState('')
  const [monitorCfg, setMonitorCfg] = useState({
    enabled: true, mode: 'realtime', scopeMode: 'all', projects: [],
    minTurns: 2, idleSeconds: 90, detailLevel: 'standard', toastNotify: true, provider: '', model: '',
  })
  const [dshModels, setDshModels] = useState({ activeProvider: '', activeModel: '', providers: [] })
  const [monitorSaving, setMonitorSaving] = useState(false)
  const [monitorNotice, setMonitorNotice] = useState('')
  const [scanBusy, setScanBusy] = useState(false)
  const [showScope, setShowScope] = useState(false)
  const [gcNotice, setGcNotice] = useState('')
  const [memories, setMemories] = useState([])
  const [visible, setVisible] = useState({ project: [], global: [] })
  const [draftUser, setDraftUser] = useState('')
  const [draftAgent, setDraftAgent] = useState('')
  const [policy, setPolicy] = useState('delete')
  const [autoAgentNote, setAutoAgentNote] = useState(false)
  const [wikiDistill, setWikiDistill] = useState(true)
  const [wikiReconcile, setWikiReconcile] = useState(true)
  const [autoInject, setAutoInject] = useState(true)
  const [preStepRecall, setPreStepRecall] = useState(true)
  const [enrichBusy, setEnrichBusy] = useState(false)
  const [enrichResult, setEnrichResult] = useState(null)
  const [enrichJob, setEnrichJob] = useState(null)
  const [compactBusy, setCompactBusy] = useState(false)
  const [compactResult, setCompactResult] = useState(null)
  const [lintJob, setLintJob] = useState(null)
  const [lintBusy, setLintBusy] = useState(false)
  const [lintMsg, setLintMsg] = useState('')
  const [promoteBusy, setPromoteBusy] = useState(false)
  const [promoteItems, setPromoteItems] = useState(null)
  const [promoteSelected, setPromoteSelected] = useState({})
  const [promoteMsg, setPromoteMsg] = useState('')
  const [switchBanner, setSwitchBanner] = useState(null)
  const [hybridBusy, setHybridBusy] = useState(false)
  const [vecJob, setVecJob] = useState(null)
  const [vecBusy, setVecBusy] = useState(false)
  const [embed, setEmbed] = useState(null)
  const [embedBase, setEmbedBase] = useState('')
  const [embedModel, setEmbedModel] = useState('bge-m3')
  const [embedKey, setEmbedKey] = useState('')
  const [embedMsg, setEmbedMsg] = useState('')
  const [showEmbedForm, setShowEmbedForm] = useState(false)
  const [storage, setStorage] = useState(null)
  const [storageMsg, setStorageMsg] = useState('')
  const [migrating, setMigrating] = useState(false)
  const [drawerRow, setDrawerRow] = useState(null)
  const [actionError, setActionError] = useState('')
  const [globalNotice, setGlobalNotice] = useState('')
  const [configSession, setConfigSession] = useState('')
  const [adding, setAdding] = useState('')
  const [switching, setSwitching] = useState(false)
  const [switchingTarget, setSwitchingTarget] = useState('')
  const [switchToast, setSwitchToast] = useState(null)
  const [mem0Deps, setMem0Deps] = useState(null)
  const [mem0InstallPrompt, setMem0InstallPrompt] = useState(false)
  const [pipMirror, setPipMirror] = useState('auto')
  const [pipIndexUrl, setPipIndexUrl] = useState('')
  const [pipMirrorMsg, setPipMirrorMsg] = useState('')
  const [pipMirrorBusy, setPipMirrorBusy] = useState(false)
  const autoSwitchAfterInstall = useRef(false)
  const pipMirrorTouched = useRef(false)
  const [graphCfg, setGraphCfg] = useState(function () { return normalizeGraphConfig(DEFAULT_GRAPH_CONFIG) })
  const [graphCfgMsg, setGraphCfgMsg] = useState('')
  const deletedMemories = useRef(new Set())
  // Request generations: only the newest response may update the form. Without
  // these, switching sessions quickly let a slow response for the previous
  // session overwrite the new one's persona - and the next Save wrote it back
  // to the wrong session.
  const embedSeq = useRef(0)
  const storageSeq = useRef(0)
  const sessionSeq = useRef(0)
  const memorySeq = useRef(0)
  const visibleSeq = useRef(0)
  const sessionRef = useRef('')
  const pickerTouched = useRef(false)
  const loadedTabs = useRef({})
  const loadedMemFor = useRef('')
  const cbRef = useRef(props)
  cbRef.current = props
  sessionRef.current = session

  const sessionsKey = useMemo(function () {
    return (props.sessions || []).map(function (s) { return s.id + ':' + (s.project || '') }).join('|')
  }, [props.sessions])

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

  const loadEmbed = useCallback(function (forceProbe) {
    const seq = ++embedSeq.current
    setEmbedMsg('检测中…')
    const url = forceProbe === true ? '/embed/status?probe=1' : '/embed/status'
    return get(url).then(function (res) {
      if (seq !== embedSeq.current) return null
      const next = res || { ok: false, error: '检测失败' }
      setEmbed(next)
      if (res && res.saved && res.saved.baseUrl) setEmbedBase(res.saved.baseUrl)
      if (res && res.saved && res.saved.model) setEmbedModel(res.saved.model)
      setEmbedMsg('')
      return next
    })
  }, [])

  const loadStorage = useCallback(function () {
    const seq = ++storageSeq.current
    get('/storage').then(function (res) {
      if (seq !== storageSeq.current) return
      if (res && res.ok) {
        setStorage(res)
        if (res.mem0Deps) setMem0Deps(res.mem0Deps)
        if (!pipMirrorTouched.current) {
          if (res.pipMirror) setPipMirror(res.pipMirror)
          if (res.pipIndexUrl !== undefined) setPipIndexUrl(res.pipIndexUrl || '')
        }
        return
      }
      setActionError('读取存储状态失败：' + errorText(res, '请稍后重试'))
    })
  }, [])

  // Trust the explicit backend once /storage answered; before it arrives (or
  // if it failed) fall back to what /embed/status says about the backend, so
  // the wiki "skipped" probe can never be rendered as a broken mem0 setup.
  const wikiActive = storage && storage.backend
    ? storage.backend === 'wiki'
    : !!(embed && (embed.skipped === true || embed.backend === 'wiki'))

  useEffect(function () { loadStorage() }, [loadStorage])

  useEffect(function () {
    if (!switchToast) return undefined
    const timer = setTimeout(function () { setSwitchToast(null) }, 4000)
    return function () { clearTimeout(timer) }
  }, [switchToast])

  const switchStorage = useCallback(function (backend) {
    if (switching || !storage || !storage.backend) return
    if (backend === storage.backend) return
    const targetLabel = backend === 'wiki' ? 'Markdown LLM Wiki' : 'mem0 向量库'
    setSwitching(true)
    setSwitchingTarget(backend)
    setSwitchToast(null)
    setActionError('')
    const doSwitch = function () {
      setStorageMsg('正在切换至 ' + targetLabel + '…')
      post('/storage', { backend: backend }).then(function (res) {
        setSwitching(false)
        setSwitchingTarget('')
        if (!res || !res.ok) {
          setStorageMsg('')
          if (res && (res.code === 'mem0_deps_missing' || res.code === 'mem0_deps_installing')) {
            if (res.mem0Deps) setMem0Deps(res.mem0Deps)
            setMem0InstallPrompt(true)
            return
          }
          if (res && res.code === 'embedding_required') {
            if (res.embed) setEmbed(res.embed)
            setShowEmbedForm(true)
          }
          setActionError('切换存储后端失败：' + errorText(res, '请稍后重试'))
          loadStorage()
          return
        }
        // POST /storage only echoes {ok, backend, migration, stats}; the vault
        // path and dependency status come from GET /storage. Merging instead of
        // replacing kept the old fields visible until the refresh lands.
        setStorage(function (prev) { return Object.assign({}, prev || {}, res) })
        setMem0InstallPrompt(false)
        const isWiki = backend === 'wiki'
        const nowTs = Date.now()
        setStorageMsg(isWiki ? '切换 Markdown LLM Wiki 后端成功' : '切换 mem0 向量库后端成功（无图谱/百科视图）')
        setSwitchBanner({
          backend: backend,
          ts: nowTs,
          title: isWiki ? '切换成功：已启用 Markdown LLM Wiki 后端' : '切换成功：已启用 mem0 向量库后端',
          detail: isWiki
            ? '已启用：主题百科（index.md / topics）、双链知识图谱、冲突合并与演进日志。'
            : '已启用：Qdrant 向量语义召回；注意 mem0 模式不含知识图谱与主题百科。',
        })
        setSwitchToast({
          backend: backend,
          ts: nowTs,
          text: isWiki ? '切换 Markdown LLM Wiki 后端成功' : '切换 mem0 向量库后端成功',
        })
        if (cbRef.current.onBackendChanged) cbRef.current.onBackendChanged(backend)
        loadStorage()
        loadEmbed(false)
      })
    }
    if (backend === 'mem0') {
      setStorageMsg('正在检查 mem0 依赖与向量化前置条件…')
      get('/deps/status?fresh=1').then(function (depsRes) {
        if (depsRes && depsRes.ok && depsRes.mem0) {
          setMem0Deps(depsRes.mem0)
          if (!depsRes.mem0.ready) {
            setSwitching(false)
            setSwitchingTarget('')
            setStorageMsg('')
            setMem0InstallPrompt(true)
            return
          }
        }
        setStorageMsg('正在检查向量化（Embedding）前置条件…')
        get('/embed/status?probe=1').then(function (probe) {
          if (probe) {
            setEmbed(probe)
            if (probe.saved && probe.saved.baseUrl) setEmbedBase(probe.saved.baseUrl)
            if (probe.saved && probe.saved.model) setEmbedModel(probe.saved.model)
          }
          if (!probe || !probe.ok) {
            setSwitching(false)
            setSwitchingTarget('')
            setStorageMsg('')
            setShowEmbedForm(true)
            setActionError('切换到 mem0 向量库前，请先在下方「向量化（Embedding）」中配置并检测通过可用的接口。')
            return
          }
          doSwitch()
        })
      })
      return
    }
    doSwitch()
  }, [switching, storage, loadStorage, loadEmbed])

  const savePipMirror = useCallback(function (nextMirror, nextUrl) {
    const mirrorVal = String(nextMirror !== undefined ? nextMirror : pipMirror || 'auto').trim()
    const urlVal = mirrorVal === 'custom' ? String(nextUrl !== undefined ? nextUrl : pipIndexUrl || '').trim() : ''
    if (mirrorVal === 'custom' && !/^https?:\/\//i.test(urlVal)) {
      setPipMirrorMsg('自定义镜像源地址必须以 http:// 或 https:// 开头')
      return
    }
    setPipMirrorBusy(true)
    setPipMirrorMsg('保存中…')
    post('/settings', { pipMirror: mirrorVal, pipIndexUrl: urlVal }).then(function (res) {
      setPipMirrorBusy(false)
      if (!res || !res.ok) {
        setPipMirrorMsg('保存失败：' + errorText(res, '请稍后重试'))
        return
      }
      setPipMirrorMsg('已保存镜像源配置')
      loadStorage()
    })
  }, [pipMirror, pipIndexUrl, loadStorage])

  const startMem0Install = useCallback(function () {
    const urlVal = pipMirror === 'custom' ? pipIndexUrl.trim() : ''
    if (pipMirror === 'custom' && !/^https?:\/\//i.test(urlVal)) {
      setPipMirrorMsg('自定义镜像源地址必须以 http:// 或 https:// 开头')
      return
    }
    autoSwitchAfterInstall.current = true
    setActionError('')
    setPipMirrorMsg('')
    setMem0Deps(function (prev) {
      return Object.assign({}, prev || {}, { ready: false, status: 'installing', error: '' })
    })
    post('/deps/install', { backend: 'mem0', mirror: pipMirror, indexUrl: urlVal }).then(function (res) {
      if (!res || !res.ok) {
        autoSwitchAfterInstall.current = false
        setMem0Deps(function (prev) {
          return Object.assign({}, prev || {}, { ready: false, status: 'failed', error: errorText(res, '启动安装失败') })
        })
        return
      }
      if (res.mem0) {
        setMem0Deps(res.mem0)
        if (res.mem0.ready) {
          autoSwitchAfterInstall.current = false
          setMem0InstallPrompt(false)
          switchStorage('mem0')
        } else if (res.mem0.status !== 'installing') {
          autoSwitchAfterInstall.current = false
        }
      }
    })
  }, [pipMirror, pipIndexUrl, switchStorage])

  useEffect(function () {
    if (!mem0Deps || mem0Deps.status !== 'installing') return undefined
    let stopped = false
    const poll = function () {
      get('/deps/status').then(function (res) {
        if (stopped || !res || !res.ok || !res.mem0) return
        setMem0Deps(res.mem0)
        if (res.mem0.ready) {
          if (autoSwitchAfterInstall.current) {
            autoSwitchAfterInstall.current = false
            setMem0InstallPrompt(false)
            switchStorage('mem0')
          }
          loadStorage()
        } else if (res.mem0.status === 'failed' || res.mem0.status === 'timeout') {
          autoSwitchAfterInstall.current = false
        }
      })
    }
    const timer = setInterval(poll, 2000)
    return function () { stopped = true; clearInterval(timer) }
  }, [mem0Deps && mem0Deps.status, switchStorage, loadStorage])

  const runMigrate = useCallback(function () {
    setMigrating(true)
    setStorageMsg('迁移中…')
    setActionError('')
    post('/migrate', { force: true }).then(function (res) {
      setMigrating(false)
      if (!res || !res.ok) {
        const counts = res && (res.migrated || res.skipped)
          ? '（已导入 ' + (res.migrated || 0) + ' 条，跳过 ' + (res.skipped || 0) + ' 条）' : ''
        setStorageMsg('')
        setActionError('迁移失败：' + errorText(res, '请稍后重试') + counts)
        loadStorage()
        return
      }
      setStorageMsg(res.skipped && res.reason
        ? '没有需要迁移的记忆（状态：' + res.reason + '）'
        : '迁移完成：' + (res.migrated || 0) + ' 条已导入，跳过 ' + (res.skipped || 0) + ' 条')
      loadStorage()
    })
  }, [loadStorage])

  const saveEmbed = useCallback(function () {
    if (!embedBase.trim()) { setEmbedMsg('请填写接口地址'); return }
    const seq = ++embedSeq.current
    setEmbedMsg('保存中…')
    post('/embed/config', { baseUrl: embedBase.trim(), model: embedModel, apiKey: embedKey }).then(function (res) {
      if (seq !== embedSeq.current) return
      if (!res || !res.ok) { setEmbedMsg('保存失败：' + errorText(res, '请稍后重试')); return }
      setEmbedKey('')
      // Refresh the status and report what the probe actually found instead of
      // always claiming success.
      get('/embed/status?probe=1').then(function (next) {
        if (seq !== embedSeq.current) return
        if (!next) { setEmbedMsg('已保存，但重新检测失败'); return }
        setEmbed(next)
        if (next.error && !next.model && !next.backend) { setEmbedMsg('已保存，但重新检测失败：' + next.error); return }
        if (next.ok) { setEmbedMsg('已保存并生效'); setShowEmbedForm(false); return }
        setEmbedMsg('已保存，但当前检测仍不可用：' + errorText(next, '请检查接口地址与模型'))
      })
    })
  }, [embedBase, embedModel, embedKey])

  const loadSession = useCallback(function (id) {
    const seq = ++sessionSeq.current
    setConfigSession('')
    setNotice('')
    setPersona('')
    setInstructions('')
    setAutoCapture(true)
    if (!id) return
    get('/session-config?session=' + encodeURIComponent(id)).then(function (res) {
      if (seq !== sessionSeq.current) return
      if (!res || !res.ok) {
        setActionError('读取会话配置失败：' + errorText(res, '请稍后重试'))
        return
      }
      setPersona(res.persona || '')
      setInstructions(res.instructions || '')
      setAutoCapture(res.autoCapture !== false)
      setConfigSession(id)
    })
  }, [])

  const loadMemories = useCallback(function (id) {
    const seq = ++memorySeq.current
    if (!id) { setMemories([]); return }
    get('/list?session=' + encodeURIComponent(id) + '&limit=200').then(function (res) {
      if (seq !== memorySeq.current) return
      if (res && res.ok) {
        setMemories((res.results || []).filter(function (m) { return !deletedMemories.current.has(m.id) }))
      } else {
        setActionError('读取会话记忆失败：' + errorText(res, '请稍后重试'))
      }
    })
  }, [])

  const loadVisible = useCallback(function (projectName, sessionId) {
    const seq = ++visibleSeq.current
    if (!projectName) { setVisible({ project: [], global: [] }); return }
    Promise.all([
      get('/list?project=' + encodeURIComponent(projectName) + '&scope=project&limit=100'),
      get('/list?scope=global&limit=100'),
    ]).then(function (res) {
      if (seq !== visibleSeq.current || sessionRef.current !== sessionId) return
      if (!res[0] || !res[0].ok || !res[1] || !res[1].ok) {
        setVisible({ project: [], global: [] })
        setActionError('读取可见记忆失败：' + errorText((res[0] && !res[0].ok && res[0]) || res[1], '请稍后重试'))
        return
      }
      const own = sessionId || ''
      setVisible({
        project: ((res[0] && res[0].results) || []).filter(function (item) { return !own || item.session !== own }),
        global: (res[1] && res[1].results) || [],
      })
    })
  }, [])

  useEffect(function () {
    if (props.initialSession) {
      const preset = props.sessions.filter(function (item) { return item.id === props.initialSession })[0]
      if (preset) {
        setProject(preset.project || '未命名项目')
        setSession(preset.id)
      } else {
        setSession(props.initialSession)
      }
      return
    }
    get('/current').then(function (res) {
      if (!res || !res.ok || !res.session) return
      setCurrentSession(res.session)
      if (pickerTouched.current) return
      const target = props.sessions.filter(function (item) { return item.id === res.session })[0]
      if (!target) return
      setProject(target.project || '未命名项目')
      setSession(target.id)
    })
  }, [])

  // Single deterministic session/project synchronizer: keyed by sessionsKey so
  // background panel refreshes with identical session lists never re-trigger
  // or oscillate between project and session.
  useEffect(function () {
    const list = cbRef.current.sessions || []
    if (!list.length) {
      if (session && !props.initialSession) setSession('')
      return
    }
    const current = list.filter(function (item) { return item.id === session })[0]
    if (current) {
      const expectedProj = current.project || '未命名项目'
      if (!project) setProject(expectedProj)
      return
    }
    if (props.initialSession && session === props.initialSession) return
    const inProject = project ? list.filter(function (item) { return (item.project || '未命名项目') === project }) : []
    const target = (currentSession && !pickerTouched.current && list.filter(function (item) { return item.id === currentSession })[0])
      || inProject[0]
      || list[0]
    if (!target) return
    const nextProj = target.project || '未命名项目'
    if (nextProj !== project) setProject(nextProj)
    if (target.id !== session) setSession(target.id)
  }, [sessionsKey, props.initialSession, currentSession, project, session])

  useEffect(function () {
    setNotice('')
    setDraftUser('')
    setDraftAgent('')
    setAdding('')
    setDrawerRow(null)
    setMemories([])
    setVisible({ project: [], global: [] })
    loadedMemFor.current = ''
    loadSession(session)
  }, [session, loadSession])

  useEffect(function () {
    if (tab !== 'memories' || !session) return
    if (loadedMemFor.current === session) return
    loadedMemFor.current = session
    loadMemories(session)
  }, [tab, session, loadMemories])

  useEffect(function () {
    if (!showScope || !session) { setVisible({ project: [], global: [] }); return }
    const picked = (cbRef.current.sessions || []).filter(function (item) { return item.id === session })[0]
    const projectName = picked ? (picked.project || '') : ''
    if (!projectName) { setVisible({ project: [], global: [] }); return }
    loadVisible(projectName, session)
  }, [session, showScope, loadVisible, sessionsKey])

  const save = useCallback(function () {
    if (!session) { setNotice(''); setActionError('先选一个会话'); return }
    if (configSession !== session) { setActionError('会话配置尚未加载完成，请稍候再保存'); return }
    setNotice('')
    setActionError('')
    const target = session
    post('/session-config', {
      session: session, persona: persona, instructions: instructions, autoCapture: autoCapture,
    }).then(function (res) {
      if (!res || !res.ok) {
        if (sessionRef.current === target) setNotice('')
        setActionError('保存人设与指令失败：' + errorText(res, '请稍后重试'))
        return
      }
      if (sessionRef.current === target) setNotice('已保存 · 下一步生效')
      if (cbRef.current.onSaved) cbRef.current.onSaved()
    })
  }, [session, configSession, persona, instructions, autoCapture])

  const changePolicy = useCallback(function (value) {
    const previous = policy
    setActionError('')
    setPolicy(value)
    post('/settings', { policy: value }).then(function (res) {
      if (!res || !res.ok) {
        setPolicy(previous)
        setActionError('保存会话删除策略失败：' + errorText(res, '请稍后重试'))
      }
    })
  }, [policy])

  const toggleAutoNote = useCallback(function (value) {
    const previous = autoAgentNote
    setActionError('')
    setAutoAgentNote(value)
    post('/settings', { autoAgentNote: value }).then(function (res) {
      if (!res || !res.ok) {
        setAutoAgentNote(previous)
        setActionError('保存自动笔记设置失败：' + errorText(res, '请稍后重试'))
      }
    })
  }, [autoAgentNote])

  const toggleGlobalSetting = useCallback(function (key, value, setter, previous, label) {
    setActionError('')
    setter(value)
    const body = {}
    body[key] = value
    post('/settings', body).then(function (res) {
      if (!res || !res.ok) {
        setter(previous)
        setActionError('保存' + label + '失败：' + errorText(res, '请稍后重试'))
      }
    })
  }, [])

  const toggleHybridVector = useCallback(function (value) {
    if (hybridBusy || !storage) return
    const previous = Boolean(storage.hybridVector)
    setHybridBusy(true)
    setStorageMsg('')
    setActionError('')
    setStorage(function (prev) { return Object.assign({}, prev || {}, { hybridVector: value }) })
    post('/storage', { hybridVector: value }).then(function (res) {
      setHybridBusy(false)
      if (!res || !res.ok) {
        setStorage(function (prev) { return Object.assign({}, prev || {}, { hybridVector: previous }) })
        setActionError('保存混合向量检索设置失败：' + errorText(res, '请稍后重试'))
        return
      }
      setStorage(function (prev) {
        return Object.assign({}, prev || {}, res, {
          hybridVector: res.hybridVector !== undefined ? Boolean(res.hybridVector) : value,
        })
      })
      setStorageMsg(value ? '已开启混合向量检索' : '已关闭混合向量检索')
      loadStorage()
      loadEmbed(value).then(function (probe) {
        if (value && (!probe || !probe.ok)) {
          setShowEmbedForm(true)
          setStorageMsg('已开启混合向量检索：请在下方配置并保存可用的 Embedding 接口以启用语义向量召回。')
        }
      })
    })
  }, [hybridBusy, storage, loadStorage, loadEmbed])

  const runEnrich = useCallback(function (yes) {
    if (enrichBusy) return
    setEnrichBusy(true)
    setActionError('')
    post('/wiki/enrich', { limit: yes ? 50 : 2000, yes: Boolean(yes) }).then(function (res) {
      setEnrichBusy(false)
      if (!res || !res.ok) {
        setActionError((yes ? '批量补标签失败：' : '预览补标签失败：') + errorText(res, '请稍后重试'))
        return
      }
      setEnrichResult(res)
      if (yes && cbRef.current.onSaved) cbRef.current.onSaved()
    })
  }, [enrichBusy])

  const loadEnrichStatus = useCallback(function () {
    return get('/wiki/enrich/status').then(function (res) {
      if (res && res.ok) setEnrichJob(res)
      return res
    })
  }, [])

  const startEnrichAll = useCallback(function () {
    if (enrichBusy || (enrichJob && enrichJob.running)) return
    setActionError('')
    post('/wiki/enrich/start', { limit: 0 }).then(function (res) {
      if (!res || !res.ok) {
        setActionError('启动全量整理失败：' + errorText(res, '请稍后重试'))
        return
      }
      setEnrichJob(res)
    })
  }, [enrichBusy, enrichJob])

  const stopEnrichAll = useCallback(function () {
    post('/wiki/enrich/stop', {}).then(function (res) {
      if (res && res.ok) setEnrichJob(res)
    })
  }, [])

  const loadVecStatus = useCallback(function () {
    return get('/wiki/vectors/status').then(function (res) {
      if (res && res.ok) setVecJob(res)
      return res
    })
  }, [])

  const startVecBackfill = useCallback(function () {
    if (vecBusy || (vecJob && vecJob.running)) return
    setVecBusy(true)
    setActionError('')
    post('/wiki/vectors/backfill', { limit: 0 }).then(function (res) {
      setVecBusy(false)
      if (!res || !res.ok) {
        setActionError('启动向量补全失败：' + errorText(res, '请稍后重试'))
        return
      }
      setVecJob(res)
    })
  }, [vecBusy, vecJob])

  // Lazy per-tab data loading: opening Settings only fires the few lightweight
  // requests needed for the active tab instead of a 10-request waterfall.
  const loadAssistantOverview = useCallback(function () {
    get('/assistant/overview').then(function (res) {
      if (!res || !res.ok) return
      if (res.global) {
        setGlobalPersona(res.global.persona || '')
        setGlobalInstructions(res.global.instructions || '')
      }
      const plist = Array.isArray(res.projects) ? res.projects : []
      setProjectAssistList(plist)
      if (res.monitor) setMonitorCfg(function (prev) { return Object.assign({}, prev, res.monitor) })
      if (res.models) setDshModels(res.models)
      setPickedProjName(function (prev) {
        if (prev && plist.some(function (p) { return p.project === prev })) return prev
        if (props.initialProjectName && plist.some(function (p) { return p.project === props.initialProjectName })) return props.initialProjectName
        return plist[0] ? plist[0].project : ''
      })
    })
  }, [props.initialProjectName])

  useEffect(function () {
    if (tab === 'automation' && !loadedTabs.current.automation) {
      loadedTabs.current.automation = true
      get('/settings').then(function (res) {
        if (!res || !res.ok) { setActionError('读取全局设置失败：' + errorText(res, '请稍后重试')); return }
        setPolicy(res.policy || 'delete')
        setAutoAgentNote(res.autoAgentNote === true)
        setWikiDistill(res.wikiDistill !== false)
        setWikiReconcile(res.wikiReconcile !== false)
        setAutoInject(res.autoInject !== false)
        setPreStepRecall(res.preStepRecall !== false)
      })
      loadEnrichStatus()
      get('/wiki/lint/status').then(function (res) { if (res && res.ok) setLintJob(res) })
    } else if (tab === 'storage' && !loadedTabs.current.storage) {
      loadedTabs.current.storage = true
      loadEmbed()
      loadVecStatus()
    } else if (tab === 'global' && !loadedTabs.current.global) {
      loadedTabs.current.global = true
      get('/persona?scope=global').then(function (res) {
        if (res && res.ok) setGlobalPersona(res.text || '')
        else setActionError('读取全局人设失败：' + errorText(res, '请稍后重试'))
      })
      loadedTabs.current.assistantOverview = true
      loadAssistantOverview()
    }
  }, [tab, loadEmbed, loadEnrichStatus, loadVecStatus, loadAssistantOverview])

  useEffect(function () {
    if (tab === 'assistant' && (assistTier === 'project' || assistTier === 'global') && !loadedTabs.current.assistantOverview) {
      loadedTabs.current.assistantOverview = true
      loadAssistantOverview()
    }
  }, [tab, assistTier, loadAssistantOverview])

  useEffect(function () {
    const hit = projectAssistList.filter(function (p) { return p.project === pickedProjName })[0]
    if (!hit) return
    setProjPersona(hit.persona || '')
    setProjInstructions(hit.instructions || '')
  }, [pickedProjName, projectAssistList])

  const startLint = useCallback(function () {
    if (lintBusy || (lintJob && lintJob.running)) return
    setLintBusy(true)
    setLintMsg('')
    setActionError('')
    post('/wiki/lint/start', { limit: 160 }).then(function (res) {
      setLintBusy(false)
      if (!res || !res.ok) {
        setActionError('启动知识体检失败：' + errorText(res, '请稍后重试'))
        return
      }
      setLintJob(res)
    })
  }, [lintBusy, lintJob])

  useEffect(function () {
    if (!lintJob || !lintJob.running) return
    const timer = setInterval(function () {
      get('/wiki/lint/status').then(function (res) {
        if (res && res.ok) setLintJob(res)
      })
    }, 1500)
    return function () { clearInterval(timer) }
  }, [lintJob && lintJob.running])

  const applyLintIssues = useCallback(function () {
    const issues = (lintJob && Array.isArray(lintJob.issues)) ? lintJob.issues : []
    if (!issues.length || lintBusy) return
    setLintBusy(true)
    setActionError('')
    post('/wiki/lint/apply', { items: issues }).then(function (res) {
      setLintBusy(false)
      if (!res || !res.ok) {
        setActionError('应用体检清理失败：' + errorText(res, '请稍后重试'))
        return
      }
      setLintMsg('已将 ' + (res.applied || 0) + ' 条过时/重复记忆标为已过时（可在列表随时恢复）')
      setLintJob(function (prev) { return prev ? Object.assign({}, prev, { issues: [], issues_count: 0 }) : prev })
      if (cbRef.current.onSaved) cbRef.current.onSaved()
    })
  }, [lintJob, lintBusy])

  const runPromoteSuggest = useCallback(function () {
    if (promoteBusy) return
    setPromoteBusy(true)
    setPromoteMsg('')
    setActionError('')
    post('/wiki/promote/suggest', { project: project === '未命名项目' ? '' : (project || ''), limit: 35 }).then(function (res) {
      setPromoteBusy(false)
      if (!res || !res.ok) {
        setActionError('生成晋升建议失败：' + errorText(res, '请稍后重试'))
        return
      }
      const list = Array.isArray(res.suggestions) ? res.suggestions : []
      setPromoteItems(list)
      const sel = {}
      list.forEach(function (it) { if (it && it.id) sel[it.id] = true })
      setPromoteSelected(sel)
      if (!list.length) setPromoteMsg('已扫描 ' + (res.scanned || 0) + ' 条会话记忆，暂未发现需晋升条目')
    })
  }, [promoteBusy, project])

  const applyPromoteSelected = useCallback(function () {
    const chosen = (promoteItems || []).filter(function (it) { return it && promoteSelected[it.id] })
    if (!chosen.length || promoteBusy) return
    setPromoteBusy(true)
    setActionError('')
    post('/wiki/promote/apply', { items: chosen }).then(function (res) {
      setPromoteBusy(false)
      if (!res || !res.ok) {
        setActionError('执行晋升失败：' + errorText(res, '请稍后重试'))
        return
      }
      setPromoteMsg('已晋升 ' + (res.promoted || 0) + ' 条高价值记忆到项目/全局层')
      setPromoteItems(null)
      setPromoteSelected({})
      if (cbRef.current.onSaved) cbRef.current.onSaved()
    })
  }, [promoteItems, promoteSelected, promoteBusy])

  useEffect(function () {
    if (!enrichJob || !enrichJob.running) return
    const timer = setInterval(function () {
      loadEnrichStatus().then(function (res) {
        if (res && res.ok && !res.running && cbRef.current.onSaved) cbRef.current.onSaved()
      })
    }, 1500)
    return function () { clearInterval(timer) }
  }, [enrichJob && enrichJob.running, loadEnrichStatus])

  useEffect(function () {
    if (!vecJob || !vecJob.running) return
    const timer = setInterval(function () {
      loadVecStatus().then(function (res) {
        if (res && res.ok && !res.running) loadStorage()
      })
    }, 1500)
    return function () { clearInterval(timer) }
  }, [vecJob && vecJob.running, loadVecStatus, loadStorage])

  const runCompact = useCallback(function (yes) {
    if (compactBusy) return
    setCompactBusy(true)
    setActionError('')
    post('/wiki/compact', { days: 14, yes: Boolean(yes) }).then(function (res) {
      setCompactBusy(false)
      if (!res || !res.ok) {
        setActionError((yes ? '归并旧会话流水账失败：' : '预览归并失败：') + errorText(res, '请稍后重试'))
        return
      }
      setCompactResult(res)
      if (yes && cbRef.current.onSaved) cbRef.current.onSaved()
    })
  }, [compactBusy])

  const runGc = useCallback(function () {
    setGcNotice('清理中…')
    setActionError('')
    post('/gc', {}).then(function (res) {
      if (!res || !res.ok) {
        setGcNotice('')
        setActionError('清理失败：' + errorText(res, '请稍后重试'))
        return
      }
      const deleted = Number(res.deleted || 0)
      const promoted = Number(res.promoted || 0)
      if (deleted || promoted) setGcNotice('已清理：删除 ' + deleted + ' 条，提升 ' + promoted + ' 条')
      else if (res.memories) setGcNotice('有 ' + res.memories + ' 条待清理（会话需超过宽限期）')
      else setGcNotice('没有需要清理的记忆')
      if (cbRef.current.onSaved) cbRef.current.onSaved()
    })
  }, [])

  const saveGlobal = useCallback(function () {
    setActionError('')
    setGlobalNotice('')
    Promise.all([
      post('/persona', { scope: 'global', kind: 'persona', text: globalPersona }),
      post('/assistant/persona', { scope: 'global', persona: globalPersona, instructions: globalInstructions }),
    ]).then(function (results) {
      const res = results[1] && results[1].ok ? results[1] : results[0]
      if (!res || !res.ok) { setActionError('保存全局人设失败：' + errorText(res, '请稍后重试')); return }
      setGlobalNotice('全局助理人设与指令已保存（约 10 秒内对所有会话生效）')
      if (cbRef.current.onSaved) cbRef.current.onSaved()
    })
  }, [globalPersona, globalInstructions])

  const saveProjectAssistant = useCallback(function () {
    const hit = projectAssistList.filter(function (p) { return p.project === pickedProjName })[0]
    if (!hit || !hit.cwd) { setActionError('未找到该项目的有效工作区路径'); return }
    setActionError('')
    setProjNotice('')
    post('/assistant/persona', {
      scope: 'project', cwd: hit.cwd, persona: projPersona, instructions: projInstructions,
    }).then(function (res) {
      if (!res || !res.ok) { setActionError('保存项目助理失败：' + errorText(res, '请稍后重试')); return }
      setProjNotice('项目助理已保存（写入 ' + hit.project + '/.dsh/）')
      loadAssistantOverview()
      if (cbRef.current.onSaved) cbRef.current.onSaved()
    })
  }, [projectAssistList, pickedProjName, projPersona, projInstructions, loadAssistantOverview])

  const saveMonitorConfig = useCallback(function () {
    if (monitorSaving) return
    setMonitorSaving(true)
    setMonitorNotice('')
    setActionError('')
    post('/assistant/config', monitorCfg).then(function (res) {
      setMonitorSaving(false)
      if (!res || !res.ok) { setActionError('保存监测配置失败：' + errorText(res, '请稍后重试')); return }
      if (res.config) setMonitorCfg(res.config)
      if (res.models) setDshModels(res.models)
      setMonitorNotice('实时监测配置已保存')
      if (cbRef.current.onSaved) cbRef.current.onSaved()
    })
  }, [monitorSaving, monitorCfg])

  const runManualScan = useCallback(function () {
    if (scanBusy) return
    setScanBusy(true)
    setMonitorNotice('')
    setActionError('')
    post('/assistant/scan', { force: true, maxReports: 4 }).then(function (res) {
      setScanBusy(false)
      if (!res || !res.ok) { setActionError('扫描对话进展失败：' + errorText(res, '请稍后重试')); return }
      const cnt = typeof res.createdCount === 'number' ? res.createdCount : ((res.created || []).length)
      setMonitorNotice(cnt > 0 ? ('扫描完成，生成 ' + cnt + ' 条新项目汇报') : '扫描完成，暂无新的未汇报阶段进展')
      if (cbRef.current.onSaved) cbRef.current.onSaved()
    })
  }, [scanBusy])

  const addMemory = useCallback(function (about) {
    const text = (about === 'agent' ? draftAgent : draftUser).trim()
    if (!text || !session || adding) return
    const target = session
    setAdding(about)
    setActionError('')
    post('/add', {
      text: text, scope: 'session', about: about, session: target,
    }).then(function (res) {
      setAdding('')
      if (!res || !res.ok) {
        setActionError('添加记忆失败：' + errorText(res, '请稍后重试'))
        return
      }
      if (sessionRef.current === target) {
        if (about === 'agent') {
          setDraftAgent(function (prev) { return prev.trim() === text ? '' : prev })
        } else {
          setDraftUser(function (prev) { return prev.trim() === text ? '' : prev })
        }
        loadMemories(target)
      }
      if (cbRef.current.onSaved) cbRef.current.onSaved()
    })
  }, [draftUser, draftAgent, session, adding, loadMemories])

  const removeMemory = useCallback(function (id) {
    const target = session
    setActionError('')
    deletedMemories.current.add(id)
    setMemories(function (prev) { return prev.filter(function (m) { return m.id !== id }) })
    post('/delete', { ids: [id] }).then(function (res) {
      if (!res || !res.ok) {
        deletedMemories.current.delete(id)
        setActionError('删除记忆失败：' + errorText(res, '请稍后重试'))
        if (sessionRef.current === target) loadMemories(target)
        return
      }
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
      if (sessionRef.current === target) loadMemories(target)
      if (cbRef.current.onSaved) cbRef.current.onSaved()
    })
  }, [session, loadMemories])

  const label = function (item) {
    return sessionLabel(item, props.titles) + '（' + item.count + ' 条）'
  }

  const pickedSession = props.sessions.filter(function (item) { return item.id === session })[0]
  const hasSession = Boolean(pickedSession)
  // True only while the form shows the selected session's own saved config.
  // Between selecting another session and its response, the fields are blank
  // and Save is disabled so one session's persona can never be written to
  // another session.
  const sessionConfigLoaded = Boolean(session) && configSession === session
  const embedView = embedInfo(embed, wikiActive, Boolean(storage && storage.backend), Boolean(storage && storage.hybridVector))
  const userMemories = memories.filter(function (item) { return (item.about || 'user') === 'user' })
  const agentMemories = memories.filter(function (item) { return item.about === 'agent' })

  // --- session picker, shared by every pane that is about one session ------
  const sessionPicker = h('div', { style: { display: 'flex', gap: '7px', flexWrap: 'wrap' } },
    h('select', {
      style: Object.assign({}, S.selectWide, { flex: '1 1 150px', width: 'auto' }),
      value: project,
      onChange: function (e) {
        pickerTouched.current = true
        const nextProj = e.target.value
        setProject(nextProj)
        const grp = grouped.filter(function (g) { return g.name === nextProj })[0]
        const nextItems = grp ? grp.items : []
        if (nextItems.length && !nextItems.some(function (it) { return it.id === session })) {
          setSession(nextItems[0].id)
        } else if (!nextItems.length) {
          setSession('')
        }
      },
    },
      h('option', { value: '' }, '选择项目…'),
      grouped.map(function (group) {
        return h('option', { key: group.name, value: group.name }, group.name + '（' + group.items.length + '）')
      })
    ),
    h('select', {
      style: Object.assign({}, S.selectWide, { flex: '1 1 220px', width: 'auto' }),
      value: session,
      onChange: function (e) { pickerTouched.current = true; setSession(e.target.value) },
    },
      h('option', { value: '' }, '选择会话…'),
      projectSessions.map(function (item) {
        return h('option', { key: item.id, value: item.id }, (item.id === currentSession ? '● ' : '') + label(item))
      })
    ))

  const sessionFact = pickedSession
    ? h('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap',
          padding: '7px 10px', borderRadius: '8px', background: T.sunken, fontSize: '11px', color: T.dim,
        },
      },
        pickedSession.id === currentSession
          ? h(Chip, { tone: 'success' }, h('span', { style: Object.assign({}, S.dot, { background: T.success }) }), '当前会话')
          : null,
        h(Icon, { name: 'history', size: 10 }),
        h('span', null, '上次活动 ' + new Date(pickedSession.modified * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })),
        h('span', { style: { opacity: 0.5 } }, '·'),
        h('span', null, pickedSession.count + ' 条记忆'),
        h('span', { style: S.spacer }),
        h('span', { style: S.mono }, sessionLabel(pickedSession, props.titles)))
    : h('div', { style: S.hint }, '先选项目，再选会话')

  // --- panes (lazy: only build the currently visible tab's VDOM) ----------
  const renderPaneProjectAssistant = function () {
    const hit = projectAssistList.filter(function (p) { return p.project === pickedProjName })[0] || null
    return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '11px' } },
      h(Card, { title: '选择项目', hint: '项目助理作用于该项目下所有会话，叠加在全局助理之上。' },
        projectAssistList.length === 0
          ? h('div', { style: S.hint }, '尚未检测到已知项目工作区。')
          : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' } },
              h('select', {
                style: S.selectWide, value: pickedProjName,
                onChange: function (e) { setProjNotice(''); setPickedProjName(e.target.value) },
              }, projectAssistList.map(function (item) {
                return h('option', { key: item.project, value: item.project }, item.project + (item.configured ? '（已配置）' : '') + ' · ' + (item.sessionCount || 0) + ' 个会话')
              })),
              hit && hit.cwd ? h('div', { style: Object.assign({}, S.mono, { color: T.dim, wordBreak: 'break-all' }) }, hit.cwd) : null)),
      h(Card, {
        title: '项目人设',
        hint: '保存在 <项目>/.dsh/persona.md，决定这个项目里助手的角色、技术栈约定与风格。',
        actions: h(Chip, { tone: projPersona.trim() ? 'success' : 'neutral' }, projPersona.trim() ? '已设置' : '未设置'),
      },
        h(Textarea, {
          value: projPersona, style: { minHeight: '96px' },
          placeholder: '例如：本项目是 Go + Vue 后端服务，改代码前先读现有 handler，统一中文回复。',
          onChange: function (e) { setProjPersona(e.target.value) },
        })),
      h(Card, {
        title: '项目指令',
        hint: '保存在 <项目>/.dsh/instructions.md，随项目人设自动注入该项目所有会话。',
      },
        h(Textarea, {
          value: projInstructions, style: { minHeight: '84px' },
          placeholder: '例如：每次改完必须运行 pytest；禁止修改生产配置。',
          onChange: function (e) { setProjInstructions(e.target.value) },
        }),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px' } },
          projNotice ? h('span', { style: S.notice }, h(Icon, { name: 'check', size: 11 }), projNotice) : h('span', null),
          h('span', { style: S.spacer }),
          h(Button, { kind: 'primary', icon: 'check', disabled: !hit, onClick: saveProjectAssistant }, '保存项目助理'))))
  }

  const renderPaneAssistant = function () { return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '11px' } },
    h(Segmented, {
      sliding: true, value: assistTier, onChange: setAssistTier,
      style: { width: '100%' },
      options: [
        { value: 'global', label: '全局助理', icon: 'globe' },
        { value: 'project', label: '项目助理', icon: 'folder' },
        { value: 'session', label: '会话助理', icon: 'message' },
      ],
    }),
    assistTier === 'global' ? renderPaneGlobal() : null,
    assistTier === 'project' ? renderPaneProjectAssistant() : null,
    assistTier === 'session' ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '11px' } },
      h(Card, { title: '选择会话', hint: '人设与指令按会话生效，也可以只改这一个会话的记忆。' },
        sessionPicker, sessionFact),
    h(Card, {
      title: '人设',
      hint: '这个会话里助手是谁、用什么语气、边界在哪。留空则沿用项目与全局人设。',
      actions: h(Chip, { tone: persona.trim() ? 'accent' : 'neutral' }, persona.trim() ? '已设置' : '未设置'),
    },
      h(Textarea, {
        value: sessionConfigLoaded ? persona : '', style: { minHeight: '92px' },
        placeholder: '例如：你是我的后端搭子，回答先给结论，代码只给关键片段，不写客套话。',
        onChange: function (e) { setPersona(e.target.value) },
      })),
    h(Card, { title: '指令', hint: '必须遵守的规则，会随人设一起注入每一轮对话。' },
      h(Textarea, {
        value: sessionConfigLoaded ? instructions : '', style: { minHeight: '80px' },
        placeholder: '例如：先给结论；只改我点名的文件；改完跑一遍测试再汇报。',
        onChange: function (e) { setInstructions(e.target.value) },
      })),
    h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
      h('span', { style: S.hint }, !hasSession ? '请先选择一个会话。' : (!sessionConfigLoaded ? '正在读取这个会话的配置…' : '保存后约 10 秒内对当前会话生效。')),
      h('span', { style: S.spacer }),
      (hasSession && !sessionConfigLoaded) ? h(Button, { kind: 'ghost', size: 'xs', icon: 'refresh', onClick: function () { loadSession(session) } }, '重新读取') : null,
      notice ? h('span', { style: Object.assign({}, S.notice, { marginRight: '4px' }) }, h(Icon, { name: 'check', size: 11 }), notice) : null,
      h(Button, { kind: 'primary', icon: 'check', disabled: !hasSession || !sessionConfigLoaded, onClick: save }, '保存人设与指令'))) : null) }

  const renderPaneMemories = function () { return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '11px' } },
    h(Card, { title: '会话记忆', hint: '这个会话专属的记忆，不会出现在别的会话里。' },
      sessionPicker, sessionFact),
    h(Card, {
      title: '关于我',
      hint: '助手对「你」的了解，在这个会话内可见',
      actions: h(Chip, { tone: 'neutral' }, userMemories.length + ' 条'),
    },
      h(MemoryGroup, {
        title: '关于我', icon: 'user', items: userMemories,
        busy: adding === 'user', disabled: !hasSession,
        draft: draftUser, onDraft: setDraftUser, onAdd: function () { addMemory('user') },
        onRemove: removeMemory, onEdit: setDrawerRow,
        placeholder: '例如：我在做多模态检索，偏好 pnpm',
        emptyText: '还没有关于你的会话记忆',
      })),
    h(Card, {
      title: '助手笔记',
      hint: '它自己的笔记、决定与工作状态，原文入库不经过提炼',
      actions: h(Chip, { tone: 'neutral' }, agentMemories.length + ' 条'),
    },
      h(MemoryGroup, {
        title: '助手笔记', icon: 'bot', items: agentMemories,
        busy: adding === 'agent', disabled: !hasSession,
        draft: draftAgent, onDraft: setDraftAgent, onAdd: function () { addMemory('agent') },
        onRemove: removeMemory, onEdit: setDrawerRow,
        placeholder: '例如：先看参考文献再动笔',
        emptyText: '还没有助手笔记',
      })),
    h(Card, {
      title: '它还能看到',
      hint: '来自本项目其他会话与全局的只读记忆',
      actions: h('div', { style: { display: 'flex', gap: '5px', alignItems: 'center' } },
        h(Chip, { tone: 'success' }, '项目 ' + visible.project.length),
        h(Chip, { tone: 'accent' }, '全局 ' + visible.global.length),
        h(Button, { kind: 'ghost', size: 'xs', onClick: function () { setShowScope(!showScope) } },
          showScope ? '收起' : '展开')),
    },
      showScope
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '9px' } },
            h(VisibleBlock, { title: '本项目（来自其他会话）', icon: 'folder', items: visible.project }),
            h(VisibleBlock, { title: '全局', icon: 'globe', items: visible.global }))
        : null)) }

  const renderPaneAutomation = function () { return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '11px' } },
    h(Card, { title: '自动提炼', hint: '后台每 45 秒扫描最近会话，把结束的对话轮次提炼成会话级记忆。' },
      h(SettingRow, {
        title: '自动提炼这个会话', icon: 'sparkles',
        hint: '关闭后 sweeper 与回填都会跳过它；已有记忆保留。',
      }, h(Toggle, { checked: sessionConfigLoaded ? autoCapture : false, disabled: !sessionConfigLoaded, onChange: setAutoCapture })),
      h(SettingRow, {
        title: '每轮自动记一条工作笔记', icon: 'bot',
        hint: '不额外调用模型，笔记内容是每轮提问的前 80 字，写进「助手笔记」。',
      }, h(Toggle, { checked: autoAgentNote, onChange: toggleAutoNote })),
      h(SettingRow, {
        title: '自动提炼事实与标签（wikiDistill）', icon: 'sparkles',
        hint: '在后台提炼与写入时自动拆解事实并生成主题标签与 [[双链]]。',
      }, h(Toggle, { checked: wikiDistill, onChange: function (v) { toggleGlobalSetting('wikiDistill', v, setWikiDistill, wikiDistill, '自动提炼事实与标签') } })),
      h(SettingRow, {
        title: '写入时冲突合并与过时替代（wikiReconcile）', icon: 'layers',
        hint: '新事实入库前比对同域旧记忆，自动执行新增/更新/替代或去重，减少过时冲突。',
      }, h(Toggle, { checked: wikiReconcile, onChange: function (v) { toggleGlobalSetting('wikiReconcile', v, setWikiReconcile, wikiReconcile, '写入冲突合并') } })),
      h(SettingRow, {
        title: '新会话自动注入核心记忆（autoInject）', icon: 'globe',
        hint: '创建会话时自动注入全局与当前项目的核心记忆摘要（[memory snapshot]）。',
      }, h(Toggle, { checked: autoInject, onChange: function (v) { toggleGlobalSetting('autoInject', v, setAutoInject, autoInject, '新会话自动注入核心记忆') } })),
      h(SettingRow, {
        title: '每轮按需预取相关记忆（preStepRecall）', icon: 'search',
        hint: '首步响应用户提问前自动检索相关记忆（[recalled memories]），同会话不重复注入。',
      }, h(Toggle, { checked: preStepRecall, onChange: function (v) { toggleGlobalSetting('preStepRecall', v, setPreStepRecall, preStepRecall, '每轮按需预取相关记忆') } })),
      h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
        h(Button, { kind: 'primary', icon: 'check', disabled: !hasSession || !sessionConfigLoaded, onClick: save }, '保存'))),
    h(Card, { title: '会话删除后', hint: '检测到会话被删除或归档时，如何处理它的会话级记忆。' },
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
        [
          { value: 'delete', label: '删除会话级记忆（保留已提升的）' },
          { value: 'delete-all', label: '全部删除（含已提升为项目级的）' },
          { value: 'promote', label: '自动提升为项目级（保留知识）' },
          { value: 'keep', label: '保留不动（只隐藏会话）' },
        ].map(function (option) {
          const on = policy === option.value
          return h('button', {
            key: option.value, type: 'button', className: 'mem0-row',
            onClick: function () { changePolicy(option.value) },
            style: {
              display: 'flex', alignItems: 'center', gap: '9px', padding: '8px 11px',
              borderRadius: '9px', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
              border: '1px solid ' + (on ? T.accentLine : T.border),
              background: on ? T.accentSoft : T.surface, color: 'inherit', fontSize: '12px',
            },
          },
            h('span', {
              style: {
                width: '14px', height: '14px', borderRadius: '50%', flex: 'none',
                border: '1.5px solid ' + (on ? T.accent : T.borderStrong),
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              },
            }, on ? h('span', { style: { width: '6px', height: '6px', borderRadius: '50%', background: T.accent } }) : null),
            option.label)
        }))),
    h(Card, {
      title: '回填',
      hint: '把所有历史会话里尚未处理的轮次提炼成记忆，后台运行，可随时停止。',
      actions: props.backfill.state === 'running'
        ? h(Chip, { tone: 'warn' }, '运行中')
        : h(Chip, { tone: 'neutral' }, '空闲'),
    },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '9px', flexWrap: 'wrap' } },
        h('span', { style: Object.assign({}, S.hint, { flex: 1 }) }, props.backfill.state === 'running'
          ? '已处理 ' + (props.backfill.doneSessions || 0) + '/' + (props.backfill.sessions || '?') + ' 个会话 · 提炼 ' + (props.backfill.turns || 0) + ' 轮'
          : '上次未在回填；开始后会在后台继续，关闭此窗口不影响。'),
        props.backfill.state === 'running'
          ? h(Button, { kind: 'danger', icon: 'x', onClick: props.onStop }, '停止回填')
          : h(Button, { icon: 'refresh', onClick: props.onStart }, '开始全量回填'))),
    h(Card, {
      title: '清理',
      hint: '按上面的策略处理已删除 / 已归档会话留下的记忆。',
      actions: h(Button, { icon: 'broom', onClick: runGc }, gcNotice || '立即清理'),
    }),
    h(Card, {
      title: '历史库整理与知识体检（LLM Wiki）',
      hint: wikiActive
        ? '补标签、归并旧流水账、检测过时冲突（Lint），或筛选会话干货生成晋升建议清单。'
        : '当前使用 mem0 向量后端；以下 Wiki 整理与体检工具仅在 Markdown LLM Wiki 后端下可用。',
    },
      !wikiActive
        ? h('div', { style: Object.assign({}, S.hint, { padding: '8px 10px', borderRadius: '8px', background: T.sunken, border: '1px solid ' + T.border }) },
            '提示：mem0 模式没有 Markdown 主题页、知识图谱与 Lint 体检。可在「存储与依赖」一键切回 Markdown LLM Wiki。')
        : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
      h(SettingRow, {
        title: '批量补标签', icon: 'link',
        hint: (enrichJob && enrichJob.running)
          ? '后台整理中：' + (enrichJob.processed || 0) + ' / ' + (enrichJob.total || enrichJob.total_candidates || '…') + ' 条 · 已更新 ' + (enrichJob.updated || 0) + ' · 跳过 ' + (enrichJob.skipped || 0)
          : (enrichJob && (enrichJob.done || enrichJob.stopped) && enrichJob.finished_at)
            ? (enrichJob.stopped ? '已停止：' : '后台已完成：') + '处理 ' + (enrichJob.processed || 0) + ' 条 · 已更新 ' + (enrichJob.updated || 0) + ' · 跳过 ' + (enrichJob.skipped || 0)
            : enrichResult
              ? (enrichResult.dry_run ? '预览：' : '已完成：') + '扫描 ' + (enrichResult.processed || 0) + ' 条' + (enrichResult.total_candidates ? '（全库待整理 ' + enrichResult.total_candidates + ' 条）' : '') + ' · 待/已更新 ' + (enrichResult.updated || 0) + ' 条 · 跳过 ' + (enrichResult.skipped || 0) + ' 条'
              : '扫描缺少标签的历史记忆并补全主题 tags，并对超长流水账前置摘要（保留原文）。',
      },
        h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          h(Button, { size: 'sm', disabled: enrichBusy || Boolean(enrichJob && enrichJob.running), onClick: function () { runEnrich(false) } }, enrichBusy ? '处理中…' : '预览补标签'),
          h(Button, { kind: 'primary', size: 'sm', icon: 'check', disabled: enrichBusy || Boolean(enrichJob && enrichJob.running), onClick: function () { runEnrich(true) } }, '确认执行'),
          (enrichJob && enrichJob.running)
            ? h(Button, { kind: 'danger', size: 'sm', icon: 'x', onClick: stopEnrichAll }, '停止整理')
            : h(Button, { size: 'sm', icon: 'sparkles', disabled: enrichBusy, onClick: startEnrichAll }, '后台全量整理'))),
      (enrichJob && enrichJob.running && enrichJob.total > 0)
        ? h('div', { style: { height: '5px', borderRadius: '999px', background: T.sunken, overflow: 'hidden', border: '1px solid ' + T.border } },
            h('div', { style: { width: Math.min(100, Math.round((enrichJob.processed || 0) * 100 / Math.max(1, enrichJob.total))) + '%', height: '100%', background: T.accent, transition: 'width .25s ease' } }))
        : null,
      (enrichResult && Array.isArray(enrichResult.sample) && enrichResult.sample.length)
        ? h('div', { style: Object.assign({}, S.hint, { padding: '7px 10px', borderRadius: '8px', background: T.sunken, border: '1px solid ' + T.border }) },
            '样例：' + enrichResult.sample.slice(0, 3).map(function (s) { return typeof s === 'string' ? s : (s.title || s.id || JSON.stringify(s)) }).join('；'))
        : null,
      h(SettingRow, {
        title: '归并旧会话流水账', icon: 'archive',
        hint: compactResult
          ? (compactResult.dry_run ? '预览：' : '已完成：') + '匹配 ' + (compactResult.matched || 0) + ' 条 · 归并 ' + (compactResult.compacted || 0) + ' 条' + (compactResult.archived_id ? ' · 归档页 ' + compactResult.archived_id : '')
          : '把 14 天前零散的会话级流水账归并压缩，减少冗余。',
      },
        h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          h(Button, { size: 'sm', disabled: compactBusy, onClick: function () { runCompact(false) } }, compactBusy ? '处理中…' : '预览归并'),
          h(Button, { kind: 'primary', size: 'sm', icon: 'check', disabled: compactBusy, onClick: function () { runCompact(true) } }, '确认执行'))),
      (compactResult && Array.isArray(compactResult.sample) && compactResult.sample.length)
        ? h('div', { style: Object.assign({}, S.hint, { padding: '7px 10px', borderRadius: '8px', background: T.sunken, border: '1px solid ' + T.border }) },
            '样例：' + compactResult.sample.slice(0, 3).map(function (s) { return typeof s === 'string' ? s : (s.title || s.id || JSON.stringify(s)) }).join('；'))
        : null,
      h(SettingRow, {
        title: '知识体检（Lint 过时与冲突）', icon: 'shield',
        hint: (lintJob && lintJob.running)
          ? '扫描中：' + (lintJob.scanned_groups || 0) + ' / ' + (lintJob.total_groups || '…') + ' 组 · 已发现 ' + (lintJob.issues_count || 0) + ' 项'
          : lintMsg || (lintJob && lintJob.done
            ? '上次扫描 ' + (lintJob.scanned_memories || 0) + ' 条，发现 ' + ((lintJob.issues && lintJob.issues.length) || 0) + ' 条过时/重复建议'
            : '扫描同域旧版本号、已推翻结论或重复记录，确认后标为已过时（不删文件）。'),
      },
        h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          h(Button, { size: 'sm', disabled: lintBusy || Boolean(lintJob && lintJob.running), onClick: startLint }, (lintJob && lintJob.running) ? '扫描中…' : '扫描冲突'),
          (lintJob && Array.isArray(lintJob.issues) && lintJob.issues.length > 0)
            ? h(Button, { kind: 'primary', size: 'sm', icon: 'check', disabled: lintBusy, onClick: applyLintIssues }, '确认标为已过时 (' + lintJob.issues.length + ')')
            : null)),
      (lintJob && Array.isArray(lintJob.issues) && lintJob.issues.length > 0)
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px', maxHeight: '170px', overflowY: 'auto', padding: '7px 9px', borderRadius: '8px', background: T.sunken, border: '1px solid ' + T.border } },
            lintJob.issues.slice(0, 12).map(function (iss) {
              return h('div', { key: iss.obsolete_id, style: { fontSize: '11px', color: T.textSoft, borderBottom: '1px dashed ' + T.border, paddingBottom: '4px' } },
                h('span', { style: { color: T.warn, fontWeight: 600, marginRight: '5px' } }, iss.kind === 'duplicate' ? '[重复]' : '[过时]'),
                h('span', null, (iss.obsolete_preview || iss.obsolete_id) + ' → 保留 ' + (iss.keep_preview || iss.keep_id).slice(0, 42)),
                iss.reason ? h('div', { style: { color: T.dim, marginTop: '2px' } }, '理由：' + iss.reason) : null)
            }))
        : null,
      h(SettingRow, {
        title: '会话干货晋升（Promote 建议清单）', icon: 'arrowUp',
        hint: promoteMsg || '扫描会话级临时记录，先给出高价值晋升建议清单，勾选确认后再写入项目/全局层。',
      },
        h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          h(Button, { size: 'sm', disabled: promoteBusy, onClick: runPromoteSuggest }, promoteBusy ? '分析中…' : '生成晋升建议'),
          (promoteItems && promoteItems.length > 0)
            ? h(Button, { kind: 'primary', size: 'sm', icon: 'check', disabled: promoteBusy, onClick: applyPromoteSelected }, '确认晋升所选')
            : null)),
      (promoteItems && promoteItems.length > 0)
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px', maxHeight: '200px', overflowY: 'auto', padding: '7px 9px', borderRadius: '8px', background: T.sunken, border: '1px solid ' + T.border } },
            promoteItems.map(function (it) {
              const checked = Boolean(promoteSelected[it.id])
              return h('label', { key: it.id, style: { display: 'flex', alignItems: 'flex-start', gap: '7px', fontSize: '11.2px', color: T.textSoft, cursor: 'pointer', paddingBottom: '4px', borderBottom: '1px dashed ' + T.border } },
                h('input', { type: 'checkbox', checked: checked, onChange: function () { setPromoteSelected(function (prev) { const n = Object.assign({}, prev); n[it.id] = !prev[it.id]; return n }) } }),
                h('div', { style: { flex: 1, minWidth: 0 } },
                  h('span', { style: { color: it.target_scope === 'global' ? T.accent : T.success, fontWeight: 600, marginRight: '5px' } }, it.target_scope === 'global' ? '[→ 全局]' : '[→ 项目]'),
                  h('span', null, it.suggested_text),
                  it.reason ? h('div', { style: { color: T.dim, marginTop: '2px' } }, '理由：' + it.reason) : null))
            }))
        : null))) }

  const renderPaneStorage = function () { return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '11px' } },
    h(Card, { title: '存储后端', hint: '两种后端提供同一套记忆工具与面板，可以随时切换，无需重启。' },
      switchBanner
        ? h('div', {
            key: switchBanner.ts,
            className: 'mem0-backend-banner',
            role: 'status',
            style: {
              padding: '9px 11px', borderRadius: '9px',
              border: '1px solid ' + (switchBanner.backend === 'wiki' ? T.success : T.accentLine),
              background: switchBanner.backend === 'wiki' ? T.successSoft : T.accentSoft,
              display: 'flex', flexDirection: 'column', gap: '3px',
            },
          },
            h('div', { style: { fontSize: '12px', fontWeight: 650, color: T.text, display: 'flex', alignItems: 'center', gap: '6px' } },
              h('span', {
                className: 'mem0-check-pop',
                style: {
                  width: '18px', height: '18px', borderRadius: '50%', flex: 'none',
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  background: switchBanner.backend === 'wiki' ? T.success : T.accent, color: T.onAccent,
                },
              }, h(Icon, { name: 'check', size: 11, stroke: 2.5 })),
              h('span', { style: { flex: 1 } }, switchBanner.title),
              h(Button, { kind: 'ghost', size: 'xs', onClick: function () { setSwitchBanner(null) } }, '收起')),
            h('div', { style: { fontSize: '11px', color: T.textSoft, paddingLeft: '24px' } }, switchBanner.detail))
        : null,
      h(Segmented, {
        sliding: true,
        value: switchingTarget || (storage && storage.backend ? (wikiActive ? 'wiki' : 'mem0') : ''),
        onChange: switchStorage,
        style: { width: '100%' },
        options: [
          {
            value: 'wiki',
            label: switchingTarget === 'wiki' ? '切换至 Markdown LLM Wiki…' : 'Markdown LLM Wiki',
            icon: 'file',
            loading: switchingTarget === 'wiki',
            disabled: switching || !(storage && storage.backend),
          },
          {
            value: 'mem0',
            label: switchingTarget === 'mem0' ? '切换至 mem0 向量库…' : 'mem0 向量库',
            icon: 'database',
            loading: switchingTarget === 'mem0',
            disabled: switching || !(storage && storage.backend),
          },
        ],
      }),
      switching && switchingTarget
        ? h('div', {
            className: 'mem0-switch-fx',
            role: 'status',
            style: {
              padding: '8px 10px', borderRadius: '8px',
              border: '1px solid ' + T.accentLine, background: T.accentSoft,
              display: 'flex', flexDirection: 'column', gap: '6px',
            },
          },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11.5px', fontWeight: 600, color: T.text } },
              h('span', { className: 'mem0-spin', style: { display: 'inline-flex', color: T.accent } }, h(Icon, { name: 'rotate', size: 12 })),
              '正在切换至 ' + (switchingTarget === 'wiki' ? 'Markdown LLM Wiki' : 'mem0 向量库') + '…'),
            h('div', { className: 'mem0-progress-track' }, h('div', { className: 'mem0-progress-bar' })))
        : null,
      (mem0InstallPrompt || (mem0Deps && mem0Deps.status === 'installing'))
        ? (function () {
            const mStatus = (mem0Deps && mem0Deps.status) || 'idle'
            const isInstalling = mStatus === 'installing'
            const isFailed = mStatus === 'failed' || mStatus === 'timeout' || mStatus === 'missing-python' || mStatus === 'missing-req' || mStatus === 'skipped'
            const missingArr = (mem0Deps && Array.isArray(mem0Deps.missing) && mem0Deps.missing.length) ? mem0Deps.missing : ['mem0', 'qdrant_client', 'openai']
            const mirrorOptions = (storage && Array.isArray(storage.mirrors) && storage.mirrors.length)
              ? storage.mirrors
              : [
                  { id: 'auto', label: '自动（国内源优先：清华 → 阿里云 → PyPI）' },
                  { id: 'tsinghua', label: '清华大学镜像源（TUNA）' },
                  { id: 'aliyun', label: '阿里云镜像源' },
                  { id: 'tencent', label: '腾讯云镜像源' },
                  { id: 'ustc', label: '中科大镜像源（USTC）' },
                  { id: 'pypi', label: '官方 PyPI' },
                  { id: 'custom', label: '自定义镜像源' },
                ]
            return h('div', {
              className: 'mem0-switch-fx',
              role: 'status',
              style: {
                padding: '11px 12px', borderRadius: '10px',
                border: '1px solid ' + (isFailed ? T.dangerLine : T.accentLine),
                background: isFailed ? T.dangerSoft : T.accentSoft,
                display: 'flex', flexDirection: 'column', gap: '8px',
              },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', fontSize: '12px', fontWeight: 640, color: T.text } },
                isInstalling ? h('span', { className: 'mem0-spin', style: { display: 'inline-flex', color: T.accent } }, h(Icon, { name: 'rotate', size: 13 })) : h(Icon, { name: isFailed ? 'alert' : 'download', size: 13, style: { color: isFailed ? T.danger : T.accent } }),
                h('span', { style: { flex: 1 } }, isInstalling ? '正在安装 mem0 向量库依赖（不影响当前 LLM Wiki 使用）…' : (isFailed ? 'mem0 依赖安装未成功，仍保持在 LLM Wiki 后端' : '切换到 mem0 向量库前需安装可选依赖')),
                !isInstalling ? h(Button, { kind: 'ghost', size: 'xs', onClick: function () { setMem0InstallPrompt(false) } }, '暂不切换') : null),
              h('div', { style: { fontSize: '11.5px', color: T.textSoft, lineHeight: 1.55 } },
                isInstalling
                  ? ('正在通过 ' + ((mem0Deps && mem0Deps.currentMirror) || '国内镜像源') + ' 安装 ' + missingArr.join(', ') + '，安装完成后将自动进入切换检查；如遇网络失败不会切换后端。')
                  : (isFailed
                      ? ('失败原因：' + ((mem0Deps && mem0Deps.error) || '网络异常或当前源不可达') + '。可切换下方国内镜像源重试，或继续使用 LLM Wiki。')
                      : ('缺少模块：' + missingArr.join(', ') + '。不影响 LLM Wiki 正常使用；点击下方按钮将使用国内源加速安装，仅在安装成功后才会切换至 mem0。'))),
              isInstalling
                ? h('div', { className: 'mem0-progress-track' }, h('div', { className: 'mem0-progress-bar' }))
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' } },
                    h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
                      h('select', {
                        style: Object.assign({}, S.selectWide, { flex: '1 1 220px', width: 'auto' }),
                        value: pipMirror,
                        onChange: function (e) { pipMirrorTouched.current = true; setPipMirror(e.target.value); setPipMirrorMsg('') },
                      }, mirrorOptions.map(function (m) { return h('option', { key: m.id, value: m.id }, m.label) })),
                      h(Button, { kind: 'primary', size: 'sm', icon: 'download', onClick: startMem0Install }, isFailed ? '换源重试安装' : '开始安装并切换')),
                    pipMirror === 'custom'
                      ? h('input', {
                          style: Object.assign({}, S.input, { height: '30px', width: '100%' }),
                          value: pipIndexUrl,
                          placeholder: '自定义 PyPI 源地址，如 https://pypi.tuna.tsinghua.edu.cn/simple',
                          onChange: function (e) { pipMirrorTouched.current = true; setPipIndexUrl(e.target.value) },
                        })
                      : null,
                    pipMirrorMsg ? h('div', { style: { fontSize: '11px', color: T.danger } }, pipMirrorMsg) : null))
          })()
        : null,
      h('div', {
        key: 'backend-cards-' + (wikiActive ? 'wiki' : 'mem0'),
        className: 'mem0-switch-fx',
        style: {
          display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '7px',
        },
      },
        h('div', { style: { padding: '9px 11px', borderRadius: '9px', border: '1px solid ' + T.border, background: T.sunken } },
          h('div', { style: { fontSize: '11.5px', fontWeight: 600, marginBottom: '3px', display: 'flex', alignItems: 'center', gap: '5px' } },
            h(Icon, { name: 'search', size: 11 }), '检索方式'),
          h('div', { style: S.hint }, wikiActive ? 'FTS5 全文 + 主题百科 + 双链图谱 + 冲突合并' : 'embedding + Qdrant 向量余弦召回（无图谱/百科）')),
        h('div', { style: { padding: '9px 11px', borderRadius: '9px', border: '1px solid ' + T.border, background: T.sunken } },
          h('div', { style: { fontSize: '11.5px', fontWeight: 600, marginBottom: '3px', display: 'flex', alignItems: 'center', gap: '5px' } },
            h(Icon, { name: 'cpu', size: 11 }), '依赖'),
          h('div', { style: S.hint }, wikiActive ? '不需要 embedding 接口；记忆就是 Markdown 文件' : '需要可用的向量化接口，见「向量化」'))),
      wikiActive
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
              h(Icon, { name: 'folder', size: 11, style: { color: T.faint } }),
              h('span', { style: Object.assign({}, S.mono, { flex: 1, minWidth: 0, color: T.dim, wordBreak: 'break-all' }) }, storage && storage.vault ? storage.vault : ''),
              (storage && storage.migration && storage.migration.migrated)
                ? h(Chip, { tone: 'neutral' }, '已迁移 ' + storage.migration.migrated + ' 条')
                : null,
              h(Button, { size: 'sm', icon: 'rotate', disabled: migrating, onClick: runMigrate }, migrating ? '迁移中…' : '从 mem0 导入')),
            h(SettingRow, {
              title: '混合向量检索（hybridVector，需可用 embedding）', icon: 'sparkles',
              hint: (function () {
                const vs = (vecJob && vecJob.stats) || (storage && storage.vectorStats) || null
                const base = '在 wiki FTS5 全文检索的基础上叠加语义向量召回（查询路径不阻塞补算）。'
                if (vecJob && vecJob.running) return '向量补全中：' + (vecJob.processed || 0) + ' / ' + (vecJob.total || vecJob.total_missing || '…') + ' · 成功 ' + (vecJob.embedded || 0)
                if (vs && vs.total > 0) return base + ' 已向量化 ' + (vs.vectorized || 0) + ' / ' + vs.total + ' 条。'
                return base
              })(),
            }, h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
              (storage && storage.hybridVector)
                ? h(Button, { size: 'xs', icon: 'refresh', disabled: vecBusy || Boolean(vecJob && vecJob.running), onClick: startVecBackfill }, (vecJob && vecJob.running) ? '补全中…' : '补全向量')
                : null,
              h(Toggle, {
                checked: Boolean(storage && storage.hybridVector),
                disabled: hybridBusy || !(storage && storage.backend),
                onChange: toggleHybridVector,
              }))))
        : null,
      storageMsg ? h('div', { style: S.hint }, storageMsg) : null,
      storage && storage.deps && storage.deps.status === 'missing-python'
        ? h(ErrorBox, null, '未检测到可用 Python 3.10+ 解释器：' + (storage.deps.error || '请安装 Python 3.10+ 或配置 pythonPath'))
        : (storage && storage.deps && storage.deps.status === 'failed' && storage.deps.backend === 'wiki'
            ? h('div', { style: { fontSize: '11.5px', color: T.dim, padding: '7px 10px', borderRadius: '8px', background: T.sunken, border: '1px solid ' + T.border, display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                h('span', { style: { flex: 1 } }, '会话日志解码依赖（zstandard）尚未就绪（不影响 LLM Wiki 手动记忆与面板使用）：' + (storage.deps.error || '请切换国内源重试')),
                h(Button, { kind: 'ghost', size: 'xs', icon: 'refresh', onClick: function () { setStorageMsg('正在使用所选镜像源重试安装 zstandard…'); post('/deps/install', { backend: 'wiki', mirror: pipMirror, indexUrl: pipMirror === 'custom' ? pipIndexUrl.trim() : '' }).then(function () { loadStorage() }) } }, '重试安装'))
            : null)),
    h(Card, {
      title: 'Python 镜像源（PyPI）',
      hint: '安装可选依赖（如 mem0 向量库或 zstandard）时使用；默认优先走国内高速源并在失败时自动回退，解决官方 PyPI 下载慢或超时问题。',
    },
      h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
        h('select', {
          style: Object.assign({}, S.selectWide, { flex: '1 1 240px', width: 'auto' }),
          value: pipMirror,
          onChange: function (e) { pipMirrorTouched.current = true; setPipMirror(e.target.value); setPipMirrorMsg('') },
        },
          ((storage && Array.isArray(storage.mirrors) && storage.mirrors.length) ? storage.mirrors : [
            { id: 'auto', label: '自动（国内源优先：清华 → 阿里云 → PyPI）' },
            { id: 'tsinghua', label: '清华大学镜像源（TUNA）' },
            { id: 'aliyun', label: '阿里云镜像源' },
            { id: 'tencent', label: '腾讯云镜像源' },
            { id: 'ustc', label: '中科大镜像源（USTC）' },
            { id: 'pypi', label: '官方 PyPI' },
            { id: 'custom', label: '自定义镜像源' },
          ]).map(function (m) { return h('option', { key: m.id, value: m.id }, m.label) })),
        h(Button, { size: 'sm', icon: 'check', disabled: pipMirrorBusy, onClick: function () { savePipMirror(pipMirror, pipIndexUrl) } }, pipMirrorBusy ? '保存中…' : '保存源设置')),
      pipMirror === 'custom'
        ? h('input', {
            style: Object.assign({}, S.input, { height: '32px', width: '100%' }),
            value: pipIndexUrl,
            placeholder: '自定义 PyPI 源地址，例如 https://pypi.tuna.tsinghua.edu.cn/simple',
            onChange: function (e) { pipMirrorTouched.current = true; setPipIndexUrl(e.target.value) },
          })
        : null,
      pipMirrorMsg ? h('div', { style: S.hint }, pipMirrorMsg) : null),
    h(Card, {
      title: '向量化（Embedding）',
      hint: wikiActive
        ? 'LLM Wiki 开启混合向量检索（hybridVector）或准备切换到 mem0 向量库时，均需先在此配置可用的 Embedding 接口。'
        : 'mem0 后端必需：写入与检索前都会调用此 Embedding 接口。',
      actions: h('div', { style: { display: 'flex', gap: '5px', alignItems: 'center' } },
        h(Chip, { tone: embedView.tone }, embedView.label),
        h(Button, { kind: 'ghost', size: 'xs', icon: 'refresh', onClick: function () { loadEmbed(true) } }, '重新检测'),
        h(Button, { kind: 'ghost', size: 'xs', icon: 'sliders', onClick: function () { setShowEmbedForm(!showEmbedForm) } },
          showEmbedForm ? '收起' : '手动配置')),
    },
      embedView.hint
        ? h('div', { style: S.hint }, embedView.hint)
        : null,
      embedView.state === 'ready'
        ? (function () {
            const working = (embed.candidates || []).filter(function (c) { return c.ok })[0] || {}
            return h('div', { style: S.hint }, '当前使用 ' + (working.provider || '未知来源') + ' · ' + embed.model + ' · ' + (working.dims || '?') + ' 维')
          })()
        : null,
      (showEmbedForm || embedView.formVisible)
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
            h('input', {
              style: Object.assign({}, S.input, { height: '32px', width: '100%' }),
              value: embedBase, placeholder: '接口地址，如 http://127.0.0.1:11434/v1',
              onChange: function (e) { setEmbedBase(e.target.value) },
            }),
            h('div', { style: { display: 'flex', gap: '6px' } },
              h('input', {
                style: Object.assign({}, S.input, { height: '32px' }),
                value: embedModel, placeholder: '模型名，如 bge-m3',
                onChange: function (e) { setEmbedModel(e.target.value) },
              }),
              h('input', {
                style: Object.assign({}, S.input, { height: '32px' }), type: 'password',
                value: embedKey, placeholder: 'API Key（留空则用 DSH 已保存的凭据）',
                onChange: function (e) { setEmbedKey(e.target.value) },
              })),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px' } },
              h('span', { style: Object.assign({}, S.hint, { flex: 1 }) }, embedMsg),
              h(Button, { icon: 'check', onClick: saveEmbed }, '保存并生效')))
        : (embedMsg ? h('div', { style: S.hint }, embedMsg) : null))) }

  const renderPaneGlobal = function () { return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '11px' } },
    h(Card, {
      title: '全局助理人设与指令',
      hint: '作用于所有项目与会话，项目级与会话级人设/指令叠加在它之上（改动约 10 秒内生效）。',
      actions: h(Chip, { tone: (globalPersona.trim() || globalInstructions.trim()) ? 'accent' : 'neutral' }, (globalPersona.trim() || globalInstructions.trim()) ? '已设置' : '未设置'),
    },
      h('div', { style: { fontSize: '11.5px', fontWeight: 600, color: T.textSoft } }, '全局人设（persona.global.md）'),
      h(Textarea, {
        value: globalPersona, style: { minHeight: '92px' },
        placeholder: '跨项目通用的人设与说话方式…',
        onChange: function (e) { setGlobalPersona(e.target.value) },
      }),
      h('div', { style: { fontSize: '11.5px', fontWeight: 600, color: T.textSoft, marginTop: '4px' } }, '全局指令（instructions.global.md）'),
      h(Textarea, {
        value: globalInstructions, style: { minHeight: '78px' },
        placeholder: '跨项目必须遵守的全局硬性规则，例如：默认中文回复、命令用 PowerShell、改代码前先看现有实现…',
        onChange: function (e) { setGlobalInstructions(e.target.value) },
      }),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px' } },
        globalNotice ? h('span', { style: S.notice }, h(Icon, { name: 'check', size: 11 }), globalNotice) : h('span', null),
        h('span', { style: S.spacer }),
        h(Button, { kind: 'primary', icon: 'check', onClick: saveGlobal }, '保存全局助理'))),
    h(Card, {
      title: '实时项目监测与完成汇报（全局助理能力）',
      hint: '自动读取你各项目的近期对话，当某个任务阶段完成或遇阻时生成结构化进展卡片并通知你，所有项均可自由开关。',
      actions: h(Chip, { tone: monitorCfg.mode === 'realtime' && monitorCfg.enabled ? 'success' : 'neutral' },
        monitorCfg.mode === 'off' || !monitorCfg.enabled ? '已关闭' : (monitorCfg.mode === 'manual' ? '仅手动' : '实时监测中')),
    },
      h(SettingRow, { title: '监测模式', hint: '实时监测会在后台随 sweeper 静默扫描已结束轮次的对话；也可设为仅手动或关闭。' },
        h(Segmented, {
          value: (!monitorCfg.enabled || monitorCfg.mode === 'off') ? 'off' : monitorCfg.mode,
          onChange: function (v) {
            setMonitorCfg(function (p) { return Object.assign({}, p, { mode: v, enabled: v !== 'off' }) })
          },
          options: [
            { value: 'off', label: '关闭' },
            { value: 'manual', label: '仅手动' },
            { value: 'realtime', label: '实时汇报' },
          ],
        })),
      h(SettingRow, { title: '监控项目范围', hint: '支持监控全部项目、只监控指定项目（白名单），或排除闲聊/敏感项目（黑名单）。' },
        h(Segmented, {
          value: monitorCfg.scopeMode || 'all',
          onChange: function (v) { setMonitorCfg(function (p) { return Object.assign({}, p, { scopeMode: v }) }) },
          options: [
            { value: 'all', label: '全部项目' },
            { value: 'include', label: '仅选中' },
            { value: 'exclude', label: '排除选中' },
          ],
        })),
      monitorCfg.scopeMode && monitorCfg.scopeMode !== 'all'
        ? h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', padding: '7px 9px', borderRadius: '8px', background: T.sunken, border: '1px solid ' + T.border } },
            projectAssistList.length === 0
              ? h('span', { style: S.hint }, '暂无可选项目')
              : projectAssistList.map(function (item) {
                  const list = Array.isArray(monitorCfg.projects) ? monitorCfg.projects : []
                  const checked = list.includes(item.project)
                  return h('button', {
                    key: item.project, type: 'button',
                    onClick: function () {
                      setMonitorCfg(function (p) {
                        const cur = Array.isArray(p.projects) ? p.projects : []
                        const next = cur.includes(item.project) ? cur.filter(function (x) { return x !== item.project }) : cur.concat([item.project])
                        return Object.assign({}, p, { projects: next })
                      })
                    },
                    style: {
                      display: 'inline-flex', alignItems: 'center', gap: '4px', height: '24px', padding: '0 9px',
                      borderRadius: '999px', fontSize: '11px', fontFamily: 'inherit', cursor: 'pointer',
                      border: '1px solid ' + (checked ? T.accentLine : T.border),
                      background: checked ? T.accentSoft : T.surface, color: checked ? T.accent : T.textSoft, fontWeight: checked ? 620 : 500,
                    },
                  }, checked ? h(Icon, { name: 'check', size: 10 }) : null, item.project)
                }))
        : null,
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px' } },
        h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11.5px', color: T.textSoft } },
          '最少触发轮次（防刷屏）',
          h('select', {
            style: S.selectWide, value: String(monitorCfg.minTurns || 2),
            onChange: function (e) { setMonitorCfg(function (p) { return Object.assign({}, p, { minTurns: Number(e.target.value) }) }) },
          }, [1, 2, 3, 5, 8].map(function (n) { return h('option', { key: n, value: String(n) }, n + ' 轮及以上') }))),
        h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11.5px', color: T.textSoft } },
          '空闲判定时长',
          h('select', {
            style: S.selectWide, value: String(monitorCfg.idleSeconds || 90),
            onChange: function (e) { setMonitorCfg(function (p) { return Object.assign({}, p, { idleSeconds: Number(e.target.value) }) }) },
          }, [
            { v: 30, l: '30 秒' }, { v: 60, l: '1 分钟' }, { v: 90, l: '1.5 分钟（默认）' }, { v: 180, l: '3 分钟' }, { v: 300, l: '5 分钟' },
          ].map(function (o) { return h('option', { key: o.v, value: String(o.v) }, o.l) })))),
      h(SettingRow, { title: '汇报详细度', hint: '简洁模式只出 1 句成果总结；标准模式包含关键过程与后续待办。' },
        h(Segmented, {
          value: monitorCfg.detailLevel || 'standard',
          onChange: function (v) { setMonitorCfg(function (p) { return Object.assign({}, p, { detailLevel: v }) }) },
          options: [{ value: 'brief', label: '简洁' }, { value: 'standard', label: '标准' }],
        })),
      h(SettingRow, { title: '新进展面板内 Toast 提醒', hint: '检测到项目完成或新进展时，在记忆面板底部轻提示，点击可直达汇报流。' },
        h(Toggle, {
          checked: monitorCfg.toastNotify !== false,
          onChange: function (v) { setMonitorCfg(function (p) { return Object.assign({}, p, { toastNotify: v }) }) },
        })),
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
        h('div', { style: { fontSize: '11.5px', fontWeight: 600, color: T.textSoft } }, '专用总结模型（可选，推荐选轻量快速模型以节省开销）'),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px' } },
          h('select', {
            style: S.selectWide, value: monitorCfg.provider || '',
            onChange: function (e) {
              const nextProv = e.target.value
              const hitP = (dshModels.providers || []).filter(function (x) { return x.id === nextProv })[0]
              const firstModel = hitP && hitP.models && hitP.models[0] ? hitP.models[0].id : ''
              setMonitorCfg(function (p) { return Object.assign({}, p, { provider: nextProv, model: nextProv ? firstModel : '' }) })
            },
          },
            h('option', { value: '' }, '跟随 DSH 当前默认模型' + (dshModels.activeModel ? '（' + dshModels.activeModel + '）' : '')),
            (dshModels.providers || []).map(function (prov) {
              return h('option', { key: prov.id, value: prov.id }, prov.displayName || prov.id)
            })),
          h('select', {
            style: S.selectWide, value: monitorCfg.model || '', disabled: !monitorCfg.provider,
            onChange: function (e) { setMonitorCfg(function (p) { return Object.assign({}, p, { model: e.target.value }) }) },
          },
            h('option', { value: '' }, monitorCfg.provider ? '选择模型…' : '默认'),
            ((function () {
              const hitP = (dshModels.providers || []).filter(function (x) { return x.id === monitorCfg.provider })[0]
              return (hitP && hitP.models) ? hitP.models : []
            })()).map(function (m) {
              return h('option', { key: m.id, value: m.id }, m.name || m.id)
            })))),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' } },
        monitorNotice ? h('span', { style: S.notice }, h(Icon, { name: 'check', size: 11 }), monitorNotice) : h('span', null),
        h('span', { style: S.spacer }),
        h(Button, { size: 'sm', icon: 'refresh', disabled: scanBusy, onClick: runManualScan }, scanBusy ? '扫描中…' : '立即扫描最新进展'),
        h(Button, { kind: 'primary', size: 'sm', icon: 'check', disabled: monitorSaving, onClick: saveMonitorConfig }, monitorSaving ? '保存中…' : '保存监测配置'))),
    h(Card, { title: '人设与指令的层级', hint: '三层按顺序叠加，越靠后越具体。' },
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
        [
          { icon: 'globe', name: '全局人设', path: '%DSH_HOME%\\mem0\\persona.global.md' },
          { icon: 'globe', name: '全局指令', path: '%DSH_HOME%\\mem0\\instructions.global.md' },
          { icon: 'folder', name: '项目人设', path: '<项目>\\.dsh\\persona.md' },
          { icon: 'folder', name: '项目指令', path: '<项目>\\.dsh\\instructions.md' },
          { icon: 'message', name: '会话人设', path: '%DSH_HOME%\\mem0\\persona\\<session-id>.md' },
          { icon: 'sliders', name: '会话指令', path: '%DSH_HOME%\\mem0\\instructions\\<session-id>.md' },
        ].map(function (item) {
          return h('div', { key: item.name, style: { display: 'flex', alignItems: 'center', gap: '7px', padding: '4px 0' } },
            h(Icon, { name: item.icon, size: 11, style: { color: T.faint } }),
            h('span', { style: { fontSize: '11.5px', fontWeight: 550, width: '56px', flex: 'none' } }, item.name),
            h('span', { style: Object.assign({}, S.mono, { color: T.dim, wordBreak: 'break-all' }) }, item.path))
        })))) }

  const renderActivePane = function () {
    if (tab === 'memories') return renderPaneMemories()
    if (tab === 'automation') return renderPaneAutomation()
    if (tab === 'storage') return renderPaneStorage()
    if (tab === 'global') return renderPaneGlobal()
    return renderPaneAssistant()
  }
  const paneTitles = {
    assistant: { icon: 'sparkles', title: '会话助理', hint: '为这个会话定制人设、指令与专属记忆' },
    memories: { icon: 'layers', title: '会话记忆', hint: '这个会话的记忆与它可见的其他记忆' },
    automation: { icon: 'rotate', title: '自动化', hint: '自动提炼、会话删除策略、回填与清理' },
    storage: { icon: 'server', title: '存储与依赖', hint: '记忆存在哪儿，以及检索需要什么' },
    global: { icon: 'globe', title: '全局人设', hint: '所有项目共享的默认人设' },
  }
  const items = [
    { key: 'assistant', icon: 'sparkles', label: '会话助理' },
    { key: 'memories', icon: 'layers', label: '会话记忆', badge: memories.length },
    { key: 'automation', icon: 'rotate', label: '自动化' },
    { key: 'storage', icon: 'server', label: '存储与依赖' },
    { key: 'global', icon: 'globe', label: '全局人设' },
  ]
  const current = paneTitles[tab] || paneTitles.assistant

  // Escape belongs to the drawer while it is open - the modal shell defers to
  // whatever was opened last, so one key closes one layer.
  return h(Modal, {
    title: '记忆设置', icon: 'gear', label: '记忆设置',
    style: { width: 'min(880px, 96vw)', height: 'min(660px, 90vh)' },
    bodyStyle: { padding: 0, overflow: 'hidden', gap: 0 },
    escape: !drawerRow,
    onClose: props.onClose,
  },
      h('div', { style: { display: 'flex', flex: 1, minHeight: 0, position: 'relative' } },
        h('div', {
          className: 'mem0-scroll',
          style: {
            width: '184px', flex: 'none', padding: '10px 8px', display: 'flex', flexDirection: 'column', gap: '2px',
            borderRight: '1px solid ' + T.border, background: T.sunken, overflowY: 'auto',
          },
        },
          items.map(function (item) {
            return h(NavItem, {
              key: item.key, active: tab === item.key, icon: item.icon, label: item.label, badge: item.badge,
              onClick: function () { setTab(item.key) },
            })
          }),
          h('div', { style: { flex: 1, minHeight: '10px' } }),
          h('div', {
            key: 'sidebar-backend-' + (switchBanner ? switchBanner.ts : (wikiActive ? 'wiki' : 'mem0')),
            className: switchBanner ? 'mem0-chip-flash' : undefined,
            style: Object.assign({}, S.hint, {
              padding: '4px 8px', borderRadius: '7px', fontSize: '10.5px',
              color: wikiActive ? T.success : T.accent,
              background: wikiActive ? T.successSoft : T.accentSoft,
              display: 'inline-flex', alignItems: 'center', gap: '5px', fontWeight: 600,
            }),
          },
            h(Icon, { name: wikiActive ? 'file' : 'database', size: 10 }),
            wikiActive ? 'Markdown LLM Wiki' : 'mem0 向量库')),
        h('div', { className: 'mem0-scroll', style: { flex: 1, minWidth: 0, overflowY: 'auto', padding: '14px 16px 18px' } },
          h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '8px', marginBottom: '12px' } },
            h(Icon, { name: current.icon, size: 13, style: { color: T.accent, marginTop: '3px' } }),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px' } },
              h('div', { style: { fontSize: '14px', fontWeight: 650, letterSpacing: '-0.01em' } }, current.title),
              h('div', { style: S.hint }, current.hint))),
          actionError
            ? h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '6px', marginBottom: '10px' } },
                h('div', { style: { flex: 1, minWidth: 0 } }, h(ErrorBox, null, actionError)),
                h(Button, { kind: 'ghost', size: 'xs', onClick: function () { setActionError('') } }, '知道了'))
            : null,
          renderActivePane()),
        switchToast
          ? h('div', {
              key: switchToast.ts,
              className: 'mem0-switch-toast',
              role: 'status',
              style: {
                display: 'inline-flex', alignItems: 'center', gap: '8px',
                padding: '8px 13px', borderRadius: '10px',
                background: T.surface, color: T.text, fontSize: '12px', fontWeight: 620,
                border: '1px solid ' + (switchToast.backend === 'wiki' ? T.success : T.accentLine),
                boxShadow: T.shadowLg, whiteSpace: 'nowrap',
              },
            },
              h('span', {
                className: 'mem0-check-pop',
                style: {
                  width: '18px', height: '18px', borderRadius: '50%', flex: 'none',
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  background: switchToast.backend === 'wiki' ? T.success : T.accent, color: T.onAccent,
                },
              }, h(Icon, { name: 'check', size: 11, stroke: 2.5 })),
              h('span', null, switchToast.text),
              h('button', {
                type: 'button', title: '关闭提示',
                onClick: function () { setSwitchToast(null) },
                style: { border: 'none', background: 'transparent', color: T.dim, cursor: 'pointer', display: 'inline-flex', padding: '2px', borderRadius: '4px' },
              }, h(Icon, { name: 'x', size: 11 })))
          : null),
    // A sibling of the settings modal, not a child: it is its own dialog with
    // its own Escape and focus handling, and it is rendered after the settings
    // modal so it stacks above it.
    drawerRow
      ? h(MemoryDrawer, {
          row: drawerRow,
          onClose: function () { setDrawerRow(null) },
          onChanged: function () {
            if (sessionRef.current === session) loadMemories(session)
            if (props.onSaved) props.onSaved()
          },
        })
      : null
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
    const sessionParam = props.sessionId ? '&session=' + encodeURIComponent(props.sessionId) : ''
    get('/transcript?limit=40' + sessionParam + (q ? '&q=' + encodeURIComponent(q) : '')).then(function (res) {
      setLoading(false)
      if (!res || !res.ok) { setError((res && res.error) || '读取失败'); return }
      setTurns(res.results || [])
    })
  }, [props.memoryId, props.sessionId])

  useEffect(function () { load('') }, [load])

  const turnCard = function (turn) {
    const message = function (icon, name, body, tint) {
      return h('div', { style: { display: 'flex', gap: '7px', alignItems: 'flex-start' } },
        h('span', {
          style: {
            width: '18px', height: '18px', borderRadius: '6px', flex: 'none', marginTop: '1px',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: tint, color: T.dim,
          },
        }, h(Icon, { name: icon, size: 10 })),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px', minWidth: 0 } },
          h('span', { style: { fontSize: '10.5px', fontWeight: 600, color: T.faint } }, name),
          h('div', { style: Object.assign({}, S.text, { fontSize: '12.3px', whiteSpace: 'pre-wrap' }) }, body || '（空）')))
    }
    return h('div', { key: turn.id || turn.turn, style: Object.assign({}, S.gcard, { marginBottom: '8px', gap: '9px' }) },
      h('div', { style: S.meta },
        h(Chip, { tone: 'neutral' }, '第 ' + turn.turn + ' 轮'),
        turn.project ? h(Chip, { tone: 'success' }, turn.project) : null,
        h('span', null, String(turn.created_at || '').slice(0, 19)),
        h('span', { style: S.spacer }),
        h('span', null, sourceLabel(turn.source))),
      message('user', '用户', String(turn.user || ''), T.accentSoft),
      message('bot', '助手', String(turn.assistant || ''), T.sunken))
  }

  return h(Modal, {
    title: props.memoryId ? '这条记忆的原始对话' : (props.sessionTitle ? ('原始对话 · ' + props.sessionTitle) : '原始对话'),
    icon: 'history', label: '原始对话', onClose: props.onClose,
  },
        memory
          ? h('div', { style: S.section },
              h('div', { style: Object.assign({}, S.text, { fontSize: '13px', fontWeight: 550 }) }, memory.memory),
              h('div', { style: S.meta },
                h(ScopeChip, { scope: memory.metadata.scope }),
                memory.metadata.project ? h(Chip, { tone: 'neutral', icon: 'folder' }, memory.metadata.project) : null,
                h('span', null, '来源 ' + sourceLabel(memory.metadata.source)),
                String(memory.created_at || '') ? h('span', null, String(memory.created_at).slice(0, 19)) : null),
              h('div', { style: S.divider }))
          : null,
        props.memoryId
          ? null
          : h('div', { style: S.sectionRow },
              h('div', { style: S.searchWrap },
                h('span', { style: S.searchIcon }, h(Icon, { name: 'search', size: 12 })),
                h('input', {
                  style: S.search, value: query, placeholder: '搜索原始对话…',
                  onChange: function (e) { setQuery(e.target.value) },
                  onKeyDown: function (e) { if (e.key === 'Enter') load(query) },
                })),
              h(Button, { icon: 'search', onClick: function () { load(query) } }, '搜索')),
        error ? h(ErrorBox, null, error) : null,
        loading ? h('div', { style: S.empty }, '加载中…') : null,
        (!loading && !error && turns.length === 0)
          ? h(EmptyState, {
              icon: 'history', title: '还没有可回看的对话',
              hint: props.memoryId
                ? '这条记忆没有关联的原始对话（手动写入，或不是从对话提炼的）。'
                : '开启自动提炼后，每轮对话结束都会索引一条，可按关键词搜索。',
            })
          : null,
        turns.map(turnCard)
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
  const [copied, setCopied] = useState(false)
  const [showRaw, setShowRaw] = useState(false)
  const [queries, setQueries] = useState([])
  const [cache, setCache] = useState(null)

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

  useEffect(function () {
    get('/queries?limit=10').then(function (res) {
      if (res && res.ok) setQueries(res.results || [])
    })
    get('/cache').then(function (res) {
      if (res && res.ok) setCache(res)
    })
  }, [])

  const meta = (page && page.page && page.page.metadata) || {}
  const relativePath = page ? String(page.path || '').split(/[\\/]/).slice(-3).join(' / ') : ''

  return h(Modal, {
    title: '记忆页面', icon: 'file', label: '记忆页面', onClose: props.onClose,
    headExtra: relativePath
      ? h('span', { style: Object.assign({}, S.mono, { color: T.faint, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }) }, relativePath)
      : null,
  },
        error ? h(ErrorBox, null, error) : null,
        page && page.page
          ? h('div', { style: S.section },
              meta.kind === 'topic' && meta.title
                ? h('div', { style: { fontSize: '15px', fontWeight: 680, color: T.text, display: 'flex', alignItems: 'center', gap: '6px' } },
                    h(Icon, { name: 'book', size: 14, style: { color: T.accent } }), meta.title)
                : null,
              h('div', { className: 'mem0-scroll', style: { maxHeight: '340px', overflowY: 'auto', padding: '10px 12px', borderRadius: '9px', border: '1px solid ' + T.border, background: T.sunken } },
                h(MarkdownView, { text: page.page.memory, onWikiLink: props.onWikiLink })),
              h('div', { style: S.meta },
                h(ScopeChip, { scope: meta.scope }),
                meta.kind === 'topic' ? h(Chip, { tone: 'accent' }, '主题页') : null,
                meta.project ? h(Chip, { tone: 'neutral', icon: 'folder' }, meta.project) : null,
                h(Chip, { tone: meta.about === 'agent' ? 'neutral' : 'accent' }, meta.about === 'agent' ? '助手笔记' : '关于我'),
                h('span', null, String(page.page.created_at || '').slice(0, 19))))
          : null,
        page && page.markdown
          ? h('div', { style: S.section },
              h(SectionHead, {
                title: 'Markdown 原文',
                hint: '记忆就是文件，可以直接用编辑器或 git 管理',
                actions: h('div', { style: { display: 'flex', gap: '4px' } },
                  h(Button, { kind: 'ghost', size: 'xs', icon: 'code', onClick: function () { setShowRaw(!showRaw) } }, showRaw ? '收起原文' : '查看原文'),
                  h(Button, {
                    kind: 'ghost', size: 'xs', icon: copied ? 'check' : 'copy',
                    onClick: function () {
                      copyText(page.markdown).then(function () { setCopied(true); setError('') },
                        function () { setError('复制失败，请手动选择文本复制') })
                    },
                  }, copied ? '已复制' : '复制原文')),
              }),
              showRaw ? h('pre', {
                className: 'mem0-scroll',
                style: Object.assign({}, S.editor, {
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                  fontSize: '11.5px', whiteSpace: 'pre-wrap', minHeight: '132px', margin: 0,
                  maxHeight: '260px', overflowY: 'auto',
                }),
              }, page.markdown) : null)
          : null,
        graph
          ? h('div', { style: S.section },
              h(SectionHead, { title: '链接', hint: '在正文里写 [[目标]] 就能把两条记忆连起来' }),
              (graph.links || []).length
                ? h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap' } },
                    graph.links.map(function (link) {
                      const isRef = isHexId(link)
                      if (typeof props.onWikiLink === 'function') {
                        return h('button', {
                          key: link, type: 'button',
                          className: isRef ? 'mem0-wikilink mem0-wikilink-ref' : 'mem0-wikilink',
                          title: isRef ? ('查看引用记忆：' + link) : ('跳转到主题：' + link),
                          onClick: function () { props.onWikiLink(link, isRef) },
                        }, isRef ? null : h(Icon, { name: 'link', size: 9 }), isRef ? ('#' + link.slice(0, 6)) : link)
                      }
                      return h(Chip, { key: link, tone: 'accent' }, h(Icon, { name: 'link', size: 9 }), link)
                    }))
                : h('div', { style: S.hint }, '这条记忆没有指向别的记忆。'),
              (graph.deadLinks || []).length
                ? h('div', { style: S.hint }, '断链（找不到目标）：' + graph.deadLinks.join('、'))
                : null,
              (graph.backlinks || []).length
                ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                    h('div', { style: S.hint }, '被这些记忆引用：'),
                    graph.backlinks.map(function (item) {
                      return h('div', {
                        className: 'mem0-row',
                        style: Object.assign({}, S.memRow, props.onWikiLink ? { cursor: 'pointer' } : null),
                        key: item.id,
                        onClick: props.onWikiLink ? function () { props.onWikiLink(item.id, true) } : undefined,
                      },
                        h(Icon, { name: 'link', size: 10, style: { marginTop: '4px', color: T.accent } }),
                        h('span', { style: Object.assign({}, S.text, { fontSize: '12px', flex: 1 }) }, stripMdInline(item.memory).slice(0, 140)))
                    }))
                : h('div', { style: S.hint }, '还没有其他记忆引用它。'))
          : null,
        health
          ? h('div', { style: S.section },
              h(SectionHead, { title: '记忆库健康', hint: '断链与孤立页面都来自已解析的链接边表' }),
              h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '6px' } },
                [
                  { label: '页面', value: health.total || 0, tone: T.text },
                  { label: '有效链接', value: health.edges || 0, tone: T.success },
                  { label: '断链', value: (health.deadLinks || []).length, tone: (health.deadLinks || []).length ? T.danger : T.text },
                  { label: '孤立页面', value: (health.orphans || []).length, tone: T.text },
                ].map(function (cell) {
                  return h('div', { key: cell.label, style: { padding: '7px 9px', borderRadius: '8px', background: T.sunken, border: '1px solid ' + T.border } },
                    h('div', { style: { fontSize: '15px', fontWeight: 650, color: cell.tone, fontVariantNumeric: 'tabular-nums' } }, String(cell.value)),
                    h('div', { style: { fontSize: '10.5px', color: T.dim } }, cell.label))
                })),
              (health.deadLinks || []).length
                ? h('div', { style: S.hint }, '断链目标：' + health.deadLinks.map(function (d) { return d.target }).join('、'))
                : null,
              cache
                ? h('div', { style: S.hint },
                    '检索缓存 ' + cache.size + '/' + cache.maxsize + ' 条 · 命中率 ' + Math.round((cache.hitRate || 0) * 100) + '%')
                : null)
          : null,
        queries && queries.length
          ? h('div', { style: S.section },
              h(SectionHead, { title: '保存的问答', hint: '保存下来的提问与回答，可追溯到依据的记忆' }),
              queries.map(function (item) {
                return h('div', { style: S.memRow, key: item.id },
                  h(Icon, { name: 'sparkles', size: 10, style: { marginTop: '4px', color: T.warn } }),
                  h('div', { style: { flex: 1, minWidth: 0 } },
                    h('div', { style: Object.assign({}, S.text, { fontSize: '12px' }) }, item.question),
                    h('div', { style: S.meta }, String(item.created_at || '').slice(0, 19))))
              }))
          : null)
}
function initialGraphPositions(nodes, width, height, spread) {
  const pos = {}
  const list = Array.isArray(nodes) ? nodes : []
  if (!list.length) return pos
  const cx = width / 2
  const cy = height / 2
  const k = typeof spread === 'number' ? spread : 1
  const projects = []
  const projSet = new Set()
  for (const n of list) {
    const p = n.scope === 'global' ? '__global__' : (n.project || '未命名项目')
    if (!projSet.has(p)) { projSet.add(p); projects.push(p) }
  }
  const projIndex = {}
  projects.forEach(function (p, i) { projIndex[p] = i })
  const ringR = Math.min(width, height) * 0.30 * k
  const projTotal = Math.max(1, projects.filter(function (p) { return p !== '__global__' }).length)
  const groupAnchor = {}
  let nonGlobalIdx = 0
  for (const p of projects) {
    if (p === '__global__') { groupAnchor[p] = { x: cx, y: cy }; continue }
    const ang = (nonGlobalIdx / projTotal) * Math.PI * 2 - Math.PI / 2
    groupAnchor[p] = { x: cx + Math.cos(ang) * ringR, y: cy + Math.sin(ang) * ringR }
    nonGlobalIdx += 1
  }
  const bucketCounts = {}
  for (let i = 0; i < list.length; i++) {
    const n = list[i]
    const p = n.scope === 'global' ? '__global__' : (n.project || '未命名项目')
    const base = groupAnchor[p] || { x: cx, y: cy }
    const idx = bucketCounts[p] || 0
    bucketCounts[p] = idx + 1
    if (n.kind === 'group' && n.scope !== 'session') {
      pos[n.id] = { x: base.x, y: base.y }
    } else {
      const subR = (n.kind === 'group' ? 46 : (26 + Math.min(130, Math.sqrt(idx + 1) * 20))) * k
      const ang = idx * 2.39996323 + (projIndex[p] || 0) * 0.6
      pos[n.id] = { x: base.x + Math.cos(ang) * subR, y: base.y + Math.sin(ang) * subR }
    }
  }
  return pos
}

function stepForceGraph(list, edgeList, pos, vel, alpha, width, height, pinnedId) {
  const n = list.length
  if (!n) return
  const idToIdx = Object.create(null)
  const xs = new Float64Array(n)
  const ys = new Float64Array(n)
  const vxs = new Float64Array(n)
  const vys = new Float64Array(n)
  let pinnedIdx = -1
  for (let i = 0; i < n; i++) {
    const id = list[i].id
    idToIdx[id] = i
    const p = pos[id] || { x: width / 2, y: height / 2 }
    const v = vel[id] || { vx: 0, vy: 0 }
    xs[i] = p.x; ys[i] = p.y; vxs[i] = v.vx; vys[i] = v.vy
    if (pinnedId && id === pinnedId) pinnedIdx = i
  }
  const m = edgeList.length
  const eSrc = new Int32Array(m)
  const eDst = new Int32Array(m)
  const eKind = new Uint8Array(m)
  let ec = 0
  for (let i = 0; i < m; i++) {
    const e = edgeList[i]
    const si = idToIdx[e.source]
    const di = idToIdx[e.target]
    if (si === undefined || di === undefined) continue
    eSrc[ec] = si; eDst[ec] = di
    eKind[ec] = e.kind === 'hierarchy' ? 0 : (e.kind === 'link' ? 1 : (e.kind === 'tag' ? 2 : 3))
    ec++
  }
  stepForceFlat(n, xs, ys, vxs, vys, ec, eSrc, eDst, eKind, alpha, width, height, pinnedIdx)
  for (let i = 0; i < n; i++) {
    const id = list[i].id
    pos[id] = { x: xs[i], y: ys[i] }
    vel[id] = { vx: vxs[i], vy: vys[i] }
  }
}

function stepForceFlat(n, xs, ys, vxs, vys, ec, eSrc, eDst, eKind, alpha, width, height, pinnedIdx) {
  const cx = width * 0.5
  const cy = height * 0.5
  const repulseK = (n > 200 ? 1100 : 1750) * alpha
  const maxD2 = n > 240 ? 26000 : 38000
  for (let i = 0; i < n; i++) {
    const xi = xs[i]
    const yi = ys[i]
    let fxAcc = 0
    let fyAcc = 0
    for (let j = i + 1; j < n; j++) {
      let dx = xi - xs[j]
      let dy = yi - ys[j]
      let d2 = dx * dx + dy * dy
      if (d2 > maxD2) continue
      if (d2 < 1) { dx = (i & 1 ? 1.5 : -1.5); dy = (j & 1 ? -1.5 : 1.5); d2 = 4.5 }
      const invDist = 1 / Math.sqrt(d2)
      const f = (repulseK / d2) * invDist
      const fx = dx * f
      const fy = dy * f
      fxAcc += fx; fyAcc += fy
      vxs[j] -= fx; vys[j] -= fy
    }
    vxs[i] += fxAcc; vys[i] += fyAcc
  }
  for (let k = 0; k < ec; k++) {
    const s = eSrc[k]
    const d = eDst[k]
    const dx = xs[d] - xs[s]
    const dy = ys[d] - ys[s]
    const dist = Math.sqrt(dx * dx + dy * dy) || 1
    const kd = eKind[k]
    const targetLen = kd === 0 ? 58 : (kd === 1 ? 86 : 102)
    const strength = kd === 1 ? 0.085 : (kd === 0 ? 0.055 : 0.036)
    const pull = ((dist - targetLen) * strength * alpha) / dist
    const fx = dx * pull
    const fy = dy * pull
    vxs[s] += fx; vys[s] += fy
    vxs[d] -= fx; vys[d] -= fy
  }
  const gravity = 0.012 * alpha
  const maxX = width - 36
  const maxY = height - 36
  for (let i = 0; i < n; i++) {
    if (i === pinnedIdx) { vxs[i] = 0; vys[i] = 0; continue }
    const vx = (vxs[i] + (cx - xs[i]) * gravity) * 0.74
    const vy = (vys[i] + (cy - ys[i]) * gravity) * 0.74
    vxs[i] = vx; vys[i] = vy
    const stepX = vx > 18 ? 18 : (vx < -18 ? -18 : vx)
    const stepY = vy > 18 ? 18 : (vy < -18 ? -18 : vy)
    const nx = xs[i] + stepX
    const ny = ys[i] + stepY
    xs[i] = nx < 36 ? 36 : (nx > maxX ? maxX : nx)
    ys[i] = ny < 36 ? 36 : (ny > maxY ? maxY : ny)
  }
}

function zoomAroundPoint(view, sx, sy, factor) {
  const prev = view || { x: 0, y: 0, zoom: 1 }
  const nextZoom = Math.max(0.35, Math.min(3.5, Number((prev.zoom * factor).toFixed(3))))
  const gx = (sx - prev.x) / prev.zoom
  const gy = (sy - prev.y) / prev.zoom
  return { x: sx - gx * nextZoom, y: sy - gy * nextZoom, zoom: nextZoom }
}

function shouldShowGraphNodeLabel(node, state) {
  if (!node) return false
  const st = state || {}
  if (st.isHovered) return true
  if (node.kind === 'group') return true
  if (st.isSelected || st.isSelectedNeighbor) return true
  if (!st.hasSelection && st.hasRelationEdge) return true
  return false
}

function resolveGraphNodeLabel(node, titles) {
  if (!node) return ''
  if (node.kind === 'group' && node.scope === 'session' && node.session) {
    const mapped = (node.title && String(node.title).trim())
      || (titles && typeof titles[node.session] === 'string' && titles[node.session].trim())
      || ''
    if (mapped) return mapped.length > 18 ? mapped.slice(0, 17) + '…' : mapped
  }
  if (node.kind !== 'group') {
    const raw = (node.isTopic && node.title && String(node.title).trim())
      ? String(node.title).trim()
      : String(node.memory || node.label || '').replace(/\s+/g, ' ').trim()
    return raw.length > 22 ? raw.slice(0, 21) + '…' : raw
  }
  return String(node.label || '')
}

function resolveGraphHoverText(node, titles) {
  if (!node) return ''
  if (node.kind === 'group') {
    if (node.scope === 'session' && node.session) {
      const full = (node.title && String(node.title).trim())
        || (titles && typeof titles[node.session] === 'string' && titles[node.session].trim())
        || String(node.label || node.session)
      return full.length > 42 ? full.slice(0, 41) + '…' : full
    }
    return String(node.label || '')
  }
  const raw = (node.isTopic && node.title && String(node.title).trim())
    ? String(node.title).trim()
    : String(node.memory || node.label || '').replace(/\s+/g, ' ').trim()
  return raw.length > 64 ? raw.slice(0, 63) + '…' : raw
}

function resolveGraphPalette(themeMode, hostIsDark) {
  const mode = themeMode === 'light' ? 'light' : (themeMode === 'dark' ? 'dark' : (hostIsDark ? 'dark' : 'light'))
  if (mode === 'dark') {
    return {
      mode: 'dark',
      canvasBg: '#131826',
      gridDot: 'rgba(148, 163, 184, 0.16)',
      accent: '#60a5fa',
      success: '#34d399',
      warn: '#fbbf24',
      hierarchyEdge: 'rgba(148, 163, 184, 0.48)',
      border: 'rgba(148, 163, 184, 0.52)',
      surface: '#1e293b',
      pillBg: 'rgba(30, 41, 59, 0.94)',
      halo: 'rgba(19, 24, 38, 0.92)',
      text: '#f1f5f9',
      textSoft: '#cbd5e1',
      legendBg: 'rgba(30, 41, 59, 0.88)',
      legendBorder: 'rgba(148, 163, 184, 0.3)',
      legendText: '#cbd5e1',
    }
  }
  return {
    mode: 'light',
    canvasBg: '#f8fafc',
    gridDot: 'rgba(15, 23, 42, 0.085)',
    accent: '#4f6ef7',
    success: '#0f9d6e',
    warn: '#d97706',
    hierarchyEdge: 'rgba(100, 116, 139, 0.42)',
    border: 'rgba(148, 163, 184, 0.6)',
    surface: '#ffffff',
    pillBg: 'rgba(255, 255, 255, 0.95)',
    halo: 'rgba(248, 250, 252, 0.94)',
    text: '#0f172a',
    textSoft: '#334155',
    legendBg: 'rgba(255, 255, 255, 0.9)',
    legendBorder: 'rgba(148, 163, 184, 0.38)',
    legendText: '#475569',
  }
}

function detectHostDark(el) {
  try {
    if (el && typeof window !== 'undefined' && typeof document !== 'undefined' && typeof document.createElement === 'function' && typeof window.getComputedStyle === 'function') {
      const probe = document.createElement('span')
      probe.style.position = 'absolute'
      probe.style.visibility = 'hidden'
      probe.style.color = 'var(--mem0-bg, Canvas)'
      el.appendChild(probe)
      const out = String(window.getComputedStyle(probe).color || '').trim()
      if (probe.parentNode) probe.parentNode.removeChild(probe)
      const m = out.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i)
      if (m) {
        const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])
        return lum < 140
      }
    }
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return Boolean(window.matchMedia('(prefers-color-scheme: dark)').matches)
    }
  } catch (error) { void error }
  return false
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.lineTo(x + w - rr, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr)
  ctx.lineTo(x + w, y + h - rr)
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h)
  ctx.lineTo(x + rr, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr)
  ctx.lineTo(x, y + rr)
  ctx.quadraticCurveTo(x, y, x + rr, y)
  ctx.closePath()
}

function layoutGraph(nodes, edges, layoutMode, width, height) {
  const list = Array.isArray(nodes) ? nodes : []
  const pos = initialGraphPositions(list, width, height, 1)
  if (layoutMode === 'cluster' || list.length <= 1) return pos
  const edgeList = Array.isArray(edges) ? edges : []
  const n = list.length
  const idToIdx = Object.create(null)
  const xs = new Float64Array(n)
  const ys = new Float64Array(n)
  const vxs = new Float64Array(n)
  const vys = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    idToIdx[list[i].id] = i
    const p = pos[list[i].id] || { x: width / 2, y: height / 2 }
    xs[i] = p.x; ys[i] = p.y
  }
  const m = edgeList.length
  const eSrc = new Int32Array(m)
  const eDst = new Int32Array(m)
  const eKind = new Uint8Array(m)
  let ec = 0
  for (let i = 0; i < m; i++) {
    const e = edgeList[i]
    const si = idToIdx[e.source]
    const di = idToIdx[e.target]
    if (si === undefined || di === undefined) continue
    eSrc[ec] = si; eDst[ec] = di
    eKind[ec] = e.kind === 'hierarchy' ? 0 : (e.kind === 'link' ? 1 : (e.kind === 'tag' ? 2 : 3))
    ec++
  }
  const iters = n > 220 ? 55 : 90
  for (let step = 0; step < iters; step++) {
    stepForceFlat(n, xs, ys, vxs, vys, ec, eSrc, eDst, eKind, 1 - step / (iters + 10), width, height, -1)
  }
  for (let i = 0; i < n; i++) pos[list[i].id] = { x: xs[i], y: ys[i] }
  return pos
}

function GraphView(props) {
  const [config, setConfig] = useState(function () { return normalizeGraphConfig(DEFAULT_GRAPH_CONFIG) })
  const [project, setProject] = useState(props.initialProject || '')
  const [scopeFilter, setScopeFilter] = useState('all')
  const [focusId, setFocusId] = useState(props.initialFocusId || '')
  const [showConfig, setShowConfig] = useState(false)
  const [graph, setGraph] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [saveMsg, setSaveMsg] = useState('')
  const [selectedId, setSelectedId] = useState(props.initialFocusId || '')
  const seqRef = useRef(0)
  const configSyncedRef = useRef(false)
  const dragRef = useRef(null)
  const canvasRef = useRef(null)
  const boxRef = useRef(null)
  const viewRef = useRef({ x: 0, y: 0, zoom: 1 })
  const sizeRef = useRef({ w: 920, h: 560, dpr: 1 })
  const selectedIdRef = useRef(selectedId)
  selectedIdRef.current = selectedId
  const focusIdRef = useRef(focusId)
  focusIdRef.current = focusId
  const titlesRef = useRef(props.titles || {})
  titlesRef.current = props.titles || {}
  const hoverIdxRef = useRef(-1)
  const paletteRef = useRef(null)
  const simRef = useRef({
    n: 0, nodes: [], idToIdx: Object.create(null),
    xs: new Float64Array(0), ys: new Float64Array(0),
    vxs: new Float64Array(0), vys: new Float64Array(0),
    txs: new Float64Array(0), tys: new Float64Array(0),
    radii: new Float32Array(0),
    ec: 0, eSrc: new Int32Array(0), eDst: new Int32Array(0), eKind: new Uint8Array(0),
    adj: [], relAdj: [], relCount: new Uint16Array(0),
    alpha: 0, raf: 0, drawRaf: 0, layout: 'force',
  })

  const fetchGraph = useCallback(function (cfg, proj, sc, foc) {
    const seq = ++seqRef.current
    setLoading(true)
    setError('')
    const qs = new URLSearchParams()
    if (proj) qs.set('project', proj)
    if (sc && sc !== 'all') qs.set('scope', sc)
    if (foc) qs.set('focus', foc)
    qs.set('hops', String(cfg.hops))
    qs.set('limit', String(cfg.limit))
    qs.set('links', cfg.edges.links ? '1' : '0')
    qs.set('tags', cfg.edges.tags ? '1' : '0')
    qs.set('hierarchy', cfg.edges.hierarchy ? '1' : '0')
    qs.set('similar', cfg.edges.similar ? '1' : '0')
    qs.set('orphans', cfg.showOrphans ? '1' : '0')
    get('/wiki/graph/all?' + qs.toString()).then(function (res) {
      if (seq !== seqRef.current) return
      setLoading(false)
      if (!res || !res.ok) { setError('加载图谱失败：' + errorText(res, '请稍后重试')); return }
      setGraph(res)
    })
  }, [])

  useEffect(function () {
    get('/wiki/graph/config').then(function (res) {
      const next = res && res.ok && res.config ? normalizeGraphConfig(res.config) : normalizeGraphConfig(DEFAULT_GRAPH_CONFIG)
      configSyncedRef.current = true
      setConfig(next)
      fetchGraph(next, props.initialProject || '', 'all', props.initialFocusId || '')
    })
  }, [fetchGraph, props.initialProject, props.initialFocusId])

  useEffect(function () {
    if (!configSyncedRef.current) return
    fetchGraph(config, project, scopeFilter, focusId)
  }, [config.layout, config.limit, config.hops, config.showOrphans, config.edges.links, config.edges.tags, config.edges.hierarchy, config.edges.similar, project, scopeFilter, focusId, fetchGraph])

  const W = 920
  const H = 560

  const readPalette = useCallback(function () {
    const el = boxRef.current || canvasRef.current
    const hostDark = detectHostDark(el)
    const pal = resolveGraphPalette(config.theme || 'auto', hostDark)
    paletteRef.current = pal
    return pal
  }, [config.theme])

  const drawGraph = useCallback(function () {
    const canvas = canvasRef.current
    if (!canvas || typeof canvas.getContext !== 'function') return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const sim = simRef.current
    const sz = sizeRef.current
    const pal = paletteRef.current || readPalette()
    const v = viewRef.current
    const dpr = sz.dpr || 1
    const cw = sz.w || W
    const ch = sz.h || H
    const scaleX = cw / W
    const scaleY = ch / H
    const fit = Math.min(scaleX, scaleY)
    const offX = (cw - W * fit) * 0.5
    const offY = (ch - H * fit) * 0.5

    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, cw, ch)
    // Subtle spatial dot-grid backdrop so both light and dark canvases feel clean and legible.
    if (typeof ctx.fillRect === 'function') {
      ctx.fillStyle = pal.canvasBg
      ctx.fillRect(0, 0, cw, ch)
      const gridStep = Math.max(18, Math.min(44, 24 * Math.max(0.75, Math.min(1.6, v.zoom))))
      const gx0 = ((offX + v.x * fit) % gridStep + gridStep) % gridStep
      const gy0 = ((offY + v.y * fit) % gridStep + gridStep) % gridStep
      ctx.fillStyle = pal.gridDot
      for (let gx = gx0; gx < cw; gx += gridStep) {
        for (let gy = gy0; gy < ch; gy += gridStep) {
          ctx.fillRect(gx - 0.75, gy - 0.75, 1.5, 1.5)
        }
      }
    }
    if (!sim.n) { ctx.restore(); return }

    ctx.translate(offX + v.x * fit, offY + v.y * fit)
    ctx.scale(v.zoom * fit, v.zoom * fit)

    const selIdx = selectedIdRef.current ? (sim.idToIdx[selectedIdRef.current] !== undefined ? sim.idToIdx[selectedIdRef.current] : -1) : -1
    const hovIdx = hoverIdxRef.current
    const activeIdx = hovIdx >= 0 ? hovIdx : selIdx
    const activeNeighbors = activeIdx >= 0 ? (sim.adj[activeIdx] || null) : null
    const isDragging = Boolean(dragRef.current)
    const xs = sim.xs
    const ys = sim.ys

    // 1. Batched edges by kind (0=hierarchy, 1=link, 2=tag, 3=similar) for minimal canvas state switches.
    const edgeStyles = [
      { color: pal.hierarchyEdge || pal.border, width: 1.05, dash: null, alpha: pal.mode === 'dark' ? 0.62 : 0.48 },
      { color: pal.accent, width: 1.85, dash: null, alpha: pal.mode === 'dark' ? 0.94 : 0.88 },
      { color: pal.success, width: 1.15, dash: [5, 3], alpha: pal.mode === 'dark' ? 0.68 : 0.55 },
      { color: pal.warn, width: 1.15, dash: [2, 3], alpha: pal.mode === 'dark' ? 0.64 : 0.52 },
    ]
    const ec = sim.ec
    const eSrc = sim.eSrc
    const eDst = sim.eDst
    const eKind = sim.eKind

    for (let pass = 0; pass < 2; pass++) {
      // pass 0: dimmed/normal edges; pass 1: highlighted edges connected to activeIdx
      if (pass === 1 && activeIdx < 0) break
      for (let kd = 0; kd < 4; kd++) {
        const st = edgeStyles[kd]
        ctx.beginPath()
        ctx.strokeStyle = st.color
        ctx.lineWidth = (pass === 1 ? st.width * 1.35 : st.width) / Math.max(0.6, Math.sqrt(v.zoom))
        ctx.globalAlpha = pass === 1 ? Math.min(1, st.alpha + 0.28) : (activeIdx >= 0 ? 0.11 : st.alpha)
        if (st.dash && !isDragging) ctx.setLineDash(st.dash)
        else ctx.setLineDash([])
        let hasAny = false
        for (let k = 0; k < ec; k++) {
          if (eKind[k] !== kd) continue
          const s = eSrc[k]
          const d = eDst[k]
          const isRel = activeIdx >= 0 && (s === activeIdx || d === activeIdx)
          if ((pass === 1) !== isRel) continue
          ctx.moveTo(xs[s], ys[s])
          ctx.lineTo(xs[d], ys[d])
          hasAny = true
        }
        if (hasAny) ctx.stroke()
      }
    }
    ctx.setLineDash([])

    // Draw small arrowheads for [[wikilink]] edges (kd === 1)
    if (v.zoom >= 0.65) {
      ctx.fillStyle = pal.accent
      for (let k = 0; k < ec; k++) {
        if (eKind[k] !== 1) continue
        const s = eSrc[k]
        const d = eDst[k]
        const isRel = activeIdx >= 0 && (s === activeIdx || d === activeIdx)
        if (activeIdx >= 0 && !isRel) continue
        const dx = xs[d] - xs[s]
        const dy = ys[d] - ys[s]
        const len = Math.sqrt(dx * dx + dy * dy)
        if (len < 16) continue
        const ux = dx / len
        const uy = dy / len
        const tr = sim.radii[d] + 3
        const ax = xs[d] - ux * tr
        const ay = ys[d] - uy * tr
        const szA = 5.5
        ctx.globalAlpha = isRel ? 0.98 : 0.82
        ctx.beginPath()
        ctx.moveTo(ax, ay)
        ctx.lineTo(ax - ux * szA - uy * 2.8, ay - uy * szA + ux * 2.8)
        ctx.lineTo(ax - ux * szA + uy * 2.8, ay - uy * szA - ux * 2.8)
        ctx.closePath()
        ctx.fill()
      }
    }

    // 2. Nodes
    const list = sim.nodes
    const radii = sim.radii
    const focId = focusIdRef.current
    for (let i = 0; i < sim.n; i++) {
      const n = list[i]
      const x = xs[i]
      const y = ys[i]
      const isGroup = n.kind === 'group'
      const isTopic = Boolean(n.isTopic)
      const isSel = i === selIdx
      const isHov = i === hovIdx
      const isHot = activeIdx < 0 || i === activeIdx || (activeNeighbors && activeNeighbors.has(i))
      const col = n.scope === 'global' ? pal.accent : (n.scope === 'project' ? pal.success : pal.warn)
      const r = radii[i] + (isSel ? 2.4 : (isHov ? 1.4 : 0))
      ctx.globalAlpha = isHot ? 1 : 0.18

      if (isTopic) {
        ctx.beginPath()
        ctx.arc(x, y, r + 4, 0, Math.PI * 2)
        ctx.strokeStyle = col
        ctx.lineWidth = 1.4
        ctx.globalAlpha = isHot ? 0.55 : 0.12
        ctx.stroke()
        ctx.globalAlpha = isHot ? 1 : 0.18
      }
      if (pal.mode === 'dark' && isHot && (isGroup || isSel || isHov || isTopic)) {
        ctx.beginPath()
        ctx.arc(x, y, r + 4.5, 0, Math.PI * 2)
        ctx.fillStyle = col
        ctx.globalAlpha = isSel || isHov ? 0.28 : 0.16
        ctx.fill()
        ctx.globalAlpha = 1
      }

      ctx.beginPath()
      ctx.arc(x, y, r, 0, Math.PI * 2)
      ctx.fillStyle = isGroup ? pal.surface : col
      ctx.fill()
      if (isGroup) {
        ctx.setLineDash([3, 2])
        ctx.strokeStyle = isSel ? pal.text : col
        ctx.lineWidth = 2
        ctx.stroke()
        ctx.setLineDash([])
      } else if (isSel || isTopic || isHov) {
        ctx.strokeStyle = isSel ? pal.text : pal.surface
        ctx.lineWidth = isSel ? 2.2 : 1.8
        ctx.stroke()
      }
    }

    // 3. Labels: global/project/session names stay visible; nodes connected by
    // relation edges (link/tag/similar) show compact content, and clicking any
    // node reveals content for itself + all directly connected neighbors.
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    const titleMap = titlesRef.current || {}
    const labelScale = 1 / Math.max(0.85, Math.min(2.0, Math.sqrt(v.zoom)))
    const hasSelection = selIdx >= 0
    const selNeighbors = hasSelection ? (sim.adj[selIdx] || null) : null
    const measureText = typeof ctx.measureText === 'function'
      ? function (s, fs) { return (ctx.measureText(s) || {}).width || (s.length * fs * 0.65) }
      : function (s, fs) { return s.length * fs * 0.65 }
    let allowedRelSet = null
    if (!hasSelection) {
      const relCandidates = []
      for (let i = 0; i < sim.n; i++) {
        if (list[i].kind !== 'group' && sim.relCount && sim.relCount[i] > 0) relCandidates.push(i)
      }
      if (relCandidates.length > 28) {
        relCandidates.sort(function (a, b) { return (sim.relCount[b] || 0) - (sim.relCount[a] || 0) })
        allowedRelSet = new Set(relCandidates.slice(0, 28))
      }
    }
    for (let i = 0; i < sim.n; i++) {
      const n = list[i]
      const isGroup = n.kind === 'group'
      const isSel = i === selIdx
      const isHov = i === hovIdx
      const isSelNeighbor = Boolean(selNeighbors && selNeighbors.has(i))
      const hasRel = Boolean(sim.relCount && sim.relCount[i] > 0 && (!allowedRelSet || allowedRelSet.has(i)))
      const isHot = activeIdx < 0 || i === activeIdx || (activeNeighbors && activeNeighbors.has(i))
      if (isHov) continue // hovered node gets a dedicated top-layer pill below
      if (!shouldShowGraphNodeLabel(n, {
        isHovered: false, zoom: v.zoom, isSelected: isSel, isSelectedNeighbor: isSelNeighbor,
        hasSelection: hasSelection, hasRelationEdge: hasRel,
      })) continue
      const text = resolveGraphNodeLabel(n, titleMap)
      if (!text) continue
      const fontSize = (isGroup ? (n.scope === 'session' ? 10 : 10.8) : (isSel ? 10.4 : 9.4)) * labelScale
      const ty = ys[i] + radii[i] + 4 * labelScale
      if (isGroup) {
        ctx.globalAlpha = isHot ? 0.96 : 0.24
        ctx.font = '600 ' + fontSize.toFixed(1) + 'px system-ui, -apple-system, sans-serif'
        ctx.lineWidth = 3 * labelScale
        ctx.lineJoin = 'round'
        ctx.strokeStyle = pal.halo || pal.surface
        if (typeof ctx.strokeText === 'function') ctx.strokeText(text, xs[i], ty)
        ctx.fillStyle = isSel ? pal.text : pal.textSoft
        ctx.fillText(text, xs[i], ty)
      } else {
        ctx.font = (isSel ? '600 ' : '500 ') + fontSize.toFixed(1) + 'px system-ui, -apple-system, sans-serif'
        const tw = measureText(text, fontSize)
        const px = 5 * labelScale
        const py = 2.5 * labelScale
        const bw = tw + px * 2
        const bh = fontSize * 1.32 + py * 2
        const col = n.scope === 'global' ? pal.accent : (n.scope === 'project' ? pal.success : pal.warn)
        ctx.globalAlpha = isHot ? 0.94 : 0.22
        drawRoundedRectPath(ctx, xs[i] - bw * 0.5, ty, bw, bh, 4 * labelScale)
        ctx.fillStyle = pal.pillBg || pal.surface
        ctx.fill()
        ctx.lineWidth = (isSel ? 1.3 : 0.85) * labelScale
        ctx.strokeStyle = isSel || isSelNeighbor ? col : pal.border
        ctx.stroke()
        ctx.fillStyle = isSel || isSelNeighbor ? pal.text : pal.textSoft
        ctx.fillText(text, xs[i], ty + py)
      }
    }

    // 4. Hovered node tooltip pill drawn on top so memory text is only revealed on hover
    if (hovIdx >= 0 && hovIdx < sim.n) {
      const hn = list[hovIdx]
      const hText = resolveGraphHoverText(hn, titleMap)
      if (hText) {
        const invZ = 1 / Math.max(0.75, Math.min(2.6, v.zoom))
        const fontSize = 11.2 * invZ
        ctx.font = '560 ' + fontSize.toFixed(1) + 'px system-ui, -apple-system, sans-serif'
        const maxW = 230 * invZ
        const padX = 8 * invZ
        const padY = 5 * invZ
        const lineH = 14.5 * invZ
        const measure = typeof ctx.measureText === 'function'
          ? function (s) { return (ctx.measureText(s) || {}).width || (s.length * fontSize * 0.65) }
          : function (s) { return s.length * fontSize * 0.65 }
        // Wrap into at most 2 lines so hover preview stays crisp and readable
        const lines = []
        let cur = ''
        for (let ci = 0; ci < hText.length; ci++) {
          const next = cur + hText[ci]
          if (cur && measure(next) > maxW) {
            lines.push(cur)
            cur = hText[ci]
            if (lines.length === 1) {
              // Remaining text goes on line 2, ellipsized if needed
              let rest = hText.slice(ci)
              while (rest.length > 1 && measure(rest + '…') > maxW) rest = rest.slice(0, -1)
              lines.push(rest.length < hText.slice(ci).length ? rest + '…' : rest)
              cur = ''
              break
            }
          } else {
            cur = next
          }
        }
        if (cur) lines.push(cur)
        let textW = 0
        for (let li = 0; li < lines.length; li++) textW = Math.max(textW, measure(lines[li]))
        const boxW = Math.min(maxW, textW) + padX * 2
        const boxH = lines.length * lineH + padY * 2
        const hx = xs[hovIdx]
        const hy = ys[hovIdx]
        const hr = radii[hovIdx] + 2
        const bx = hx - boxW * 0.5
        const aboveY = hy - hr - 8 * invZ - boxH
        const by = aboveY < 8 ? (hy + hr + 8 * invZ) : aboveY
        const hCol = hn.scope === 'global' ? pal.accent : (hn.scope === 'project' ? pal.success : pal.warn)
        ctx.globalAlpha = 0.97
        drawRoundedRectPath(ctx, bx, by, boxW, boxH, 6 * invZ)
        ctx.fillStyle = pal.pillBg || pal.surface
        ctx.fill()
        ctx.lineWidth = 1.2 * invZ
        ctx.strokeStyle = hCol
        ctx.stroke()
        ctx.textAlign = 'center'
        ctx.textBaseline = 'top'
        ctx.fillStyle = pal.text
        for (let li = 0; li < lines.length; li++) {
          ctx.fillText(lines[li], hx, by + padY + li * lineH)
        }
      }
    }

    ctx.restore()
  }, [readPalette])

  const scheduleDraw = useCallback(function () {
    const sim = simRef.current
    if (sim.drawRaf || typeof requestAnimationFrame !== 'function') {
      if (typeof requestAnimationFrame !== 'function') drawGraph()
      return
    }
    sim.drawRaf = requestAnimationFrame(function () {
      sim.drawRaf = 0
      drawGraph()
    })
  }, [drawGraph])

  const syncCanvasSize = useCallback(function () {
    const canvas = canvasRef.current
    const box = boxRef.current
    if (!canvas || !box || typeof box.getBoundingClientRect !== 'function') return
    const rect = box.getBoundingClientRect()
    const w = Math.max(200, Math.floor(rect.width || W))
    const h = Math.max(200, Math.floor(rect.height || H))
    const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1)
    if (sizeRef.current.w !== w || sizeRef.current.h !== h || sizeRef.current.dpr !== dpr) {
      sizeRef.current = { w: w, h: h, dpr: dpr }
      canvas.width = Math.floor(w * dpr)
      canvas.height = Math.floor(h * dpr)
      readPalette()
    }
    drawGraph()
  }, [drawGraph, readPalette])

  const clientToWorld = useCallback(function (clientX, clientY) {
    const canvas = canvasRef.current
    if (!canvas || typeof canvas.getBoundingClientRect !== 'function') return { sx: W / 2, sy: H / 2, gx: W / 2, gy: H / 2 }
    const rect = canvas.getBoundingClientRect()
    const cw = Math.max(1, rect.width || sizeRef.current.w || W)
    const ch = Math.max(1, rect.height || sizeRef.current.h || H)
    const fit = Math.min(cw / W, ch / H)
    const offX = (cw - W * fit) * 0.5
    const offY = (ch - H * fit) * 0.5
    const sx = (clientX - rect.left - offX) / fit
    const sy = (clientY - rect.top - offY) / fit
    const v = viewRef.current
    return { sx: sx, sy: sy, gx: (sx - v.x) / v.zoom, gy: (sy - v.y) / v.zoom }
  }, [])

  const hitTestNode = useCallback(function (gx, gy) {
    const sim = simRef.current
    const pad = 5 / Math.max(0.5, viewRef.current.zoom)
    for (let i = sim.n - 1; i >= 0; i--) {
      const dx = gx - sim.xs[i]
      const dy = gy - sim.ys[i]
      const hitR = sim.radii[i] + pad
      if (dx * dx + dy * dy <= hitR * hitR) return i
    }
    return -1
  }, [])

  const startAnimation = useCallback(function (nodeList, edgeList, layoutMode, reseed) {
    const sim = simRef.current
    if (sim.raf && typeof cancelAnimationFrame === 'function') { cancelAnimationFrame(sim.raf); sim.raf = 0 }
    const list = Array.isArray(nodeList) ? nodeList : []
    const eList = Array.isArray(edgeList) ? edgeList : []
    const n = list.length
    const targetCluster = initialGraphPositions(list, W, H, 1)
    const idToIdx = Object.create(null)
    const xs = new Float64Array(n)
    const ys = new Float64Array(n)
    const vxs = new Float64Array(n)
    const vys = new Float64Array(n)
    const txs = new Float64Array(n)
    const tys = new Float64Array(n)
    const radii = new Float32Array(n)
    const adj = new Array(n)
    const relAdj = new Array(n)
    const relCount = new Uint16Array(n)
    const focId = focusIdRef.current

    for (let i = 0; i < n; i++) {
      const nd = list[i]
      idToIdx[nd.id] = i
      adj[i] = new Set()
      relAdj[i] = new Set()
      const tc = targetCluster[nd.id] || { x: W / 2, y: H / 2 }
      txs[i] = tc.x; tys[i] = tc.y
      const prevIdx = !reseed && sim.idToIdx && sim.idToIdx[nd.id]
      if (prevIdx !== false && prevIdx !== undefined && prevIdx < sim.n) {
        xs[i] = sim.xs[prevIdx]; ys[i] = sim.ys[prevIdx]
      } else {
        xs[i] = tc.x; ys[i] = tc.y
      }
      const isGroup = nd.kind === 'group'
      const isTopic = Boolean(nd.isTopic)
      radii[i] = isGroup ? (nd.scope === 'session' ? 9 : 13) : (isTopic ? 11.5 : (nd.id === focId ? 9.5 : Math.min(9, 5.2 + (nd.degree || 0) * 0.45)))
    }

    const m = eList.length
    const eSrc = new Int32Array(m)
    const eDst = new Int32Array(m)
    const eKind = new Uint8Array(m)
    let ec = 0
    for (let i = 0; i < m; i++) {
      const e = eList[i]
      const si = idToIdx[e.source]
      const di = idToIdx[e.target]
      if (si === undefined || di === undefined) continue
      eSrc[ec] = si; eDst[ec] = di
      eKind[ec] = e.kind === 'hierarchy' ? 0 : (e.kind === 'link' ? 1 : (e.kind === 'tag' ? 2 : 3))
      adj[si].add(di); adj[di].add(si)
      if (eKind[ec] !== 0) {
        relAdj[si].add(di); relAdj[di].add(si)
        relCount[si] += 1; relCount[di] += 1
      }
      ec++
    }

    // Silent pre-convergence in flat arrays (<5ms) so the graph opens settled instead of jittering for 2+ seconds.
    if (layoutMode !== 'cluster' && n > 1 && reseed) {
      const preIters = n > 240 ? 35 : 50
      for (let s = 0; s < preIters; s++) {
        stepForceFlat(n, xs, ys, vxs, vys, ec, eSrc, eDst, eKind, 0.9 - s / (preIters + 12), W, H, -1)
      }
    }

    sim.n = n; sim.nodes = list; sim.idToIdx = idToIdx
    sim.xs = xs; sim.ys = ys; sim.vxs = vxs; sim.vys = vys; sim.txs = txs; sim.tys = tys
    sim.radii = radii; sim.ec = ec; sim.eSrc = eSrc; sim.eDst = eDst; sim.eKind = eKind; sim.adj = adj
    sim.relAdj = relAdj; sim.relCount = relCount
    sim.layout = layoutMode
    sim.alpha = layoutMode === 'cluster' ? 1.0 : 0.24
    hoverIdxRef.current = -1
    drawGraph()
    if (!n || typeof requestAnimationFrame !== 'function') return

    const tick = function () {
      const dragIdx = dragRef.current && dragRef.current.type === 'node' ? dragRef.current.idx : -1
      if (sim.layout === 'cluster') {
        let moved = 0
        for (let i = 0; i < sim.n; i++) {
          if (i === dragIdx) continue
          const dx = sim.txs[i] - sim.xs[i]
          const dy = sim.tys[i] - sim.ys[i]
          sim.xs[i] += dx * 0.22
          sim.ys[i] += dy * 0.22
          moved += Math.abs(dx) + Math.abs(dy)
        }
        drawGraph()
        if (moved > 0.8 || dragIdx >= 0) sim.raf = requestAnimationFrame(tick)
        else sim.raf = 0
        return
      }
      stepForceFlat(sim.n, sim.xs, sim.ys, sim.vxs, sim.vys, sim.ec, sim.eSrc, sim.eDst, sim.eKind, sim.alpha, W, H, dragIdx)
      sim.alpha = dragIdx >= 0 ? Math.max(sim.alpha * 0.96, 0.22) : sim.alpha * 0.92
      drawGraph()
      if (sim.alpha > 0.015 || dragIdx >= 0) sim.raf = requestAnimationFrame(tick)
      else sim.raf = 0
    }
    sim.raf = requestAnimationFrame(tick)
  }, [drawGraph])

  const reheat = useCallback(function (minAlpha) {
    const sim = simRef.current
    if (!sim.n || typeof requestAnimationFrame !== 'function') return
    sim.alpha = Math.max(sim.alpha || 0, minAlpha || 0.26)
    if (sim.raf) return
    const tick = function () {
      const dragIdx = dragRef.current && dragRef.current.type === 'node' ? dragRef.current.idx : -1
      if (sim.layout === 'cluster') { sim.raf = 0; drawGraph(); return }
      stepForceFlat(sim.n, sim.xs, sim.ys, sim.vxs, sim.vys, sim.ec, sim.eSrc, sim.eDst, sim.eKind, sim.alpha, W, H, dragIdx)
      sim.alpha = dragIdx >= 0 ? Math.max(sim.alpha * 0.96, 0.22) : sim.alpha * 0.92
      drawGraph()
      if (sim.alpha > 0.015 || dragIdx >= 0) sim.raf = requestAnimationFrame(tick)
      else sim.raf = 0
    }
    sim.raf = requestAnimationFrame(tick)
  }, [drawGraph])

  useEffect(function () {
    if (!graph) return undefined
    syncCanvasSize()
    startAnimation(graph.nodes || [], graph.edges || [], config.layout, true)
    return function () {
      if (simRef.current.raf && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(simRef.current.raf)
        simRef.current.raf = 0
      }
      if (simRef.current.drawRaf && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(simRef.current.drawRaf)
        simRef.current.drawRaf = 0
      }
    }
  }, [graph, config.layout, startAnimation, syncCanvasSize])

  useEffect(function () { scheduleDraw() }, [selectedId, focusId, scheduleDraw])
  useEffect(function () { readPalette(); scheduleDraw() }, [config.theme, readPalette, scheduleDraw])

  useEffect(function () {
    syncCanvasSize()
    const box = boxRef.current
    let ro = null
    if (box && typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(function () { syncCanvasSize() })
      ro.observe(box)
    }
    const onResize = function () { syncCanvasSize() }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', onResize)
    }
    return function () {
      if (ro) ro.disconnect()
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', onResize)
      }
    }
  }, [syncCanvasSize])

  useEffect(function () {
    const box = boxRef.current
    if (!box || typeof box.addEventListener !== 'function') return undefined
    const onWheel = function (e) {
      e.preventDefault()
      const pt = clientToWorld(e.clientX, e.clientY)
      const factor = e.deltaY < 0 ? 1.14 : 0.88
      viewRef.current = zoomAroundPoint(viewRef.current, pt.sx, pt.sy, factor)
      scheduleDraw()
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    return function () { box.removeEventListener('wheel', onWheel) }
  }, [clientToWorld, scheduleDraw])

  const nodeMap = useMemo(function () {
    const m = {}
    for (const n of ((graph && graph.nodes) || [])) m[n.id] = n
    return m
  }, [graph])

  const toggleEdge = function (key) {
    setSaveMsg('')
    setConfig(function (prev) {
      return normalizeGraphConfig(Object.assign({}, prev, { edges: Object.assign({}, prev.edges, { [key]: !prev.edges[key] }) }))
    })
  }

  const saveDefaults = function () {
    setSaveMsg('保存中…')
    post('/wiki/graph/config', { config: config }).then(function (res) {
      if (res && res.ok) setSaveMsg('已设为默认配置')
      else setSaveMsg('保存失败：' + errorText(res, '请稍后重试'))
    })
  }

  const resetDefaults = function () {
    setSaveMsg('')
    setConfig(normalizeGraphConfig(DEFAULT_GRAPH_CONFIG))
  }

  const onMouseDown = function (e) {
    const pt = clientToWorld(e.clientX, e.clientY)
    const idx = hitTestNode(pt.gx, pt.gy)
    const sim = simRef.current
    if (idx >= 0) {
      dragRef.current = { type: 'node', idx: idx, offsetX: pt.gx - sim.xs[idx], offsetY: pt.gy - sim.ys[idx] }
      const nd = sim.nodes[idx]
      if (nd) setSelectedId(nd.id)
      reheat(0.18)
      scheduleDraw()
    } else {
      dragRef.current = { type: 'pan', startSx: pt.sx, startSy: pt.sy, origX: viewRef.current.x, origY: viewRef.current.y, moved: false }
      if (canvasRef.current) canvasRef.current.style.cursor = 'grabbing'
    }
  }

  const onMouseMove = function (e) {
    const d = dragRef.current
    const pt = clientToWorld(e.clientX, e.clientY)
    if (!d) {
      const idx = hitTestNode(pt.gx, pt.gy)
      if (idx !== hoverIdxRef.current) {
        hoverIdxRef.current = idx
        if (canvasRef.current) canvasRef.current.style.cursor = idx >= 0 ? 'pointer' : 'grab'
        scheduleDraw()
      }
      return
    }
    if (d.type === 'pan') {
      if (Math.abs(pt.sx - d.startSx) > 4 || Math.abs(pt.sy - d.startSy) > 4) d.moved = true
      viewRef.current = { x: d.origX + (pt.sx - d.startSx), y: d.origY + (pt.sy - d.startSy), zoom: viewRef.current.zoom }
      scheduleDraw()
    } else if (d.type === 'node') {
      const sim = simRef.current
      if (d.idx >= 0 && d.idx < sim.n) {
        sim.xs[d.idx] = pt.gx - d.offsetX
        sim.ys[d.idx] = pt.gy - d.offsetY
        sim.vxs[d.idx] = 0; sim.vys[d.idx] = 0
        reheat(0.24)
        scheduleDraw()
      }
    }
  }

  const stopDrag = function () {
    const d = dragRef.current
    const wasNode = d && d.type === 'node'
    const clickedBlank = d && d.type === 'pan' && !d.moved
    dragRef.current = null
    if (canvasRef.current) canvasRef.current.style.cursor = hoverIdxRef.current >= 0 ? 'pointer' : 'grab'
    if (clickedBlank && selectedIdRef.current) setSelectedId('')
    if (wasNode) reheat(0.18)
    scheduleDraw()
  }
  const selectedNode = selectedId ? nodeMap[selectedId] : null
  const nodes = (graph && graph.nodes) || []
  const edges = (graph && graph.edges) || []
  const activePal = resolveGraphPalette(config.theme || 'auto', detectHostDark(boxRef.current))
  const changeGraphTheme = function (nextTheme) {
    const nextCfg = normalizeGraphConfig(Object.assign({}, config, { theme: nextTheme }))
    setConfig(nextCfg)
    post('/wiki/graph/config', { config: nextCfg })
  }
  const selectedRelations = useMemo(function () {
    if (!selectedNode) return []
    const out = []
    const seen = new Set()
    for (const e of edges) {
      let otherId = ''
      if (e.source === selectedNode.id) otherId = e.target
      else if (e.target === selectedNode.id) otherId = e.source
      if (!otherId || seen.has(otherId)) continue
      const other = nodeMap[otherId]
      if (!other) continue
      seen.add(otherId)
      const kindLabel = e.kind === 'link' ? '双链' : (e.kind === 'tag' ? ('标签' + (e.label ? ' #' + e.label : '')) : (e.kind === 'similar' ? '相似' : '归属'))
      out.push({ node: other, kind: e.kind, kindLabel: kindLabel })
    }
    out.sort(function (a, b) {
      const rank = function (k) { return k === 'link' ? 0 : (k === 'tag' ? 1 : (k === 'similar' ? 2 : 3)) }
      return rank(a.kind) - rank(b.kind)
    })
    return out
  }, [selectedNode, edges, nodeMap])

  return h(Modal, {
    title: '知识图谱', icon: 'graph', label: '知识图谱',
    style: { width: 'min(1080px, 96vw)', height: 'min(720px, 92vh)' },
    onClose: props.onClose,
    headExtra: graph
      ? h(Chip, { tone: 'neutral' }, '显示 ' + (graph.shown || 0) + ' / ' + (graph.total || 0) + ' 条记忆 · ' + edges.length + ' 条连线')
      : null,
  },
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', flex: 1, minHeight: 0, padding: '10px 14px 14px' } },
      h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
        focusId
          ? h(Button, { size: 'xs', kind: 'primary', icon: 'x', onClick: function () { setFocusId('') } }, '退出局部中心图')
          : h(Chip, { tone: 'accent' }, '全局总图'),
        h('select', { style: S.select, value: project, onChange: function (e) { setProject(e.target.value) } },
          h('option', { value: '' }, '全部项目'),
          (props.projects || []).map(function (p) { return h('option', { key: p, value: p }, p) })),
        h('select', { style: S.select, value: scopeFilter, onChange: function (e) { setScopeFilter(e.target.value) } },
          h('option', { value: 'all' }, '全部层级'),
          h('option', { value: 'global' }, '全局'),
          h('option', { value: 'project' }, '项目级'),
          h('option', { value: 'session' }, '会话级')),
        h('span', { style: S.spacer }),
        h('select', {
          style: Object.assign({}, S.select, { height: '26px' }),
          value: config.theme || 'auto',
          title: '切换知识图谱画布主题',
          onChange: function (e) { changeGraphTheme(e.target.value) },
        },
          h('option', { value: 'auto' }, '画布：跟随系统'),
          h('option', { value: 'light' }, '画布：浅色清爽'),
          h('option', { value: 'dark' }, '画布：深色星空')),
        h(Button, { size: 'xs', icon: 'sliders', kind: showConfig ? 'primary' : 'ghost', onClick: function () { setShowConfig(!showConfig) } }, '图谱配置'),
        h(Button, { size: 'xs', kind: 'ghost', onClick: function () { viewRef.current = { x: 0, y: 0, zoom: 1 }; if (graph) startAnimation(graph.nodes || [], graph.edges || [], config.layout, true); else scheduleDraw() } }, '重置视图'),
        h(Button, { size: 'xs', kind: 'ghost', icon: 'refresh', disabled: loading, onClick: function () { fetchGraph(config, project, scopeFilter, focusId) } }, '刷新')),
      showConfig
        ? h('div', { style: { padding: '9px 11px', borderRadius: '10px', border: '1px solid ' + T.border, background: T.sunken, display: 'flex', flexDirection: 'column', gap: '8px' } },
            h('div', { style: { display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' } },
              h('span', { style: { fontSize: '11.5px', fontWeight: 600, color: T.textSoft } }, '连线类型：'),
              [
                { key: 'links', label: '[[双链]]（默认开）' },
                { key: 'tags', label: '共享标签（默认开）' },
                { key: 'hierarchy', label: '归属骨架（默认开）' },
                { key: 'similar', label: '内容相似（默认关）' },
              ].map(function (item) {
                return h('label', { key: item.key, style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', cursor: 'pointer' } },
                  h('input', { type: 'checkbox', checked: Boolean(config.edges[item.key]), onChange: function () { toggleEdge(item.key) } }),
                  item.label)
              })),
            h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' } },
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px' } },
                '布局',
                h('select', {
                  style: Object.assign({}, S.select, { height: '26px' }), value: config.layout,
                  onChange: function (e) { setSaveMsg(''); setConfig(function (p) { return normalizeGraphConfig(Object.assign({}, p, { layout: e.target.value })) }) },
                }, h('option', { value: 'force' }, '力导向（默认）'), h('option', { value: 'cluster' }, '分层聚类'))),
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px' } },
                '节点上限',
                h('select', {
                  style: Object.assign({}, S.select, { height: '26px' }), value: String(config.limit),
                  onChange: function (e) { setSaveMsg(''); setConfig(function (p) { return normalizeGraphConfig(Object.assign({}, p, { limit: Number(e.target.value) })) }) },
                }, [60, 120, 240, 400].map(function (n) { return h('option', { key: n, value: String(n) }, n === 120 ? '120（默认）' : String(n)) }))),
              focusId
                ? h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px' } },
                    '跳数',
                    h('select', {
                      style: Object.assign({}, S.select, { height: '26px' }), value: String(config.hops),
                      onChange: function (e) { setSaveMsg(''); setConfig(function (p) { return normalizeGraphConfig(Object.assign({}, p, { hops: Number(e.target.value) })) }) },
                    }, [1, 2, 3].map(function (n) { return h('option', { key: n, value: String(n) }, n + ' 跳') })))
                : null,
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', cursor: 'pointer' } },
                h('input', {
                  type: 'checkbox', checked: Boolean(config.showOrphans),
                  onChange: function (e) { setSaveMsg(''); setConfig(function (p) { return normalizeGraphConfig(Object.assign({}, p, { showOrphans: e.target.checked })) }) },
                }), '显示孤立节点'),
              h('span', { style: S.spacer }),
              saveMsg ? h('span', { style: S.hint }, saveMsg) : null,
              h(Button, { size: 'xs', kind: 'ghost', onClick: resetDefaults }, '恢复默认'),
              h(Button, { size: 'xs', kind: 'primary', icon: 'check', onClick: saveDefaults }, '设为默认')))
        : null,
      error ? h(ErrorBox, null, error) : null,
      h('div', { style: { display: 'flex', gap: '10px', flex: 1, minHeight: 0 } },
        h('div', { ref: boxRef, style: { flex: 1, minWidth: 0, position: 'relative', borderRadius: '11px', border: '1px solid ' + T.border, background: activePal.canvasBg, overflow: 'hidden' } },
          loading && !nodes.length ? h('div', { style: S.empty }, '图谱计算中…') : null,
          !loading && !nodes.length
            ? h(EmptyState, { icon: 'graph', title: '当前条件下没有可展示的节点', hint: '尝试切回「全部项目」或勾选「归属骨架 / 显示孤立节点」。' })
            : h('canvas', {
                ref: canvasRef,
                'data-mem0-graph': 'canvas',
                style: { width: '100%', height: '100%', display: 'block', cursor: 'grab', userSelect: 'none' },
                onMouseDown: onMouseDown,
                onMouseMove: onMouseMove,
                onMouseUp: stopDrag,
                onMouseLeave: function () { hoverIdxRef.current = -1; stopDrag() },
              }),
          h('div', {
            style: {
              position: 'absolute', left: '10px', bottom: '10px', padding: '5px 9px', borderRadius: '8px',
              background: activePal.legendBg, border: '1px solid ' + activePal.legendBorder, fontSize: '10.5px', color: activePal.legendText,
              display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap',
            },
          },
            h('span', null, '● 蓝=全局 · 绿=项目 · 橙=会话 · ◎双圈=主题百科 · 虚圈=分组'),
            h('span', null, '— 双链 · - - 标签 · ··· 相似'),
            graph && graph.truncated ? h('span', { style: { color: T.warn } }, '已截断前 ' + graph.shown + ' 条（可调大上限）') : null),
          h('div', { style: { position: 'absolute', right: '10px', bottom: '10px', display: 'flex', gap: '4px' } },
            h(Button, { size: 'xs', onClick: function () { viewRef.current = zoomAroundPoint(viewRef.current, W / 2, H / 2, 1.22); scheduleDraw() } }, '+'),
            h(Button, { size: 'xs', onClick: function () { viewRef.current = zoomAroundPoint(viewRef.current, W / 2, H / 2, 0.82); scheduleDraw() } }, '−'))),
        h('div', {
          className: 'mem0-scroll',
          style: { width: '256px', flex: 'none', borderRadius: '11px', border: '1px solid ' + T.border, background: T.surface, padding: '11px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px' },
        },
          selectedNode
            ? (selectedNode.kind === 'group'
                ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                    h(Chip, { tone: 'neutral' }, selectedNode.scope === 'global' ? '全局分组' : (selectedNode.scope === 'session' ? '会话分组' : '项目分组')),
                    h('div', { style: { fontSize: '13.5px', fontWeight: 650, wordBreak: 'break-word' } },
                      (selectedNode.scope === 'session' && selectedNode.session)
                        ? ((selectedNode.title && String(selectedNode.title).trim()) || (props.titles && props.titles[selectedNode.session]) || selectedNode.label)
                        : selectedNode.label),
                    (selectedNode.scope === 'session' && selectedNode.session)
                      ? h('div', { style: Object.assign({}, S.mono, { fontSize: '10.5px', color: T.faint }) }, selectedNode.session)
                      : null,
                    h('div', { style: S.hint }, '结构骨架节点：用于把同一项目/会话下的记忆聚在一起。'),
                    selectedNode.project
                      ? h(Button, { size: 'sm', icon: 'folder', onClick: function () { setProject(selectedNode.project); setFocusId('') } }, '只看此项目')
                      : null,
                    selectedRelations.length > 0
                      ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px', marginTop: '4px' } },
                          h('div', { style: { fontSize: '11.5px', fontWeight: 620, color: T.textSoft } }, '关联内容（' + selectedRelations.length + '）'),
                          selectedRelations.slice(0, 12).map(function (rel) {
                            const txt = resolveGraphHoverText(rel.node, props.titles)
                            return h('button', {
                              key: rel.node.id, type: 'button', className: 'mem0-row',
                              onClick: function () { setSelectedId(rel.node.id) },
                              style: { textAlign: 'left', padding: '6px 8px', borderRadius: '7px', border: '1px solid ' + T.border, background: T.sunken, cursor: 'pointer', fontFamily: 'inherit', display: 'flex', flexDirection: 'column', gap: '2px' },
                            },
                              h('div', { style: { fontSize: '10.5px', color: T.accent, fontWeight: 600 } }, rel.kindLabel),
                              h('div', { style: { fontSize: '11.5px', color: T.text, lineHeight: 1.45, wordBreak: 'break-word' } }, txt))
                          }))
                      : null)
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                    h('div', { style: S.meta },
                      h(ScopeChip, { scope: selectedNode.scope }),
                      selectedNode.project ? h(Chip, { tone: 'neutral', icon: 'folder' }, selectedNode.project) : null,
                      h(Chip, { tone: selectedNode.about === 'agent' ? 'neutral' : 'accent' }, selectedNode.about === 'agent' ? '助手笔记' : '关于我')),
                    h('div', { style: Object.assign({}, S.text, { fontSize: '12.5px', whiteSpace: 'pre-wrap' }) }, selectedNode.memory),
                    selectedNode.tags && selectedNode.tags.length
                      ? h('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } },
                          selectedNode.tags.map(function (t) { return h(Chip, { key: t, tone: 'neutral' }, '#' + t) }))
                      : null,
                    h('div', { style: S.hint }, '连线度 ' + (selectedNode.degree || 0) + ' · 强度 ' + (selectedNode.strength || 1) + (selectedNode.deadLinks ? ' · 断链 ' + selectedNode.deadLinks : '')),
                    selectedRelations.length > 0
                      ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
                          h('div', { style: { fontSize: '11.5px', fontWeight: 620, color: T.textSoft } }, '关联内容（' + selectedRelations.length + '）'),
                          selectedRelations.slice(0, 10).map(function (rel) {
                            const txt = resolveGraphHoverText(rel.node, props.titles)
                            return h('button', {
                              key: rel.node.id, type: 'button', className: 'mem0-row',
                              onClick: function () { setSelectedId(rel.node.id) },
                              style: { textAlign: 'left', padding: '6px 8px', borderRadius: '7px', border: '1px solid ' + T.border, background: T.sunken, cursor: 'pointer', fontFamily: 'inherit', display: 'flex', flexDirection: 'column', gap: '2px' },
                            },
                              h('div', { style: { fontSize: '10.5px', color: rel.kind === 'link' ? T.accent : (rel.kind === 'tag' ? T.success : T.dim), fontWeight: 600 } }, rel.kindLabel),
                              h('div', { style: { fontSize: '11.5px', color: T.text, lineHeight: 1.45, wordBreak: 'break-word' } }, txt))
                          }))
                      : null,
                    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '4px' } },
                      h(Button, { size: 'sm', kind: 'primary', icon: 'graph', onClick: function () { setFocusId(selectedNode.id) } }, '以它为中心看局部图'),
                      props.onOpenPage ? h(Button, { size: 'sm', icon: 'file', onClick: function () { props.onOpenPage(selectedNode.id) } }, '查看 Markdown 页面') : null,
                      props.onOpenDrawer ? h(Button, { size: 'sm', icon: 'edit', onClick: function () { props.onOpenDrawer(selectedNode) } }, '编辑详情') : null)))
            : h('div', { style: S.empty }, '点击任意节点查看详情；拖拽节点可带动邻居弹性响应，滚轮以鼠标为中心缩放，拖空白处平移。')))))
}

function WikiView(props) {
  const initProj = props.initialProject || ((props.projects || [])[0] || '')
  const initScope = props.initialScope || (initProj ? 'project' : 'global')
  const [wikiScope, setWikiScope] = useState(initScope)
  const [wikiProject, setWikiProject] = useState(initProj)
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [selectedId, setSelectedId] = useState(props.initialTopicId || '')
  const [editing, setEditing] = useState(false)
  const [viewMode, setViewMode] = useState('render')
  const [editMode, setEditMode] = useState('split')
  const [indexOpen, setIndexOpen] = useState(false)
  const [copiedSrc, setCopiedSrc] = useState(false)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftTags, setDraftTags] = useState('')
  const [draftBody, setDraftBody] = useState('')
  const [saving, setSaving] = useState(false)
  const [compileJob, setCompileJob] = useState(null)
  const [showLog, setShowLog] = useState(false)
  const [logData, setLogData] = useState(null)
  const wikiCbRef = useRef(props)
  wikiCbRef.current = props

  const loadWiki = useCallback(function (sc, proj) {
    setLoading(true)
    setError('')
    const qs = '?scope=' + encodeURIComponent(sc) + (sc === 'project' && proj ? '&project=' + encodeURIComponent(proj) : '')
    get('/wiki/topics' + qs).then(function (res) {
      setLoading(false)
      if (!res || !res.ok) { setError(errorText(res, '加载主题百科失败')); return }
      setData(res)
      const list = res.topics || []
      if (list.length) {
        setSelectedId(function (prev) {
          return list.some(function (t) { return t.id === prev }) ? prev : list[0].id
        })
      } else {
        setSelectedId('')
      }
    })
  }, [])

  const loadLog = useCallback(function (sc, proj) {
    const qs = '?scope=' + encodeURIComponent(sc) + (sc === 'project' && proj ? '&project=' + encodeURIComponent(proj) : '')
    get('/wiki/log' + qs).then(function (res) {
      if (res && res.ok) setLogData(res)
    })
  }, [])

  useEffect(function () {
    loadWiki(wikiScope, wikiProject)
    if (showLog) loadLog(wikiScope, wikiProject)
  }, [wikiScope, wikiProject, showLog, loadWiki, loadLog])

  useEffect(function () {
    get('/wiki/topics/status').then(function (res) { if (res && res.ok) setCompileJob(res) })
  }, [])

  useEffect(function () {
    if (!compileJob || !compileJob.running) return
    const timer = setInterval(function () {
      get('/wiki/topics/status').then(function (res) {
        if (!res || !res.ok) return
        setCompileJob(res)
        if (!res.running) {
          loadWiki(wikiScope, wikiProject)
          if (wikiCbRef.current.onSaved) wikiCbRef.current.onSaved()
        }
      })
    }, 1500)
    return function () { clearInterval(timer) }
  }, [compileJob && compileJob.running, wikiScope, wikiProject, loadWiki])

  const startCompile = function () {
    if (compileJob && compileJob.running) return
    if (wikiScope === 'project' && !wikiProject) { setError('请先选择一个项目'); return }
    setError('')
    post('/wiki/topics/compile', { scope: wikiScope, project: wikiScope === 'project' ? wikiProject : '', max_topics: 6 }).then(function (res) {
      if (!res || !res.ok) { setError('启动百科编译失败：' + errorText(res, '请稍后重试')); return }
      setCompileJob(res)
    })
  }

  const topics = (data && data.topics) || []
  const activeTopic = topics.filter(function (t) { return t.id === selectedId })[0] || null

  const handleWikiLink = useCallback(function (target, isRef) {
    const needle = String(target || '').trim()
    if (!needle) return
    const hit = topics.filter(function (t) { return t.id === needle || t.title === needle })[0]
    if (hit) {
      setShowLog(false)
      setEditing(false)
      setSelectedId(hit.id)
      return
    }
    if ((isRef || isHexId(needle)) && wikiCbRef.current.onOpenPage) {
      wikiCbRef.current.onOpenPage(needle)
      return
    }
    if (wikiCbRef.current.onWikiLink) wikiCbRef.current.onWikiLink(needle, isRef)
  }, [topics])

  const beginEdit = function () {
    if (!activeTopic) return
    setDraftTitle(activeTopic.title || '')
    setDraftTags((activeTopic.tags || []).join(', '))
    setDraftBody(activeTopic.body || '')
    setEditMode('split')
    setEditing(true)
  }

  const saveEdit = function () {
    if (!activeTopic || saving) return
    setSaving(true)
    setError('')
    const tags = draftTags.split(/[,，]/).map(function (x) { return x.trim() }).filter(Boolean)
    post('/wiki/topics/save', { id: activeTopic.id, title: draftTitle, body: draftBody, tags: tags }).then(function (res) {
      setSaving(false)
      if (!res || !res.ok) { setError('保存主题页失败：' + errorText(res, '请稍后重试')); return }
      setEditing(false)
      loadWiki(wikiScope, wikiProject)
      if (props.onSaved) props.onSaved()
    })
  }

  const projectOptions = Array.from(new Set([].concat(props.projects || [], (data && data.projects) || []).filter(Boolean)))

  return h(Modal, {
    title: 'LLM Wiki 主题百科', icon: 'book', label: 'LLM Wiki 主题百科',
    style: { width: 'min(1100px, 95vw)', height: 'min(740px, 92vh)' },
    bodyStyle: { padding: 0, overflow: 'hidden', gap: 0 },
    onClose: props.onClose,
    headExtra: h(Chip, { tone: 'success' }, (wikiScope === 'global' ? '全局百科' : ('项目：' + (wikiProject || '未选'))) + ' · ' + topics.length + ' 篇'),
  },
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', flex: 1, minHeight: 0, padding: '12px 16px 16px' } },
      h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
        h(Segmented, {
          value: wikiScope,
          onChange: function (v) { setEditing(false); setWikiScope(v) },
          options: [
            { value: 'global', label: '全局百科', icon: 'globe' },
            { value: 'project', label: '项目百科', icon: 'folder' },
          ],
        }),
        wikiScope === 'project'
          ? h('select', { style: S.select, value: wikiProject, onChange: function (e) { setEditing(false); setWikiProject(e.target.value) } },
              h('option', { value: '' }, '选择项目…'),
              projectOptions.map(function (p) { return h('option', { key: p, value: p }, p) }))
          : null,
        h('span', { style: S.spacer }),
        h(Button, { size: 'xs', kind: showLog ? 'primary' : 'ghost', icon: 'history', onClick: function () { setShowLog(!showLog) } }, showLog ? '返回百科' : '演进日志 log.md'),
        h(Button, { size: 'xs', kind: 'primary', icon: 'sparkles', disabled: Boolean(compileJob && compileJob.running), onClick: startCompile },
          (compileJob && compileJob.running) ? ('编译中 ' + (compileJob.compiled || 0) + '/' + (compileJob.total_topics || '…')) : '编译 / 更新百科')),
      (compileJob && compileJob.running)
        ? h('div', { style: { padding: '7px 10px', borderRadius: '8px', background: T.accentSoft, border: '1px solid ' + T.accentLine, fontSize: '11.5px', color: T.text } },
            '正在编译：' + (compileJob.current || compileJob.stage || '规划主题中…') + '（' + (compileJob.compiled || 0) + '/' + (compileJob.total_topics || '?') + '）')
        : null,
      error ? h(ErrorBox, null, error) : null,
      showLog
        ? h('div', { className: 'mem0-scroll', style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '12px', borderRadius: '10px', border: '1px solid ' + T.border, background: T.sunken } },
            (logData && logData.lines && logData.lines.length)
              ? logData.lines.map(function (ln, idx) {
                  return h('div', { key: idx, style: { fontSize: '12px', lineHeight: 1.6, padding: '5px 0', borderBottom: '1px dashed ' + T.border, color: T.textSoft } },
                    renderInlineMd(ln, { onWikiLink: handleWikiLink }, 'log-' + idx))
                })
              : h('div', { style: S.hint }, '暂无演进日志记录。冲突合并、百科编译或知识体检后会自动追加到这里。'))
        : h('div', { style: { display: 'grid', gridTemplateColumns: '250px minmax(0, 1fr)', gap: '12px', flex: 1, minHeight: 0 } },
            h('div', { className: 'mem0-scroll', style: { display: 'flex', flexDirection: 'column', gap: '8px', overflowY: 'auto', paddingRight: '4px' } },
              (data && data.index_md)
                ? h('div', { style: { borderRadius: '9px', border: '1px solid ' + T.border, background: T.sunken, overflow: 'hidden' } },
                    h('button', {
                      type: 'button',
                      onClick: function () { setIndexOpen(!indexOpen) },
                      style: {
                        display: 'flex', alignItems: 'center', gap: '6px', width: '100%', padding: '7px 10px',
                        border: 'none', background: 'transparent', color: T.textSoft, fontSize: '11.3px',
                        fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer', textAlign: 'left',
                      },
                    },
                      h('span', { style: Object.assign({}, S.chevron, { transform: indexOpen ? 'rotate(90deg)' : 'none' }) }, h(Icon, { name: 'chevron', size: 10, stroke: 2 })),
                      h(Icon, { name: 'file', size: 11, style: { color: T.accent } }),
                      h('span', { style: { flex: 1 } }, '目录概览 index.md'),
                      h('span', { style: { fontSize: '10.5px', color: T.faint } }, indexOpen ? '收起' : '展开')),
                    indexOpen
                      ? h('div', { style: { padding: '6px 10px 10px', borderTop: '1px solid ' + T.border } },
                          h(MarkdownView, { text: data.index_md, compact: true, onWikiLink: handleWikiLink }))
                      : null)
                : null,
              loading ? h('div', { style: S.hint }, '加载中…') : null,
              (!loading && !topics.length)
                ? h('div', { style: Object.assign({}, S.hint, { padding: '12px', textAlign: 'center', borderRadius: '9px', border: '1px dashed ' + T.border }) },
                    '当前范围尚未编译主题页。点击右上角「编译 / 更新百科」即可按标签与内容自动汇总成可读专题页。')
                : topics.map(function (tp) {
                    const on = tp.id === selectedId
                    return h('button', {
                      key: tp.id, type: 'button', className: 'mem0-row',
                      onClick: function () { setEditing(false); setCopiedSrc(false); setSelectedId(tp.id) },
                      style: {
                        textAlign: 'left', padding: '9px 10px', borderRadius: '9px', cursor: 'pointer', fontFamily: 'inherit',
                        border: '1px solid ' + (on ? T.accentLine : T.border),
                        background: on ? T.accentSoft : T.surface,
                      },
                    },
                      h('div', { style: { fontSize: '12.3px', fontWeight: 600, color: T.text } }, tp.title || tp.id),
                      h('div', { style: { fontSize: '11px', color: T.dim, marginTop: '3px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, stripMdInline(tp.summary || '')),
                      (tp.tags && tp.tags.length)
                        ? h('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap', marginTop: '5px' } },
                            tp.tags.slice(0, 3).map(function (tg) { return h(Chip, { key: tg, tone: 'neutral' }, '#' + tg) }))
                        : null)
                  })),
            h('div', { className: 'mem0-scroll', style: { display: 'flex', flexDirection: 'column', gap: '10px', overflowY: 'auto', padding: '14px 18px', borderRadius: '10px', border: '1px solid ' + T.border, background: T.surface, minHeight: 0 } },
              !activeTopic
                ? h('div', { style: Object.assign({}, S.hint, { padding: '24px', textAlign: 'center' }) }, '在左侧选择一篇主题页阅读或编辑，或先点击「编译 / 更新百科」。')
                : editing
                  ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', flex: 1, minHeight: 0 } },
                      h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
                        h('input', { style: Object.assign({}, S.input, { flex: 1, minWidth: '180px' }), value: draftTitle, placeholder: '主题标题', onChange: function (e) { setDraftTitle(e.target.value) } }),
                        h('input', { style: Object.assign({}, S.input, { flex: 1, minWidth: '160px' }), value: draftTags, placeholder: '标签（逗号分隔）', onChange: function (e) { setDraftTags(e.target.value) } }),
                        h(Segmented, {
                          value: editMode, onChange: setEditMode,
                          options: [
                            { value: 'split', label: '分屏预览', icon: 'layers' },
                            { value: 'edit', label: '仅编辑', icon: 'edit' },
                            { value: 'preview', label: '仅预览', icon: 'eye' },
                          ],
                        })),
                      h('div', {
                        style: {
                          display: 'grid',
                          gridTemplateColumns: editMode === 'split' ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr)',
                          gap: '10px', flex: 1, minHeight: '320px',
                        },
                      },
                        editMode !== 'preview'
                          ? h('textarea', {
                              className: 'mem0-scroll',
                              style: Object.assign({}, S.textarea, { height: '100%', minHeight: '320px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace', fontSize: '12px', lineHeight: 1.6, resize: 'none' }),
                              value: draftBody, placeholder: '使用 Markdown 编写主题内容，支持 ## 标题、列表、代码块、表格与 [[双链]]…',
                              onChange: function (e) { setDraftBody(e.target.value) },
                            })
                          : null,
                        editMode !== 'edit'
                          ? h('div', { className: 'mem0-scroll', style: { overflowY: 'auto', padding: '12px 14px', borderRadius: '9px', border: '1px solid ' + T.border, background: T.sunken, minHeight: '320px' } },
                              draftTitle ? h('h3', { style: { margin: '0 0 10px', paddingBottom: '6px', borderBottom: '1px solid ' + T.border, fontSize: '15.5px', fontWeight: 680, color: T.text } }, draftTitle) : null,
                              h(MarkdownView, { text: draftBody || '*（预览区：左侧输入 Markdown 将在此实时渲染）*', onWikiLink: handleWikiLink }))
                          : null),
                      h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '6px' } },
                        h(Button, { size: 'sm', onClick: function () { setEditing(false) } }, '取消'),
                        h(Button, { kind: 'primary', size: 'sm', icon: 'check', disabled: saving, onClick: saveEdit }, saving ? '保存中…' : '保存主题页')))
                  : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', paddingBottom: '8px', borderBottom: '1px solid ' + T.border } },
                        h('h3', { style: { margin: 0, fontSize: '16px', fontWeight: 680, color: T.text, flex: 1, letterSpacing: '-0.015em' } }, activeTopic.title),
                        h(Segmented, {
                          value: viewMode, onChange: setViewMode,
                          options: [
                            { value: 'render', label: '阅读', icon: 'eye' },
                            { value: 'source', label: '源码', icon: 'code' },
                          ],
                        }),
                        props.onOpenGraph ? h(Button, { kind: 'ghost', size: 'xs', icon: 'graph', onClick: function () { props.onOpenGraph(activeTopic.id) } }, '在图谱中定位') : null,
                        h(Button, { kind: 'ghost', size: 'xs', icon: 'edit', onClick: beginEdit }, '编辑')),
                      (activeTopic.tags && activeTopic.tags.length)
                        ? h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap' } },
                            activeTopic.tags.map(function (tg) { return h(Chip, { key: tg, tone: 'accent' }, '#' + tg) }))
                        : null,
                      viewMode === 'source'
                        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                            h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
                              h(Button, {
                                kind: 'ghost', size: 'xs', icon: copiedSrc ? 'check' : 'copy',
                                onClick: function () { copyText(activeTopic.body || '').then(function () { setCopiedSrc(true) }).catch(function () {}) },
                              }, copiedSrc ? '已复制源码' : '复制源码')),
                            h('pre', {
                              className: 'mem0-scroll',
                              style: Object.assign({}, S.editor, { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace', fontSize: '12px', whiteSpace: 'pre-wrap', margin: 0 }),
                            }, activeTopic.body || ''))
                        : h(MarkdownView, { text: activeTopic.body, onWikiLink: handleWikiLink }),
                      (activeTopic.links && activeTopic.links.length)
                        ? h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', paddingTop: '10px', borderTop: '1px solid ' + T.border } },
                            h('span', { style: Object.assign({}, S.hint, { marginRight: '2px' }) }, '页面双链：'),
                            activeTopic.links.map(function (lk) {
                              const isRef = isHexId(lk)
                              return h('button', {
                                key: lk, type: 'button',
                                className: isRef ? 'mem0-wikilink mem0-wikilink-ref' : 'mem0-wikilink',
                                title: isRef ? ('查看引用记忆：' + lk) : ('跳转到主题：' + lk),
                                onClick: function () { handleWikiLink(lk, isRef) },
                              }, isRef ? null : h(Icon, { name: 'link', size: 9 }), isRef ? ('#' + lk.slice(0, 6)) : lk)
                            }))
                        : null)))))
}

function MemoryPanel() {
  const [rows, setRows] = useState([])
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState('all')
  const [project, setProject] = useState('')
  const [pending, setPending] = useState('')
  const [menuFor, setMenuFor] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [level, setLevel] = useState('all')
  const [open, setOpen] = useState(loadOpen)
  const [titles, setTitles] = useState({})
  const [sessions, setSessions] = useState([])
  const [ingesting, setIngesting] = useState('')
  const [backfill, setBackfill] = useState({ state: 'idle' })
  const [showSettings, setShowSettings] = useState(false)
  const [settingsFor, setSettingsFor] = useState('')
  const [settingsOpts, setSettingsOpts] = useState({ tab: 'assistant', tier: 'session', projectName: '' })
  const [assistantOverview, setAssistantOverview] = useState(null)
  const [assistantReports, setAssistantReports] = useState(null)
  const [assistantScanning, setAssistantScanning] = useState(false)
  const [assistantChat, setAssistantChat] = useState([])
  const [assistantChatBusy, setAssistantChatBusy] = useState(false)
  const [assistantChatError, setAssistantChatError] = useState('')
  const [dotConfigTab, setDotConfigTab] = useState('')
  const [reportToast, setReportToast] = useState(null)
  const seenReportIds = useRef(null)
  const [selected, setSelected] = useState({})
  const [currentSession, setCurrentSession] = useState('')
  const [showAdd, setShowAdd] = useState(false)
  const [addError, setAddError] = useState('')
  const [about, setAbout] = useState('all')
  const [storage, setStorage] = useState(null)
  const [pageFor, setPageFor] = useState('')
  const [transcriptFor, setTranscriptFor] = useState(null)
  const [drawerRow, setDrawerRow] = useState(null)
  const [graphFor, setGraphFor] = useState(null)
  const [wikiTarget, setWikiTarget] = useState(null)
  const [showSuperseded, setShowSuperseded] = useState(false)
  const [backendNotice, setBackendNotice] = useState(null)
  const [backendSwitchSeq, setBackendSwitchSeq] = useState(0)
  const [groupLimits, setGroupLimits] = useState({})
  const initialized = useRef(false)
  const deletedSet = useRef(new Set())
  const pendingPatches = useRef(new Map())
  const rootRef = useRef(null)
  const loadSeq = useRef(0)
  const loadInFlight = useRef(false)
  const lastDigest = useRef('')
  const modalOpenRef = useRef(false)
  modalOpenRef.current = Boolean(showSettings || dotConfigTab || wikiTarget || graphFor !== null || pageFor || drawerRow || showAdd || transcriptFor !== null)

  const retries = useRef(0)

  const loadStorage = useCallback(function () {
    get('/storage').then(function (res) {
      if (res && res.ok) setStorage(res)
      else setActionError('读取存储状态失败：' + errorText(res, '请稍后重试'))
    })
  }, [])

  useEffect(function () { loadStorage() }, [loadStorage])

  // Escape drops the selection before anything else reacts to it, and a click
  // anywhere outside the open row menu closes that menu.
  useEscape(function () {
    if (Object.keys(selected).length) { setSelected({}); return }
    if (menuFor) setMenuFor('')
  })

  useEffect(function () {
    if (!menuFor) return undefined
    // Only a click inside the panel closes the menu. Closing on any document
    // click fired for clicks in the modal layer too - such a click closed the
    // menu and then had to be made again, and it also unmounted the menu
    // between a press and its release.
    const onDown = function (event) {
      const root = rootRef.current
      if (root && event && event.target && typeof root.contains === 'function' && root.contains(event.target)) {
        setMenuFor('')
      }
    }
    document.addEventListener('mousedown', onDown)
    return function () { document.removeEventListener('mousedown', onDown) }
  }, [menuFor])

  // Confirming a delete was an indefinite armed state: once the menu closed,
  // reopening it much later still deleted on the first click. A short window
  // keeps the deliberate two-click confirmation, then disarms it.
  useEffect(function () {
    if (!pending) return undefined
    const timer = setTimeout(function () { setPending('') }, 6000)
    return function () { clearTimeout(timer) }
  }, [pending])

  const wikiActive = !!(storage && storage.backend === 'wiki')

  const load = useCallback(function (silent) {
    if (silent && loadInFlight.current) return
    const seq = ++loadSeq.current
    loadInFlight.current = true
    if (!silent) setLoading(true)
    get('/panel').then(function (res) {
      if (seq !== loadSeq.current) return
      if (!res || !res.ok) { setError((res && res.error) || '加载失败'); return }
      setError('')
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
      const nextSessions = res.sessions || []
      const headRow = allRows[0] || {}
      const tailRow = allRows[allRows.length - 1] || {}
      const digest = [
        allRows.length, headRow.id || '', headRow.updated_at || headRow.created_at || '',
        tailRow.id || '', tailRow.updated_at || tailRow.created_at || '',
        nextSessions.length, (nextSessions[0] && nextSessions[0].id) || '', (nextSessions[0] && nextSessions[0].count) || 0,
        Object.keys(res.titles || {}).length,
      ].join('|')
      if (!silent || digest !== lastDigest.current) {
        lastDigest.current = digest
        setRows(allRows)
        setSessions(nextSessions)
        if (res.titles) setTitles(res.titles)
        // Keep localStorage cache compact (~50 KB) so background polls never freeze the UI thread.
        try {
          const slimRows = allRows.slice(0, 100).map(function (r) {
            const mem = String(r.memory || '')
            return mem.length > 180 ? Object.assign({}, r, { memory: mem.slice(0, 180) + '…' }) : r
          })
          window.localStorage.setItem(CACHE_KEY, JSON.stringify({
            rows: slimRows, sessions: nextSessions, titles: res.titles || {},
          }))
        } catch (error) { void error }
      }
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
    }).finally(function () {
      if (seq === loadSeq.current) {
        loadInFlight.current = false
        setLoading(false)
      }
    })
  }, [])

  const handleBackendChanged = useCallback(function (nextBackend) {
    const isWiki = nextBackend === 'wiki'
    if (!isWiki) {
      setGraphFor(null)
      setWikiTarget(null)
      setPageFor('')
    }
    setStorage(function (prev) { return Object.assign({}, prev || {}, { backend: nextBackend }) })
    setBackendSwitchSeq(function (n) { return n + 1 })
    setBackendNotice({
      backend: nextBackend,
      ts: Date.now(),
      text: isWiki
        ? '切换 Markdown LLM Wiki 后端成功：已解锁「百科」与「图谱」视图'
        : '切换 mem0 向量库后端成功：图谱与主题百科已隐藏（仅 Wiki 后端支持）',
    })
    loadStorage()
    load()
  }, [loadStorage, load])

  useEffect(function () {
    if (!backendNotice) return undefined
    const timer = setTimeout(function () { setBackendNotice(null) }, 4500)
    return function () { clearTimeout(timer) }
  }, [backendNotice])

  const restoreMemory = useCallback(function (id) {
    if (!id) return
    setActionError('')
    post('/wiki/restore', { id: id }).then(function (res) {
      if (!res || !res.ok) { setActionError('恢复记忆失败：' + errorText(res, '请稍后重试')); return }
      load()
    })
  }, [load])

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

  const loadAssistantOverview = useCallback(function () {
    get('/assistant/overview').then(function (res) {
      if (res && res.ok) setAssistantOverview(res)
    })
  }, [])

  const loadAssistantChat = useCallback(function () {
    get('/assistant/chat?limit=40').then(function (res) {
      if (res && res.ok && Array.isArray(res.messages)) setAssistantChat(res.messages)
    })
  }, [])

  const sendAssistantChat = useCallback(function (question, projName) {
    const q = String(question || '').trim()
    if (!q) return
    setAssistantChatBusy(true)
    setAssistantChatError('')
    const nowTs = Math.floor(Date.now() / 1000)
    const streamId = 'stream-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6)
    const tempUser = { id: 'tmp-' + Date.now(), role: 'user', text: q, project: projName || '', createdAt: nowTs }
    const tempAsst = { id: streamId, role: 'assistant', text: '', streaming: true, project: projName || '', createdAt: nowTs }
    setAssistantChat(function (prev) { return (Array.isArray(prev) ? prev : []).concat([tempUser, tempAsst]) })
    streamDotChat(q, projName || '', {
      onDelta: function (chunk) {
        setAssistantChat(function (prev) {
          return (Array.isArray(prev) ? prev : []).map(function (m) {
            return m.id === streamId ? Object.assign({}, m, { text: String(m.text || '') + chunk }) : m
          })
        })
      },
      onDone: function (ev) {
        setAssistantChatBusy(false)
        if (ev && Array.isArray(ev.messages)) {
          setAssistantChat(ev.messages)
        } else {
          setAssistantChat(function (prev) {
            return (Array.isArray(prev) ? prev : []).map(function (m) {
              return m.id === streamId ? Object.assign({}, m, { streaming: false }) : m
            })
          })
        }
      },
      onError: function (msg) {
        setAssistantChatBusy(false)
        setAssistantChatError('向 Dot 提问失败：' + String(msg || '请稍后重试'))
        setAssistantChat(function (prev) {
          return (Array.isArray(prev) ? prev : []).filter(function (m) { return !(m.id === streamId && !m.text) }).map(function (m) {
            return m.id === streamId ? Object.assign({}, m, { streaming: false }) : m
          })
        })
      },
    })
  }, [])

  const clearAssistantChat = useCallback(function () {
    post('/assistant/chat/clear', {}).then(function (res) {
      if (res && res.ok) { setAssistantChat([]); setAssistantChatError('') }
    })
  }, [])

  const loadAssistantReports = useCallback(function (allowToast) {
    get('/assistant/reports?limit=50').then(function (res) {
      if (!res || !res.ok) return
      setAssistantReports(res)
      const list = Array.isArray(res.reports) ? res.reports : []
      if (seenReportIds.current === null) {
        seenReportIds.current = new Set(list.map(function (r) { return r.id }))
        return
      }
      const notify = !res.config || res.config.toastNotify !== false
      let fresh = null
      for (const item of list) {
        if (!seenReportIds.current.has(item.id)) {
          seenReportIds.current.add(item.id)
          if (!item.read && !fresh) fresh = item
        }
      }
      if (allowToast && notify && fresh) {
        setReportToast({ report: fresh, ts: Date.now() })
      }
    })
  }, [])

  useEffect(function () { loadAssistantReports(false) }, [loadAssistantReports])

  useEffect(function () {
    if (scope === 'assist') {
      loadAssistantOverview()
      loadAssistantReports(false)
      loadAssistantChat()
    }
  }, [scope, loadAssistantOverview, loadAssistantReports, loadAssistantChat])

  useEffect(function () {
    if (!reportToast) return undefined
    const timer = setTimeout(function () { setReportToast(null) }, 6500)
    return function () { clearTimeout(timer) }
  }, [reportToast])

  useEffect(function () {
    const tick = function () {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      // Pause background polling while any modal is open so Settings/Wiki/Graph never flicker or stall.
      if (modalOpenRef.current) return
      load(true)
      loadAssistantReports(true)
    }
    const timer = setInterval(tick, 15000)
    return function () { clearInterval(timer) }
  }, [load, loadAssistantReports])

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

  // Cmd/Ctrl+K focuses search; it is the one shortcut people try in a list
  // they intend to filter.
  useEffect(function () {
    const onKey = function (event) {
      if ((event.metaKey || event.ctrlKey) && String(event.key).toLowerCase() === 'k') {
        event.preventDefault()
        const input = rootRef.current && rootRef.current.querySelector('input[data-mem0-search]')
        if (input) input.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return function () { window.removeEventListener('keydown', onKey) }
  }, [])

  const startBackfill = useCallback(function () {
    setActionError('')
    post('/backfill', {}).then(function (res) {
      if (!res || !res.ok) { setActionError('启动回填失败：' + errorText(res, '请稍后重试')); return }
      setBackfill({ state: 'running', sessions: 0, doneSessions: 0, turns: 0 })
    })
  }, [])

  const stopBackfill = useCallback(function () {
    setActionError('')
    post('/backfill/stop', {}).then(function (res) {
      if (!res || !res.ok) setActionError('停止回填失败：' + errorText(res, '请稍后重试'))
    })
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
      if (!showSuperseded && row.status === 'superseded') return false
      if (level !== 'all' && (row.scope || 'project') !== level) return false
      if (about !== 'all' && (row.about || 'user') !== about) return false
      if (project && (row.project || '') !== project) return false
      if (q) {
        const hay = String(row.memory || '').toLowerCase() + ' ' + String(row.title || '').toLowerCase() + ' ' + (Array.isArray(row.tags) ? row.tags.join(' ').toLowerCase() : '')
        if (hay.indexOf(q) === -1) return false
      }
      return true
    })
  }, [rows, project, query, about, level, showSuperseded])

  const supersededCount = useMemo(function () {
    let n = 0
    for (const row of rows) if (row.status === 'superseded') n += 1
    return n
  }, [rows])

  const counts = useMemo(function () {
    const out = { all: 0, global: 0, project: 0, session: 0 }
    for (const row of rows) {
      if (!showSuperseded && row.status === 'superseded') continue
      out.all += 1
      const key = row.scope || 'project'
      if (out[key] !== undefined) out[key] += 1
    }
    return out
  }, [rows, showSuperseded])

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

  const rememberPatch = function (id, patch) {
    const previous = pendingPatches.current.get(id)
    pendingPatches.current.set(id, {
      patch: Object.assign({}, previous && previous.patch, patch),
      expire: Date.now() + 60000,
    })
  }

  const ingest = useCallback(function (sessionId) {
    setIngesting(sessionId)
    setActionError('')
    post('/ingest', { session: sessionId, maxTurns: 5 }).then(function (res) {
      setIngesting('')
      if (!res || !res.ok) { setActionError('提炼失败：' + errorText(res, '请稍后重试')); return }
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
    const previousScopes = {}
    rows.forEach(function (r) { if (idSet.has(r.id)) previousScopes[r.id] = r.scope || 'project' })
    const isDelete = action === 'delete'
    setActionError('')
    if (isDelete) {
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
      ids.forEach(function (id) { rememberPatch(id, { scope: action }) })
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
    post('/batch', { ids: ids, action: action }).then(function (res) {
      if (!res || !res.ok) {
        if (isDelete) {
          ids.forEach(function (id) { deletedSet.current.delete(id) })
        } else {
          ids.forEach(function (id) { pendingPatches.current.delete(id) })
          setRows(function (prev) {
            return prev.map(function (r) {
              if (!idSet.has(r.id) || previousScopes[r.id] === undefined) return r
              return Object.assign({}, r, { scope: previousScopes[r.id] })
            })
          })
        }
        const label = isDelete ? '批量删除失败：' : (action === 'global' ? '批量提升为全局失败：' : '批量提升为项目级失败：')
        setActionError(label + errorText(res, '请稍后重试'))
        load()
        return
      }
      setSelected({})
      load(true)
    })
  }, [selected, rows, load])

  const toggleAbout = useCallback(function (id, nextAbout) {
    const found = rows.filter(function (r) { return r.id === id })[0]
    const previous = found ? (found.about || 'user') : (nextAbout === 'agent' ? 'user' : 'agent')
    setActionError('')
    rememberPatch(id, { about: nextAbout })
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
    post('/set', { id: id, about: nextAbout }).then(function (res) {
      if (!res || !res.ok) {
        pendingPatches.current.delete(id)
        setRows(function (prev) {
          return prev.map(function (r) { return r.id === id ? Object.assign({}, r, { about: previous }) : r })
        })
        setActionError('修改归属失败：' + errorText(res, '请稍后重试'))
      }
      load(true)
    })
  }, [rows, load])

  const remove = useCallback(function (id) {
    if (pending !== id) { setPending(id); return }
    setPending('')
    setActionError('')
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
    post('/delete', { ids: [id] }).then(function (res) {
      if (!res || !res.ok) {
        deletedSet.current.delete(id)
        setActionError('删除失败：' + errorText(res, '请稍后重试'))
        load()
        return
      }
      load(true)
    })
  }, [pending, load])

  const promote = useCallback(function (id, nextScope) {
    const found = rows.filter(function (r) { return r.id === id })[0]
    const previous = found ? (found.scope || 'project') : (nextScope === 'global' ? 'project' : 'session')
    setActionError('')
    rememberPatch(id, { scope: nextScope })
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
    post('/set', { id: id, scope: nextScope }).then(function (res) {
      if (!res || !res.ok) {
        pendingPatches.current.delete(id)
        setRows(function (prev) {
          return prev.map(function (r) { return r.id === id ? Object.assign({}, r, { scope: previous }) : r })
        })
        setActionError('修改可见范围失败：' + errorText(res, '请稍后重试'))
      }
      load(true)
    })
  }, [rows, load])

  const openTopicInWiki = useCallback(function (row) {
    if (!row) return
    setWikiTarget({
      scope: row.scope === 'global' ? 'global' : 'project',
      project: row.scope === 'global' ? '' : (row.project || project || ''),
      topicId: row.id || '',
    })
  }, [project])

  const handleWikiLink = useCallback(function (target, isRef) {
    const needle = String(target || '').trim()
    if (!needle) return
    if (isRef || isHexId(needle)) {
      if (wikiActive) setPageFor(needle)
      return
    }
    const topicHit = rows.filter(function (r) { return r.kind === 'topic' && (r.title === needle || r.id === needle) })[0]
    if (topicHit && wikiActive) {
      openTopicInWiki(topicHit)
      return
    }
    setQuery(needle)
  }, [rows, wikiActive, openTopicInWiki])

  const openEditDrawer = useCallback(function (row) { setDrawerRow(row) }, [])
  const openPageById = useCallback(function (id) { setPageFor(id) }, [])
  const openTranscriptById = useCallback(function (id) { setTranscriptFor(id) }, [])
  const closeSettings = useCallback(function () { setShowSettings(false) }, [])
  const openSettingsModal = useCallback(function (opts) {
    const o = opts || {}
    setSettingsFor(o.session || '')
    setSettingsOpts({
      tab: o.tab || 'assistant',
      tier: o.tier || 'session',
      projectName: o.projectName || '',
    })
    setShowSettings(true)
  }, [])

  const runAssistantScan = useCallback(function (projName) {
    if (assistantScanning) return
    setAssistantScanning(true)
    setActionError('')
    post('/assistant/scan', { force: true, project: projName || '', maxReports: 4 }).then(function (res) {
      setAssistantScanning(false)
      if (!res || !res.ok) { setActionError('扫描对话进展失败：' + errorText(res, '请稍后重试')); return }
      loadAssistantReports(true)
    })
  }, [assistantScanning, loadAssistantReports])

  const markAssistantReportRead = useCallback(function (id) {
    post('/assistant/reports/read', { id: id }).then(function (res) {
      if (res && res.ok) loadAssistantReports(false)
    })
  }, [loadAssistantReports])

  const markAllAssistantReportsRead = useCallback(function () {
    post('/assistant/reports/read', { all: true }).then(function (res) {
      if (res && res.ok) loadAssistantReports(false)
    })
  }, [loadAssistantReports])

  const promoteAssistantReport = useCallback(function (id) {
    post('/assistant/reports/promote', { id: id, scope: 'project' }).then(function (res) {
      if (!res || !res.ok) { setActionError('沉淀汇报为项目记忆失败：' + errorText(res, '请稍后重试')); return }
      loadAssistantReports(false)
      load()
    })
  }, [loadAssistantReports, load])

  const deleteAssistantReport = useCallback(function (id) {
    post('/assistant/reports/delete', { id: id }).then(function (res) {
      if (res && res.ok) loadAssistantReports(false)
    })
  }, [loadAssistantReports])

  const CARD_PAGE_SIZE = 36
  const showMoreInGroup = useCallback(function (groupKey, step) {
    setGroupLimits(function (prev) {
      const next = Object.assign({}, prev)
      const cur = prev[groupKey] || CARD_PAGE_SIZE
      next[groupKey] = step === 'all' ? 99999 : (cur + step)
      return next
    })
  }, [])

  const renderCard = function (row) {
    return h(MemoMemoryRow, {
      key: row.id,
      row: row,
      pending: pending === row.id,
      menuOpen: menuFor === row.id,
      selected: Boolean(selected[row.id]),
      onMenu: setMenuFor,
      query: query,
      onSelect: toggleSelect,
      onAbout: toggleAbout,
      onRemove: remove,
      onPromote: promote,
      onEdit: openEditDrawer,
      onPage: wikiActive ? openPageById : null,
      onTranscript: wikiActive ? openTranscriptById : null,
      onRestore: wikiActive ? restoreMemory : null,
      onOpenWiki: wikiActive ? openTopicInWiki : null,
      onWikiLink: wikiActive ? handleWikiLink : null,
    })
  }

  const renderCardGrid = function (groupKey, items, gridStyle) {
    const limit = query.trim() ? items.length : (groupLimits[groupKey] || CARD_PAGE_SIZE)
    const visibleItems = items.length > limit ? items.slice(0, limit) : items
    const remaining = items.length - visibleItems.length
    return h('div', { style: gridStyle },
      visibleItems.map(renderCard),
      remaining > 0
        ? h('div', {
            style: {
              gridColumn: '1 / -1', display: 'flex', alignItems: 'center', justifyContent: 'center',
              gap: '8px', padding: '6px 0 2px',
            },
          },
            h(Button, { size: 'xs', onClick: function () { showMoreInGroup(groupKey, CARD_PAGE_SIZE) } },
              '加载更多（剩余 ' + remaining + ' 条）'),
            h(Button, { kind: 'ghost', size: 'xs', onClick: function () { showMoreInGroup(groupKey, 'all') } },
              '显示全部 (' + items.length + ')'))
        : null)
  }

  const tab = function (id, icon, label, count) {
    const on = scope === id
    return h('button', {
      key: id, type: 'button', className: 'mem0-btn',
      style: on ? Object.assign({}, S.tab, S.tabOn) : S.tab,
      onClick: function () { setScope(id) },
    },
      h(Icon, { name: icon, size: 12 }),
      label,
      h('span', {
        style: {
          fontSize: '10px', fontWeight: 600, minWidth: '15px', height: '15px', padding: '0 4px',
          borderRadius: '999px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          background: on ? T.accentSoft : T.sunken, color: on ? T.accent : T.faint,
          fontVariantNumeric: 'tabular-nums',
        },
      }, String(count)))
  }

  const chevron = function (isOpenNow) {
    return h('span', { style: Object.assign({}, S.chevron, { transform: isOpenNow ? 'rotate(90deg)' : 'none' }) },
      h(Icon, { name: 'chevron', size: 11, stroke: 2 }))
  }

  const selectedCount = Object.keys(selected).length

  // --- memory sections -----------------------------------------------------
  const globalSection = tree.globals.length
    ? h('div', { key: 'global' },
        h('div', { className: 'mem0-ghostrow', style: S.groupHead, onClick: function () { toggle('global', true) } },
          chevron(isOpen('global', true)),
          h(Icon, { name: 'globe', size: 12, style: { color: T.accent } }),
          h('span', { style: S.groupName }, '全局'),
          h(Chip, { tone: 'accent' }, tree.globals.length + ' 条'),
          h('span', { style: S.spacer }),
          h('span', { style: S.muted }, '所有项目都可见')),
        isOpen('global', true) ? renderCardGrid('global', tree.globals, S.grid) : null)
    : null

  const projectSections = tree.projects.map(function (p) {
    const key = 'p:' + p.name
    const projectOpen = isOpen(key, false)
    const levelKey = 'pl:' + p.name
    const levelOpen = isOpen(levelKey, true)
    return h('div', { key: p.name },
      h('div', { className: 'mem0-ghostrow', style: S.groupHead, onClick: function () { toggle(key, false) } },
        chevron(projectOpen),
        h(Icon, { name: 'folder', size: 12, style: { color: T.success } }),
        h('span', { style: S.groupName }, p.name),
        h(Chip, { tone: 'success' }, p.count + ' 条'),
        h('span', { style: S.muted }, p.sessionList.length + ' 个会话 · ' + p.level.length + ' 条项目级'),
        h('span', { style: S.spacer }),
        h(Button, {
          kind: 'ghost', size: 'xs', icon: 'gear', title: '配置此项目的人设与指令',
          onClick: function (e) {
            e.stopPropagation()
            openSettingsModal({ tab: 'assistant', tier: 'project', projectName: p.name })
          },
        }, '配置')),
      projectOpen ? h('div', { style: S.card },
        p.level.length
          ? h('div', null,
              h('div', { className: 'mem0-ghostrow', style: Object.assign({}, S.subHead, { borderTop: 'none' }), onClick: function () { toggle(levelKey, true) } },
                chevron(levelOpen),
                h(Icon, { name: 'layers', size: 11 }),
                h('span', null, '项目级'),
                h(Chip, { tone: 'neutral' }, p.level.length + ' 条')),
              levelOpen ? renderCardGrid(levelKey, p.level, S.gridBox) : null)
          : null,
        p.sessionList.map(function (session) {
          const sk = 's:' + p.name + ':' + session.id
          const sessionOpen = isOpen(sk, false)
          const sessionMeta = sessionMap[session.id] || {}
          const hasPersona = Boolean(sessionMeta.personaHint && sessionMeta.personaHint.trim())
          const isCurrent = session.id === currentSession || sessionMeta.live
          return h('div', { key: session.id },
            h('div', { className: 'mem0-ghostrow', style: Object.assign({}, S.subHead, p.level.length ? {} : { borderTop: 'none' }), onClick: function () { toggle(sk, false) } },
              chevron(sessionOpen),
              h(Icon, { name: 'message', size: 11, style: { color: isCurrent ? T.success : T.faint } }),
              h('span', { style: { fontSize: '12px', fontWeight: 560, color: T.textSoft, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                titles[session.id] || ('会话 ' + session.id.replace('session-', '').slice(0, 8))),
              titles[session.id] ? h('span', { style: Object.assign({}, S.mono, { color: T.faint }) }, session.id.replace('session-', '').slice(0, 8)) : null,
              hasPersona ? h(Chip, { tone: 'accent', title: '已配置助理人设：' + sessionMeta.personaHint }, h(Icon, { name: 'sparkles', size: 9 }), '已设人设') : null,
              isCurrent ? h(Chip, { tone: 'success' }, '当前') : null,
              h(Chip, { tone: 'neutral' }, session.items.length + ' 条'),
              h('span', { style: S.spacer }),
              h(Button, {
                kind: 'ghost', size: 'xs', icon: 'gear', title: '配置此会话的人设、指令与记忆',
                onClick: function (e) {
                  e.stopPropagation()
                  openSettingsModal({ tab: 'assistant', tier: 'session', session: session.id })
                },
              }, '配置')),
            sessionOpen ? renderCardGrid(sk, session.items, S.gridBox) : null)
        })
      ) : null)
  })

  // --- header --------------------------------------------------------------
  const assistsLabel = totalConfiguredAssists + ' 个定制助理'

  return h('div', { ref: rootRef, style: S.root, className: 'mem0-root' },
    h(MemoStyleSheet, null),
    h('div', { style: S.head },
      h('div', { style: S.titleRow },
        h('h2', { style: S.title },
          h(Icon, { name: 'database', size: 16, style: { color: T.accent } }),
          '长期记忆'),
        storage
          ? h('span', {
              key: 'backend-chip-' + backendSwitchSeq,
              className: backendSwitchSeq > 0 ? 'mem0-chip-flash' : undefined,
              style: { display: 'inline-flex', borderRadius: '999px' },
            }, h(Chip, {
              tone: wikiActive ? 'success' : 'accent',
              title: wikiActive ? 'Markdown LLM Wiki：主题百科、全文检索与双链图谱' : 'mem0 向量库：语义检索（无图谱/百科）',
            }, h(Icon, { name: wikiActive ? 'file' : 'database', size: 9 }), wikiActive ? 'LLM Wiki' : 'mem0'))
          : null,
        h('span', { style: S.spacer }),
        wikiActive ? h(Button, { kind: 'ghost', size: 'sm', icon: 'book', title: '主题百科（index.md / topics / log.md）', onClick: function () { setWikiTarget({ scope: project ? 'project' : 'global', project: project || '', topicId: '' }) } }, '百科') : null,
        wikiActive ? h(Button, { kind: 'ghost', size: 'sm', icon: 'graph', title: '知识图谱（可配置）', onClick: function () { setGraphFor('') } }, '图谱') : null,
        h(Button, { kind: 'ghost', size: 'sm', icon: 'refresh', title: '刷新', disabled: loading, onClick: function () { setActionError(''); loadStorage(); load() } }),
        h(Button, {
          kind: 'ghost', size: 'sm', icon: 'gear', title: '设置',
          onClick: function () { openSettingsModal({ tab: 'assistant', tier: 'session', session: '' }) },
        })),
      scope === 'all'
        ? h('div', { style: S.statRow },
            h(StatCard, { value: counts.all, label: '全部', icon: 'layers', color: T.text, active: level === 'all',
              onClick: function () { setLevel('all'); setAbout('all'); setProject('') } }),
            h(StatCard, { value: counts.global, label: '全局', icon: 'globe', color: T.accent, active: level === 'global',
              onClick: function () { setAbout('all'); setProject(''); setLevel(level === 'global' ? 'all' : 'global') } }),
            h(StatCard, { value: counts.project, label: '项目级', icon: 'folder', color: T.success, active: level === 'project',
              onClick: function () { setAbout('all'); setLevel(level === 'project' ? 'all' : 'project') } }),
            h(StatCard, { value: counts.session, label: '会话级', icon: 'message', color: T.warn, active: level === 'session',
              onClick: function () { setAbout('all'); setLevel(level === 'session' ? 'all' : 'session') } }))
        : null,
      scope === 'all'
        ? h('div', { style: S.filters },
            h('div', { style: S.searchWrap },
              h('span', { style: S.searchIcon }, h(Icon, { name: 'search', size: 12 })),
              h('input', {
                'data-mem0-search': '1',
                style: S.search,
                value: query,
                placeholder: '搜索记忆内容…（Ctrl + K）',
                onChange: function (e) { setQuery(e.target.value) },
              }),
              query
                ? h('button', { type: 'button', style: S.clearSearch, title: '清除搜索', onClick: function () { setQuery('') } },
                    h(Icon, { name: 'x', size: 11 }))
                : null),
            h('select', { style: S.select, value: about, onChange: function (e) { setAbout(e.target.value) }, title: '按归属筛选' },
              h('option', { value: 'all' }, '全部归属'),
              h('option', { value: 'user' }, '关于我'),
              h('option', { value: 'agent' }, '助手笔记')),
            h('select', { style: S.select, value: project, onChange: function (e) { setProject(e.target.value) }, title: '按项目筛选' },
              h('option', { value: '' }, '全部项目'),
              projectNames.map(function (name) { return h('option', { key: name, value: name }, name) })))
        : null,
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
        h('div', { style: S.tabs },
          tab('all', 'layers', '全部记忆', counts.all),
          tab('assist', 'sparkles', 'Dot 助理', (assistantReports && assistantReports.unreadCount > 0) ? (assistantReports.unreadCount + ' 新') : 0)),
        h('span', { style: Object.assign({}, S.hint, { flex: 1, minWidth: 0 }) },
          scope === 'all' ? assistsLabel : '自动盯紧关注的项目，有成果直接汇报，也可以随时提问'),
        scope === 'all'
          ? h(Button, { kind: 'ghost', size: 'xs', onClick: function () { expandAll(allKeys) } }, '全部展开')
          : null,
        scope === 'all'
          ? h(Button, { kind: 'ghost', size: 'xs', onClick: function () { collapseAll(allKeys) } }, '全部折叠')
          : null,
        (scope === 'all' && wikiActive && supersededCount > 0)
          ? h(Button, { kind: showSuperseded ? 'primary' : 'ghost', size: 'xs', onClick: function () { setShowSuperseded(!showSuperseded) } },
              (showSuperseded ? '隐藏已过时' : '含已过时') + ' (' + supersededCount + ')')
          : null,
        h(Button, { kind: 'primary', size: 'sm', icon: 'plus', onClick: function () { setShowAdd(true) } }, '新建')),
      backendNotice
        ? h('div', {
            key: backendNotice.ts,
            className: 'mem0-backend-banner',
            role: 'status',
            style: {
              display: 'flex', alignItems: 'center', gap: '7px', padding: '7px 10px', borderRadius: '8px',
              background: backendNotice.backend === 'wiki' ? T.successSoft : T.accentSoft,
              border: '1px solid ' + (backendNotice.backend === 'wiki' ? T.success : T.accentLine),
              fontSize: '11.5px', color: T.text,
            },
          },
            h('span', {
              className: 'mem0-check-pop',
              style: {
                width: '16px', height: '16px', borderRadius: '50%', flex: 'none',
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                background: backendNotice.backend === 'wiki' ? T.success : T.accent, color: T.onAccent,
              },
            }, h(Icon, { name: 'check', size: 10, stroke: 2.5 })),
            h('span', { style: { flex: 1, fontWeight: 560 } }, backendNotice.text),
            h(Button, { kind: 'ghost', size: 'xs', onClick: function () { setBackendNotice(null) } }, '知道了'))
        : null,
      backfill.state === 'running'
        ? h('div', {
            style: {
              display: 'flex', alignItems: 'center', gap: '7px', padding: '6px 10px',
              borderRadius: '8px', background: T.warnSoft, fontSize: '11.5px', color: T.warn,
            },
          },
            h(Icon, { name: 'rotate', size: 11 }),
            h('span', { style: { flex: 1 } },
              '正在回填：' + (backfill.doneSessions || 0) + '/' + (backfill.sessions || '?') + ' 个会话 · 已提炼 ' + (backfill.turns || 0) + ' 轮'),
            h(Button, { kind: 'ghost', size: 'xs', onClick: stopBackfill }, '停止'))
        : null),

    h('div', { key: 'body-' + backendSwitchSeq, className: 'mem0-scroll' + (backendSwitchSeq > 0 ? ' mem0-switch-fx' : ''), style: S.body },
      selectedCount
        ? h('div', { style: S.selBar },
            h(Icon, { name: 'check', size: 12 }),
            h('span', null, '已选 ' + selectedCount + ' 条'),
            h('span', { style: S.spacer }),
            h(Button, { kind: 'ghost', size: 'xs', icon: 'arrowUp', onClick: function () { runBatch('project') } }, '提升为项目级'),
            h(Button, { kind: 'ghost', size: 'xs', icon: 'arrowUp', onClick: function () { runBatch('global') } }, '提升为全局'),
            h(Button, { kind: 'danger', size: 'xs', icon: 'trash', onClick: function () { runBatch('delete') } }, '删除'),
            h(Button, { kind: 'ghost', size: 'xs', onClick: clearSelection }, '取消'))
        : null,
      error ? h(ErrorBox, null, error) : null,
      actionError
        ? h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '6px', marginBottom: '10px' } },
            h('div', { style: { flex: 1, minWidth: 0 } }, h(ErrorBox, null, actionError)),
            h(Button, { kind: 'ghost', size: 'xs', onClick: function () { setActionError('') } }, '知道了'))
        : null,
      (loading && rows.length === 0) ? h('div', { style: S.empty }, '加载中…') : null,
      (!loading && scope === 'all' && filtered.length === 0)
        ? h(EmptyState, {
            icon: rows.length ? 'search' : 'sparkles',
            title: rows.length ? '没有匹配的记忆' : '还没有任何记忆',
            hint: rows.length ? '换个关键词，或把筛选条件改成「全部归属 / 全部项目」。' : '对话会被自动提炼成记忆；也可以点右上角「新建」手动记一条。',
            action: rows.length
              ? h(Button, { size: 'sm', icon: 'refresh', onClick: function () { setQuery(''); setAbout('all'); setProject(''); setLevel('all') } }, '清除筛选')
              : h(Button, { kind: 'primary', size: 'sm', icon: 'plus', onClick: function () { setShowAdd(true) } }, '新建记忆'),
          })
        : null,
      scope === 'assist'
        ? h(AssistView, {
            project: project,
            overview: assistantOverview, reportsData: assistantReports, scanning: assistantScanning,
            chatMessages: assistantChat, chatBusy: assistantChatBusy, chatError: assistantChatError,
            onOpenConfig: function (initialTab) { setDotConfigTab(initialTab || 'projects') },
            onScanReports: runAssistantScan,
            onMarkReportRead: markAssistantReportRead,
            onMarkAllReportsRead: markAllAssistantReportsRead,
            onPromoteReport: promoteAssistantReport,
            onDeleteReport: deleteAssistantReport,
            onSendChat: sendAssistantChat,
            onClearChat: clearAssistantChat,
            onOpenTranscript: function (sid, stitle) { setTranscriptFor({ memoryId: '', sessionId: sid || '', sessionTitle: stitle || '' }) },
          })
        : null,
      scope === 'all' ? globalSection : null,
      scope === 'all' ? projectSections : null),

    showAdd ? h(AddDialog, {
      projects: projectNames, onClose: function () { setShowAdd(false) },
      onSaved: load, onError: setAddError, currentSession: currentSession,
    }) : null,
    showSettings ? h(Settings, {
      sessions: sessions, titles: titles, backfill: backfill, initialSession: settingsFor,
      initialTab: settingsOpts.tab, initialTier: settingsOpts.tier, initialProjectName: settingsOpts.projectName,
      onStart: startBackfill, onStop: stopBackfill, onSaved: function () { load(); loadAssistantOverview(); loadAssistantReports(false) },
      onBackendChanged: handleBackendChanged,
      onClose: closeSettings,
    }) : null,
    dotConfigTab ? h(DotConfigModal, {
      overview: assistantOverview, reportsData: assistantReports, sessions: sessions, titles: titles,
      initialTab: dotConfigTab,
      onSaved: function () { loadAssistantOverview(); loadAssistantReports(false) },
      onClose: function () { setDotConfigTab('') },
    }) : null,
    reportToast && reportToast.report
      ? h('div', {
          key: reportToast.ts,
          className: 'mem0-switch-toast',
          role: 'status',
          style: {
            display: 'inline-flex', alignItems: 'center', gap: '8px', maxWidth: 'min(520px, 92vw)',
            padding: '9px 13px', borderRadius: '10px', background: T.surface, color: T.text,
            fontSize: '12px', fontWeight: 580, boxShadow: T.shadowLg,
            border: '1px solid ' + (reportToast.report.status === 'completed' ? T.success : T.accentLine),
          },
        },
          h(Chip, { tone: reportToast.report.status === 'completed' ? 'success' : (reportToast.report.status === 'blocked' ? 'warn' : 'accent') },
            reportToast.report.status === 'completed' ? '已完成' : (reportToast.report.status === 'blocked' ? '有阻塞' : '新进展')),
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 } },
            (reportToast.report.project ? '[' + reportToast.report.project + '] ' : '') + reportToast.report.headline),
          h(Button, { kind: 'ghost', size: 'xs', onClick: function () { setScope('assist'); setReportToast(null) } }, '查看'),
          h('button', {
            type: 'button', title: '关闭提示', onClick: function () { setReportToast(null) },
            style: { border: 'none', background: 'transparent', color: T.dim, cursor: 'pointer', display: 'inline-flex', padding: '2px' },
          }, h(Icon, { name: 'x', size: 11 })))
      : null,
    (wikiTarget && wikiActive)
      ? h(WikiView, {
          key: [wikiTarget.scope || '', wikiTarget.project || '', wikiTarget.topicId || ''].join(':'),
          projects: projectNames,
          initialScope: wikiTarget.scope,
          initialProject: wikiTarget.project || project,
          initialTopicId: wikiTarget.topicId || '',
          onClose: function () { setWikiTarget(null) },
          onSaved: load,
          onOpenGraph: function (id) { setWikiTarget(null); setGraphFor(id || '') },
          onOpenPage: function (id) { setPageFor(id || '') },
          onWikiLink: handleWikiLink,
        })
      : null,
    pageFor ? h(PageView, { id: pageFor, onClose: function () { setPageFor('') }, onOpenGraph: function (id) { setPageFor(''); setGraphFor(id) }, onWikiLink: handleWikiLink }) : null,
    (graphFor !== null && wikiActive)
      ? h(GraphView, {
          projects: projectNames, titles: titles, initialProject: project, initialFocusId: graphFor || '',
          onClose: function () { setGraphFor(null) },
          onOpenPage: function (id) { setGraphFor(null); setPageFor(id) },
          onOpenDrawer: function (node) { setGraphFor(null); setDrawerRow(node) },
        })
      : null,
    transcriptFor !== null
      ? h(TranscriptView, {
          memoryId: typeof transcriptFor === 'string' ? transcriptFor : (transcriptFor.memoryId || ''),
          sessionId: typeof transcriptFor === 'object' && transcriptFor ? (transcriptFor.sessionId || '') : '',
          sessionTitle: typeof transcriptFor === 'object' && transcriptFor ? (transcriptFor.sessionTitle || '') : '',
          onClose: function () { setTranscriptFor(null) },
        })
      : null,
    drawerRow
      ? h(MemoryDrawer, { row: drawerRow, onClose: function () { setDrawerRow(null) }, onChanged: load, onWikiLink: wikiActive ? function (t, r) { setDrawerRow(null); handleWikiLink(t, r) } : null })
      : null
  )
}

/**
 * Dedicated standalone panel for the Dot Global Project Assistant.
 * Mounted on its own sidebar entry right below Memory so users can open Dot
 * directly without navigating through memory filters.
 */
function DotPanel() {
  const [overview, setOverview] = useState(null)
  const [reportsData, setReportsData] = useState(null)
  const [sessions, setSessions] = useState([])
  const [titles, setTitles] = useState({})
  const [scanning, setScanning] = useState(false)
  const [chatMessages, setChatMessages] = useState([])
  const [chatBusy, setChatBusy] = useState(false)
  const [chatError, setChatError] = useState('')
  const [actionError, setActionError] = useState('')
  const [configTab, setConfigTab] = useState('')
  const [transcriptFor, setTranscriptFor] = useState(null)
  const [toast, setToast] = useState(null)
  const seenIds = useRef(null)
  const modalOpenRef = useRef(false)
  modalOpenRef.current = Boolean(configTab || transcriptFor !== null)

  const loadOverview = useCallback(function () {
    get('/assistant/overview').then(function (res) { if (res && res.ok) setOverview(res) })
  }, [])

  const loadReports = useCallback(function (allowToast) {
    get('/assistant/reports?limit=50').then(function (res) {
      if (!res || !res.ok) return
      setReportsData(res)
      const list = Array.isArray(res.reports) ? res.reports : []
      if (seenIds.current === null) {
        seenIds.current = new Set(list.map(function (r) { return r.id }))
        return
      }
      const notify = !res.config || res.config.toastNotify !== false
      let fresh = null
      for (const item of list) {
        if (!seenIds.current.has(item.id)) {
          seenIds.current.add(item.id)
          if (!item.read && !fresh) fresh = item
        }
      }
      if (allowToast && notify && fresh) setToast({ report: fresh, ts: Date.now() })
    })
  }, [])

  const loadChat = useCallback(function () {
    get('/assistant/chat?limit=40').then(function (res) {
      if (res && res.ok && Array.isArray(res.messages)) setChatMessages(res.messages)
    })
  }, [])

  const loadMeta = useCallback(function () {
    get('/panel').then(function (res) {
      if (!res || !res.ok) return
      if (Array.isArray(res.sessions)) setSessions(res.sessions)
      if (res.titles) setTitles(res.titles)
    })
  }, [])

  useEffect(function () {
    loadOverview()
    loadReports(false)
    loadChat()
    loadMeta()
  }, [loadOverview, loadReports, loadChat, loadMeta])

  useEffect(function () {
    if (!toast) return undefined
    const t = setTimeout(function () { setToast(null) }, 6500)
    return function () { clearTimeout(t) }
  }, [toast])

  useEffect(function () {
    const tick = function () {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      if (modalOpenRef.current) return
      loadReports(true)
    }
    const timer = setInterval(tick, 20000)
    return function () { clearInterval(timer) }
  }, [loadReports])

  const runScan = useCallback(function (projName) {
    if (scanning) return
    setScanning(true)
    setActionError('')
    post('/assistant/scan', { force: true, project: projName || '', maxReports: 4 }).then(function (res) {
      setScanning(false)
      if (!res || !res.ok) { setActionError('刷新进展失败：' + errorText(res, '请稍后重试')); return }
      loadReports(true)
      loadOverview()
    })
  }, [scanning, loadReports, loadOverview])

  const markRead = useCallback(function (id) {
    post('/assistant/reports/read', { id: id }).then(function (res) { if (res && res.ok) loadReports(false) })
  }, [loadReports])

  const markAllRead = useCallback(function () {
    post('/assistant/reports/read', { all: true }).then(function (res) { if (res && res.ok) loadReports(false) })
  }, [loadReports])

  const promoteReport = useCallback(function (id) {
    post('/assistant/reports/promote', { id: id, scope: 'project' }).then(function (res) {
      if (!res || !res.ok) { setActionError('存入记忆失败：' + errorText(res, '请稍后重试')); return }
      loadReports(false)
    })
  }, [loadReports])

  const deleteReport = useCallback(function (id) {
    post('/assistant/reports/delete', { id: id }).then(function (res) { if (res && res.ok) loadReports(false) })
  }, [loadReports])

  const sendChat = useCallback(function (question, projName) {
    const q = String(question || '').trim()
    if (!q) return
    setChatBusy(true)
    setChatError('')
    const nowTs = Math.floor(Date.now() / 1000)
    const streamId = 'stream-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6)
    const tempUser = { id: 'tmp-' + Date.now(), role: 'user', text: q, project: projName || '', createdAt: nowTs }
    const tempAsst = { id: streamId, role: 'assistant', text: '', streaming: true, project: projName || '', createdAt: nowTs }
    setChatMessages(function (prev) { return (Array.isArray(prev) ? prev : []).concat([tempUser, tempAsst]) })
    streamDotChat(q, projName || '', {
      onDelta: function (chunk) {
        setChatMessages(function (prev) {
          return (Array.isArray(prev) ? prev : []).map(function (m) {
            return m.id === streamId ? Object.assign({}, m, { text: String(m.text || '') + chunk }) : m
          })
        })
      },
      onDone: function (ev) {
        setChatBusy(false)
        if (ev && Array.isArray(ev.messages)) {
          setChatMessages(ev.messages)
        } else {
          setChatMessages(function (prev) {
            return (Array.isArray(prev) ? prev : []).map(function (m) {
              return m.id === streamId ? Object.assign({}, m, { streaming: false }) : m
            })
          })
        }
      },
      onError: function (msg) {
        setChatBusy(false)
        setChatError('向 Dot 提问失败：' + String(msg || '请稍后重试'))
        setChatMessages(function (prev) {
          return (Array.isArray(prev) ? prev : []).filter(function (m) { return !(m.id === streamId && !m.text) }).map(function (m) {
            return m.id === streamId ? Object.assign({}, m, { streaming: false }) : m
          })
        })
      },
    })
  }, [])

  const clearChat = useCallback(function () {
    post('/assistant/chat/clear', {}).then(function (res) {
      if (res && res.ok) { setChatMessages([]); setChatError('') }
    })
  }, [])

  return h('div', { style: S.root, className: 'mem0-root' },
    h(MemoStyleSheet, null),
    h('div', { className: 'mem0-scroll', style: Object.assign({}, S.body, { padding: '16px 18px 24px' }) },
      actionError
        ? h('div', { style: { maxWidth: '880px', margin: '0 auto 10px', display: 'flex', gap: '6px', alignItems: 'flex-start' } },
            h('div', { style: { flex: 1 } }, h(ErrorBox, null, actionError)),
            h(Button, { kind: 'ghost', size: 'xs', onClick: function () { setActionError('') } }, '知道了'))
        : null,
      h(AssistView, {
        project: '', overview: overview, reportsData: reportsData, scanning: scanning,
        chatMessages: chatMessages, chatBusy: chatBusy, chatError: chatError,
        onOpenConfig: function (t) { setConfigTab(t || 'projects') },
        onScanReports: runScan,
        onMarkReportRead: markRead,
        onMarkAllReportsRead: markAllRead,
        onPromoteReport: promoteReport,
        onDeleteReport: deleteReport,
        onSendChat: sendChat,
        onClearChat: clearChat,
        onOpenTranscript: function (sid, stitle) { setTranscriptFor({ memoryId: '', sessionId: sid || '', sessionTitle: stitle || '' }) },
      })),
    configTab ? h(DotConfigModal, {
      overview: overview, reportsData: reportsData, sessions: sessions, titles: titles,
      initialTab: configTab,
      onSaved: function () { loadOverview(); loadReports(false) },
      onClose: function () { setConfigTab('') },
    }) : null,
    transcriptFor !== null
      ? h(TranscriptView, {
          memoryId: '', sessionId: transcriptFor.sessionId || '', sessionTitle: transcriptFor.sessionTitle || '',
          onClose: function () { setTranscriptFor(null) },
        })
      : null,
    toast && toast.report
      ? h('div', {
          key: toast.ts,
          className: 'mem0-switch-toast',
          role: 'status',
          style: {
            display: 'inline-flex', alignItems: 'center', gap: '8px', maxWidth: 'min(520px, 92vw)',
            padding: '9px 13px', borderRadius: '10px', background: T.surface, color: T.text,
            fontSize: '12px', fontWeight: 580, boxShadow: T.shadowLg,
            border: '1px solid ' + (toast.report.status === 'completed' ? T.success : T.accentLine),
          },
        },
          h(Chip, { tone: toast.report.status === 'completed' ? 'success' : (toast.report.status === 'blocked' ? 'warn' : 'accent') },
            toast.report.status === 'completed' ? '已完成' : (toast.report.status === 'blocked' ? '有阻塞' : '新进展')),
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 } },
            (toast.report.project ? '[' + toast.report.project + '] ' : '') + toast.report.headline),
          h('button', {
            type: 'button', title: '关闭提示', onClick: function () { setToast(null) },
            style: { border: 'none', background: 'transparent', color: T.dim, cursor: 'pointer', display: 'inline-flex', padding: '2px' },
          }, h(Icon, { name: 'x', size: 11 })))
      : null)
}

exports.name = 'dsh-mem0'
exports.inject = ['slots', 'locale']
// Exported for the payload tests: the scope rules must be verified as code,
// not by grepping the bundle.
exports.buildAddPayload = buildAddPayload
// Exported for the render smoke test (.tmp-ui/ssr-check.mjs): every view is
// rendered with the real react-dom/server so a broken prop list fails the
// build instead of failing the user.
Object.assign(exports, {
  StyleSheet: StyleSheet, AddDialog: AddDialog, Settings: Settings,
  TranscriptView: TranscriptView, PageView: PageView, MemoryPanel: MemoryPanel,
  MemoryRow: MemoryRow, MemoryDrawer: MemoryDrawer, Button: Button, Segmented: Segmented,
  SessionsView: SessionsView, AssistView: AssistView, DotPanel: DotPanel, DotConfigModal: DotConfigModal, isProjectWatchedByDot: isProjectWatchedByDot, Modal: Modal,
  embedInfo: embedInfo, errorText: errorText, decodeResponse: decodeResponse, GraphView: GraphView, WikiView: WikiView, MarkdownView: MarkdownView, summarizeMarkdown: summarizeMarkdown, renderInlineMd: renderInlineMd, stripMdInline: stripMdInline, DEFAULT_GRAPH_CONFIG: DEFAULT_GRAPH_CONFIG, normalizeGraphConfig: normalizeGraphConfig, layoutGraph: layoutGraph, zoomAroundPoint: zoomAroundPoint,
  shouldShowGraphNodeLabel: shouldShowGraphNodeLabel, resolveGraphNodeLabel: resolveGraphNodeLabel, resolveGraphHoverText: resolveGraphHoverText,
  resolveGraphPalette: resolveGraphPalette,
})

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
      }, Icon_sidebar)
    })
  }, 'dsh-mem0: sidebar entry')
  ctx.effect(function () {
    return ctx.slots.inject('main', function () {
      return ctx.slots.register({ name: 'main', key: 'mem0-dot', locale: NS }, DotPanel)
    })
  }, 'dsh-mem0: dot assistant panel')
  ctx.effect(function () {
    return ctx.slots.inject('sidebar.panellist', function () {
      return ctx.slots.register({
        name: 'sidebar.panellist', id: 'mem0-dot', order: 61,
        label: function () { return t('dot') }, locale: NS,
      }, Icon_dot_sidebar)
    })
  }, 'dsh-mem0: dot sidebar entry')
}

return module.exports;}})
