import type { AgentTool, FileCard } from './agent-loop.js'
import { applyKinds, loadBotMemory, memoryBlock, memoryIds, mergeMemory, normalizeFact, PERSON_MEMORY, type BotMemoryFile } from './bot-memory.js'
import { clipped, COVERS_CHARS, createBot, loadArchivedBots, loadBots, markMadeFor, nameFromLabel, numberedName, PART_NAME_CHARS, restoreBot, type Bot } from './bots.js'
import type { DelegatedTask, HandBack } from './delegated-tasks.js'
import { enqueue, openForRoot, openItems, type EnqueueResult, type PeerThread } from './bot-inbox.js'
import { changeLinks } from './staff-link-policy.js'
import { recordFacts } from './bot-memory.js'
import { recordSent, type SentWho } from './sent-record.js'
import { REFUSED_WORDS } from './friend-exchange.js'
import { createMember, datesOf, delivered, jobPart, memberOpen, partName, peerItemId, rootOf, UNNAMED, windows, handedFrom, hireRefusal, logTask, TEAM_MAX_DEPTH, TEAM_MAX_HIRES, type MemberData, type Period, type TaskTeam, type TeamMember } from './delegated-tasks.js'
import { settleMember, takeOff, withTheirs, type Teammate } from './team-hire-tools.js'
import { partView, backToWork, jobParts, markTold, oneOfEach, PART_RETRIES, partRetry, transitionJob, type PartCause, partTag, tagText } from './job-ledger.js'
import { BUILD_TOOL } from './prompt.js'
import { sayFirst } from './team-tools.js'
import { fold } from './desk-skills.js'
import type { VaultPaths } from './vault.js'
import { withoutSecrets } from './secrets.js'
export { handedFrom }

export const teammates = (bots: readonly Bot[], self: string): Bot[] => bots.filter(bot => !bot.hidden && bot.id !== self)

const said = (value: unknown, max: number): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const rows = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter((one): one is Record<string, unknown> => typeof one === 'object' && one !== null) : []

const who = { type: 'string' } as const

const VOICE_LINE = /\n?^말투: (.+)$/mu
export const voiceOf = (bot: Pick<Bot, 'purpose'>): string | undefined => VOICE_LINE.exec(bot.purpose)?.[1]?.trim() || undefined
export const workOf = (purpose: string): string => purpose.replace(VOICE_LINE, '').trim()
export const withVoice = (work: string, voice: string): string => `${work.trim().slice(0, 1900)}\n말투: ${voice.replace(/\s+/g, ' ').trim().slice(0, 80)}`.trim()

const clip = (text: string, max: number): string => { const line = text.replace(/\s+/g, ' ').trim(); return Array.from(line).length > max ? `${Array.from(line).slice(0, max).join('')}…` : line }
const BUSY = ['hired', 'working', 'reviewing']

