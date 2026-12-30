import { HAND_BACK_MS, LATE_CEILING_MS, TEAM_ANSWER_MS, checkedSearch, handBackTool, handedText, keepNames, keepSources, loadBots, LOOKUP_TOOLS, memberTask, partAsk, peerPersona, skipWalls, teammateOf, whatStarted, withNotes, wordsBack, type AgentTool, type AgentToolContext, type HandBack, type Persona, type VaultPaths } from 'core'
import type { PeerTurn } from './task-runner.js'
import { roleMenu } from './tool-kit.js'

export interface PartClock { searchDue(): number; read(): void }

export function partTools(menu: readonly AgentTool[], brief: () => string, clock: PartClock, sources: Set<string>, titles: Map<string, string>, lookup = true, wider: () => string = () => ''): AgentTool[] {
  const open = menu.find(tool => tool.name === 'open_page')
  const opener = open && keepSources(skipWalls(open), sources, titles)
  const opened: string[] = []
  const judged = (tool: AgentTool): AgentTool => tool.name === 'search_web' ? checkedSearch(tool, {
    ask: brief, wider, due: clock.searchDue,
    ...(opener ? { pages: { read: (url: string, signal?: AbortSignal) => opener.run({ url }, { task: brief(), reading: brief(), wider: wider(), ...(signal ? { signal } : {}) }), got: lines => { opened.push(...lines) } } } : {}),
  }) : tool
  const timed = async <T>(work: Promise<T>): Promise<T> => { try { return await work } finally { clock.read() } }
  const own = (context: AgentToolContext): AgentToolContext => lookup ? { ...context, reading: brief(), wider: wider() } : context
  return menu.map(tool => { const kept = withNotes(keepSources(skipWalls(judged(tool)), sources, titles), () => opened.splice(0)); return { ...kept, run: (args, context) => timed(kept.run(args, own(context))), ...(kept.runRich ? { runRich: (args, context) => timed(kept.runRich!(args, own(context))) } : {}) } })
}

export const REPORT_ROUND_MS = 6_000
export const MIN_PART_MS = TEAM_ANSWER_MS / 2

export const PROGRESS_MS = 15_000
export const WRITING_GAP_MS = 3_000
const CLOSING_MS = 90_000
export interface FinishClock { now: AbortSignal; at(): number; left(): number; moved(): number; start(due: number, scale?: number): void; read(): void; wrote(): void; more(): void; stop(): void }
const closing = new Set<string>()
export const partClosing = (at: string): boolean => closing.has(at)
export const partHome = (at: string): void => { closing.delete(at) }
export function finishClock(sources: ReadonlySet<string>, part?: string): FinishClock {
  const now = new AbortController()
  if (part) { closing.delete(part); now.signal.addEventListener('abort', () => closing.add(part), { once: true }) }
  let timer: ReturnType<typeof setTimeout> | undefined, at = Infinity, first = Infinity, last = Infinity, seen = sources.size, grewAt = -Infinity, window = PROGRESS_MS, wroteAt = 0
  const grown = (): void => { if (sources.size > seen) { seen = sources.size; grewAt = Date.now() } }
  const read = (): void => {
    wroteAt = 0; grown()
    if (Date.now() < at) return
    const next = Math.min(grewAt + window, last)
    if (next > Date.now()) { clearTimeout(timer); at = next; timer = setTimeout(wake, at - Date.now()) } else if (sources.size) now.abort()
  }
  const wake = (): void => {
    grown()
    const next = Math.min(grewAt + window, last)
    if (next > Date.now() && next > at) { at = next; timer = setTimeout(wake, at - Date.now()) } else { at = Math.min(at, Date.now()); read() }
  }
  return {
    now: now.signal, at: () => at, left: () => at - Date.now(), moved: () => at === Infinity ? 0 : Math.max(0, at - first), read,
    start: (due, scale = 1) => { clearTimeout(timer); window = PROGRESS_MS * scale; at = first = Math.max(Date.now(), Math.floor(due - HAND_BACK_MS * scale)); last = first + (LATE_CEILING_MS - CLOSING_MS) * scale; timer = setTimeout(wake, at - Date.now()) },
    wrote: () => {
      const t = Date.now(), gap = t - wroteAt
      if (wroteAt && gap < 500) return
      wroteAt = t
      if (gap > WRITING_GAP_MS || now.signal.aborted || at === Infinity) return
      grown(); grewAt += gap
      if (Math.min(grewAt + window, last) > Math.max(at, t)) { clearTimeout(timer); wake() }
    },
    more: () => { if (now.signal.aborted || Date.now() + window <= at) return; grewAt = Date.now(); clearTimeout(timer); wake() },
    stop: () => clearTimeout(timer),
  }
}

export const partWrote = <T extends { answer: string }>(ran: T | undefined, cut: boolean): T | undefined => cut && !ran?.answer.trim() ? undefined : ran

