import { backgroundOpen, delivered, shownItem, itemCount, jobPart, logTask, partName, sourceLink, UNNAMED, type DelegatedTask, type TaskTeam, type TeamMember } from './delegated-tasks.js'
import { scriptLanguage } from './task-proposal.js'
import { TAKEN_OFF } from './team-hire-tools.js'
import { withoutSecrets } from './secrets.js'
import type { FileCard } from './agent-loop.js'
import { fold } from './desk-skills.js'
import { clipped, COVERS_CHARS } from './bots.js'

export const PART_REASONS = ['never-started', 'stalled', 'error', 'no-result', 'timed-out', 'stopped'] as const
export type PartReason = typeof PART_REASONS[number]
import type { PartCause } from './part-cause.js'
export { PART_CAUSES, causeOfKind, type PartCause } from './part-cause.js'
export const PART_RETRIES = 1
type PartFate = { as: 'running' | 'asking' | 'found' | 'nothing' | 'ended' }
export type JobState = 'running' | 'reporting' | 'delivered' | 'failed' | 'stopped'
type JobEnd = 'delivered' | 'failed' | 'stopped'

type Close = NonNullable<DelegatedTask['close']>
export type JobEvent =
  | { type: 'state'; state: 'queued' | 'running' | 'waiting' }
  | { type: 'close-needed'; key: string; covers: string[] }
  | { type: 'drafting' }
  | { type: 'draft-ready'; draft: string; said?: string; fixedKind?: Close['fixedKind']; files?: Close['files']; asked?: string; final?: boolean }
  | { type: 'delivered' }
  | { type: 'stop' }
  | { type: 'terminal'; state: 'done' | 'failed' }

export function transitionJob(task: DelegatedTask, event: JobEvent): DelegatedTask {
  const next = { ...task, ...(task.close ? { close: { ...task.close } } : {}) }
  const close = next.close
  if (event.type === 'stop') {
    if (next.state === 'stopped') return next
    next.state = 'stopped'
    if (close && close.phase !== 'delivered') close.phase = 'stopped'
  } else if (next.state === 'stopped') return next
  else if (event.type === 'state') {
    if (close?.phase !== 'ready') next.state = event.state
  } else if (event.type === 'close-needed') {
    if (!close || close.phase === 'delivered' && close.key !== event.key) next.close = { key: event.key, covers: event.covers, phase: 'needed', calls: 0 }
  } else if (event.type === 'drafting') {
    if (close?.phase === 'needed') { close.phase = 'drafting'; close.calls++ }
    else if (close?.phase === 'drafting') close.calls++
  } else if (event.type === 'draft-ready') {
    if (close?.phase === 'drafting') { close.draft = withoutSecrets(event.draft, `${next.goal}\n${event.said ?? ''}`); close.fixedKind = event.fixedKind; close.files = event.files; close.asked = event.asked; close.final = event.final; close.phase = 'ready' }
  } else if (event.type === 'delivered') {
    if (close?.phase === 'ready') close.phase = 'delivered'
  } else if (event.type === 'terminal' && close?.phase === 'delivered') next.state = event.state
  return next
}

export type JobDraft = Omit<DelegatedTask, 'state' | 'close'> & { get state(): DelegatedTask['state']; set state(next: DelegatedTask['state']); get close(): DelegatedTask['close']; set close(next: DelegatedTask['close']) }
export function jobDraft(task: DelegatedTask): JobDraft {
  let { state, close } = task
  const draft: JobDraft = Object.defineProperties({ ...task, close }, {
    state: { enumerable: true, get: () => state, set: (next: DelegatedTask['state']) => {
      if (next === state) return
      const moved = transitionJob({ ...draft }, next === 'stopped' ? { type: 'stop' } : next === 'done' || next === 'failed' ? { type: 'terminal', state: next } : { type: 'state', state: next })
      state = moved.state; close = moved.close
    } },
    close: { enumerable: true, get: () => close, set: (next: DelegatedTask['close']) => { close = next } },
  })
  return draft
}