const VERB_NOUNS: [RegExp, string][] = [[/찾아\s*(봐|보고)?$/u, '찾기'], [/알아\s*(봐|보고)$|알려$/u, '알아보기'], [/(써|쓰고)$/u, '쓰기'], [/(뽑아|뽑고)$/u, '뽑기'], [/(만들어|만들고)$/u, '만들기'], [/(골라|고르고)$/u, '고르기']]
export function jobTitle(brief: string): string {
  let line = (handedFrom(brief)?.brief ?? brief).split('\n')[0]!.replace(/^[#|<`\s-]+/, '').replace(/\s*\([^()]*\)/g, '').replace(/[\s.!?~。]+$/u, '')
  line = line.replace(/(\S+?)게\s*(?:해|시켜)(?:\s*(?:줘요?|주세요))?$/u, '$1기')
  const asked = line.replace(/\s*(?:줘요?|주세요|줄래요?|주라)$/u, '').replace(/해서\s*(?:\S+\s+){0,2}(?:정리|알려|전달|말|보여)(?:해)?$/u, '해')
  if (asked !== line || /(하고|해서|하기)$/u.test(line)) line = asked.replace(/([가-힣])\s*(?:해|하고|해서|하기)$/u, '$1')
  for (const [verb, noun] of VERB_NOUNS) line = line.replace(verb, noun)
  return clip(line.replace(/([가-힣]{2,})[을를]\s+(\S+)$/u, '$1 $2'), 40)
}
const jobOf = (member: TeamMember): string => member.title?.trim() || jobTitle(member.brief)
const COUNT_WORDS: Record<string, number> = { 두: 2, 세: 3, 네: 4, 다섯: 5 }
export function askedCount(brief: string): number {
  const said = /(\d{1,2}|두|세|네|다섯)\s*(?:개|가지|줄|건|편|문장)(?![가-힣]*월)/u.exec((handedFrom(brief)?.brief ?? brief).split('\n')[0]!)?.[1]
  const n = said ? COUNT_WORDS[said] ?? Number(said) : 0
  return n >= 2 && n <= 10 ? n : 0
}

function liveWork(bot: Bot, tasks: readonly DelegatedTask[]): { name: string; working?: string | undefined; waiting?: string | undefined; last?: { at: string; what: string; unfinished: boolean } | undefined } {
  const own = tasks.filter(task => task.botId === bot.id)
  const parts = tasks.flatMap(task => (task.team?.members ?? []).filter(member => member.botId === bot.id).map(member => ({ member, open: task.state === 'running' || task.state === 'waiting', at: member.finishedAt ?? task.updatedAt })))
  const part = (state: (member: TeamMember) => boolean): string | undefined => { const hit = parts.find(one => one.open && state(one.member)); return hit && jobOf(hit.member) }
  const named = (task: DelegatedTask): string => { const served = task.from && tasks.find(one => one.id === task.from!.job)?.team?.members.find(one => one.id === task.from!.part); return served ? jobOf(served) : jobTitle(task.goal) }
  const goal = (test: (task: DelegatedTask) => boolean): string | undefined => { const hit = own.find(test); return hit && named(hit) }
  const working = goal(task => task.state === 'running' || task.state === 'queued' || task.state === 'waiting' && !!task.awaitingEmployees) ?? part(member => BUSY.includes(member.state))
  const waiting = working ? undefined : goal(task => task.state === 'waiting') ?? part(member => member.state === 'waiting')
  const last = [...own.filter(task => task.state === 'done').map(task => ({ at: task.updatedAt, what: named(task), unfinished: false })), ...parts.filter(one => one.member.state === 'done' || one.member.state === 'released').map(one => ({ at: one.at, what: jobOf(one.member), unfinished: !!one.member.unfinished }))].sort((a, b) => b.at.localeCompare(a.at))[0]
  return { name: bot.name.trim(), working, waiting, last }
}

export const TEAM_MEMORY = '_team'
export async function teamRecord(paths: VaultPaths): Promise<BotMemoryFile> {
  const ids = (await memoryIds(paths)).filter(isTeamRecord)
  const all = mergeMemory(...await Promise.all(ids.map(id => loadBotMemory(paths, id))))
  return { facts: all.facts, turns: all.turns }
}

export const isTeamRecord = (id: string): boolean => id === TEAM_MEMORY || id.startsWith(`${TEAM_MEMORY}-`)

export async function markRecordDone(paths: VaultPaths): Promise<void> {
  const ids = await memoryIds(paths)
  const record = new Set((await teamRecord(paths)).facts.map(fact => normalizeFact(fact.text).toLowerCase()))
  for (const id of ids.filter(one => one !== PERSON_MEMORY)) {
    const team = isTeamRecord(id)
    const done = (await loadBotMemory(paths, id)).facts.filter(fact => fact.kind === undefined && (team || record.has(normalizeFact(fact.text).toLowerCase())))
    if (done.length) await applyKinds(paths, id, new Map(done.map(fact => [fact.id, 'done' as const])))
  }
}

export const TEAM_LINES_CHARS = 2_400
const PURPOSE_CHARS = 80
export async function teamContext(paths: VaultPaths, self: string, tasks: readonly DelegatedTask[], lead = false, members?: readonly string[]): Promise<string> {
  const team = teammates(await loadBots(paths), self).filter(bot => !members || members.includes(bot.id))
  if (!team.length) return ''
  const lines = [members ? 'The other members of this room:' : 'Your team:'], rest: string[] = [], queued = lead ? (await openItems(paths)).filter(item => item.state === 'queued') : []
  for (const bot of team) {
    const live = liveWork(bot, tasks), label = bot.label?.trim(), role = bot.madeFor ? `made for ${JSON.stringify(bot.madeFor.covers)}: hand them anything more on it; a new subject gets a new bot` : label, purpose = lead ? clip(workOf(bot.purpose), PURPOSE_CHARS) : ''
    const inbox = queued.filter(item => item.botId === bot.id).length, now = live.working ? `working on ${live.working}` : live.waiting ? `waiting for an answer on ${live.waiting}` : ''
    const job = `${role ? ` (${role})` : ''}${purpose && purpose !== label ? `. Purpose: ${purpose}` : ''}${inbox ? `. Inbox: ${inbox} waiting` : ''}`
    const line = `- ${live.name}${job}${now ? `. Now: ${now}` : ''}${live.last ? `. Last ${live.last.unfinished ? 'left unfinished' : 'finished'}: ${live.last.what} (${live.last.at.slice(0, 10)})` : ''}.`
    if (rest.length || [...lines, line].join('\n').length > TEAM_LINES_CHARS) rest.push(live.name)
    else lines.push(line)
  }
  return [...lines, ...(rest.length ? [`Also ${members ? 'here' : 'on the team'}: ${rest.join(', ')}.`] : [])].join('\n')
}

export async function teamDone(paths: VaultPaths, from: string, to: string): Promise<{ done: string[] }> {
  return { done: (await teamRecord(paths)).facts.filter(fact => { const day = ymd(new Date(fact.at)); return day >= from && day <= to }).sort((a, b) => a.at.localeCompare(b.at)).map(fact => fact.text) }
}

const ymd = (day: Date): string => `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`

export interface AssignHost {
  change<T>(work: (task: DelegatedTask, tasks?: readonly DelegatedTask[]) => T): Promise<T | undefined>
  release(ids: string[]): Promise<void>
  later(ids: string[]): Promise<void>
  running(): Promise<Array<Pick<AssignHost, 'change' | 'later' | 'release'> & { parts: TeamMember[]; owner?: string; group?: string; askedAt?: string; steerable(id: string): boolean; rebrief(parts: readonly TeamMember[]): void; tell(line: string): Promise<string[]> }>>
  self: string
  person?(): string
  said?(): string
  toAnswer?(): Promise<string[]>
  members?(): Promise<string[]>
  since?: string
  again?(who: string, part: { covers: string; brief: string }): Promise<{ ok: true } | { ok: false; reason: string } | undefined>
  peer(to: SentWho, part: { id: string; brief: string }, options?: { from?: SentWho; note?: true; job?: string }): Promise<EnqueueResult>
  job(taskId: string): Pick<AssignHost, 'change' | 'later'>
}

export const handoffBrief = (brief: string, from: string, result: string, job = ''): string => {
  const what = clip((handedFrom(job)?.brief ?? job).split('\n')[0]!.replace(/[()]/g, ' '), 80)
  return `${brief}\n\nHanded over by ${from}${what ? ` (their job: ${what})` : ''}. Work from this result, and keep the facts you use from it as they are:\n${result.replace(CUT_SHORT, '')}`
}
export function chainPart(task: DelegatedTask, m: TeamMember & { then: NonNullable<TeamMember['then']> }, at: string): string {
  const to = createMember(task, m.parentId, { role: m.then.who, brief: handoffBrief(m.then.brief, m.role, m.handBack ? JSON.stringify({ items: m.handBack.items }) : m.result ?? '', m.brief), botId: m.then.botId, peer: { inbox: '' }, givenBy: { task: task.id, part: m.id, ...(m.botId ? { botId: m.botId } : {}) }, ...(m.then.voice ? { voice: m.then.voice } : {}), title: m.then.own?.covers || jobTitle(m.then.brief), lookup: true, ...(m.background ? { background: true as const } : {}), ...(m.late ? { late: true as const } : {}) }, at, true).id
  logTask(task, `${m.role} handed over to ${m.then.who}`)
  return to
}

export function ownShare(task: DelegatedTask, m: TeamMember, at: string): TeamMember | undefined {
  const then = m.then
  if (!then?.own || memberOpen(m) || task.team!.members.some(one => one.givenBy?.task === task.id && one.givenBy.part === m.id)) return undefined
  delete m.then
  logTask(task, `${then.who} starts without ${m.role}`)
  return createMember(task, m.parentId, { role: then.who, brief: then.own.brief, botId: then.botId, peer: { inbox: '' }, ...(then.voice ? { voice: then.voice } : {}), title: then.own.covers, lookup: true, ...(m.background ? { background: true as const } : {}), ...(m.late ? { late: true as const } : {}) }, at, true)
}

export async function teammateOf(paths: VaultPaths, botId: string, ask: string, now?: Date): Promise<Teammate> {
  const bot = (await loadBots(paths)).find(one => one.id === botId)
  if (!bot) return {}
  const role = bot.label?.trim(), work = workOf(bot.purpose), how = voiceOf(bot), memory = memoryBlock(await loadBotMemory(paths, PERSON_MEMORY), await loadBotMemory(paths, botId), ask, now)
  return { ...(role ? { role } : {}), ...(work && work !== role ? { work } : {}), ...(how ? { how } : {}), ...(memory ? { memory } : {}) }
}

export async function keptForPart(paths: VaultPaths, ask: string, now?: Date): Promise<Teammate> {
  const memory = memoryBlock(await loadBotMemory(paths, PERSON_MEMORY), { facts: [], turns: 0 }, ask, now)
  return memory ? { memory } : {}
}

export async function employeeWriteBack(paths: VaultPaths, job: { botId: string; brief: string; result: string; title?: string; data?: MemberData | undefined }, now = new Date()): Promise<void> {
  const bots = await loadBots(paths), bot = bots.find(one => one.id === job.botId)
  if (!bot) return
  const from = handedFrom(job.brief)
  const found = job.result.trim().replace(CUT_SHORT, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(ADDRESS, '').replace(/\s+[—–-]\s*(?=\n|$)/g, '').replace(/\s+/g, ' ').trim()
  const what = `${job.title?.trim() || jobTitle(job.brief)}${from ? ` (${from.from}한테 받아서)` : ''}`, tail = ` (${bot.name}, ${ymd(now)})`
  const line = `${what} → ${job.data ? brought(job.data) : found ? clip(found, Math.max(20, 150 - Array.from(what).length - tail.length)) : UNFINISHED}${tail}`
  await recordFacts(paths, bot.id, [{ text: line, kind: 'done' }], now)
  await recordFacts(paths, TEAM_MEMORY, [{ text: line, kind: 'done' }], now)
}
const UNFINISHED = '다 못 끝냈어요'
const NOTHING_NEW = '새로 나온 게 없었어요'
const brought = (d: MemberData): string => {
  const items = d.facts.filter(f => !f.listing && !f.rest), first = items[0]?.name?.trim()
  if (d.items?.length) return `${d.items.length}개 써 왔어요`
  if (d.nothing || !d.facts.length) return d.nothing ? NOTHING_NEW : '못 찾았어요'
  return items.length > 1 ? `${first ? `${first} 등 ` : ''}${items.length}개 찾았어요` : first ? `${first} 찾았어요` : '찾았어요'
}

const ADDRESS = /https?:\/\/[^\s)\]>"'|]+/g
export const CUT_SHORT = /\n\((?:[^()\n]*한도에서 멈춤[^()\n]*|stopped at [^()\n]*)\)$/
const atWork = (m: TeamMember): boolean => m.state === 'hired' || m.state === 'working'
const LABEL_CHARS = 120
const named = (parts: TeamMember[], m: TeamMember, name: string): boolean => { const tag = partTag({ team: { members: parts } }, m); return jobPart(m) && [m.id, m.title, m.self, m.role, tagText(tag), tagText({ ...tag, covers: '' })].some(one => !!one && fold(one) === fold(name)) }
const nameable = (members: readonly TeamMember[]): string[] => members.filter(m => jobPart(m) && m.state !== 'released').map(m => m.title || m.role)
export type PartOutcome = 'found' | 'nothing-in-period' | 'working' | 'unfinished'
export const partOutcome = (m: TeamMember): PartOutcome => atWork(m) ? 'working' : m.data?.nothing ? 'nothing-in-period' : m.data?.facts.length || m.data?.items?.length || (!m.unfinished && !m.data && !!delivered(m)) ? 'found' : 'unfinished'

const partsOf = (task: DelegatedTask | undefined): TeamMember[] => (task?.team?.members ?? []).filter(m => m.background && (!!m.botId || !!m.own) && !(m.state === 'released' && !m.result))
export const teamFiles = (task: DelegatedTask | undefined, ending = false): FileCard[] => oneOfEach(partsOf(task).flatMap(m => atWork(m) && !ending ? [] : m.cards ?? []))
export function lateParts(task: DelegatedTask): string[] {
  const parts = (task.team?.members ?? []).filter(m => m.background && jobPart(m))
  const open = parts.filter(atWork)
  return task.team?.lateTold || parts.some(m => m.late) ? [] : open.map(m => m.id)
}
export function markLate(task: DelegatedTask): string[] {
  const ids = [...lateParts(task), ...(task.team?.members ?? []).filter(m => m.friend && atWork(m) && !m.late).map(m => m.id)]
  for (const m of task.team?.members ?? []) if (ids.includes(m.id)) m.late = true
  return ids
}
export function lateShown(task: DelegatedTask, seen: DelegatedTask = task): void {
  const team = task.team
  if (!team?.members.some(m => m.late)) return
  team.lateTold = true
  if (!seen.team?.members.some(m => m.late && atWork(m) && !m.friend)) team.lateDone = true
}
export const lateOwed = (task: DelegatedTask): boolean => !!task.team?.members.some(m => m.late && !m.friend) && !task.team.lateDone

export function friendPart(task: DelegatedTask, friend: { id: string }, bot: { id: string; name: string; lead?: boolean }, question: string, at: string, tasks: readonly DelegatedTask[], away: boolean): { id: string } | { refused: string } {
  task.team ??= newTeam()
  const refused = hireRefusal(task, null, 1, 0, tasks)
  if (refused) return { refused }
  return { id: createMember(task, null, { role: bot.name, brief: question, friend: friend.id, ...bot.lead ? {} : { friendBot: bot.id }, background: true, ...away ? { late: true as const } : {} }, at).id }
}

const openFriendPart = (task: DelegatedTask | undefined, part: string): TeamMember | undefined => task?.team?.members.find(one => one.id === part && !!one.friend && atWork(one))
export const friendPartOpen = (task: DelegatedTask | undefined, part: string): boolean => !!openFriendPart(task, part)
export function reopenFriendPart(task: DelegatedTask, part: string): void {
  if (task.state === 'stopped') return
  const m = task.team?.members.find(one => one.id === part && !!one.friend)
  if (!m || atWork(m)) return
  backToWork(task, m, 'working')
  m.late = true
}
export function friendLanded(task: DelegatedTask, part: string, back: { answer?: string; reason?: string }, at: string): 'joined' | 'late' | undefined {
  if (task.state === 'stopped') return undefined
  const m = openFriendPart(task, part)
  if (!m) return undefined
  Object.assign(m, back.answer !== undefined ? { state: 'done', result: back.answer } : { state: 'failed', ended: 'no-result', result: `Failed: ${REFUSED_WORDS[back.reason ?? ''] ?? REFUSED_WORDS['no_answer']}` }, { finishedAt: at })
  return joined(task, m)
}
function joined(task: DelegatedTask, m: TeamMember): 'joined' | 'late' {
  if (!m.late) return 'joined'
  if (task.state === 'done') markTold(task, jobParts(task).filter(one => one.id !== m.id).map(one => one.id))
  if (ENDED.includes(task.state)) { Object.assign(task, transitionJob(task, { type: 'state', state: 'waiting' })); task.awaitingEmployees = true }
  return 'late'
}

export function askPart(task: DelegatedTask, to: SentWho, question: string, at: string): string {
  task.team ??= newTeam()
  return createMember(task, null, { role: to.name, brief: question, botId: to.id, peer: { inbox: '' }, askedBy: task.botId, lookup: true, background: true, title: jobTitle(question) }, at, true).id
}
export function dropPart(task: DelegatedTask, ids: readonly string[]): void {
  if (task.team) task.team.members = task.team.members.filter(m => !ids.includes(m.id))
}

export interface PeerSend { task: Pick<DelegatedTask, 'id' | 'botId' | 'from' | 'dueAt'>; part: { id: string; brief: string; attempt?: number }; from: SentWho; to: SentWho; note?: true; perHour?: number; split?: true }
export const peerThread = (task: PeerSend['task'], part: string, attempt = 0): PeerThread => ({ root: rootOf(task), job: task.id, part, hop: (task.from?.hop ?? 0) + 1, path: [...(task.from?.path ?? []), task.botId], ...(task.dueAt ? { due: task.dueAt } : {}), ...(attempt ? { attempt } : {}) })
let sending: Promise<unknown> = Promise.resolve()
export function sendPeer(paths: VaultPaths, send: PeerSend, now = new Date()): Promise<EnqueueResult> {
  const next = sending.then(async (): Promise<EnqueueResult> => {
    const { task, part, from, to } = send, at = now.toISOString(), thread = peerThread(task, part.id, part.attempt)
    const sent = await enqueue(paths, { id: peerItemId(task.id, part.id, part.attempt), botId: to.id, kind: 'bot', text: part.brief, from, thread, replyExpected: !send.note }, now, { ...(send.perHour === undefined ? {} : { perHour: send.perHour }), ...(send.split ? { split: true } : {}) })
    if (!sent.ok || sent.existing) return sent
    await recordSent(paths, { from, job: task.id, to, parts: [{ id: part.id, brief: part.brief }], at, state: send.note ? 'done' : sent.position > 1 ? 'queued' : 'running' })
    await changeLinks(paths, links => { links.log.push({ at, from: task.botId, to: to.id, outcome: 'delivered', ...(send.split ? { split: true } : {}) }) })
    return sent
  })
  sending = next.catch(() => undefined)
  return next
}

export interface PeerBack { state: 'done' | 'nothing' | 'failed' | 'stopped'; handBack?: HandBack; answer?: string; files?: FileCard[]; cause?: PartCause; line?: string; attempt?: number }
export const PEER_ENDED: Record<'failed' | 'stopped', string> = { failed: 'Failed: their work on it ended without a result.', stopped: 'Stopped: the person stopped their work on it.' }
export function peerLanded(task: DelegatedTask, part: string, back: PeerBack, at: string): 'joined' | 'late' | undefined {
  if (task.state === 'stopped') return undefined
  const m = task.team?.members.find(one => one.id === part && !!one.peer && memberOpen(one))
  if (!m || (back.attempt ?? 0) !== (m.attempts?.length ?? 0)) return undefined
  if (m.state === 'waiting') m.late = true
  const text = back.answer?.trim(), files = back.files?.length ? { files: back.files } : {}
  if (back.state === 'nothing' || back.state === 'done' && back.handBack) settleMember(m, { answer: '', handBack: back.handBack ?? { items: [], status: 'nothing' }, ...files }, at)
  else if (back.state === 'done' && text) Object.assign(m, { state: 'done', result: text, finishedAt: at, ...(back.files?.length ? { cards: structuredClone(back.files) } : {}) })
  else {
    const ended = back.state === 'stopped' ? 'stopped' : back.state === 'done' ? 'no-result' : back.cause === 'timed-out' || m.late ? 'timed-out' : 'error'
    Object.assign(m, { state: 'failed', ended, cause: back.cause ?? (ended === 'stopped' || ended === 'timed-out' ? ended : 'other'), ...(back.line?.trim() ? { failing: withoutSecrets(back.line.replace(/\s+/g, ' ').trim(), back.line).slice(0, FAILING_CHARS) } : {}), result: PEER_ENDED[back.state === 'stopped' ? 'stopped' : 'failed'], finishedAt: at, ...(back.files?.length ? { cards: structuredClone(back.files) } : {}) })
  }
  return joined(task, m)
}

const FAILING_CHARS = 160
export const RETRY_CAP = 'retry-cap'
export function retryPart(task: DelegatedTask, part: string): { attempt: number } | { refused: string } {
  const m = task.team?.members.find(one => one.id === part)
  if (!m?.botId || !m.peer || m.friend || partView(m) !== 'failed') return { refused: 'not-failed' }
  if (!partRetry(task, m)) return { refused: task.state === 'stopped' ? 'job-stopped' : RETRY_CAP }
  m.attempts = [...(m.attempts ?? []), { by: partName(m), ended: m.ended ?? 'error' }]
  backToWork(task, m, 'hired')
  m.peer = { inbox: peerItemId(task.id, m.id, m.attempts.length) }
  logTask(task, `Sent again to ${partName(m)} (${m.attempts.length}/${PART_RETRIES})`)
  return { attempt: m.attempts.length }
}



const partWords = (part: { covers?: string; brief: string }): string => part.covers || jobTitle(part.brief)
const NO_JOB = 'This thread has no running job to add parts to.'
export const ROOM_JOB_OPEN = 'room-job-open'
const nothing = (reason: string, more: Record<string, unknown> = {}): string => JSON.stringify({ started: [], refused: [{ reason, ...more }] })
const ownedBy = (owner: string | undefined): string | undefined => owner ? nothing(ROOM_JOB_OPEN, { owner }) : undefined
const JOB_ENDED = 'The job ended before these parts could start.'
const newTeam = (): TaskTeam => ({ members: [], hires: 0, maxHires: TEAM_MAX_HIRES, maxDepth: TEAM_MAX_DEPTH, big: false })
const DAY = /^\d{4}-\d{2}-\d{2}$/
const object = (value: unknown): Record<string, unknown> | undefined => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const periodOf = (value: unknown): { period: { from: string; to: string } } | Record<string, never> => {
  const from = said(object(value)?.['from'], 10), to = said(object(value)?.['to'], 10)
  return DAY.test(from) && DAY.test(to) && from <= to ? { period: { from, to } } : {}
}
const wantOf = (value: unknown): { want: number } | Record<string, never> => Number.isInteger(value) && (value as number) > 0 ? { want: value as number } : {}

type Part = { who: string; self?: string; told?: string; named?: true; renamed?: true; at?: string; brief: string; covers: string; make: boolean; note: boolean; want?: number; period?: Period }
type Then = { who: string; brief: string; after: string; own?: Part }
type Running = Awaited<ReturnType<AssignHost['running']>>[number]
const unnamed = (m: TeamMember): boolean => !m.botId && !m.friend && !m.own
const ownName = (written: string, active: readonly Bot[], held: readonly string[]): string => {
  const head = nameFromLabel(written), holder = active.find(bot => bot.name.trim() === head)
  return (holder ? fold(holder.madeFor?.covers ?? '') === fold(written) : !held.includes(head)) ? head : written
}
const isPart = (m: TeamMember, part: Part): boolean => part.at ? m.id === part.at : part.who ? !!m.botId && m.role === part.who : unnamed(m) && m.self === part.self && !!part.covers && fold(m.title ?? '') === fold(part.covers)
const briefed = (part: Part): Part => part.brief ? part : { ...part, brief: part.covers }
const NO_BOTS = 'none'
const helperless = (who: string): string => [UNNAMED, NO_BOTS].includes(fold(who)) ? '' : who
const labelOf = (value: unknown): string => {
  const cut = clipped(said(value, 300), COVERS_CHARS), open = Math.max(cut.lastIndexOf('('), cut.lastIndexOf('['))
  return open > 0 && !/[)\]]/.test(cut.slice(open)) ? cut.slice(0, open).trim() : cut
}
const wholeBrief = (row: Record<string, unknown>): string => { const whole = said(row['covers'], 300), brief = String(row['brief'] ?? '').trim(); return (whole === labelOf(whole) || brief.includes(whole) ? brief : [whole, brief].filter(Boolean).join('\n')).slice(0, 1500) }
const partOf = (row: Record<string, unknown>): Part => ({ who: helperless(said(row['who'], 60)), brief: wholeBrief(row), covers: labelOf(row['covers']), make: row['make'] === true, note: row['reply'] === false, ...wantOf(row['want']), ...periodOf(row['period']) })
function namedIn(text: string, team: readonly Bot[]): string[] {
  const held = team.map(bot => bot.name.trim()).filter(name => name && fold(text).includes(fold(name)))
  return held.filter(name => !held.some(other => other !== name && fold(other).includes(fold(name))))
}
const changes = { type: 'array', items: { type: 'object' } } as const
const partsSchema = { type: 'array', maxItems: TEAM_MAX_HIRES, items: { type: 'object', required: ['covers'], properties: { who: { type: 'string', description: 'A teammate, or a bot they want: a new name, after its work. Else empty.' }, covers: { type: 'string', description: 'A few words.' }, brief: { type: 'string', description: 'Only what the ask lacks.' }, want: { type: 'integer', minimum: 1, description: 'Count asked.' }, period: { type: 'object', required: ['from', 'to'], description: 'Only dated news and events, YYYY-MM-DD.', properties: { from: who, to: who } }, make: { type: 'boolean', description: 'Make or change a file, or act on a page.' } } } } as const

