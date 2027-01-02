import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { addFacts, applyKinds, forgetBotMemory, forgetFactText, loadBotMemory, memoryJournal, recordFacts, rewriteFact, undoable, undoMemoryChange } from '../src/bot-memory.js'
import type { VaultPaths } from '../src/vault.js'

async function tempPaths(): Promise<VaultPaths> {
  const root = await mkdtemp(join(tmpdir(), 'engram-journal-'))
  return { root, workspace: root, cache: join(root, '.engram') } as unknown as VaultPaths
}
const BOT = 'bot-potter'
const shape = (paths: VaultPaths) => memoryJournal(paths, BOT).then(all => all.map(one => [one.by, one.before?.text, one.after?.text]))

it('every write path leaves one entry with before, after, time and who made it', async () => {
  const paths = await tempPaths()
  await recordFacts(paths, BOT, ['Fires the kiln on Thursdays', { text: 'Ships with the green courier', kind: 'how' }], new Date('2026-09-01T08:00:00Z'))
  await recordFacts(paths, BOT, ['Fires the kiln on Thursdays'])
  const [kiln, courier] = (await loadBotMemory(paths, BOT)).facts
  await applyKinds(paths, BOT, new Map([[kiln!.id, 'project' as const]]))
  expect(await rewriteFact(paths, BOT, courier!.id, 'Ships with the blue courier')).toEqual({ before: 'Ships with the green courier', after: 'Ships with the blue courier' })
  await forgetFactText(paths, BOT, 'Fires the kiln on Thursdays')
  await addFacts(paths, BOT, [{ id: 'moved-1', text: 'Sells at the Sunday market', at: '2026-01-01T00:00:00.000Z', touchedAt: '2026-01-01T00:00:00.000Z' }, { id: 'broken' }])
  expect(await shape(paths)).toEqual([
    ['bot', undefined, 'Fires the kiln on Thursdays'],
    ['bot', undefined, 'Ships with the green courier'],
    ['bot', 'Fires the kiln on Thursdays', 'Fires the kiln on Thursdays'],
    ['owner', 'Ships with the green courier', 'Ships with the blue courier'],
    ['bot', 'Fires the kiln on Thursdays', undefined],
    ['bot', undefined, 'Sells at the Sunday market'],
  ])
  const journal = await memoryJournal(paths, BOT)
  expect(journal[0]!.at).toBe('2026-09-01T08:00:00.000Z')
  expect([journal[2]!.before!.kind, journal[2]!.after!.kind]).toEqual([undefined, 'project'])
  expect(new Set(journal.map(one => one.id)).size).toBe(journal.length)
})

it('a refused rewrite changes nothing and records nothing', async () => {
  const paths = await tempPaths()
  await recordFacts(paths, BOT, ['Glazes twice', 'Packs in straw'])
  const before = await loadBotMemory(paths, BOT), [glaze] = before.facts
  expect(await rewriteFact(paths, BOT, 'nobody', 'x')).toBe('gone')
  expect(await rewriteFact(paths, BOT, glaze!.id, '   ')).toBe('empty')
  expect(await rewriteFact(paths, BOT, glaze!.id, 'packs in straw.')).toBe('same')
  expect(await rewriteFact(paths, BOT, glaze!.id, 'The shop password is kiln-4417')).toBe('secret')
  expect(await loadBotMemory(paths, BOT)).toEqual(before)
  expect(await memoryJournal(paths, BOT)).toHaveLength(2)
})