const ENDED: Record<string, JobEnd> = { done: 'delivered', failed: 'failed', stopped: 'stopped' }
const CAUSE_WORDS: Partial<Record<PartCause, string>> = { 'page-tool': 'web pages could not be opened', 'sign-in': 'the AI is signed out', 'usage-limit': 'the AI usage limit was reached', offline: 'the computer was offline' }
const REASON_WORDS: Record<PartReason, string> = { 'never-started': 'it never started', stalled: 'it stalled', error: 'it hit an error', 'no-result': 'it finished empty-handed', 'timed-out': 'it ran out of time', stopped: 'it was stopped' }
const RECENT_JOBS = 3
const RECENT_MS = 24 * 60 * 60 * 1000
const atWork = (m: TeamMember): boolean => m.state === 'hired' || m.state === 'working'
const over = (m: TeamMember): boolean => !atWork(m) && m.state !== 'waiting'
const ENDING_MARKS = ['result', 'sources', 'cards', 'handBack', 'unfinished', 'ended', 'cause', 'failing', 'review', 'finishedAt', 'told'] as const
export function backToWork(task: DelegatedTask, m: TeamMember, state: 'hired' | 'working'): void {
  if (task.state === 'stopped') return
  for (const mark of ENDING_MARKS) delete m[mark]
  m.state = state
  if (!ENDED[task.state]) return
  if (task.state === 'done') markTold(task, jobParts(task).filter(one => one !== m).map(one => one.id))
  Object.assign(task, transitionJob(task, { type: 'state', state: 'waiting' }))
  task.awaitingEmployees = true
  delete task.finishedAt
}

const dropped = (m: TeamMember): boolean => m.state === 'released' && (m.review?.note === TAKEN_OFF || (!m.result && !m.unfinished && !m.ended && !m.handBack))
export const jobParts = (task: DelegatedTask): TeamMember[] => (task.team?.members ?? []).filter(m => m.background && jobPart(m) && !dropped(m))
type Parts = { team?: Pick<TaskTeam, 'members'> | undefined }
export const cardParts = (task: Parts): TeamMember[] => (task.team?.members ?? []).filter(m => m.background && jobPart(m) && (!dropped(m) || m.ended === 'stopped'))
export interface PartTag { name?: string; helper?: number; covers: string }
const unnamed = (m: TeamMember): boolean => !m.botId && !m.friend && !m.own
export function partTag(task: Parts, m: TeamMember): PartTag {
  const covers = m.title ?? '', helper = (one: TeamMember): boolean => unnamed(one) && !one.self, seat = helper(m) ? cardParts(task).filter(helper).findIndex(one => one.id === m.id) + 1 : 0
  return { ...(seat ? { helper: seat } : helper(m) || m.own ? {} : { name: m.self ?? m.role }), covers }
}
export type HelperName = (n: number) => string
const HELPER: HelperName = n => `${UNNAMED} ${n}`
export const tagText = (tag: PartTag, helper: HelperName = HELPER): string => { const who = tag.name ?? (tag.helper ? helper(tag.helper) : ''); return who ? tag.covers ? `${who} (${tag.covers})` : who : tag.covers || UNNAMED }
export const partLabel = (task: Parts, m: TeamMember, helper?: HelperName): string => tagText(partTag(task, m), helper)
export const OWN_WORK = 'your own work'
export const ownResult = (handedFile: boolean): string => `The part named ${OWN_WORK} is what you made yourself; that name is a label of this note and is never written or put as a heading: give it as yours, the text it wrote whole (a draft, a list, a plan) and never only a remark that it is written, ${handedFile ? 'and the file it handed over is already attached under your message as a card, so the file is named once and no link or path is written for it' : 'and it handed over no file, so a file it worked on is named and no link or path is written for it'}; it is no row of a table and nobody is credited for it.`
const byCovers = (task: Parts, m: TeamMember): boolean => { const tag = partTag(task, m); return !tag.name && !!tag.covers && cardParts(task).filter(one => fold(one.title ?? '') === fold(tag.covers)).length === 1 }
export const resultLabel = (task: Parts, m: TeamMember, helper?: HelperName): string => m.own ? OWN_WORK : byCovers(task, m) ? m.title! : partLabel(task, m, helper)
const workedFrom = (task: DelegatedTask, m: TeamMember): TeamMember | undefined => jobParts(task).find(one => one.givenBy?.task === task.id && one.givenBy.part === m.id && !!delivered(one))
export const handedOn = (task: DelegatedTask, m: TeamMember): TeamMember | undefined => jobParts(task).filter(one => !one.own && !workedFrom(task, one)).length === 1 ? workedFrom(task, m) : undefined
export function wholeResult(task: DelegatedTask): string | undefined {
  const parts = jobParts(task), [only, ...others] = parts.filter(m => !handedOn(task, m))
  if (!only || others.length || only.unfinished || partFact(only).as !== 'found') return undefined
  if (only.own) return delivered(only) || undefined
  if (parts.length < 2 || partFact(only).partial || !only.handBack || only.handBack.items.some(item => item.option) || task.team?.told?.length) return undefined
  const text = [...only.handBack.items.map(shownItem), only.handBack.gap].filter(Boolean).join('\n\n')
  return scriptLanguage(text) === scriptLanguage(task.goal) ? text : undefined
}
export const tabledParts = (task: DelegatedTask): TeamMember[] => jobParts(task).filter(m => !m.own && !handedOn(task, m))
export const oneOfEach = (cards: readonly FileCard[]): FileCard[] => [...new Map(cards.map(card => [card.href, card])).values()]
export const requestFiles = (tasks: readonly DelegatedTask[], job: string, part: string): FileCard[] => oneOfEach(tasks.filter(t => t.from?.job === job && t.from.part === part).flatMap(t => [...(t.team?.members ?? []).flatMap(m => m.review?.note === TAKEN_OFF ? [] : m.cards ?? []), ...t.saved ?? []]))
export const jobDeadline = (task: DelegatedTask): number => Date.parse(task.createdAt) + (jobParts(task).some(member => member.own) ? 60_000 : jobParts(task).some(member => member.then) ? 45_000 : jobParts(task).length ? 35_000 : 60_000)
export const jobDue = (task: DelegatedTask): number => task.dueAt ? Date.parse(task.dueAt) : Infinity