function sameForOthers(asked: readonly Record<string, unknown>[], crew: readonly string[], me: string, each: string, purpose: (name: string) => string): string {
  const others = crew.filter(name => name !== me), given = asked.map(row => { const who = helperless(said(row['who'], 60)), covers = labelOf(row['covers']), own = fold(purpose(who)).split(/[^\p{L}\p{N}]+/u); return { who, covers: (who ? covers.split(who).join('') : covers).split(/([^\p{L}\p{N}]+)/u).filter(word => !own.includes(fold(word)) || !word.trim()).join('') } })
  const bare = (covers: string): string => fold(covers).replace(/[^\p{L}\p{N}]+/gu, ''), [first] = given
  if (!first || others.length < 2 || given.length !== others.length || !others.every(name => given.some(row => fold(row.who) === fold(name))) || !bare(first.covers) || given.some(row => bare(row.covers) !== bare(first.covers))) return ''
  return each || first.covers.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
}

export function assignTool(paths: VaultPaths, host: AssignHost, changed: () => void): AgentTool {
  return sayFirst({
    name: 'assign', effect: 'act', acts: false,
    facts: true,
    description: 'A teammate\'s work is theirs: hand an ask\'s parts to teammates or helpers side by side, faster than you. then hands a part\'s result to another teammate. One merged result comes here.',
    argsSchema: {
      type: 'object', additionalProperties: false, required: host.members ? ['allWord', 'each', 'ask'] : ['ask', 'newBots', 'parts'],
      properties: { ...(host.members ? { allWord: { type: 'string', description: 'The word in their message that means every one of you, copied from it letter for letter in their language, never a word of yours. Empty when it names who does what, or has no such word.' }, each: { type: 'string', description: 'With allWord: what one member does, in a few words, and no parts, no then. Else empty.' } } : {}), ask: { type: 'string', description: 'Count, period, constraints, in their words.' }, ...(host.members ? {} : { newBots: { type: 'string', description: 'Copied from their message in their language: whom they give it to, as a number of bots or a bot each. none: helpers.' } }), separate: { type: 'boolean', description: 'Apart from the open job.' }, parts: partsSchema, then: { type: 'object', required: ['who', 'brief'], properties: { who, brief: who, after: { type: 'string', description: 'Whose; default first.' } } } },
    },
    async run(args, { say = '' }) {
      const copied = (value: unknown): number => { const message = fold(host.said?.() ?? ''), copy = fold(said(value, 60)).split(/[^\p{L}\p{N}]+/u).filter(Boolean); return copy.filter(word => message.includes(word)).length / (copy.length || 1) }
      const asked = rows(args['parts']), crew = await host.members?.() ?? [], team = crew.length ? await loadBots(paths) : [], names = (text: string): boolean => crew.some(name => fold(text).includes(fold(name)))
      const each = !crew.length ? '' : copied(args['allWord']) > 0.5 && !names(said(args['allWord'], 60)) ? said(args['each'], COVERS_CHARS) : names(host.said?.() ?? '') ? '' : sameForOthers(asked, crew, team.find(bot => bot.id === host.self)?.name.trim() ?? '', said(args['each'], COVERS_CHARS), name => { const bot = team.find(bot => fold(bot.name) === fold(name)); return `${bot?.label ?? ''} ${bot?.purpose ?? ''}` })
      const wanted = said(args['newBots'], 60), bots = !host.members && !!wanted && !fold(wanted).startsWith(NO_BOTS)
      const read = (each ? crew.map(name => ({ who: name, covers: each })) : asked).map(partOf).map(briefed), roster = bots ? await loadBots(paths) : [], held = bots ? [...(await loadArchivedBots(paths)).map(bot => bot.name.trim()), host.person?.() ?? ''] : [], mates = bots && read.length && read.every(part => !part.who) ? teammates(roster, host.self) : [], whom = mates.find(bot => fold(bot.name) === fold(wanted))?.name.trim(), inField = whom ? [] : namedIn(wanted, mates)
      if (inField.length) return nothing('newBots-holds-a-teammate-and-no-row-names-anyone', { teammates: inField, forTheirWork: 'their name as who on that row', forANewBot: 'a new name as who on that row' })
      const promised = !host.members && !bots && !!say && !!read.length && read.every(part => !part.who) ? namedIn(say, teammates(await loadBots(paths), host.self).filter(bot => !bot.madeFor)) : []
      if (promised.length) return nothing('say-names-a-teammate-and-no-row-names-anyone', { teammates: promised, forTheirWork: 'their name as who on that row', forHelpers: 'a say that names no teammate' })
      const nameless = new Map(read.filter(part => bots && !part.who && !whom).map(part => [part, ownName(part.covers, roster, held)]))
      const share = (part: Part): string => part.want ? `${read.indexOf(part)}` : fold(part.brief)
      const sharing = (part: Part): string[] => [...new Set([...nameless.keys()].filter(one => fold(one.covers) === fold(part.covers)).map(share))]
      const newName = (part: Part): string => sharing(part).length > 1 ? numberedName(nameless.get(part)!, sharing(part).indexOf(share(part)) + 1) : nameless.get(part)!
      const parts = read.map(part => ({ ...part, ...(bots ? { named: true as const, who: part.who || whom || newName(part), ...(!part.who && !whom && sharing(part).length > 1 ? { renamed: true as const } : {}) } : {}), ...(say ? { told: say.slice(0, 300) } : {}) }))
      const given = each ? undefined : object(args['then'])
      const then = given ? { who: said(given['who'], 60), brief: String(given['brief'] ?? '').trim().slice(0, 1500), after: said(given['after'], 60) } : undefined
      if ((!parts.length && !then) || parts.length > TEAM_MAX_HIRES) return nothing('parts-count', { min: 1, max: TEAM_MAX_HIRES })
      const [open] = await host.running(), separate = args['separate'] === true, theirs = ownedBy(open?.owner ?? (separate ? open?.group : undefined))
      if (theirs) return theirs
      const job = separate ? undefined : open
      const retried = await sentAgain(host, parts), fresh = parts.filter(part => !retried.has(part)).map(part => { const m = part.who && job?.parts.find(m => unnamed(m) && jobPart(m) && memberOpen(m) && fold(m.title ?? '') === fold(part.who)); return m ? { ...part, who: '', covers: m.title! } : part })
      const again = { started: [...retried].flatMap(([part, out]) => out.ok ? [{ who: part.who, part: partWords(part), again: true }] : []), refused: [...retried].flatMap(([part, out]) => out.ok ? [] : [{ who: part.who, reason: out.reason }]) }
      if (!fresh.length && !then) return JSON.stringify({ started: again.started, ...(again.refused.length ? { refused: again.refused } : {}) })
      const { rows: rowsNow, rebriefs, open: theirOpen } = joinRows(job, fresh)
      const plan = await assignPlan(paths, host, changed, onCard(String(args['ask'] ?? '').trim().slice(0, 1500), say && `They were told: ${say.slice(0, 300)}`), rowsNow, then, job, rebriefs.length ? m => rebriefs.some(part => theirOpen(part)!.id === m.id) : undefined, rebriefs)
      const out = typeof plan === 'string' ? plan : await assignApply(paths, host, plan)
      if (!retried.size) return out
      const rest = JSON.parse(out) as { started?: unknown[]; refused?: unknown[] }
      return JSON.stringify({ ...rest, started: [...again.started, ...rest.started ?? []], ...(again.refused.length || rest.refused?.length ? { refused: [...again.refused, ...rest.refused ?? []] } : {}) })
    },
  })
}

