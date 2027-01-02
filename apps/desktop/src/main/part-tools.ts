import { LATE_CEILING_MS, checkedSearch, handBackTool, handedText, heldBack, keepNames, keepSources, listTasks, loadBots, LOOKUP_TOOLS, memberTask, partAsk, peerPersona, skipWalls, teammateOf, whatStarted, withNotes, wordsBack, type AgentTool, type AgentToolContext, type HandBack, type Persona, type VaultPaths } from 'core'
import type { PeerTurn } from './task-runner.js'
import { roleMenu } from './tool-kit.js'

export interface PartClock { read(): void }

export function partTools(menu: readonly AgentTool[], brief: () => string, clock: PartClock, sources: Set<string>, titles: Map<string, string>, lookup = true, wider: () => string = () => '', want?: number): AgentTool[] {
  const open = menu.find(tool => tool.name === 'open_page')
  const opener = open && keepSources(skipWalls(open), sources, titles)
  const opened: string[] = []
  const judged = (tool: AgentTool): AgentTool => tool.name === 'search_web' ? checkedSearch(tool, {
    ask: brief, wider, want,
    ...(opener ? { pages: { read: (url: string, signal?: AbortSignal) => opener.run({ url }, { task: brief(), reading: brief(), wider: wider(), ...(signal ? { signal } : {}) }), got: lines => { opened.push(...lines) } } } : {}),
  }) : tool
  const timed = async <T>(work: Promise<T>): Promise<T> => { try { return await work } finally { clock.read() } }
  const own = (context: AgentToolContext): AgentToolContext => lookup ? { ...context, reading: brief(), wider: wider() } : context
  return menu.map(tool => { const kept = withNotes(keepSources(skipWalls(judged(tool)), sources, titles), () => opened.splice(0)); return { ...kept, run: (args, context) => timed(kept.run(args, own(context))), ...(kept.runRich ? { runRich: (args, context) => timed(kept.runRich!(args, own(context))) } : {}) } })
}

export const PART_ROUNDS = 3
export const DRY_READS = 5
const CLOSING_MS = 90_000
export interface FinishClock { now: AbortSignal; start(scale?: number): void; read(): void; stop(): void }
const closing = new Set<string>()
export const partClosing = (at: string): boolean => closing.has(at)
export const partHome = (at: string): void => { closing.delete(at) }
export function finishClock(sources: ReadonlySet<string>, part?: string): FinishClock {
  const now = new AbortController()
  if (part) { closing.delete(part); now.signal.addEventListener('abort', () => closing.add(part), { once: true }) }
  let cap: ReturnType<typeof setTimeout> | undefined, seen = sources.size, dry = 0
  return {
    now: now.signal,
    read: () => {
      if (sources.size > seen) { seen = sources.size; dry = 0 } else if (++dry >= DRY_READS) now.abort()
    },
    start: (scale = 1) => { clearTimeout(cap); cap = setTimeout(() => now.abort(), (LATE_CEILING_MS - CLOSING_MS) * scale) },
    stop: () => clearTimeout(cap),
  }
}

export const partWrote = <T extends { answer: string }>(ran: T | undefined, cut: boolean): T | undefined => cut && !ran?.answer.trim() ? undefined : ran

export interface PeerJob { persona: Persona; task: string }
export const NEW_PART = 'This is a new part, handed to you now. Every part you handed back before is taken and over: hand back this part alone.'
export async function peerJob(paths: VaultPaths, botId: string, peer: PeerTurn): Promise<PeerJob> {
  const mate = await teammateOf(paths, botId, peer.part.brief), member = { ...peer.part, role: (await loadBots(paths)).find(bot => bot.id === botId)?.name.trim() ?? '' }
  const task = memberTask(member, peer.goal, undefined, new Date(), mate, peer.board)
  const before = (await listTasks(paths)).some(one => one.botId === botId && !!one.from && `${one.from.job}/${one.from.part}` !== peer.at)
  return { persona: peerPersona(member.role, mate), task: before ? `${NEW_PART}\n\n${task}` : task }
}