export type PartViewState = 'queued' | 'running' | 'done' | 'partial' | 'failed' | 'waiting' | 'stopped'
export interface PartFact { as: PartFate['as']; reason?: PartReason; count: number; missing: number; partial: boolean; by: string }

export function partFact(m: TeamMember): PartFact {
  const count = itemCount(m.handBack?.items ?? [])
  const missing = m.handBack && m.want ? Math.max(0, m.want - count) : 0
  const fact = (as: PartFate['as'], reason?: PartReason): PartFact => ({ as, ...(reason ? { reason } : {}), count, missing, partial: as === 'found' && (m.handBack?.status === 'partial' || missing > 0), by: m.helper ? 'a helper' : partName(m) })
  if (atWork(m) || m.state === 'reviewing') return fact('running')
  if (m.state === 'waiting') return fact('asking')
  if (m.review?.note === TAKEN_OFF) return fact('ended', 'stopped')
  if (m.state === 'failed' || m.review?.ok === false) return fact('ended', m.ended ?? 'error')
  if (m.unfinished || (!m.handBack && !delivered(m))) return fact('ended', m.ended ?? 'no-result')
  return fact(m.handBack && (m.handBack.status === 'nothing' || !count) ? 'nothing' : 'found')
}

export function partView(m: TeamMember): PartViewState {
  const fact = partFact(m)
  if (fact.as === 'running') return m.peer && m.state === 'hired' ? 'queued' : 'running'
  if (fact.as === 'asking') return 'waiting'
  if (fact.as === 'ended') return fact.reason === 'stopped' ? 'stopped' : 'failed'
  return fact.partial || fact.as === 'nothing' ? 'partial' : 'done'
}

