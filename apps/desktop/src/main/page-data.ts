import type { Page, Request } from 'playwright-core'

interface Watched { responses: { from: string; body: string }[]; pending: Set<Request>; notes: string[] }
const watched = new WeakMap<Page, Watched>()
const RESPONSES = 30
const BODY_CAP = 400_000
const NOTES = 4
const DATA_CAP = 6_000
const GROUPS = 40
const QUIET_MS = 120
const QUIET_CAP_MS = 1_500
const SETTLE_CAP_MS = 4_000
const READS = new Set(['GET', 'HEAD', 'OPTIONS'])

const placeOf = (url: string): string => { try { const at = new URL(url); return at.pathname + at.search.slice(0, 80) } catch { return url.slice(0, 120) } }

export function watchPage(page: Page): void {
  if (watched.has(page)) return
  const state: Watched = { responses: [], pending: new Set(), notes: [] }
  watched.set(page, state)
  const own = (request: Request): boolean => request.resourceType() === 'xhr' || request.resourceType() === 'fetch'
  const note = (line: string): void => { state.notes.push(line); if (state.notes.length > NOTES) state.notes.shift() }
  const over = (request: Request): void => { state.pending.delete(request) }
  page.on('request', request => {
    if (!own(request)) return
    state.pending.add(request)
    if (!READS.has(request.method())) note(`the page sent a ${request.method()} request to ${placeOf(request.url())}`)
  })
  page.on('requestfinished', over)
  page.on('requestfailed', over)
  page.on('response', response => {
    const request = response.request()
    if (!own(request) || !/json/i.test(response.headers()['content-type'] ?? '')) return
    void response.text().then(body => {
      if (body.length > BODY_CAP) return
      state.responses.push({ from: `${request.method()} ${placeOf(request.url())}`, body })
      if (state.responses.length > RESPONSES) state.responses.shift()
    }).catch(() => undefined)
  })
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) { state.responses.length = 0; state.pending.clear() } })
  page.on('dialog', dialog => {
    note(`the page asked ${JSON.stringify(dialog.message().slice(0, 200))} in a ${dialog.type()} box of the browser; it was answered no, so nothing was confirmed`)
    void dialog.dismiss().catch(() => undefined)
  })
}

export function notesOf(page: Page): { notes?: string[] } {
  const notes = watched.get(page)?.notes.splice(0) ?? []
  return notes.length ? { notes } : {}
}

function quiet(page: Page): Promise<void> {
  return Promise.resolve().then(() => page.evaluate(([still, cap]) => new Promise<void>(resolve => {
    const done = (): void => { watcher.disconnect(); clearTimeout(timer); clearTimeout(last); resolve() }
    let timer = setTimeout(done, still)
    const last = setTimeout(done, cap)
    const watcher = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(done, still) })
    watcher.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
  }), [QUIET_MS, QUIET_CAP_MS] as const)).catch(() => undefined)
}

export async function pageSettled(page: Page): Promise<void> {
  const until = Date.now() + SETTLE_CAP_MS
  do await quiet(page)
  while ((watched.get(page)?.pending.size ?? 0) > 0 && Date.now() < until)
}

type Leafs = Map<string, string[]>

function leaves(value: unknown, path: string, into: Leafs, budget: { left: number }): void {
  if (budget.left-- <= 0 || value === null || value === undefined) return
  if (typeof value !== 'object') {
    const at = path.lastIndexOf('.'), parent = at < 0 ? '' : path.slice(0, at)
    into.set(parent, [...into.get(parent) ?? [], `${path.slice(at + 1)}: ${JSON.stringify(typeof value === 'string' ? value.slice(0, 400) : value)}`])
    return
  }
  if (Array.isArray(value)) value.forEach((one, at) => leaves(one, `${path}[${at}]`, into, budget))
  else for (const [key, one] of Object.entries(value)) leaves(one, path ? `${path}.${key}` : key, into, budget)
}

