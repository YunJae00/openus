import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { BotProfile, ListRow, MemoryView } from 'core'

const held = vi.hoisted(() => ({ states: [] as unknown[] }))
vi.mock('react', async real => {
  const react = await real<typeof import('react')>()
  return { ...react, useState: (start: unknown) => held.states.length ? [held.states.shift(), () => undefined] : react.useState(start) }
})
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, botProfile: async () => null, botMemory: async () => null } }))
const { BotPanel, botPanel, libraryGroups, libraryItems, routineState, routineWhen } = await import('../src/renderer/src/list/BotAbout.js')
const { ProfileSheet } = await import('../src/renderer/src/list/Sheets.js')

const about: BotProfile = {
  facts: ['Glazes twice before firing', 'Wraps parcels in newspaper'],
  routines: [
    { what: 'Log the kiln heat', schedule: { days: [2, 4], hour: 7, minute: 30 }, last: { at: new Date(2026, 10, 3, 7, 31).toISOString(), state: 'failed' } },
    { what: 'Collect new orders', schedule: { days: [1, 2, 3, 4, 5], hour: 18, minute: 0 }, paused: true },
    { what: 'Read the clay supplier list', schedule: { days: [0, 1, 2, 3, 4, 5, 6], hour: 9, minute: 0, every: 30 } },
    { what: 'Sort new invoices' },
  ],
  files: [{ name: 'quote.docx', href: 'out-3-quote.docx' }, { name: 'stock.xlsx', href: 'out-2-stock.xlsx' }],
}
const row = { kind: 'bot', room: 'potter', name: 'Potter', role: 'Runs the kiln', primary: false } as unknown as ListRow
const editable = /<(input|textarea|select)\b|contenteditable/

it('a routine reads when it runs, whether it is paused and how its last run ended, in plain words', () => {
  expect(about.routines.map(routineWhen)).toEqual(['Every Tue, Thu at 7:30 AM', 'Weekdays at 6:00 PM', 'Every day at 9:00 AM, every 30 min', 'When something new appears'])
  expect(routineWhen({ what: 'Ship the vase', schedule: { days: [], hour: 15, minute: 5, on: '2026-12-24' } })).toBe('December 24 at 3:05 PM')
  expect(about.routines.map(routineState)).toEqual([expect.stringMatching(/^Last .+, not finished$/), 'Paused', '', ''])
})

