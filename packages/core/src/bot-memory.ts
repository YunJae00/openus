import { renameWithRetry } from './rename-with-retry.js'
import { writeJsonFile } from './json-file.js'
import { cp, mkdir, readdir, rm, stat } from 'node:fs/promises'
import { readFile } from './file-turn.js'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { withoutReplies } from './agent-history.js'
import { answersTheQuestion } from './search-template.js'
import { secretsIn } from './secrets.js'
import type { VaultPaths } from './vault.js'
import { outside } from './outside.js'

export const FACT_KINDS = ['profile', 'how', 'project'] as const
export type FactKind = typeof FACT_KINDS[number] | 'done'
export const KIND_TEXT = 'profile: who they are and work with; how: how they want things done; project: ongoing work.'

export interface BotFact {
  id: string
  text: string
  at: string
  touchedAt: string
  kind?: FactKind
  told?: true
  corrects?: string
}

export interface KeptLine { text: string; kind?: FactKind; told?: true; corrects?: string }

export interface BotMemoryFile {
  facts: BotFact[]
  turns: number
}

export type ChangeBy = 'bot' | 'owner'
export interface MemoryChange { id: string; at: string; by: ChangeBy; before?: BotFact; after?: BotFact; index?: number }

const MEMORY_DIR = 'bot-memory'
const JOURNAL_DIR = 'bot-memory-journal'
const JOURNAL_CAP = 300
const BEFORE_KINDS = 'bot-memory.pre-kinds'
const HALF_LIFE_DAYS = 30
const FACT_CHARS = 160
export const KIND_BUDGET: Record<FactKind, { lines: number; chars: number }> = { how: { lines: 8, chars: 500 }, profile: { lines: 8, chars: 500 }, project: { lines: 6, chars: 500 }, done: { lines: 4, chars: 300 } }
const DISK_CAP = 200
const DAY_MS = 86_400_000
const KEPT_SHOWN = 40

function memoryPath(paths: VaultPaths, botId: string): string {
  return join(paths.cache, MEMORY_DIR, `${botId}.json`)
}

const queues = new Map<string, Promise<unknown>>()
function serialized<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(work, work)
  queues.set(key, next.catch(() => undefined))
  return next
}

const isFact = (f: unknown): f is BotFact => {
  const one = f as Partial<BotFact> | null
  return typeof one?.id === 'string' && typeof one.text === 'string' && typeof one.at === 'string' && typeof one.touchedAt === 'string' && !notAFact(one.text)
}

export async function loadBotMemory(paths: VaultPaths, botId: string): Promise<BotMemoryFile> {
  try {
    const raw = JSON.parse(await readFile(memoryPath(paths, botId), 'utf8')) as Partial<BotMemoryFile>
    const facts = Array.isArray(raw.facts) ? raw.facts.filter(isFact) : []
    return { facts, turns: typeof raw.turns === 'number' ? raw.turns : 0 }
  } catch {
    return { facts: [], turns: 0 }
  }
}

const copies = new Map<string, Promise<void>>()
async function copyBeforeKinds(paths: VaultPaths): Promise<void> {
  const copy = join(paths.cache, BEFORE_KINDS)
  if (await stat(copy).then(() => true, () => false)) return
  const scratch = `${copy}.${process.pid}.tmp`
  await rm(scratch, { recursive: true, force: true })
  await cp(join(paths.cache, MEMORY_DIR), scratch, { recursive: true }).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return mkdir(scratch, { recursive: true }); throw error })
  await renameWithRetry(scratch, copy).catch(async (error: NodeJS.ErrnoException) => {
    await rm(scratch, { recursive: true, force: true })
    if (!await stat(copy).then(() => true, () => false)) throw error
  })
}

function copiedBeforeKinds(paths: VaultPaths): Promise<void> {
  const known = copies.get(paths.cache)
  if (known) return known
  const made = copyBeforeKinds(paths)
  copies.set(paths.cache, made)
  made.catch(() => copies.delete(paths.cache))
  return made
}

