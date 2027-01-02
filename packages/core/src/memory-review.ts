import { factKey, forgetFactText, kindOf, loadBotMemory, memoryJournal, ownKept, PERSON_MEMORY, rewriteFact, undoable, undoMemoryChange, type BotFact, type ChangeBy, type FactKind, type FactRefusal } from './bot-memory.js'
import { loadBots } from './bots.js'
import { syncPersonNote } from './person-note.js'
import type { VaultPaths } from './vault.js'

export type { FactRefusal }
export interface MemoryFact { id: string; text: string; kind: FactKind; at: string; shared: boolean }
export interface MemorySide { text: string; kind: FactKind }
export interface MemoryEntry { id: string; at: string; by: ChangeBy; before?: MemorySide; after?: MemorySide; shared: boolean; undoable: boolean }
export interface MemoryView { facts: MemoryFact[]; history: MemoryEntry[] }

const HISTORY_SHOWN = 100
const holder = (botId: string, shared: boolean): string => shared ? PERSON_MEMORY : botId
const replacedBy = (old: string | undefined, now: string | undefined): string[] => old !== undefined && (now === undefined || factKey(old) !== factKey(now)) ? [old] : []
const side = (fact: BotFact | undefined): MemorySide | undefined => fact && { text: fact.text, kind: kindOf(fact) }

export async function memoryView(paths: VaultPaths, botId: string): Promise<MemoryView | null> {
  if (!(await loadBots(paths)).some(bot => bot.id === botId)) return null
  const facts: MemoryFact[] = [], history: MemoryEntry[] = []
  for (const shared of [false, true]) {
    const file = await loadBotMemory(paths, holder(botId, shared))
    for (const fact of (shared ? file : ownKept(file)).facts) facts.push({ id: fact.id, text: fact.text, kind: kindOf(fact), at: fact.at, shared })
    for (const change of await memoryJournal(paths, holder(botId, shared))) {
      const before = side(change.before), after = side(change.after)
      history.push({ id: change.id, at: change.at, by: change.by, ...(before ? { before } : {}), ...(after ? { after } : {}), shared, undoable: undoable(file.facts, change) })
    }
  }
  return { facts: facts.sort((a, b) => b.at.localeCompare(a.at)), history: history.map((entry, order) => ({ entry, order })).sort((a, b) => b.entry.at.localeCompare(a.entry.at) || b.order - a.order).slice(0, HISTORY_SHOWN).map(one => one.entry) }
}

export async function editMemory(paths: VaultPaths, botId: string, shared: boolean, factId: string, text: string): Promise<FactRefusal | undefined> {
  const done = await rewriteFact(paths, holder(botId, shared), factId, text)
  if (typeof done === 'string') return done
  if (shared && done.before !== done.after) await syncPersonNote(paths, new Date(), replacedBy(done.before, done.after), 'owner')
  return undefined
}

export async function deleteMemory(paths: VaultPaths, botId: string, shared: boolean, factId: string): Promise<void> {
  const fact = (await loadBotMemory(paths, holder(botId, shared))).facts.find(one => one.id === factId)
  if (!fact) return
  await forgetFactText(paths, holder(botId, shared), fact.text, 'owner')
  if (shared) await syncPersonNote(paths, new Date(), [fact.text], 'owner')
}

export async function undoMemory(paths: VaultPaths, botId: string, shared: boolean, changeId: string): Promise<boolean> {
  const change = await undoMemoryChange(paths, holder(botId, shared), changeId)
  if (change && shared) await syncPersonNote(paths, new Date(), replacedBy(change.after?.text, change.before?.text), 'owner')
  return !!change
}