async function sentAgain(host: AssignHost, parts: readonly Part[]): Promise<Map<Part, { ok: true } | { ok: false; reason: string }>> {
  const retried = new Map<Part, { ok: true } | { ok: false; reason: string }>()
  for (const part of parts) { const out = part.who && !part.note ? await host.again?.(part.who, part) : undefined; if (out) retried.set(part, out) }
  return retried
}

interface AssignPlan {
  off: ((m: TeamMember) => boolean) | undefined; on: Pick<AssignHost, 'change' | 'later' | 'release'>
  then: Then | undefined; from: Bot | undefined; held: { taskId: string; id: string } | undefined; taken: TeamMember[]; alone: TeamMember[]
  staff: Map<string, Bot>; added: { addedToTeam?: string[] }; wanted: Wanted[]; ids: string[] | undefined; notes: Part[]; full: string[]; twice: Twice[]
  taskId?: string; lead?: { id: string; name: string }; rebriefed: TeamMember[]
}
type Wanted = { bot?: Bot; self?: string; brief: string; covers?: string; make: boolean; want?: number; period?: Period; then?: NonNullable<TeamMember['then']>; givenBy?: TeamMember['givenBy'] }
type Twice = { who?: string; part?: string; reason: string; owner?: string; madeFor?: string }
type Held = { who: string; covers: string; brief: string; owner: string }
const SAME_PART = 'same-part'
export const MADE_FOR_OTHER = 'made-for-other-work'
export const ANSWERS_ITSELF = 'answers-this-message-itself'
type Work = Pick<Held, 'covers' | 'brief'> & { who?: string }
const twoBots = (a: Work, b: Work): boolean => !!(a.who && b.who && fold(a.who) !== fold(b.who))
export const sameWork = (a: Work, b: Work): boolean => a.covers && b.covers ? fold(a.covers) === fold(b.covers) : fold(a.brief) === fold(b.brief) && !twoBots(a, b)
function doubled(held: Held[], rows: readonly Part[], lead: string): Map<Part, Twice> {
  const twice = new Map<Part, Twice>(), open = [...held], named = (part: Part): Part => ({ ...part, who: part.who || part.self || '' })
  const askedOfEach = (part: Part): boolean => new Set(rows.map(named).filter(one => one.who && sameWork(one, part)).map(one => fold(one.who))).size > 1
  const apart = (one: Held, part: Part): boolean => twoBots(one, named(part)) || fold(one.who) !== fold(named(part).who) && askedOfEach(part)
  for (const part of rows) {
    const same = held.find(one => sameWork(one, named(part)) && (open.includes(one) || !apart(one, part)))
    if (same) twice.set(part, { ...(part.who ? { who: part.who } : {}), part: partWords(part), reason: SAME_PART, owner: same.owner })
    else held.push({ who: named(part).who, covers: part.covers, brief: part.brief, owner: part.who || lead })
  }
  return twice
}
function joinRows(job: Running | undefined, fresh: readonly Part[]): { rows: Part[]; rebriefs: Part[]; open(part: Part): TeamMember | undefined } {
  const theirOpen = (part: Part): TeamMember | undefined => job?.parts.find(m => jobPart(m) && memberOpen(m) && isPart(m, part))
  const takes = (part: Part): TeamMember | undefined => { const m = theirOpen(part); return m && !m.friend && (m.state === 'hired' || !!job?.steerable(m.id)) && !!part.covers ? m : undefined }
  const labelled = (part: Part): boolean => !!job?.parts.some(m => jobPart(m) && memberOpen(m) && fold(m.title ?? '') === fold(part.covers))
  const more = fresh.filter(part => { const m = takes(part); return !!part.who && !part.note && m?.state === 'hired' && !!m.title && !labelled(part) })
  const widened = new Map([...new Set(more.map(part => part.who))].map(who => { const rows = fresh.filter(part => part.who === who && !part.note), m = takes(rows[0]!)!, base = rows.find(part => fold(part.covers) === fold(m.title!) && fold(part.brief) !== fold(m.brief)) ?? { ...rows[0]!, covers: m.title!, brief: m.brief, ...(m.want ? { want: m.want } : {}), ...(m.period ? { period: m.period } : {}) }; return [who, oneWork([base, ...rows.filter(part => more.includes(part))])] as const }))
  const rows = [...fresh.filter(part => part.note || !widened.has(part.who)), ...widened.values()]
  const rebriefs = rows.filter(part => { const m = takes(part); return !!m && (widened.get(part.who) === part || fold(m.title ?? '') === fold(part.covers) && fold(m.brief) !== fold(part.brief)) })
  return { rows, rebriefs, open: theirOpen }
}
function oneWork(rows: readonly Part[]): Part {
  const labels = [...new Map(rows.filter(row => row.covers).map(row => [fold(row.covers), row.covers])).values()], wants = rows.flatMap(row => row.want ?? [])
  const spans = [...new Map(rows.flatMap(row => row.period ? windows(row.period) : []).map(one => [datesOf(one), one])).values()], alike = spans.length < 2 && rows.every(row => row.period)
  const worded = (row: Part): string => alike || !row.period ? row.brief : `${row.brief}\nDates: ${windows(row.period).map(datesOf).join(', ')}.`
  const briefs = [...new Set(rows.map(row => !row.covers || row.brief.includes(row.covers) ? worded(row) : `${row.covers}\n${worded(row)}`))]
  const one: Part = { ...rows[0]!, covers: labels.join(', '), brief: briefs.join('\n'), make: rows.some(row => row.make) }
  delete one.want; delete one.period
  if (wants.length === rows.length) one.want = wants.reduce((sum, want) => sum + want, 0)
  if (rows.every(row => row.period)) one.period = { ...spans[0]!, ...(spans.length > 1 ? { more: spans.slice(1) } : {}) }
  return one
}
const NOTHING_TO_HAND = 'Has no finished work yet, so there is nothing to hand over.'
const ENDED = ['done', 'failed', 'stopped']
const openWork = (tasks: readonly DelegatedTask[], thread: string, botId: string): { task: DelegatedTask; member: TeamMember } | undefined =>
  tasks.filter(task => task.botId === thread && !ENDED.includes(task.state)).flatMap(task => (task.team?.members ?? []).filter(m => m.botId === botId && !m.then && atWork(m)).map(member => ({ task, member })))[0]