const panel = (states: unknown[], props: Partial<Parameters<typeof BotPanel>[0]> = {}) => {
  held.states = states
  return renderToStaticMarkup(createElement(BotPanel, { row, messages: [], mode: 'docked', onClose: () => undefined, onFile: () => undefined, ...props }))
}
const items = (html: string, id: string) => [...(html.split(`data-testid="${id}"`)[1]!.split('</section>')[0]!.matchAll(/<li[^>]*>(.*?)<\/li>/g))].map(one => one[1]!.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').replace(/^\||\|$/g, ''))
const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const thread = [
  { role: 'user', text: 'see these', at: '2026-11-02T09:00:00', attachments: [`${UUID}-kiln.png`, `${UUID}-orders.csv`] },
  { role: 'assistant', text: `Here it is.\n\n[glaze-notes.md](engram-artifact:${UUID}-glaze-notes.md)\n\nFrom [Clay supplier prices](https://clay.example/prices).`, at: '2026-11-02T09:01:00' },
  { role: 'assistant', text: `Updated.\n\n[glaze-notes.md](engram-artifact:${UUID}-glaze-notes.md) and [Kiln safety sheet](https://kiln.example/safety)`, at: '2026-11-05T14:00:00' },
] as const

it('the activity tab shows who the bot is, its screen, its routines and what it remembers, with no line of its last message and nothing to edit', () => {
  const html = panel([about, 'activity'], { row: { ...row, line: 'Sorry, I ran out of time' } as ListRow })
  expect(html).toContain('<h2 data-testid="profile-name">Potter</h2>')
  expect(html).toContain('<p class="profile-note" data-testid="profile-role">Runs the kiln</p>')
  expect(html).not.toContain('ran out of time')
  expect(html, 'the panel sits beside that bot\'s chat, so it has no button that only opens the chat').not.toContain('profile-chat')
  expect([...html.matchAll(/role="tab"[^>]*>([^<]+)</g)].map(one => one[1])).toEqual(['Activity', 'Library', 'Memory'])
  expect(html).toContain('data-testid="panel-tab-activity" aria-selected="true"')
  expect(items(html, 'profile-facts')).toEqual(['Glazes twice before firing', 'Wraps parcels in newspaper'])
  expect(items(html, 'profile-routines')).toEqual([
    expect.stringMatching(/^Log the kiln heat\|Every Tue, Thu at 7:30 AM · Last .+, not finished$/),
    'Collect new orders|Weekdays at 6:00 PM · Paused',
    'Read the clay supplier list|Every day at 9:00 AM, every 30 min',
    'Sort new invoices|When something new appears',
  ])
  expect(html.split('data-testid="profile-screen"')[1]).toContain('Not using a screen right now.')
  expect(html).not.toMatch(editable)
  expect(html).not.toContain('bot-rename')
  expect(html.match(/<button/g)).toHaveLength(4)
  const working = panel([about, 'activity'], { screen: createElement('figure', { 'data-testid': 'preview-card' }) })
  expect(working.split('data-testid="profile-screen"')[1]).toContain('data-testid="preview-card"')
  expect(working).not.toContain('Not using a screen right now.')
})

it('the library lists what was sent and made in the chat by date, newest first, one row per file, and filters by name and by kind', () => {
  const all = libraryItems(thread)
  expect(all.map(one => [one.kind, one.name, one.from])).toEqual([
    ['page', 'Kiln safety sheet', 'web'], ['file', 'glaze-notes.md', 'made'], ['page', 'Clay supplier prices', 'web'], ['file', 'orders.csv', 'sent'], ['image', 'kiln.png', 'sent'],
  ])
  expect(libraryGroups(all, '', 'all').map(group => [group.date, group.items.length])).toEqual([['November 5, 2026', 2], ['November 2, 2026', 3]])
  expect(libraryGroups(all, 'KILN', 'all').flatMap(group => group.items.map(one => one.name))).toEqual(['Kiln safety sheet', 'kiln.png'])
  expect(libraryGroups(all, '', 'image').flatMap(group => group.items.map(one => one.name))).toEqual(['kiln.png'])
  expect(libraryGroups(all, 'glaze', 'page')).toEqual([])
  const html = panel([about, 'library', '', 'all', null], { messages: thread })
  expect(html).toContain('<input type="search" data-testid="library-search"')
  expect([...html.matchAll(/data-testid="library-kind-(\w+)" aria-pressed="(\w+)"/g)].map(one => [one[1], one[2]])).toEqual([['all', 'true'], ['file', 'false'], ['image', 'false'], ['page', 'false']])
  expect([...html.matchAll(/data-testid="library-group"><h3>([^<]+)</g)].map(one => one[1])).toEqual(['November 5, 2026', 'November 2, 2026'])
  expect(html).toContain('<a class="profile-file" href="https://kiln.example/safety" target="_blank" rel="noopener noreferrer">')
  expect(items(html, 'profile-files')).toEqual(['quote.docx', 'stock.xlsx'])
  expect(html).not.toContain('out-')
  expect(html).not.toContain('data-testid="profile-facts"')
  const found = panel([about, 'library', 'stock', 'file', null], { messages: thread })
  expect(found).not.toContain('data-testid="library-group"')
  expect(items(found, 'profile-files')).toEqual(['stock.xlsx'])
})

const memory: MemoryView = {
  facts: [
    { id: 'f-1', text: 'Answers in short lines', kind: 'how', at: '2026-11-02T09:00:00.000Z', shared: true },
    { id: 'f-2', text: 'Fires the kiln on Thursdays', kind: 'project', at: '2026-11-01T09:00:00.000Z', shared: false },
    { id: 'f-3', text: 'Packed the autumn orders', kind: 'done', at: '2026-10-30T09:00:00.000Z', shared: false },
  ],
  history: [
    { id: 'c-3', at: '2026-11-03T09:00:00.000Z', by: 'owner', before: { text: 'Sells at the harbour', kind: 'profile' }, shared: true, undoable: true },
    { id: 'c-2', at: '2026-11-02T10:00:00.000Z', by: 'owner', before: { text: 'Answers in long lines', kind: 'how' }, after: { text: 'Answers in short lines', kind: 'how' }, shared: true, undoable: true },
    { id: 'c-1', at: '2026-11-01T09:00:00.000Z', by: 'bot', after: { text: 'Fires the kiln on Wednesdays', kind: 'project' }, shared: false, undoable: false },
    { id: 'c-0', at: '2026-10-31T09:00:00.000Z', by: 'bot', after: { text: 'Sells at the harbour', kind: 'profile' }, shared: true, undoable: false },
  ],
}

it('the memory tab lists every kept line by kind with edit and delete on each, marks the lines every bot shares, and turns one line into a field while it is edited', () => {
  const html = panel([about, 'memory', memory, 'facts', null])
  expect(html).toContain('data-testid="panel-tab-memory" aria-selected="true"')
  expect([...html.matchAll(/data-testid="memory-(how|profile|project|done)"><h3>([^<]+)</g)].map(one => [one[1], one[2]])).toEqual([['how', 'How you want things done'], ['project', 'Ongoing work'], ['done', 'Finished jobs']])
  expect(items(html, 'memory-how')).toEqual(['Answers in short lines|All bots'])
  expect(items(html, 'memory-project')).toEqual(['Fires the kiln on Thursdays'])
  expect(html.match(/data-testid="memory-edit"/g)).toHaveLength(3)
  expect(html.match(/data-testid="memory-delete"/g)).toHaveLength(3)
  expect(html).not.toMatch(editable)
  expect(html).not.toMatch(/f-[123]|c-[123]/)
  const edited = panel([about, 'memory', memory, 'facts', { id: 'f-2', text: 'Fires the kiln on Fridays', refused: 'same' }])
  expect(edited).toMatch(/<textarea class="memory-field" data-testid="memory-field"[^>]*aria-invalid="true"[^>]*>Fires the kiln on Fridays<\/textarea>/)
  expect(edited).toContain('data-testid="memory-refused">That is already remembered.</span>')
  expect(edited.match(/<textarea/g)).toHaveLength(1)
  expect(edited.match(/data-testid="memory-edit"/g)).toHaveLength(2)
  expect(panel([about, 'memory', { facts: [], history: [] }, 'facts', null])).toContain('data-testid="memory-none">Nothing yet.</p>')
})

it('the history shows each change newest first with who made it, what it was before and after, and undo only where it can still be undone', () => {
  const html = panel([about, 'memory', memory, 'history', null])
  expect(items(html, 'memory-history')).toEqual([
    expect.stringMatching(/^.+ · Me · Deleted\|Sells at the harbour$/),
    expect.stringMatching(/^.+ · Me · Edited\|Answers in long lines\|Answers in short lines$/),
    expect.stringMatching(/^.+ · Potter · Added\|Fires the kiln on Wednesdays$/),
    expect.stringMatching(/^.+ · A bot · Added\|Sells at the harbour$/),
  ])
  expect(html.match(/data-testid="memory-undo"/g)).toHaveLength(2)
  expect(html.split('Fires the kiln on Wednesdays')[1]).not.toContain('memory-undo')
  expect(html).toContain('<span class="memory-before" data-testid="memory-before">Answers in long lines</span>')
  expect(panel([about, 'memory', { facts: [], history: [] }, 'history', null])).toContain('Nothing has changed yet.')
})

it('with nothing kept each part says so, and the sheet left for a friend\'s bot has no field, only the chat button and close', () => {
  const none = { facts: [], routines: [], files: [] }
  expect(panel([none, 'activity']).match(/Nothing yet\./g)).toHaveLength(2)
  expect(panel([none, 'library', '', 'all', null]).match(/Nothing yet\./g)).toHaveLength(1)
  const sheet = renderToStaticMarkup(createElement(ProfileSheet, { row, onClose: () => undefined, onChat: () => undefined }))
  expect(sheet).toContain('<h2 data-testid="profile-name">Potter</h2>')
  expect(sheet).not.toMatch(editable)
  expect(sheet).not.toContain('bot-rename')
  expect(sheet.match(/<button/g)).toHaveLength(2)
  expect(renderToStaticMarkup(createElement(ProfileSheet, { row, onClose: () => undefined })), 'opened from the room\'s own head it has no chat button').not.toContain('profile-chat')
})

it('a file in the library opens the way an answer card opens it, the popup is gone for my own bots, and the name is changed only where a new bot is named', () => {
  const source = readFileSync(new URL('../src/renderer/src/list/BotAbout.tsx', import.meta.url), 'utf8')
  const sheets = readFileSync(new URL('../src/renderer/src/list/Sheets.tsx', import.meta.url), 'utf8')
  const room = readFileSync(new URL('../src/renderer/src/views/RoomView.tsx', import.meta.url), 'utf8')
  const list = readFileSync(new URL('../src/renderer/src/list/ListWindow.tsx', import.meta.url), 'utf8')
  expect(source).toContain('onClick={() => onFile(file.href)}')
  expect(room).toContain('onFile={href => { openFile(room, href); closeAbout() }}')
  expect(room).toContain("const open = (event: Event) => openFile(room, String((event as CustomEvent<string>).detail))")
  expect(room).toContain("row?.kind !== 'bot' ? setProfile(true)")
  expect(list).toContain("if (row.kind !== 'bot') return setSheet(row); botPanel.open(row.room); onPick(row.room)")
  expect(sheets).not.toContain('BotAbout')
  expect(sheets).not.toContain('BotName')
  for (const text of [source, sheets, readFileSync(new URL('../src/renderer/src/list.css', import.meta.url), 'utf8')]) expect(text).not.toContain('profile-last')
})

it('the panel is asked for by room, so the window that shows that room opens it, once, and every listener hears it', () => {
  const kept = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) })
  vi.stubGlobal('window', new EventTarget())
  let heard = 0
  const off = botPanel.subscribe(() => { heard++ })
  botPanel.open('potter')
  botPanel.take('baker')
  expect([botPanel.shown('potter'), botPanel.shown('baker')]).toEqual([false, false])
  botPanel.take('potter')
  expect([botPanel.shown('potter'), kept.size]).toEqual([true, 0])
  botPanel.close('potter')
  botPanel.take('potter')
  off()
  expect([botPanel.shown('potter'), heard]).toEqual([false, 2])
  vi.unstubAllGlobals()
})

it('a stored file and its decoded chat link occupy one dated row even with spaces in the name', () => {
  const name = '가을 산책.md'
  const file = { name, href: encodeURIComponent(`${UUID}-${name}`) }
  const html = panel([{ ...about, files: [file] }, 'library', '', 'all', null], { messages: [{ role: 'assistant', text: '', files: [file], at: '2026-11-01T10:00:00' }] })
  expect(items(html, 'library-group')).toEqual([name])
  expect(html).not.toContain('data-testid="profile-files"')
})