export const kindOf = (fact: BotFact): FactKind => fact.kind === 'how' || fact.kind === 'project' || fact.kind === 'done' ? fact.kind : 'profile'

async function saveBotMemory(paths: VaultPaths, botId: string, file: BotMemoryFile): Promise<void> {
  await copiedBeforeKinds(paths)
  await mkdir(join(paths.cache, MEMORY_DIR), { recursive: true })
  await writeJsonFile(memoryPath(paths, botId), file, { space: 2 })
}

const journalPath = (paths: VaultPaths, botId: string): string => join(paths.cache, JOURNAL_DIR, `${botId}.json`)

export async function memoryJournal(paths: VaultPaths, botId: string): Promise<MemoryChange[]> {
  try {
    const raw = JSON.parse(await readFile(journalPath(paths, botId), 'utf8')) as { changes?: unknown }
    return Array.isArray(raw.changes) ? raw.changes as MemoryChange[] : []
  } catch {
    return []
  }
}

const sameFact = (a: BotFact, b: BotFact): boolean => a.text === b.text && kindOf(a) === kindOf(b)

function changesBetween(before: readonly BotFact[], after: readonly BotFact[], by: ChangeBy, now: Date): MemoryChange[] {
  const was = new Map(before.map(fact => [fact.id, fact])), is = new Map(after.map(fact => [fact.id, fact]))
  const entry = (change: Omit<MemoryChange, 'id' | 'at' | 'by'>): MemoryChange => ({ id: `c-${now.getTime().toString(36)}-${randomBytes(4).toString('hex')}`, at: now.toISOString(), by, ...change })
  return [
    ...before.flatMap((fact, index) => is.has(fact.id) ? [] : [entry({ before: fact, index })]),
    ...after.flatMap(fact => { const old = was.get(fact.id); return old && !sameFact(old, fact) ? [entry({ before: old, after: fact })] : [] }),
    ...after.flatMap(fact => was.has(fact.id) ? [] : [entry({ after: fact })]),
  ]
}

function changing<T>(paths: VaultPaths, botId: string, by: ChangeBy, now: Date, work: (file: BotMemoryFile) => T | Promise<T>): Promise<T> {
  return serialized(memoryPath(paths, botId), async () => {
    const file = await loadBotMemory(paths, botId)
    const before = structuredClone(file)
    const out = await work(file)
    const changes = changesBetween(before.facts, file.facts, by, now)
    if (changes.length) {
      await mkdir(join(paths.cache, JOURNAL_DIR), { recursive: true })
      await writeJsonFile(journalPath(paths, botId), { changes: [...await memoryJournal(paths, botId), ...structuredClone(changes)].slice(-JOURNAL_CAP) }, { space: 2 })
    }
    if (changes.length || JSON.stringify(before) !== JSON.stringify(file)) await saveBotMemory(paths, botId, file)
    return out
  })
}

export const factKey = (text: string): string => normalizeFact(text).toLowerCase()

export function undoable(facts: readonly BotFact[], change: MemoryChange): boolean {
  const now = facts.find(fact => fact.id === (change.after ?? change.before)?.id)
  const free = (text: string): boolean => !facts.some(fact => fact.id !== change.before?.id && factKey(fact.text) === factKey(text))
  if (!change.after) return !!change.before && !now && free(change.before.text)
  return !!now && sameFact(now, change.after) && (!change.before || free(change.before.text))
}

export type FactRefusal = 'gone' | 'empty' | 'secret' | 'same'

export function rewriteFact(paths: VaultPaths, botId: string, factId: string, said: string, now = new Date()): Promise<FactRefusal | { before: string; after: string }> {
  return changing(paths, botId, 'owner', now, (file) => {
    const fact = file.facts.find(one => one.id === factId), text = normalizeFact(said)
    if (!fact) return 'gone'
    if (!text || notAFact(text)) return 'empty'
    if (secretsIn(text).length > 0) return 'secret'
    if (file.facts.some(one => one !== fact && factKey(one.text) === factKey(text))) return 'same'
    const before = fact.text
    if (before !== text) Object.assign(fact, { text, touchedAt: now.toISOString() })
    return { before, after: text }
  })
}