export function partCause(m: TeamMember): PartCause | undefined {
  const fact = partFact(m)
  return fact.as !== 'ended' ? undefined : m.cause ?? (fact.reason === 'timed-out' || fact.reason === 'stopped' ? fact.reason : 'other')
}
const NOBODY = 'nobody is working on it'
const STOPPED_TAG = 'stopped before it finished, with nothing handed back'
const endedWay = (m: TeamMember, reason: PartReason): string => CAUSE_WORDS[partCause(m)!] ?? REASON_WORDS[reason]
export function endedTag(m: TeamMember): string | undefined {
  const fact = partFact(m)
  return fact.as !== 'ended' ? undefined : fact.reason === 'stopped' ? `${STOPPED_TAG}; ${NOBODY}` : `ended without a result: ${endedWay(m, fact.reason!)}; ${NOBODY}`
}
export const partRetry = (task: Pick<DelegatedTask, 'state'>, m: TeamMember): boolean => task.state !== 'stopped' && !!m.botId && !m.friend && !!m.peer && partView(m) === 'failed' && m.review?.note !== TAKEN_OFF && (m.attempts?.length ?? 0) < PART_RETRIES

export interface RequestEnd { state: 'done' | 'nothing' | 'failed' | 'stopped'; cause?: PartCause; line?: string }
export function requestEnd(task: DelegatedTask): RequestEnd | undefined {
  if (task.state === 'done') return { state: 'done' }
  if (task.gaveUp) return { state: task.gaveUp.as, ...(task.gaveUp.cause ? { cause: task.gaveUp.cause } : {}), ...(task.gaveUp.line ? { line: task.gaveUp.line } : {}) }
  if (task.state === 'stopped') return { state: 'stopped' }
  return task.state === 'failed' ? { state: 'failed', cause: task.close?.fixedKind === 'usage' ? 'usage-limit' : task.close?.fixedKind === 'sign-in' ? 'sign-in' : 'other' } : undefined
}

export function fateTag(m: TeamMember): string {
  const fact = partFact(m)
  if (fact.as === 'ended') return endedTag(m)!
  const tag = { running: 'still working', asking: 'waiting on the person', nothing: `found nothing; ${NOBODY}`, found: fact.partial ? `handed back part of what was asked; ${NOBODY}` : 'done' }[fact.as]
  return fact.missing ? `${tag}, ${fact.missing} missing` : tag
}
const JOB_WORDS: Record<JobState, string> = { running: 'still running', reporting: 'every part has ended; its one result is being written', delivered: `finished, its result is already in this chat; ${NOBODY}`, failed: `ended without its result; ${NOBODY}`, stopped: `stopped; ${NOBODY}` }

export const jobOpen = (task: DelegatedTask): boolean => backgroundOpen(task) || jobParts(task).some(atWork)

export function jobState(task: DelegatedTask): JobState {
  return ENDED[task.state] ?? (jobOpen(task) || !jobParts(task).length ? 'running' : 'reporting')
}

export const resultOwed = (task: DelegatedTask): boolean => !backgroundOpen(task) && jobParts(task).some(m => !m.told && over(m))
export const handedBackYet = (task: DelegatedTask): boolean => jobParts(task).some(m => !m.told && ['found', 'nothing'].includes(partFact(m).as))

export const dueOwed = (task: DelegatedTask): boolean => !task.team?.lateTold && jobParts(task).some(m => m.late && !m.friend && atWork(m)) && handedBackYet(task)

export const toldBy = (task: DelegatedTask): string[] => jobParts(task).filter(m => !m.told && over(m)).map(m => m.id)
export function markTold(task: DelegatedTask, ids: readonly string[]): void {
  for (const m of task.team?.members ?? []) if (ids.includes(m.id) && over(m)) m.told = true
}