const lastWork = (tasks: readonly DelegatedTask[], thread: string, botId: string): { task: string; m: TeamMember } | undefined =>
  tasks.filter(task => task.botId === thread).flatMap(task => (task.team?.members ?? []).map(m => ({ task: task.id, m })))
    .filter(({ m }) => m.botId === botId && (m.state === 'done' || m.state === 'released') && m.review?.ok !== false && !!delivered(m))
    .sort((x, y) => (y.m.finishedAt ?? '').localeCompare(x.m.finishedAt ?? ''))[0]
const jobRefusal = (job: Running | undefined, count: number, task: DelegatedTask, tasks: readonly DelegatedTask[]): string => task.state !== 'running' && !job ? NO_JOB : hireRefusal({ ...task, team: task.team ?? newTeam() }, null, count, 0, tasks) ?? ''
function attachTo(task: DelegatedTask, id: string, then: NonNullable<TeamMember['then']>, at: string): string | boolean {
  const m = task.team?.members.find(one => one.id === id)
  if (!m || m.then || ENDED.includes(task.state) || m.state === 'failed' || m.state === 'released') return false
  m.then = then
  return m.state === 'done' ? chainPart(task, { ...m, then }, at) : true
}

async function assignPlan(paths: VaultPaths, host: AssignHost, changed: () => void, card: string, parts: Part[], then?: Then, job?: Running, off?: (m: TeamMember) => boolean, swap: readonly Part[] = []): Promise<AssignPlan | string> {
  const fits = off
  if (job && fits && !job.parts.some(m => jobPart(m) && m.state !== 'released' && fits(m))) {
    const gone = swap.length ? [] : job.parts.filter(m => jobPart(m) && fits(m))
    if (!gone.length) return nothing('no-such-part', { parts: nameable(job.parts) })
    if (!parts.length) return JSON.stringify({ started: [], takenOff: gone.map(m => m.title || partName(m)) })
    off = undefined
  }
  const on = job ?? host
  const blank = [...parts, ...(then ? [then] : [])].filter(one => !one.brief || one === then && !one.who), dropped: Twice[] = blank.filter(one => one.who || one.brief).map(one => ({ who: one.who, reason: 'no-brief' }))
  parts = parts.filter(part => !blank.includes(part))
  if (then && blank.includes(then)) then = undefined
  if (!parts.length && !then && blank.length) return nothing('no-brief')
  const giver = then && (then.after || parts.find(part => part.who)?.who), receiver = then?.who, handed = then?.brief ?? ''
  const theirs = giver && giver !== receiver ? parts.filter(part => part.who === receiver && !part.note && !swap.includes(part)) : []
  if (then && theirs.length) {
    const briefs = theirs.map(part => part.brief)
    then = { ...then, own: { ...theirs[0]!, brief: briefs.join('\n') }, brief: [...briefs.filter(brief => !handed.includes(brief)), handed].join('\n') }
    parts = parts.filter(part => !theirs.includes(part))
  }
  const active = await loadBots(paths), gone = await loadArchivedBots(paths), me = active.find(bot => bot.id === host.self)?.name.trim() ?? ''
  const mates = [...(job?.parts.filter(jobPart) ?? []).map(m => active.find(bot => bot.id === m.botId)), ...parts.filter(part => part.who && !part.note).map(part => active.find(bot => bot.id !== host.self && bot.name.trim() === part.who)).filter(Boolean)]
  const crewed = !host.members && !!job?.parts.some(jobPart) && job.parts.filter(jobPart).every(m => active.some(bot => bot.id === m.botId))
  if (mates.length && (crewed || mates.every(bot => bot?.madeFor))) parts = parts.map(part => part.who || part.self || !part.covers || swap.includes(part) ? part : { ...part, who: ownName(part.covers, active, [...gone.map(bot => bot.name.trim()), host.person?.() ?? '']) })
  const refusals: { who: string; reason: string }[] = then && [me, UNNAMED].includes(helperless(then.who) || UNNAMED) ? [{ who: then.who, reason: 'the-one-result' }] : []
  if (refusals.length) { if (then?.own) parts = [...parts, then.own]; then = undefined }
  if (parts.some(part => part.who !== me && !part.note)) parts = parts.map(part => part.who === me && !part.note ? { ...part, who: '', self: me, ...(part.told ? { brief: `${part.brief}\n${part.told}` } : {}) } : part)
  if (then && !then.after && !parts.some(part => part.who)) { dropped.push({ who: then.who, reason: 'then-needs-after' }); then = undefined }
  const staff = new Map(teammates(active, host.self).map(bot => [bot.name.trim(), bot]))
  const settled = new Set(parts.filter(part => part.renamed).map(part => part.who)), known = (who: string): boolean => !who || settled.has(who) || [...active, ...gone].some(bot => bot.name.trim() === who) || who === host.person?.(), shaped = (who: string): string => known(who) ? who : ownName(who, active, [...gone.map(bot => bot.name.trim()), host.person?.() ?? ''])
  parts = parts.map(part => shaped(part.who) === part.who ? part : { ...part, who: shaped(part.who) })
  if (then) then = { ...then, who: shaped(then.who), after: shaped(then.after) }
  const noted = parts.filter(part => part.note && part.who)
  parts = parts.filter(part => !noted.includes(part))
  if (then) then.after ||= parts.find(part => part.who)!.who
  if (then && then.after === then.who) { dropped.push({ who: then.who, reason: 'then-same-teammate' }); then = undefined }
  const besides = async (refused: Twice[], rest: Part[], after?: Then): Promise<AssignPlan | string> => {
    if (!rest.length && !after) return JSON.stringify({ started: [], refused })
    const plan = await assignPlan(paths, host, changed, card, rest, after, job, off, swap)
    if (typeof plan !== 'string') return { ...plan, twice: [...refused, ...plan.twice] }
    const told = JSON.parse(plan) as { refused?: unknown[] }
    return JSON.stringify({ ...told, refused: [...refused, ...told.refused ?? []] })
  }
  if (dropped.length) return besides([...dropped, ...refusals], [...parts, ...noted], then)
  const source = then && !parts.some(part => part.who === then!.after) ? then.after : undefined
  const hiring = new Map<string, string>()
  for (const one of [...parts.filter(part => part.who), ...noted, ...(then ? [then] : [])]) {
    if (staff.has(one.who) || hiring.has(one.who)) continue
    if (one.who === host.person?.()) refusals.push({ who: one.who, reason: 'the-person' })
    else if (active.some(bot => bot.name.trim() === one.who)) refusals.push({ who: one.who, reason: one.who === me ? 'self' : 'target-gone' })
    else if (one === then && !then.own && !gone.some(bot => bot.name.trim() === one.who)) refusals.push({ who: one.who, reason: 'the-one-result' })
    else hiring.set(one.who, partWords(one))
  }
  const words = fold(host.said?.() ?? ''), answering = new Set(await host.toAnswer?.() ?? []), here = await host.members?.() ?? []
  const elsewhere = (name: string, job: string): Bot | undefined => { const bot = staff.get(name); return bot?.madeFor && bot.madeFor.job !== job && !here.includes(name) && !words.includes(fold(bot.name)) ? bot : undefined }
  const atWorkElsewhere = (name: string, task: DelegatedTask, tasks: readonly DelegatedTask[]): boolean => { const bot = staff.get(name); return !!bot?.madeFor && !here.includes(name) && tasks.some(other => other.botId !== task.botId && !ENDED.includes(other.state) && !!other.team?.members.some(m => m.botId === bot.id && memberOpen(m))) }
  if (refusals.length) {
    const out = new Set(refusals.map(one => one.who)), rest = [...parts, ...noted].filter(part => !out.has(part.who)), after = then && !out.has(then.who) && !out.has(then.after) ? then : undefined
    return besides(refusals, [...rest, ...(!after && then?.own && !out.has(then.who) ? [then.own] : [])], after)
  }
  if (source && !staff.has(source)) return besides([{ who: source, reason: 'giver-not-on-team' }], [...parts, ...noted, ...(then!.own ? [then!.own] : [])])
  const from = source ? staff.get(source) : undefined
  const who = [...new Set([...hiring.keys(), ...[...parts, ...noted].map(part => part.who || partWords(part)), ...(then ? [then.who] : [])])].join(', ')
  const next = ({ who: name, brief, own }: Then): NonNullable<TeamMember['then']> => { const bot = staff.get(name)!, voice = voiceOf(bot); return { botId: bot.id, who: name, brief, ...(voice ? { voice } : {}), ...(own ? { own: { covers: partWords(own), brief: own.brief } } : {}) } }
  const wish = (last: { task: string; m: TeamMember } | undefined, rows: Part[]): Wanted[] => {
    const first = then && !from ? rows.findIndex(part => part.who === then!.after) : -1
    const wanted: Wanted[] = rows.map((part, i) => ({ ...part, ...(part.who ? { bot: staff.get(part.who)! } : {}), ...(i === first ? { then: next(then!) } : {}) }))
    if (then && from && last) wanted.push({ bot: staff.get(then.who)!, brief: handoffBrief(then.brief, from.name.trim(), last.m.result!, last.m.brief), givenBy: { task: last.task, part: last.m.id, botId: from.id }, make: false })
    return wanted
  }
  const create = (task: DelegatedTask, wanted: Wanted[], taken: TeamMember[], moved: TeamMember[], at: string): string[] => {
    const team = task.team ??= newTeam()
    if (card) team.ask = onCard(team.ask, card)
    const ids = wanted.map(one => {
      const voice = one.bot && voiceOf(one.bot)
      Object.assign(one, { covers: partWords(one), brief: withTold(team, one.brief) })
      return createMember(task, null, {
        role: one.bot?.name ?? UNNAMED, brief: one.brief, ...(one.self ? { self: one.self } : {}), ...(one.bot ? { botId: one.bot.id, peer: { inbox: '' } } : {}), ...(one.bot?.madeFor ? { made: true as const } : {}), ...(voice ? { voice } : {}), title: partWords(one),
        ...(one.make ? { make: true as const } : { lookup: true as const }),
        ...(one.want ? { want: one.want } : {}), ...(one.period ? { period: one.period } : {}),
        background: true as const, ...(job?.askedAt ? { askedAt: job.askedAt } : {}), ...(team.lateTold && !team.lateDone ? { late: true as const } : {}), ...(one.then ? { then: one.then } : {}), ...(one.givenBy ? { givenBy: one.givenBy } : {}),
      }, at, true).id
    })
    const joined = job && !card ? wanted.filter(one => !one.givenBy).map(one => partWords(one)) : []
    if (joined.length) team.ask = onCard(team.ask, `${NOW_ALSO} ${joined.join('; ')}`)
    logTask(task, job ? `Changed while working: added ${wanted.map(one => one.bot?.name ?? UNNAMED).join(', ') || 'nobody'}, took off ${taken.map(m => m.role).join(', ') || 'nothing'}${moved.length ? `, rebriefed ${moved.map(m => partName(m)).join(', ')}` : ''}` : `Assigned ${wanted.map(one => one.bot?.name ?? UNNAMED).join(', ')}`)
    return ids
  }
  const decide = (book: boolean) => (task: DelegatedTask, tasks: readonly DelegatedTask[] = [task]): { who: string; why: string; owner?: string } | Pick<AssignPlan, 'held' | 'taken' | 'alone' | 'wanted' | 'ids' | 'taskId' | 'lead' | 'rebriefed'> & { twice: Map<Part, Twice>; inPlace: Part[] } => {
    const held = from && openWork(tasks.map(one => one.id === task.id ? task : one), task.botId, from.id), last = from && !held ? lastWork(tasks, task.botId, from.id) : undefined
    if (from && !held && !last) return { who: source!, why: NOTHING_TO_HAND }
    const matched = off ? (task.team?.members ?? []).filter(m => jobPart(m) && m.state !== 'released' && off(m)) : []
    const inPlace = matched.filter(m => !m.friend && (m.state === 'hired' || m.state === 'working' && !!job?.steerable(m.id)))
    const swapped = parts.filter(part => swap.includes(part))
    const pairs = [...swapped.filter(part => part.at), ...swapped.filter(part => !part.at)].flatMap(part => { const at = Math.max(inPlace.findIndex(m => isPart(m, part)), part.at || part.who || !inPlace.length ? -1 : 0); return at < 0 ? [] : [{ m: inPlace.splice(at, 1)[0]!, part }] })
    const taken = withTheirs(task, matched.filter(m => !pairs.some(pair => pair.m === m)))
    const lead = active.find(bot => bot.id === task.botId)?.name.trim() || task.botId, owner = (m: TeamMember): string => m.botId || m.friend ? m.role : lead
    const open = (task.team?.members ?? []).filter(m => jobPart(m) && memberOpen(m) && !taken.includes(m))
    const asked = parts.filter(part => !pairs.some(pair => pair.part === part)), theirs = asked.filter(part => answering.has(part.who))
    const twice = doubled(open.map(m => { const swapped = pairs.find(pair => pair.m === m)?.part; return { who: m.botId ? m.role : m.self ?? '', covers: swapped ? swapped.covers : m.title ?? '', brief: swapped?.brief ?? m.brief, owner: owner(m) } }), asked.filter(part => !theirs.includes(part)), lead)
    for (const part of theirs) twice.set(part, { who: part.who, part: partWords(part), reason: ANSWERS_ITSELF })
    const barred = [...twice].find(([part]) => swap.includes(part))?.[1]
    if (barred) return { who: barred.who ?? barred.part!, why: barred.reason, owner: barred.owner! }
    const rows = parts.filter(part => !pairs.some(pair => pair.part === part) && !twice.has(part))
    const freed = taken.filter(m => !m.peer && (atWork(m) || m.state === 'waiting')).length
    const count = rows.filter(part => !part.who).length - freed
    const why = hiring.size || parts.length || noted.length || then || off ? jobRefusal(job, Math.max(0, count), task, tasks) : ''
    if (why) return { who, why }
    if (!book) return { held: undefined, taken, alone: [], wanted: [], ids: undefined, taskId: rootOf(task), rebriefed: [], twice, inPlace: pairs.map(pair => pair.part) }
    const ended = ENDED.includes(task.state), wanted = wish(last, rows)
    if (count > 0 && !ended) (task.team ??= newTeam()).hires += count
    const at = new Date().toISOString()
    takeOff(taken, at)
    for (const { m, part } of ended ? [] : pairs) rebrief(m, part, task.team)
    const moved = ended ? [] : pairs.map(pair => pair.m)
    if (moved.length) job?.rebrief(structuredClone(moved))
    const ids = ended ? undefined : wanted.length || off ? create(task, wanted, taken, moved, at) : []
    const alone = ended ? [] : taken.flatMap(m => ownShare(task, m, at) ?? [])
    return { held: held ? { taskId: held.task.id, id: held.member.id } : undefined, taken: structuredClone(taken), alone: structuredClone(alone), wanted, ids, taskId: task.id, lead: { id: task.botId, name: lead }, rebriefed: structuredClone(moved), twice, inPlace: pairs.map(pair => pair.part) }
  }
  const numberless = (name: string): string => fold(name).replace(/[\d\s]+/g, '')
  const oneForAll = (part: Part): boolean => !part.renamed && hiring.has(part.who) && parts.some(other => other !== part && !sameWork(other, part) && (other.who === part.who || hiring.has(other.who) && numberless(other.who) === numberless(part.who) && !words.includes(fold(part.who))))
  const misfits = await on.change((task, tasks = [task]) => parts.filter(part => oneForAll(part) || !answering.has(part.who) && atWorkElsewhere(part.who, task, tasks))) ?? []
  if (misfits.length) {
    const nameless = (part: Part): boolean => oneForAll(part) && !part.named && part.who !== then?.after
    const taken = new Set([...active.map(bot => bot.name.trim()), ...[...hiring.keys()].filter(name => parts.filter(part => part.who === name).length !== 1)]), renamed = new Map(misfits.map(part => {
      const label = partWords(part), head = nameFromLabel(label), who = [head, ...(Array.from(label).length <= PART_NAME_CHARS ? [label] : []), ...Array.from({ length: taken.size + misfits.length }, (_, at) => numberedName(head, at + (active.some(bot => bot.name.trim() === head) ? 2 : 1)))].find(name => !taken.has(name))!
      if (nameless(part)) return [part, { ...part, who: '' }]
      taken.add(who)
      return [part, { ...part, who, renamed: true as const }]
    }))
    const fresh = (part: Part): Part => renamed.get(part) ?? part, first = misfits.find(part => part.who === then?.after)
    return assignPlan(paths, host, changed, card, [...parts, ...noted].map(fresh), then && first ? { ...then, after: fresh(first).who } : then, job, off, swap.map(fresh))
  }
  const checked = await on.change(decide(false)) ?? { who, why: NO_JOB }
  if ('why' in checked) return JSON.stringify({ started: [], refused: [{ who: checked.who, reason: checked.why, ...(checked.owner ? { owner: checked.owner } : {}) }] })
  const twice = [...checked.twice.values()]
  const theirOwn = (part: Part): boolean => !!part.who && !swap.includes(part), once = parts.filter(part => !checked.twice.has(part))
  parts = once.flatMap(part => { if (!theirOwn(part)) return [part]; const rows = once.filter(other => theirOwn(other) && other.who === part.who); return rows[0] !== part ? [] : rows.length > 1 ? [oneWork(rows)] : [part] })
  if (twice.some(one => one.reason === ANSWERS_ITSELF) && parts.every(part => part.self)) parts = []
  const after = then && !from ? then.after : undefined, cut = after && !parts.some(part => part.who === after) ? twice.find(one => one.who === after) : undefined
  if (cut) {
    twice.push({ who: then!.who, reason: cut.reason, owner: cut.owner })
    if (then!.own) return besides(twice, [...parts, ...noted, then!.own])
    then = undefined
  }
  if (then && answering.has(then.who)) { twice.push({ who: then.who, reason: ANSWERS_ITSELF }); then = undefined }
  const other = then && elsewhere(then.who, checked.taskId ?? '')
  if (other) {
    twice.push({ who: then!.who, reason: MADE_FOR_OTHER, madeFor: other.madeFor!.covers })
    if (then!.own) return besides(twice, [...parts, ...noted, then!.own])
    then = undefined
  }
  for (const name of [...hiring.keys()]) if (![...parts, ...noted, ...(then ? [then] : [])].some(one => one.who === name)) hiring.delete(name)
  if (twice.length && !parts.length && !noted.length && !then && !off) return JSON.stringify({ started: [], refused: twice })
  let room = TEAM_MAX_HIRES - openForRoot(await openItems(paths), checked.taskId ?? '').filter(item => item.kind === 'bot').length + checked.taken.filter(m => m.botId && memberOpen(m)).length
  const full = parts.filter(part => part.who && !checked.inPlace.includes(part) && room-- <= 0).map(part => part.who)
  parts = parts.filter(part => !full.includes(part.who) || !part.who)
  for (const name of full) if (![...parts, ...noted, ...(then ? [then] : [])].some(one => one.who === name)) hiring.delete(name)
  if (full.length && !parts.length && !noted.length && !then) return JSON.stringify({ started: [], refused: full.map(name => ({ who: name, reason: 'open-limit' })) })
  for (const [name, title] of hiring) {
    const back = gone.filter(bot => bot.name.trim() === name).at(-1)
    staff.set(name, back ? await restoreBot(paths, back.id) : await createBot(paths, { name, purpose: title }))
  }
  const made = [...parts, ...noted, ...(then ? [then] : [])].filter((one, at, all) => one.who && all.findIndex(other => other.who === one.who) === at).flatMap(one => { const bot = staff.get(one.who)!; return !bot.madeFor && (hiring.has(one.who) && !gone.some(old => old.id === bot.id) || !!host.since && bot.createdAt > host.since) ? [{ bot, covers: partWords(one) }] : [] })
  for (const { bot, covers } of made) staff.set(bot.name.trim(), (await markMadeFor(paths, bot.id, { job: checked.taskId ?? '', covers }))!)
  if (hiring.size || made.length) changed()
  const added = hiring.size ? { addedToTeam: [...hiring.keys()] } : {}
  const kept = await on.change(decide(true)) ?? { who, why: NO_JOB }
  if ('why' in kept) return JSON.stringify({ started: [], refused: [{ who: kept.who, reason: kept.why }], ...added })
  return { off, on, then, from, staff, added, notes: noted, full, ...kept, twice: [...twice, ...kept.twice.values()] }
}