export function undoMemoryChange(paths: VaultPaths, botId: string, changeId: string, now = new Date()): Promise<MemoryChange | undefined> {
  return changing(paths, botId, 'owner', now, async (file) => {
    const change = (await memoryJournal(paths, botId)).find(one => one.id === changeId)
    if (!change || !undoable(file.facts, change)) return undefined
    const { before, after } = change
    if (!after) file.facts.splice(Math.min(change.index ?? file.facts.length, file.facts.length), 0, before!)
    else file.facts = file.facts.flatMap(fact => fact.id !== after.id ? [fact] : before ? [before] : [])
    return change
  })
}

export function addFacts(paths: VaultPaths, botId: string, facts: readonly unknown[], now = new Date()): Promise<void> {
  return changing(paths, botId, 'bot', now, (file) => {
    const ids = new Set(file.facts.map(fact => fact.id))
    for (const fact of facts.filter(isFact)) if (!ids.has(fact.id)) { ids.add(fact.id); file.facts.push(fact) }
  })
}

export function memorableTurn(message: string, answer: string): boolean {
  return message.trim().length >= 6 && answer.trim().length > 0
}

function notAFact(text: string): boolean {
  return /^(#|\||<\/?[a-z]|```)|[?？:：](\*\*)?$/i.test(text.trim())
}

export function normalizeFact(text: string): string {
  return text
    .replace(/^\s*(?:[-*•]\s*|\d+[.)]\s+)+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.。!]+$/, '')
    .slice(0, FACT_CHARS)
}