const NOTHING_WAY = 'it found nothing'
export const RESULT_TABLE = 'Then for two or more parts, one table, a row per part: its name from Rows, one column for each price, figure or pick the ask card asks of every part, source link. A cell holds the pick with the price or figure they gave for it, in a few words, never a remark that they made it. Only a text the ask card asks a part to write (a plan by day, a draft, steps) is no cell: it stands under the table, under that part\'s name, every day or line of it as they wrote it. What a part found stands in its row alone and not again under the table. Nothing after that.'
export const ITEM_TABLE = 'Then one table, a row per item they handed back, each item in a row of its own: its first cell says who found it, as written in Rows, and nothing else; then what the item itself is called, in a column of its own, then its facts and prices with units, a column for each comparison, source link; nothing after it. A cell holds the item itself, never a remark that they found it.'
export const LIST_TABLE = 'Then one table, a row per item they handed back, each item in a row of its own: first what the item itself is called, then its facts and prices with units, a column for each comparison, source link; nothing after it. A cell holds the item itself, never a remark that they found it.'
export const resultTable = (task: DelegatedTask): string => { const parts = tabledParts(task), listed = parts.length > 0 && parts.every(m => m.want) && parts.some(m => m.want! > 1); return listed ? parts.length > 1 ? ITEM_TABLE : LIST_TABLE : parts.length > 1 ? RESULT_TABLE : '' }
export function resultRows(task: DelegatedTask, helper?: HelperName): string {
  const parts = tabledParts(task), tags = parts.map(m => partTag(task, m)), told = ({ name, covers }: PartTag): boolean => !!name && name.trim().split(/\s+/).every(word => fold(covers).includes(fold(word))), cut = (m: TeamMember): boolean => { const whole = m.brief.replace(/\s+/g, ' ').trim(); return !!m.title && whole.length > m.title.length && clipped(whole, COVERS_CHARS) === m.title }, alike = tags.length > 1 && new Set(tags.map(tag => fold(tag.covers))).size === 1
  return tags.length > 1 ? `Rows, each one's first cell as written here: ${tags.map((tag, at) => tag.name ? tagText(alike || told(tag) || cut(parts[at]!) || parts[at]!.made ? { ...tag, covers: '' } : tag, helper) : resultLabel(task, parts[at]!, helper)).join('; ')}.` : ''
}
export function endedAlike(task: DelegatedTask): string {
  const parts = jobParts(task), facts = parts.map(partFact)
  if (parts.length < 2 || parts.some(m => m.handBack?.items.length) || facts.some(fact => fact.as === 'running' || fact.as === 'asking')) return ''
  const ways = new Set(parts.map((m, at) => { const fact = facts[at]!; return fact.as === 'ended' ? endedWay(m, fact.reason!) : fact.as === 'nothing' ? NOTHING_WAY : '' }))
  return ways.size === 1 ? [...ways][0]! : ''
}
export function resultFacts(task: DelegatedTask, helper?: HelperName): string {
  const parts = jobParts(task), facts = parts.map(partFact), label = (m: TeamMember): string => resultLabel(task, m, helper), names = (as: PartFate['as']): string => parts.filter((_, at) => facts[at]!.as === as).map(label).join('; ')
  const running = names('running'), asking = names('asking'), alike = endedAlike(task)
  const kinds = facts.map(fact => fact.as === 'ended' && fact.reason === 'stopped' ? 'stopped' : fact.as), tally = (kind: string, words: string): string => { const held = parts.filter((_, at) => kinds[at] === kind); return held.length ? `${words} ${held.length} (${held.map(label).join('; ')})` : '' }
  const counts = [tally('found', 'handed something back'), tally('nothing', 'found nothing'), tally('ended', 'ended without a result'), tally('stopped', 'stopped'), tally('running', 'at work'), tally('asking', 'waiting on the person')].filter(Boolean).join(', ')
  const counted = parts.filter(m => m.want), want = counted.reduce((sum, m) => sum + m.want!, 0), back = counted.filter(over)
  const short = back.reduce((sum, m) => sum + Math.max(0, m.want! - partFact(m).count), 0)
  const told = task.team?.told ?? [], rewrite = parts.some(m => m.told) || !!task.team?.lateTold
  const all = task.team?.members ?? [], off = all.filter(m => m.background && jobPart(m) && m.review?.note === TAKEN_OFF && !all.some(one => one.hiredAt === m.finishedAt)).map(label)
  return [
    running ? `Still running: ${running}. Each gets its row and one plain sentence that it is coming; this same message is written again, whole, when they end.` : `No part is running; nothing more will arrive${asking ? ' by itself' : ''}. Promise no later result${alike ? '' : '; a part that ended without a result gets a row saying so plainly'}.`,
    asking ? `Not running, waiting on the person's answer: ${asking}. Its row says what it needs from them; nothing from it comes until they answer.` : '',
    alike ? `Every part ended the same way: ${alike}: ${parts.map(label).join('; ')}. Your whole message is one sentence that says so; nothing follows it, no row and no table.` : '',
    parts.length > 1 && !alike && new Set(kinds).size > 1 ? `Of the ${parts.length} parts: ${counts}. A sentence about all of them keeps to these counts.` : '',
    off.length ? `Taken off at the person's word: ${off.join('; ')}. It has no row, and the message says nothing of it.` : '',
    told.length ? `Conditions the person added while the job ran: ${told.length}: ${told.map(line => JSON.stringify(line)).join('; ')}. The result answers each one from what was found, or says plainly that it could not be checked.` : '',
    counted.length ? `Items asked for in all: ${want}; short of that${back.length < counted.length ? ' so far' : ''}: ${short}.` : '',
    rewrite ? 'They read this message alone, as the first result they get: write it whole, every part, with no word about an earlier one.' : '',
  ].filter(Boolean).join(' ')
}