export const NOW_ALSO = 'The job now also covers:'
const onCard = (ask = '', add: string): string => !add || ask.includes(add) ? ask : ask ? `${ask}\n${add}` : add

export function tellParts(task: DelegatedTask, line: string): TeamMember[] {
  const team = task.team
  if (!team) return []
  if (!team.told?.includes(line)) team.told = [...team.told ?? [], line]
  const told = team.members.filter(m => !m.friend && memberOpen(m))
  for (const m of told) { m.brief = `${m.brief}\n${line}`; if (m.then) { m.then.brief = `${m.then.brief}\n${line}`; if (m.then.own) m.then.own.brief = `${m.then.own.brief}\n${line}` } }
  logTask(task, `Told ${told.map(m => partName(m)).join(', ') || 'nobody'}: ${line}`)
  return structuredClone(told)
}

const withTold = (team: DelegatedTask['team'], brief: string): string => [brief, ...(team?.told ?? []).filter(line => !brief.includes(line))].join('\n')

function rebrief(m: TeamMember, part: Part, team: DelegatedTask['team']): void {
  delete m.want; delete m.period
  Object.assign(m, { brief: withTold(team, part.brief), title: partWords(part), ...wantOf(part.want), ...(part.period ? { period: part.period } : {}) })
}

async function assignApply(paths: VaultPaths, host: AssignHost, plan: AssignPlan): Promise<string> {
  const { off, on, then, from, held, staff, added, taken, alone, wanted, ids, notes, lead, taskId, full, rebriefed, twice } = plan
  if (taken.length) await on.release(taken.map(m => m.id))
  const handed: string[] = [], missed: { from: string; to: string }[] = [], refused: Twice[] = [...twice, ...full.map(name => ({ who: name, reason: 'open-limit' }))], noted: string[] = []
  const send = async (bot: Bot, part: { id: string; brief: string }, options: { from?: SentWho; note?: true; job?: string } = {}): Promise<boolean> => {
    const sent = await host.peer({ id: bot.id, name: bot.name.trim() }, part, { ...options, ...(options.job ?? taskId ? { job: options.job ?? taskId! } : {}) })
    if (!sent.ok) refused.push({ who: bot.name.trim(), reason: sent.reason })
    return sent.ok
  }
  if (then && from && held) {
    const bot = staff.get(then.who)!, voice = voiceOf(bot)
    const job = host.job(held.taskId), at = await job.change(task => attachTo(task, held.id, { botId: bot.id, who: then.who, brief: then.brief, ...(voice ? { voice } : {}) }, new Date().toISOString()))
    if (typeof at === 'string') await job.later([at])
    if (at) handed.push(from.name.trim())
    else missed.push({ from: from.name.trim(), to: then.who })
  }
  for (const [index, note] of notes.entries()) if (await send(staff.get(note.who)!, { id: `n${Date.now().toString(36)}${index}`, brief: note.brief }, { note: true })) noted.push(note.who)
  const started: number[] = [], lost: string[] = []
  for (const [index, one] of wanted.entries()) {
    const id = ids?.[index]
    if (!id) continue
    if (!one.bot || await send(one.bot, { id, brief: one.brief }, one.givenBy && from ? { from: { id: from.id, name: from.name.trim() } } : {})) started.push(index)
    else lost.push(id)
  }
  if (lost.length) await on.change(task => dropPart(task, lost))
  const helpers = started.filter(index => !wanted[index]!.bot).map(index => ({ id: ids![index]!, brief: wanted[index]!.brief }))
  if (helpers.length && lead && taskId) await recordSent(paths, { from: lead, job: taskId, parts: helpers })
  const handsOver = { ...(handed.length ? { handsOverWhenDone: handed.map(name => ({ from: name, to: then!.who })) } : {}), ...(missed.length ? { handOverNotStarted: missed } : {}), ...(noted.length ? { noteLeftFor: noted } : {}), ...(refused.length ? { refused } : {}) }
  if (!wanted.length && !off) return JSON.stringify({ started: [], ...added, ...handsOver })
  if (!ids) return JSON.stringify({ started: [], ...added, ...handsOver, notStarted: wanted.map(one => one.bot?.name ?? partWords(one)), reason: JOB_ENDED })
  if (started.length || alone.length) await on.later([...started.map(index => ids[index]!), ...alone.map(m => m.id)])
  return JSON.stringify({
    started: [...started.map(index => wanted[index]!).map(one => ({ ...(one.bot ? { who: one.bot.name } : one.self ? { who: one.self } : {}), part: partWords(one), ...(one.then ? { thenTo: one.then.who } : {}), ...(handedFrom(one.brief) ? { from: handedFrom(one.brief)!.from } : {}) })), ...alone.map(m => ({ who: m.role, part: m.title! }))],
    ...added,
    ...handsOver,
    ...(taken.length ? { takenOff: taken.map(m => m.title || partName(m)) } : {}),
    ...(rebriefed.length ? { changedInPlace: rebriefed.map(m => partName(m)) } : {}),
    ...(started.length || rebriefed.length ? { runs: 'in the background; the one result comes back to this thread by itself' } : {}),
  })
}