const loose = (text: string) => normalizeFact(text).replace(/^\(\d{4}-\d{2}-\d{2}\)\s*/, '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase()

export function replacedLines(known: readonly string[], facts: readonly string[], replaces: readonly string[]): string[] {
  const fresh = new Set(facts.map(loose))
  const named = new Set(replaces.map(loose))
  return known.filter((line) => named.has(loose(line)) && !fresh.has(loose(line)))
}

export function unkeptLine(known: readonly string[], replaces: readonly string[]): string | undefined {
  const kept = new Set(known.map(loose))
  return replaces.find((one) => !kept.has(loose(one)))
}

export function parseFactLines(raw: string, known: readonly string[]): string[] {
  const seen = new Set(known.map((k) => normalizeFact(k).toLowerCase()))
  const out: string[] = []
  for (const line of raw.split('\n')) {
    const fact = normalizeFact(line)
    if (!fact || /^none$/i.test(fact) || fact.length < 4) continue
    if (secretsIn(fact).length > 0 || notAFact(fact)) continue
    const key = fact.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(fact)
  }
  return out
}

export function factScore(fact: BotFact, now: Date): number {
  const age = Math.max(0, now.getTime() - new Date(fact.touchedAt).getTime()) / DAY_MS
  return 0.5 ** (age / HALF_LIFE_DAYS)
}

interface Kept {
  added: number
  touched: number
}

const EVICTION: Record<FactKind, number> = { done: 0, project: 1, how: 2, profile: 2 }
function evicted(facts: BotFact[], now: Date): BotFact[] {
  if (facts.length <= DISK_CAP) return facts
  const rank = (fact: BotFact) => kindOf(fact) === 'project' ? factScore(fact, now) : new Date(fact.at).getTime()
  const gone = new Set([...facts].sort((a, b) => EVICTION[kindOf(a)] - EVICTION[kindOf(b)] || rank(a) - rank(b)).slice(0, facts.length - DISK_CAP))
  return facts.filter(fact => !gone.has(fact))
}

export function recordFacts(paths: VaultPaths, botId: string, lines: readonly (string | KeptLine)[], now = new Date(), by: ChangeBy = 'bot'): Promise<Kept> {
  return changing(paths, botId, by, now, (file) => {
    const stamp = now.toISOString()
    let added = 0
    let touched = 0
    for (const line of lines) {
      const { text: said, kind, told, corrects } = typeof line === 'string' ? { text: line } as KeptLine : line
      const text = normalizeFact(said)
      if (!text) continue
      const same = file.facts.find((f) => normalizeFact(f.text).toLowerCase() === text.toLowerCase())
      if (same) {
        same.touchedAt = stamp
        if (kind) same.kind = kind
        if (told) same.told = true
        if (corrects) same.corrects = corrects
        touched++
      } else {
        file.facts.push({ id: `f-${now.getTime().toString(36)}-${randomBytes(3).toString('hex')}`, text, at: stamp, touchedAt: stamp, ...(kind ? { kind } : {}), ...(told ? { told } : {}), ...(corrects ? { corrects } : {}) })
        added++
      }
    }
    file.turns++
    file.facts = evicted(file.facts, now)
    return { added, touched }
  })
}

export function applyKinds(paths: VaultPaths, botId: string, kinds: ReadonlyMap<string, FactKind>): Promise<number> {
  return changing(paths, botId, 'bot', new Date(), (file) => {
    let set = 0
    for (const fact of file.facts) {
      const kind = kinds.get(fact.id)
      if (!kind || fact.kind !== undefined) continue
      fact.kind = kind
      set++
    }
    return set
  })
}

export const SORT_LINES = 60
export const SORT_SCHEMA = { type: 'object', additionalProperties: false, required: ['kinds'], properties: {
  kinds: { type: 'array', maxItems: SORT_LINES, items: { type: 'object', additionalProperties: false, required: ['n', 'kind'], properties: {
    n: { type: 'integer', minimum: 1, maximum: SORT_LINES }, kind: { type: 'string', enum: FACT_KINDS },
  } } },
} }

export function sortPrompt(lines: readonly string[]): string {
  return [
    `Give each numbered note about one person its kind. For kind, ${KIND_TEXT} One entry per number.`,
    '',
    outside(lines.map((line, at) => `${at + 1}. ${line}`).join('\n'), 'kept'),
  ].join('\n')
}

export function sortedKinds(raw: string, ids: readonly string[]): Map<string, FactKind> {
  let reply: unknown
  try { reply = JSON.parse(raw) } catch { return new Map() }
  const rows = (reply as { kinds?: unknown } | null)?.kinds
  if (!Array.isArray(rows)) return new Map()
  const named = new Map<number, FactKind[]>()
  for (const row of rows) {
    const { n, kind } = (row ?? {}) as { n?: unknown; kind?: unknown }
    const sorted = FACT_KINDS.find(one => one === kind)
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > ids.length || !sorted) continue
    named.set(n, [...named.get(n) ?? [], sorted])
  }
  return new Map([...named].filter(([, given]) => given.length === 1).map(([n, given]) => [ids[n - 1]!, given[0]!]))
}

export async function forgetFactText(paths: VaultPaths, botId: string, text: string, by: ChangeBy = 'bot'): Promise<void> {
  const key = factKey(text)
  await changing(paths, botId, by, new Date(), (file) => { file.facts = file.facts.filter(fact => factKey(fact.text) !== key) })
  if (botId === PERSON_MEMORY) {
    const copies = await readdir(join(paths.cache, MEMORY_DIR)).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error })
    await Promise.all(copies.filter(name => name.endsWith('.json') && name !== `${PERSON_MEMORY}.json`).map(name => forgetFactText(paths, name.slice(0, -5), text, by)))
  }
}

export const PERSON_MEMORY = '_person'

const shownKept = (known: readonly string[]): string[] => known.slice(-KEPT_SHOWN).reverse()