export function closeJob(task: DelegatedTask, as: JobEnd, line: string): JobEnd {
  const end = as === 'delivered' && (backgroundOpen(task) || jobParts(task).some(m => !m.told)) ? 'failed' : as
  if (end === 'stopped') Object.assign(task, transitionJob(task, { type: 'stop' }))
  else if (task.close?.phase === 'delivered') Object.assign(task, transitionJob(task, { type: 'terminal', state: end === 'delivered' ? 'done' : 'failed' }))
  else Object.assign(task, transitionJob(task, { type: 'state', state: 'waiting' }))
  logTask(task, line)
  return end
}

export function setAside(task: DelegatedTask, line: string, now = new Date()): boolean {
  if (!jobParts(task).some(m => !m.told)) return false
  for (const m of jobParts(task)) if (m.state === 'waiting') Object.assign(m, { ended: 'stopped', state: 'failed', finishedAt: now.toISOString() })
  delete task.question
  for (const a of task.approvals) if (!a.answer) Object.assign(a, { answer: 'decline', settled: true, ended: 'closed' })
  Object.assign(task, transitionJob(task, { type: 'state', state: 'waiting' }))
  task.awaitingEmployees = true
  logTask(task, line)
  return true
}

export const askCard = (team: Pick<TaskTeam, 'ask' | 'told'> | undefined): string => [team?.ask ?? '', ...(team?.told ?? []).filter(line => !team?.ask?.includes(line))].filter(Boolean).join('\n')
const BOARD_ITEMS = 4
const askOf = (m: TeamMember): string => fold(m.title ?? '').replace(/\p{N}+/gu, '0')
const sameAsk = (a: TeamMember, b: TeamMember): boolean => !!a.title && askOf(a) === askOf(b)
const SAME_ITEMS = 12
const firstWords = (text: string): string => { const line = text.replace(/\s+/g, ' ').trim(), cut = Array.from(line); return cut.length > 60 ? `${cut.slice(0, 60).join('')}…` : line }
function found(m: TeamMember, shown = BOARD_ITEMS): string {
  const items = m.handBack?.items ?? [], said = items.length ? items.map(item => item.text) : delivered(m) ? [delivered(m)] : []
  const sources = [...new Set(items.flatMap(item => item.sources.map(source => sourceLink(source, item.titles))))].slice(0, BOARD_ITEMS)
  return [...said.slice(0, shown).map(firstWords), ...(sources.length ? [`sources: ${sources.join(', ')}`] : [])].join(' | ')
}
const boardLine = (task: Parts, m: TeamMember, state: boolean, back = true, shown = BOARD_ITEMS): string => { const has = back ? found(m, shown) : ''; return `${tagText({ ...partTag(task, m), ...(m.own ? { name: 'the lead' } : {}) })}${state ? ` [${fateTag(m)}]` : ''}${has ? `: ${has}` : ''}` }
export function jobBoard(task: DelegatedTask, exceptPart?: string): string {
  const parts = jobParts(task).filter(m => m.id !== exceptPart), card = askCard(task.team), ask = card && fold(card) !== fold(task.goal) ? card : ''
  if (!parts.length && !ask) return ''
  const mine = task.team?.members.find(m => m.id === exceptPart), giver = mine?.givenBy?.part, same = (m: TeamMember): boolean => !!mine && sameAsk(mine, m) && !!m.handBack?.items.length
  return ['The job board, from live state:', ...(ask ? [`Ask card: ${ask}`] : []), ...(parts.length ? ['The other parts, each theirs to cover:', ...parts.map(m => `- ${boardLine(task, m, true, m.id !== giver, same(m) ? SAME_ITEMS : BOARD_ITEMS)}${same(m) ? ` ${SAME_ASK}` : ''}`)] : [])].join('\n')
}
const NOT_YET = 'it has no pick or result yet'
export const SAME_ASK = 'It was asked for the same as you. If your pick is the one it has, hand back a different one.'
export const landedLine = (task: Parts, m: TeamMember, to: TeamMember): string => { const same = sameAsk(m, to); return `Landed on the job board: ${boardLine(task, m, false, true, same ? SAME_ITEMS : BOARD_ITEMS)}${same ? `\n${SAME_ASK}` : ''}` }