export function buildTool(host: Pick<AssignHost, 'change' | 'later' | 'running'>): AgentTool {
  return sayFirst({
    ...BUILD_TOOL, effect: 'act', acts: false, facts: true,
    async run(args) {
      const what = String(args['what'] ?? '').trim().slice(0, 1500)
      if (!what) return nothing('no-what')
      const [job] = await host.running(), theirs = ownedBy(job?.owner), on = job ?? host
      if (theirs) return theirs
      const made = await on.change((task, tasks = [task]) => {
        const why = ENDED.includes(task.state) ? JOB_ENDED : hireRefusal({ ...task, team: task.team ?? newTeam() }, null, 1, 1, tasks)
        if (why) return { why }
        task.team ??= newTeam()
        return { id: createMember(task, null, { role: UNNAMED, brief: what, own: true, make: true, background: true, title: jobTitle(what) }, new Date().toISOString()).id }
      }) ?? { why: NO_JOB }
      if ('why' in made) return JSON.stringify({ started: [], refused: [{ reason: made.why }] })
      await on.later([made.id])
      return JSON.stringify({ started: [{ part: jobTitle(what) }], runs: 'in the background; the one result comes back to this thread by itself' })
    },
  })
}

export const RUNNING_JOB_TOOLS: readonly string[] = ['steer', 'stop']