it('undoing an edit, a delete and an add each puts the memory back exactly as it was, and is itself recorded and can be undone', async () => {
  const paths = await tempPaths()
  await recordFacts(paths, BOT, ['Opens at ten', 'Closed on Mondays', 'Takes card only'])
  const start = (await loadBotMemory(paths, BOT)).facts
  const last = async () => (await memoryJournal(paths, BOT)).at(-1)!

  await rewriteFact(paths, BOT, start[1]!.id, 'Closed on Tuesdays')
  const edit = await last()
  expect((await undoMemoryChange(paths, BOT, edit.id))?.id).toBe(edit.id)
  expect((await loadBotMemory(paths, BOT)).facts).toEqual(start)
  expect([(await last()).by, (await last()).before?.text, (await last()).after?.text]).toEqual(['owner', 'Closed on Tuesdays', 'Closed on Mondays'])

  await forgetFactText(paths, BOT, 'Closed on Mondays', 'owner')
  const gone = await last()
  expect((await loadBotMemory(paths, BOT)).facts.map(fact => fact.text)).toEqual(['Opens at ten', 'Takes card only'])
  await undoMemoryChange(paths, BOT, gone.id)
  expect((await loadBotMemory(paths, BOT)).facts, 'a deleted line comes back whole, in its old place').toEqual(start)

  const redo = await last()
  await undoMemoryChange(paths, BOT, redo.id)
  expect((await loadBotMemory(paths, BOT)).facts.map(fact => fact.text)).toEqual(['Opens at ten', 'Takes card only'])
  await undoMemoryChange(paths, BOT, gone.id)

  await recordFacts(paths, BOT, ['Has a cat called Miso'])
  await undoMemoryChange(paths, BOT, (await last()).id)
  expect((await loadBotMemory(paths, BOT)).facts).toEqual(start)
})

it('a change that no longer matches the memory cannot be undone', async () => {
  const paths = await tempPaths()
  await recordFacts(paths, BOT, ['Likes oolong'])
  const [tea] = (await loadBotMemory(paths, BOT)).facts
  await rewriteFact(paths, BOT, tea!.id, 'Likes sencha')
  const first = (await memoryJournal(paths, BOT)).at(-1)!
  await rewriteFact(paths, BOT, tea!.id, 'Likes hojicha')
  expect(undoable((await loadBotMemory(paths, BOT)).facts, first)).toBe(false)
  expect(await undoMemoryChange(paths, BOT, first.id)).toBeUndefined()
  expect(await undoMemoryChange(paths, BOT, 'no-such-change')).toBeUndefined()
  expect((await loadBotMemory(paths, BOT)).facts.map(fact => fact.text)).toEqual(['Likes hojicha'])

  await forgetFactText(paths, BOT, 'Likes hojicha')
  const removed = (await memoryJournal(paths, BOT)).at(-1)!
  await recordFacts(paths, BOT, ['likes hojicha'])
  expect(await undoMemoryChange(paths, BOT, removed.id), 'the same line kept again stands in its place').toBeUndefined()
})

it('writes made at the same time all land, each with its entry', async () => {
  const paths = await tempPaths()
  await recordFacts(paths, BOT, ['Line zero'])
  const [zero] = (await loadBotMemory(paths, BOT)).facts
  await Promise.all([
    ...Array.from({ length: 12 }, (_, n) => recordFacts(paths, BOT, [`Parallel line ${n + 1}`])),
    rewriteFact(paths, BOT, zero!.id, 'Line zero, rewritten'),
    forgetFactText(paths, BOT, 'Parallel line 3', 'owner'),
  ])
  const facts = (await loadBotMemory(paths, BOT)).facts.map(fact => fact.text), journal = await memoryJournal(paths, BOT)
  expect(facts).toHaveLength(12)
  expect(facts).toContain('Line zero, rewritten')
  expect(facts).not.toContain('Parallel line 3')
  expect(journal).toHaveLength(15)
  const replayed = new Map<string, string>()
  for (const one of journal) {
    if (one.after) replayed.set(one.after.id, one.after.text)
    else replayed.delete(one.before!.id)
  }
  expect([...replayed.values()].sort(), 'the history replayed from nothing is the memory').toEqual([...facts].sort())
})

it('a removed bot takes its history with it', async () => {
  const paths = await tempPaths()
  await recordFacts(paths, BOT, ['Keeps bees'])
  await forgetBotMemory(paths, BOT)
  expect(await memoryJournal(paths, BOT)).toEqual([])
  expect((await loadBotMemory(paths, BOT)).facts).toEqual([])
})