export const jobRoom = (task: Pick<DelegatedTask, 'room' | 'botId'>): string => task.room ?? task.botId

export const openJobsOf = (tasks: readonly DelegatedTask[], room: string): DelegatedTask[] => tasks.filter(task => jobRoom(task) === room && !task.from && !ENDED[task.state] && jobParts(task).some(m => !m.told)).reverse()
export const openJobOf = (tasks: readonly DelegatedTask[], room: string): DelegatedTask | undefined => openJobsOf(tasks, room)[0]

export function jobFacts(tasks: readonly DelegatedTask[], room: string, now = new Date(), doing: (taskId: string, part: string) => string | undefined = () => undefined, reader = ''): string {
  const yours = (task: DelegatedTask, m: TeamMember): boolean => !!reader && (m.self ? task.botId : m.botId) === reader
  const named = (task: DelegatedTask, m: TeamMember): string => m.own && (!reader || task.botId === reader) ? OWN_WORK : tagText({ ...partTag(task, m), ...(yours(task, m) ? { name: 'you' } : {}) })
  const jobs = tasks.filter(task => jobRoom(task) === room && jobParts(task).length)
  const live = jobs.filter(task => !ENDED[task.state])
  const ended = jobs.filter(task => ENDED[task.state] && now.getTime() - Date.parse(task.updatedAt) < RECENT_MS).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, RECENT_JOBS)
  const line = (task: DelegatedTask): string => `- ${JSON.stringify((task.team?.ask ?? task.goal).split('\n')[0]!.slice(0, 80))} [${JOB_WORDS[jobState(task)]}]: ${jobParts(task).map(m => { const step = atWork(m) ? doing(task.id, m.id) : undefined; return `${named(task, m)} [${fateTag(m)}${yours(task, m) && atWork(m) ? `, ${NOT_YET}` : ''}${step ? `, now on ${JSON.stringify(step.slice(0, 100))}` : ''}]` }).join('; ')}`
  const board = (task: DelegatedTask): string[] => jobParts(task).filter(m => m.title || found(m)).map(m => { const has = found(m); return `  ${named(task, m)}${has ? `: ${has}` : ''}` })
  const lines = [...live.flatMap(task => [line(task), ...board(task)]), ...ended.map(line)]
  return lines.length ? ['Work handed out in this chat, from live state:', ...lines].join('\n') : ''
}