export function steerTool(paths: VaultPaths, host: AssignHost, changed: () => void): AgentTool {
  return sayFirst({
    name: 'steer', effect: 'act', acts: false,
    facts: true,
    description: 'Only this changes a running job: add parts; off: part or teammate to take off; job: the one replace swaps; tell: a line to all.',
    argsSchema: { type: 'object', required: ['ask'], properties: { job: who, ask: who, add: changes, replace: changes, off: who, tell: who } },
    async run(args) {
      const drop = said(args['off'], LABEL_CHARS)
      const add = rows(args['add']).map(partOf).map(briefed), replacing = Array.isArray(args['replace']) || !!drop, swaps = rows(args['replace']).map(partOf), replace = swaps.filter(part => part.brief), bares = swaps.filter(part => !part.brief), bare = bares[0]
      const tell = said(args['tell'], 300)
      if (!add.length && !replacing && !tell) return nothing('nothing-to-change')
      if (add.length + replace.length > TEAM_MAX_HIRES) return nothing('parts-count', { min: 1, max: TEAM_MAX_HIRES })
      const jobs = await host.running(), given = said(args['job'], LABEL_CHARS), row = bare?.who || bare?.covers || ''
      const partsNamed = (word: string): { job: Running; m: TeamMember }[] => word ? jobs.flatMap(job => job.parts.filter(m => m.state !== 'released' && named(job.parts, m, word)).map(m => ({ job, m }))) : []
      const whole = partsNamed(given), aims = replace.map(part => { const own = partsNamed(part.who || part.covers); return whole.length ? whole.find(one => own.some(other => other.m === one.m)) ?? (replace.length === 1 && !part.who && whole.length === 1 ? whole[0] : undefined) : own.find(one => fold(one.m.title ?? '') === fold(part.who || part.covers) || !one.m.botId) ?? (part.who && own.length === 1 ? own[0] : undefined) }), aimed = aims.flatMap(aim => aim ?? [])
      const name = drop || (given && (!(row || aimed.length) || whole.length) ? given : row)
      const fits = name ? jobs.filter(one => one.parts.some(m => named(one.parts, m, name))) : aimed.length ? [aimed[0]!.job] : jobs, job = (fits.length || add.length || replacing ? fits : jobs)[0]
      if (!job) return jobs.length ? nothing('no-such-part', { named: name, parts: nameable(jobs.flatMap(one => one.parts)) }) : nothing('no-open-job')
      const card = String(args['ask'] ?? '').trim().slice(0, 1500)
      if (tell && !add.length && !replacing && jobs.length === 1 && job.parts.some(m => named(job.parts, m, given)) && job.parts.some(m => !m.friend && memberOpen(m) && !named(job.parts, m, given))) return nothing('tell-reaches-every-part', { named: given, forThatPartAlone: 'off takes it off; replace with a brief changes it' })
      if (replacing && !replace.length && !name) return nothing('name-a-part-in-job', { parts: nameable(job.parts) })
      if (!drop && name === row && new Set(bares.map(part => fold(part.who || part.covers))).size > 1) return nothing('rows-without-a-brief-name-several-parts', { parts: nameable(job.parts), forOnePartOff: 'off with its name; replace with a brief changes a part' })
      const own = replace.map((part, at) => { const aim = aims[at]; return aim?.job === job ? { ...part, who: aim.m.botId ? aim.m.role : '', ...(aim.m.self ? { self: aim.m.self } : {}), at: aim.m.id } : part }), ids = own.flatMap(part => part.at ?? [])
      const more = joinRows(job, add), swapped = (m: TeamMember): boolean => ids.includes(m.id) || (name ? named(job.parts, m, name) : ids.length < own.length)
      const plan = add.length || replacing ? await assignPlan(paths, host, changed, card, [...own, ...more.rows], undefined, job, replacing || more.rebriefs.length ? m => replacing && swapped(m) || more.rebriefs.some(part => more.open(part)!.id === m.id) : undefined, [...own, ...more.rebriefs]) : '{}'
      const out = typeof plan === 'string' ? plan : await assignApply(paths, host, plan)
      return tell ? JSON.stringify({ ...JSON.parse(out) as object, told: await job.tell(tell) }) : out
    },
  })
}

export function stopTool(stopAll: () => Promise<string[]>): AgentTool {
  return {
    name: 'stop', effect: 'act', acts: false,
    facts: true,
    description: 'Stop every job here, teammates included.',
    argsSchema: { type: 'object', properties: {} },
    run: async () => JSON.stringify({ stopped: await stopAll() }),
  }
}