export const NOT_BACK = JSON.stringify({ unfinished: { handedBack: false, reason: 'nothing of your part is handed back, and words written here reach nobody. What you are told on the way changes the part and is not a question to answer. Do the part now with your tools and hand it back' } })
export const RETURNED_ONCE = JSON.stringify({ unfinished: { handedBack: false, reason: 'your hand-back came back once and is not taken yet, so the part is still yours. Add what you can still look up or write, then hand back again; that one is taken as it is' } })
export interface PeerWork { tools: AgentTool[]; limits: { owed(): string | undefined; lookup?: true; finishNow?: AbortSignal }; handed: AbortSignal; begin(): void; end(): void; cut(): boolean; timedOut(): boolean; back(wrote?: string): HandBack | undefined; said(): string }
export function peerWork(peer: PeerTurn, menu: AgentTool[], asking: AgentTool[], scale = 1, notes: (at: string) => string[] = () => [], picked: (at: string, back: HandBack) => void = () => undefined, changed: (at: string) => string | undefined = () => undefined, taken: (at: string) => string[] = () => []): PeerWork {
  const round = new AbortController(), sources = new Set<string>(), names = new Set<string>(), titles = new Map<string, string>(), finish = finishClock(sources, peer.at)
  let ready: HandBack | undefined, given: HandBack | undefined, words = '', ceiling: ReturnType<typeof setTimeout> | undefined, late = false, begun = false, worked = false, passedOn = false, returned = false
  const overdue = (): void => { late = true; round.abort() }
  const arm = (ms: number): void => { clearTimeout(ceiling); ceiling = setTimeout(overdue, ms) }
  arm(LATE_CEILING_MS * scale)
  const own = roleMenu(menu, 'teammate', peer.part.lookup)
  const reads = partTools(own.filter(tool => LOOKUP_TOOLS.has(tool.name)), () => partAsk(peer.part), { read: finish.read }, sources, titles, !!peer.part.lookup, () => peer.ask ?? peer.goal, peer.part.want)
  const handBack = handBackTool(peer.part, (back, done, wrote) => { const now = back && heldBack(back, given); if (now) given = now; if (done) { ready = now; words = wrote || words; round.abort(); if (now) picked(peer.at, now) } }, names, () => finish.now.aborted, titles, { looked: () => worked || !peer.part.lookup || !!peer.part.givenBy, landed: () => notes(peer.at), refused: text => { words = text || words }, found: () => sources.size + (peer.part.givenBy ? 1 : 0), returned: () => { returned = true }, dry: finish.read, changed: () => changed(peer.at), taken: () => taken(peer.at) })
  const tried = (tool: AgentTool): AgentTool => ({ ...tool, run: (args, context) => { worked = true; return tool.run(args, context) }, ...(tool.runRich ? { runRich: (args, context) => { worked = true; return tool.runRich!(args, context) } } : {}) })
  const asks = asking.map((tool): AgentTool => ({ ...tool, run: async (args, context) => { const out = await tool.run(args, context); passedOn ||= whatStarted(out).started; return out } }))
  const sentOn = (): boolean => { const on = returned && !ready && !finish.now.aborted; returned = false; return on }
  const owed = (): string | undefined => sentOn() ? RETURNED_ONCE : ready || passedOn || given && (worked || given.items.length) || finish.now.aborted || (!peer.part.lookup && worked) ? undefined : NOT_BACK
  return {
    tools: [...own.map(tool => tried(withNotes(keepNames(reads.find(one => one.name === tool.name) ?? tool, names), () => notes(peer.at)))), ...asks, handBack],
    limits: { owed, ...(peer.part.lookup ? { lookup: true, finishNow: finish.now } : {}) },
    handed: round.signal,
    begin: () => { if (begun) return; begun = true; if (peer.part.lookup) finish.start(scale); arm(LATE_CEILING_MS * scale) },
    end: () => { finish.stop(); clearTimeout(ceiling) },
    cut: () => finish.now.aborted && !ready,
    timedOut: () => late && !ready,
    back: (wrote = '') => ready ?? (given ??= peer.part.lookup && (words || sources.size) ? wordsBack(words || wrote, sources, titles) : undefined),
    said: () => (ready ?? given)?.items.map(handedText).join('\n') ?? '',
  }
}