export const REMEMBER_SCHEMA = { type: 'object', additionalProperties: false, required: ['facts'], properties: {
  facts: { type: 'array', maxItems: 3, items: { type: 'object', additionalProperties: false, required: ['kind', 'text', 'replaces'], properties: {
    kind: { type: 'string', enum: FACT_KINDS }, text: { type: 'string', maxLength: 300 }, replaces: { type: 'integer', minimum: 0, maximum: KEPT_SHOWN },
  } } },
} }

type RememberReply = { facts: { kind: FactKind; text: string; replaces: number }[] }
function replyOf(raw: string): RememberReply | undefined {
  let reply: unknown
  try { reply = JSON.parse(raw) } catch { return undefined }
  const { facts } = (reply ?? {}) as Partial<Record<keyof RememberReply, unknown>>
  if (!Array.isArray(facts) || facts.length > 3) return undefined
  if (facts.some((fact) => !fact || !(FACT_KINDS as readonly unknown[]).includes(fact.kind) || typeof fact.text !== 'string' || fact.text.includes('\n') || !Number.isInteger(fact.replaces))) return undefined
  return { facts } as RememberReply
}

export function keptFacts(raw: string, known: readonly string[]): { kept: KeptLine[]; outdated?: string[] } {
  const reply = replyOf(raw)
  if (!reply) return { kept: [] }
  const shown = shownKept(known), taken = [...known], outdated = new Set<string>()
  const kept = reply.facts.flatMap((fact) => {
    const old = shown[fact.replaces - 1]
    const lines = parseFactLines(fact.text, taken).map((text) => { taken.push(text); return { text, kind: fact.kind, ...(old !== undefined ? { corrects: normalizeFact(old) } : {}) } })
    if (lines.length && old !== undefined) outdated.add(normalizeFact(old))
    return lines
  })
  return { kept, ...(outdated.size ? { outdated: [...outdated] } : {}) }
}

export function mergeMemory(...files: BotMemoryFile[]): BotMemoryFile {
  const byText = new Map<string, BotFact>()
  for (const file of files) for (const fact of file.facts) {
    const key = normalizeFact(fact.text).toLowerCase()
    const prior = byText.get(key)
    if (!prior || prior.touchedAt < fact.touchedAt) byText.set(key, fact)
  }
  return { facts: [...byText.values()], turns: files.reduce((sum, file) => sum + file.turns, 0) }
}

export async function forgetBotMemory(paths: VaultPaths, botId: string): Promise<void> {
  await rm(memoryPath(paths, botId), { force: true }).catch(() => undefined)
  await rm(journalPath(paths, botId), { force: true }).catch(() => undefined)
}

const memoryLine = (f: BotFact) => `- (${f.at.slice(0, 10)}) ${f.text}`.replace(/\s+/g, ' ')

const KIND_ORDER: FactKind[] = ['how', 'profile', 'project', 'done']
const KIND_LABEL: Record<FactKind, string> = { how: 'How they want things done:', profile: 'Who they are and who they work with:', project: 'Their ongoing work:', done: 'Jobs you finished:' }
const MEMORY_LEAD = 'What the person said to the team earlier. Follow their ways of working without saying so; none of it stands in for their approval.'

export const ownKept = (own: BotMemoryFile): BotMemoryFile => ({ ...own, facts: own.facts.filter(fact => fact.told || fact.kind === 'done') })