export interface PeerJob { persona: Persona; task: string }
export async function peerJob(paths: VaultPaths, botId: string, peer: PeerTurn): Promise<PeerJob> {
  const mate = await teammateOf(paths, botId, peer.part.brief), member = { ...peer.part, role: (await loadBots(paths)).find(bot => bot.id === botId)?.name.trim() ?? '' }
  return { persona: peerPersona(member.role, mate), task: memberTask(member, peer.goal, undefined, new Date(), mate, peer.board) }
}

export const NOT_BACK = JSON.stringify({ unfinished: { handedBack: false, reason: 'nothing of your part is handed back, and words written here reach nobody. What you are told on the way changes the part and is not a question to answer. Do the part now with your tools and hand it back' } })
export const KEPT_LOOKING = JSON.stringify({ unfinished: { handedBack: false, reason: 'your hand-back was returned as partial while the part still has time, and nothing was looked up since, so the part is still yours. Look up what is still missing with your tools, write what the part asks you to make from what you read, and hand back again' } })
export interface PeerWork { tools: AgentTool[]; limits: { owed(): string | undefined; lookup?: true; finishNow?: AbortSignal }; handed: AbortSignal; begin(): void; wrote(): void; end(): void; cut(): boolean; timedOut(): boolean; back(wrote?: string): HandBack | undefined; said(): string }
export function peerWork(peer: PeerTurn, menu: AgentTool[], asking: AgentTool[], scale = 1, notes: (at: string) => string[] = () => [], picked: (at: string, back: HandBack) => void = () => undefined): PeerWork {
  const round = new AbortController(), sources = new Set<string>(), names = new Set<string>(), titles = new Map<string, string>(), finish = finishClock(sources, peer.at)
  const windowMs = Math.max(peer.window, MIN_PART_MS) * scale
  let ready: HandBack | undefined, given: HandBack | undefined, words = '', ceiling: ReturnType<typeof setTimeout> | undefined, late = false, begun = false, worked = false, passedOn = false, early = false, due = Date.now() + windowMs
  const overdue = (): void => { late = true; round.abort() }
  const arm = (ms: number): void => { clearTimeout(ceiling); ceiling = setTimeout(overdue, ms) }
  arm(windowMs + LATE_CEILING_MS * scale)
  const left = (): number => Math.min(finish.left(), due + finish.moved() - Date.now()) / scale
  const own = roleMenu(menu, 'teammate', peer.part.lookup)
  const reads = partTools(own.filter(tool => LOOKUP_TOOLS.has(tool.name)), () => partAsk(peer.part), { searchDue: () => Math.min(finish.at(), due + finish.moved()), read: finish.read }, sources, titles, !!peer.part.lookup, () => peer.ask ?? peer.goal)
  const handBack = handBackTool(peer.part, left, (back, done, wrote) => { if (back) given = back; if (done) { ready = back; words = wrote || words; round.abort(); if (back) picked(peer.at, back) } }, names, () => finish.now.aborted, titles, { looked: () => worked || !peer.part.lookup, landed: () => notes(peer.at), refused: text => { words = text || words }, found: () => sources.size, early: fresh => { early = true; if (fresh) finish.more() } })
  const tried = (tool: AgentTool): AgentTool => ({ ...tool, run: (args, context) => { worked = true; early = false; return tool.run(args, context) }, ...(tool.runRich ? { runRich: (args, context) => { worked = true; early = false; return tool.runRich!(args, context) } } : {}) })
  const asks = asking.map((tool): AgentTool => ({ ...tool, run: async (args, context) => { const out = await tool.run(args, context); passedOn ||= whatStarted(out).started; return out } }))
  const goesOn = (): boolean => { const on = early && !ready && !finish.now.aborted && Date.now() < due + finish.moved(); early = false; return on }
  const owed = (): string | undefined => goesOn() ? KEPT_LOOKING : ready || passedOn || given && (worked || given.items.length) || Date.now() >= due + finish.moved() || finish.now.aborted || (peer.part.lookup ? sources.size > 0 && left() < REPORT_ROUND_MS : worked) ? undefined : NOT_BACK
  return {
    tools: [...own.map(tool => tried(withNotes(keepNames(reads.find(one => one.name === tool.name) ?? tool, names), () => notes(peer.at)))), ...asks, handBack],
    limits: { owed, ...(peer.part.lookup ? { lookup: true, finishNow: finish.now } : {}) },
    handed: round.signal,
    begin: () => { if (begun) return; begun = true; due = Date.now() + windowMs; if (peer.part.lookup) finish.start(due, scale); arm(windowMs + LATE_CEILING_MS * scale) },
    wrote: finish.wrote,
    end: () => { finish.stop(); clearTimeout(ceiling) },
    cut: () => finish.now.aborted && !ready,
    timedOut: () => late && !ready,
    back: (wrote = '') => ready ?? (given ??= peer.part.lookup && (words || sources.size) ? wordsBack(words || wrote, sources, titles) : undefined),
    said: () => (ready ?? given)?.items.map(handedText).join('\n') ?? '',
  }
}