function readState(): { tables: string[][][]; state: Record<string, unknown> } {
  const clean = (text: string | null): string => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
  const tables = Array.from(document.querySelectorAll('table, [role="grid"], [role="treegrid"]')).slice(0, 20).map(grid =>
    Array.from(grid.querySelectorAll('tr, [role="row"]')).slice(0, 300)
      .map(row => Array.from(row.querySelectorAll(':scope > th, :scope > td, :scope > [role="gridcell"], :scope > [role="columnheader"], :scope > [role="rowheader"]')).map(cell => clean(cell.textContent)))
      .filter(row => row.some(Boolean)))
    .filter(rows => rows.length)
  let left = 20_000
  const seen = new WeakSet<object>()
  const plain = (value: unknown, depth: number): unknown => {
    if (value === null || typeof value === 'number' || typeof value === 'boolean') return value
    if (typeof value === 'string') return value.slice(0, 400)
    if (typeof value !== 'object' || depth > 7 || left-- <= 0 || seen.has(value) || value instanceof Node || value === window) return undefined
    seen.add(value)
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString()
    if (Array.isArray(value)) return value.slice(0, 300).map(one => plain(one, depth + 1)).filter(one => one !== undefined)
    const kept: Record<string, unknown> = {}
    for (const key of Object.keys(value).slice(0, 300)) {
      const held = Object.getOwnPropertyDescriptor(value, key)
      if (!held || !('value' in held)) continue
      const one = plain(held.value, depth + 1)
      if (one !== undefined) kept[key] = one
    }
    return Object.keys(kept).length ? kept : undefined
  }
  const state: Record<string, unknown> = {}
  for (const script of Array.from(document.querySelectorAll('script[type="application/json"], script[type="application/ld+json"]')).slice(0, 10)) {
    try { state[`embedded ${script.id || Object.keys(state).length + 1}`] = plain(JSON.parse(script.textContent ?? ''), 0) } catch { continue }
  }
  for (const name of Object.keys(window)) {
    const held = Object.getOwnPropertyDescriptor(window, name)
    if (!held || !('value' in held) || !held.writable || typeof held.value !== 'object' || name.startsWith('__')) continue
    const one = plain(held.value, 0)
    if (one !== undefined) state[name] = one
  }
  return { tables, state }
}

export async function pageData(page: Page, find: string): Promise<string> {
  const words = find.toLowerCase().split(/\s+/).filter(Boolean)
  const read = await page.evaluate(readState).catch(() => ({ tables: [], state: {} }))
  const sources: { name: string; groups: Leafs }[] = []
  const budget = { left: 60_000 }
  const add = (name: string, value: unknown): void => { const groups: Leafs = new Map(); leaves(value, '', groups, budget); if (groups.size) sources.push({ name, groups }) }
  read.tables.forEach((rows, at) => {
    const [head, ...body] = rows
    add(`table ${at + 1}`, body.length ? body.map(row => Object.fromEntries(row.map((cell, column) => [head![column] || `column ${column + 1}`, cell]))) : rows)
  })
  for (const response of watched.get(page)?.responses ?? []) try { add(`loaded by ${response.from}`, JSON.parse(response.body)) } catch { continue }
  for (const [name, value] of Object.entries(read.state)) add(`page state ${name}`, value)
  const out: string[] = []
  let used = 0
  for (const source of sources) {
    const groups = [...source.groups].map(([path, lines]) => ({ path, lines, hay: `${path} ${lines.join(' ')}`.toLowerCase() }))
    const hits = words.length ? groups.map(group => ({ group, score: words.filter(word => group.hay.includes(word)).length })).filter(one => one.score).sort((a, b) => b.score - a.score).map(one => one.group) : groups.slice(0, 3)
    if (!hits.length) continue
    const lines = [`${source.name} (${groups.length} records${words.length ? `, ${hits.length} hold the words` : ', the first ones'}):`, ...hits.slice(0, GROUPS).map(group => `${group.path || '.'} { ${group.lines.join(', ')} }`)]
    for (const line of lines) {
      if (used + line.length > DATA_CAP) return [...out, '[more data left out: ask for narrower words]'].join('\n')
      out.push(line)
      used += line.length + 1
    }
  }
  return out.join('\n')
}