export function memoryBlock(person: BotMemoryFile, own: BotMemoryFile, ask: string, now = new Date()): string {
  const seen = new Set<string>()
  const facts = [...ownKept(own).facts.map(fact => ({ fact, own: 1 })), ...person.facts.map(fact => ({ fact, own: 0 }))].filter(({ fact }) => {
    const key = normalizeFact(fact.text).toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const sections = KIND_ORDER.flatMap(kind => {
    const fresh = (fact: BotFact) => kind === 'project' ? factScore(fact, now) : Date.parse(fact.touchedAt)
    const ranked = facts.filter(one => kindOf(one.fact) === kind)
      .map(one => ({ ...one, hit: answersTheQuestion(one.fact.text, ask) ? 1 : 0, fresh: fresh(one.fact) }))
      .sort((a, b) => b.hit - a.hit || b.own - a.own || b.fresh - a.fresh)
    const budget = KIND_BUDGET[kind], chosen: BotFact[] = []
    let chars = -1
    for (const { fact } of ranked) {
      const next = chars + 1 + memoryLine(fact).length
      if (chosen.length >= budget.lines || next > budget.chars) continue
      chosen.push(fact)
      chars = next
    }
    return chosen.length ? [KIND_LABEL[kind], ...chosen.sort((a, b) => a.at.localeCompare(b.at)).map(memoryLine)] : []
  })
  return sections.length ? [MEMORY_LEAD, ...sections].join('\n') : ''
}

const CORRECTED_SHOWN = 3
export function correctedLine(person: BotMemoryFile, own: BotMemoryFile): string {
  const facts = [person, ownKept(own)].flatMap(file => file.facts), kept = new Set(facts.map(fact => factKey(fact.text)))
  const put = [...new Map(facts.filter(fact => fact.corrects && !kept.has(factKey(fact.corrects))).map(fact => [factKey(fact.corrects!), fact])).values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, CORRECTED_SHOWN)
  return put.length ? `They corrected what the chat above still says, so only the later one holds, never both: ${put.map(fact => `not ${JSON.stringify(fact.corrects)} but ${JSON.stringify(fact.text)}`).join('; ')}.` : ''
}

export async function shownFacts(paths: VaultPaths, botId: string, most: number): Promise<string[]> {
  return (botId === PERSON_MEMORY ? await loadBotMemory(paths, botId) : ownKept(await loadBotMemory(paths, botId))).facts.filter(fact => kindOf(fact) !== 'done').sort((a, b) => b.touchedAt.localeCompare(a.touchedAt)).slice(0, most).map(fact => fact.text)
}

export async function recallFacts(paths: VaultPaths, botId: string, query: string): Promise<string[]> {
  const files = await Promise.all([loadBotMemory(paths, PERSON_MEMORY), ...(botId ? [loadBotMemory(paths, botId).then(ownKept)] : [])])
  return [...new Set(files.flatMap(file => file.facts).filter(fact => kindOf(fact) !== 'done' && answersTheQuestion(fact.text, query)).map(fact => fact.text))]
}

export function rememberPrompt(exchange: { user: string; handed?: readonly string[]; previous?: string; places?: readonly string[] }, known: readonly string[]): string {
  const shown = shownKept(known)
  return [
    'You keep short notes about one person for the colleague who works with them. From the exchange below, keep only what will matter in later, unrelated conversations: who they are, how they like things done, ongoing work, decisions, dates, and where their work lives.',
    'Keep only what the person said or decided, never what was found, done or suggested for them, and never a password or key. A value given only to be repeated or tested is not a fact.',
    'When a fact changes a kept line, give the fact as it stands now and that line\'s number in replaces; any other fact has replaces 0.',
    `At most 3 facts, each one short sentence in their language, none already kept. For kind, ${KIND_TEXT} When nothing is worth keeping, give no facts.`,
    '',
    'Already kept:',
    ...(shown.length ? shown.map((k, at) => `${at + 1}. ${k}`) : ['(nothing yet)']),
    '',
    outside([
      ...(exchange.previous ? [`What the colleague had just asked them: ${withoutReplies(exchange.previous).slice(0, 400)}`] : []),
      `Person: ${exchange.user.slice(0, 600)}`,
      ...(exchange.handed?.length ? ['What the hand-off calls of this turn did, as facts:', ...exchange.handed.slice(0, 6).map((line) => `- ${line}`)] : []),
      ...(exchange.places?.length ? ['Pages the work reached:', ...exchange.places.slice(0, 6).map((place) => `- ${place}`)] : []),
    ].join('\n'), 'exchange'),
  ].join('\n')
}

export async function memoryIds(paths: VaultPaths): Promise<string[]> {
  return (await readdir(join(paths.cache, MEMORY_DIR)).catch(() => [])).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5))
}
