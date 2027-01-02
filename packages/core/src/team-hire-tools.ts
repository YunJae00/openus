import type { AgentTool, AgentToolContext, FileCard } from './agent-loop.js'
import { parseAsk } from './ask.js'
import type { Persona } from './prompt.js'
import { createMember, datesOf, handedFrom, handedText, hireCap, itemCount, jobPart, memberOpen, partName, releaseMember, releaseMembers, sourceAddress, startMember, windows, type DelegatedTask, type HandBack, type TaskTeam, type TeamMember } from './delegated-tasks.js'
import { scriptLanguage, writtenIn } from './task-proposal.js'
import { outside } from './outside.js'
import { lettersOf } from './tool-args.js'
import { jobTitle } from './company-tools.js'
import { WALL_UNREAD } from './bot-page-tools.js'
import { sayFirst } from './team-tools.js'
import { afterTask, KEEPS_FACT, SETTLES_AT_ONCE } from './lead-turn.js'
import { OWN_WORK, SAME_ASK } from './job-ledger.js'

export { afterTask, KEEPS_FACT, SETTLES_AT_ONCE }

export const MEMBER_RULE = 'Hand back your whole part: what you found, each item with address and date, and what it has you make of that (a plan, a pick), or a short account and the files you made. What it leaves open you choose and say. The person reads items as your answer: no notes on how you read. A number not read for this exact thing is labeled. One way fails, try another, then say what is missing.'
export const MEMBER_BLOCKED = /^(team|assign|build|steer|stop|schedule|keep_in_mind|keep_how_to|connect|use_connector|friend|ask_peer|room|use_app)$/
export const SCREEN_TOOL = /^(app_|desktop_|open_app|look_desktop|read_desktop|list_windows|excel_|word_|ppt_|outlook_|compose_live_document|edit_live_document|read_live_document)/
export const AUTO_REVIEW = 'auto: sourced lookup'

export const LOOKUP_TOOLS = new Set(['search_web', 'read_pages', 'open_page', 'read_open_page', 'look', 'use_web', 'search_memory', 'read_note', 'search_chats', 'ask_person'])
export const TEAM_ANSWER_MS = 28_000
export const RESULT_STEP_MS = 7_000
export const LEAD_FOREGROUND_MS = 30_000
export const USE_WEB = 'use_web'
export const LEAD_ALWAYS = new Set(['build', 'assign', 'steer', 'stop', 'ask_teammate', 'ask_peer', 'pass', 'ask_person', 'collect_results', 'task_plan', USE_WEB, ...SETTLES_AT_ONCE])
const SPLIT_CAP_MS = 35_000
const CHAIN_CAP_MS = 45_000
const MAKE_CAP_MS = 60_000
export const jobDueMs = (members: readonly TeamMember[]): number => (members.some(m => m.own) ? MAKE_CAP_MS : members.some(m => !!m.then || !!m.askedBy) ? CHAIN_CAP_MS : SPLIT_CAP_MS) - RESULT_STEP_MS
export const LATE_CEILING_MS = 600_000
export const OWN_CEILING_MS = 3_600_000
const BRIEF_CHANGED = { accepted: false as const, reason: 'Your brief changed while you worked, so this hand-back is not taken yet. The brief as it stands now is in this result: look up or write what of it this hand-back does not cover, then hand back the whole part.' }
const PARTIAL_ONCE = { accepted: false as const, keepLooking: true, reason: 'Handed back as partial, so it comes back this once; your next hand-back is taken as it is, and what it still lacks it says in an item. What the ask leaves open is yours to choose and say, and what it asks you to make from what you read (a plan, a pick, a summary) is yours to write. A figure a page or a search row you read gives is found, also when it is not for an exact day: give it and say what it is for. Look up what is still missing, then hand back. With all it asks for in your items, your own choices included, the status is done.' }
const NOT_LOOKED = { accepted: false as const, reason: 'Nothing has been looked up for this part yet, so nothing here has a source. Look it up with your tools first, then hand back what they return. Only a text the brief has you write yourself needs no look: hand that back again as it is.' }
const ONE_EACH = { reason: 'An item is one of the things counted, with all you found for it.' }
export const NOBODY_THERE = 'Nobody answers a question on a part. What the ask leaves open (when, how many, how much, which one) is yours to choose: choose it, say in your items what you chose, and do the whole part with it. A choice of yours is not a missing part.'
export const ANSWER_FROM_THIS = 'No further search or read will run. Hand back now what you have, in the person\'s language.'

export function skipWalls(tool: AgentTool): AgentTool {
  const skip = (text: string): string => parseAsk(text) ? tool.name === 'ask_person' ? NOBODY_THERE : WALL_UNREAD : text
  return { ...tool, run: async (args, context) => skip(await tool.run(args, { ...context, unattended: true })), ...(tool.runRich ? { runRich: async (args, context) => { const out = await tool.runRich!(args, { ...context, unattended: true }); return { ...out, text: skip(out.text) } } } : {}) }
}

export interface MemberOutcome { answer: string; asked?: boolean; handBack?: HandBack; files?: FileCard[] }
type Item = HandBack['items'][number]
const titled = (item: Item, titles?: ReadonlyMap<string, string>): Item => { const own = item.sources.flatMap(source => { const title = titles?.get(lettersOf(source)); return title ? [[source, title] as const] : [] }); return own.length ? { ...item, titles: Object.fromEntries(own) } : item }
const addressKey = (source: string): string => { try { const at = new URL(source); return `${at.host.replace(/^www\./, '')}${at.pathname.replace(/\/+$/, '')}${at.search}`.toLowerCase() } catch { return source } }
export const TAKEN_SOURCE = { accepted: false, reason: 'A part asked for the same as you has handed back a pick with a source these items give. A pick it has is not handed back twice: put a different one in its place, looked up now, and hand back again. An item that is a different pick stays as it is. The next hand-back is taken.' } as const
export const heldBack = (now: HandBack, before?: HandBack): HandBack => now.items.length || !before?.items.length ? now : { ...before, status: 'partial' }
export const wordsBack = (words: string, sources: Iterable<string>, titles?: ReadonlyMap<string, string>): HandBack | undefined => words.trim() ? { items: [titled({ text: words.trim(), sources: [...sources].filter(source => !isSearchPage(source)) }, titles)], status: 'partial' } : undefined
export function handBackTool(member: Partial<TeamMember> & Pick<TeamMember, 'brief'>, receive: (back: HandBack | undefined, ready: boolean, wrote?: string) => void, names: ReadonlySet<string> = new Set(), told: () => boolean = () => false, titles?: ReadonlyMap<string, string>, part?: { looked(): boolean; landed(): string[]; refused(words: string): void; found?(): number; returned?(): void; dry?(): void; changed?(): string | undefined; taken?(): string[] }): AgentTool {
  const listed = member.lookup && (member.want ?? 0) > 1
  const matches = new Map<string, Item>()
  const unseen = (): boolean => !told() && part?.looked() === false
  const kept = (back: HandBack): HandBack => structuredClone({ ...back, items: back.items.map(item => titled(item, titles)) })
  let heldLate = false, heldAt = -1, returned = false, toldOwn = false, twice = false, over = false
  return {
    name: 'hand_back', effect: 'read',
    facts: true,
    finishes: true,
    description: 'Hands your part back as items, each with text, its sources (addresses, or names of notes, chats, or files read) and date, plus a status: done, partial or nothing. A short part may come back for another look.',
    argsSchema: { type: 'object', additionalProperties: false, required: listed ? ['items', 'status', 'gap'] : ['items', 'status'], properties: {
      ...(listed ? { gap: { type: 'string', description: 'What could not be found and why, including exclusions. Empty when complete.' } } : {}),
      items: { type: 'array', items: { type: 'object', additionalProperties: false, required: listed ? ['option', 'text', 'sources'] : ['text', 'sources'], properties: {
        ...(listed ? { option: { type: 'string', description: 'Name of one distinct match meeting the request. Only matches belong in items.' } } : {}),
        text: { type: 'string', ...(listed ? { description: 'The named match with its facts, including quoted price and unit when comparing costs.' } : {}) }, sources: { type: 'array', minItems: 1, items: { type: 'string' } }, date: { type: 'string' } } } }, status: { type: 'string', enum: ['done', 'partial', 'nothing'] } } },
    async run(args, context) {
      const given = args as unknown as HandBack
      if (!Array.isArray(given.items) || given.items.some(item => item?.option !== undefined && typeof item.option !== 'string') || (given.gap !== undefined && typeof given.gap !== 'string') || !['done', 'partial', 'nothing'].includes(given.status)) { if (told()) receive(undefined, true, context.wrote); return JSON.stringify({ accepted: false, reason: 'Invalid hand-back.' }) }
      const language = scriptLanguage(member.brief)
      const found = part?.found?.() ?? 0, fresh = heldAt !== found
      heldAt = found
      const read = (source: string): boolean => /^https?:\/\/\S+$/.test(source) || names.has(sourceName(source))
      const written = !found && given.items.length > 0 && given.items.every(item => typeof item?.text === 'string' && !!item.text.trim() && Array.isArray(item.sources) && !item.sources.some(source => typeof source === 'string' && read(source))), own = toldOwn && written && !unseen()
      toldOwn = written
      const sound = (item: HandBack['items'][number]): boolean => !!item && typeof item.text === 'string' && !!item.text.trim() && Array.isArray(item.sources) && (!!item.sources.length || !!found || own) && item.sources.every(source => typeof source === 'string')
      const cited = (sources: string[]): string[] => { const mine = sources.filter(read); return mine.length || found || own ? mine : sources }
      const back: HandBack = { ...given, items: given.items.map(item => sound(item) ? { ...item, sources: cited(item.sources.map(source => sourceAddress(source) ?? /^(https?:\/\/\S+)\s/.exec(source)?.[1] ?? source)) } : item) }
      if (listed) back.items = back.items.filter(item => sound(item) && item.option?.trim() && item.sources.some(source => read(source) && !isSearchPage(source)))
      const dated = (item: HandBack['items'][number]): boolean => !member.period || (typeof item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date) && windows(member.period).some(one => item.date! >= one.from && item.date! <= one.to))
      const outside = (item: HandBack['items'][number]): boolean => !!member.period && typeof item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date) && !dated(item)
      const word = (): HandBack['status'] => back.status === 'partial' && !told() ? 'done' : back.status
      const refused = (reply: { accepted: false; reason: string }): string => {
        const last = told() || !fresh
        const passed = back.items.filter(item => sound(item) && item.sources.every(read) && (last ? !outside(item) : writtenIn(item.text, language) && dated(item)))
        const status = last && back.status === 'done' ? 'done' : 'partial'
        if (passed.length) receive(kept({ ...back, items: passed, status }), last)
        else if (told()) receive(undefined, true, back.items.filter(sound).map(handedText).join('\n') || context.wrote)
        else part?.refused(back.items.filter(item => sound(item) && !outside(item)).map(handedText).join('\n'))
        return JSON.stringify(passed.length && last ? { accepted: true, status, dropped: back.items.length - passed.length } : reply)
      }
      if (!back.items.every(sound)) return refused(written ? NOT_LOOKED : { accepted: false, reason: 'Every item needs text and sources.' })
      const unread = back.items.flatMap(item => item.sources).find(source => !read(source))
      if (unread !== undefined && unseen()) return refused(NOT_LOOKED)
      if (unread !== undefined) return refused({ accepted: false, reason: `Not an address and not a note, chat or file you read in this part: ${JSON.stringify(unread)}. ${names.size ? 'Give the address, or the name as your tool returned it; what you made from what you read takes the pages it rests on.' : 'No note, chat or file was read here, so only a web address can be a source.'}${found ? '' : ` With nothing found, hand back status nothing with no items${written ? '; a text the brief has you write yourself is handed back again as it is' : ''}.`}` })
      if (back.items.some(item => !writtenIn(item.text, language))) return refused({ accepted: false, reason: `Write each item's text in ${language}, the language of your brief. A name in another language stays as written inside that text.` })
      if (!back.items.every(dated)) return refused({ accepted: false, reason: 'Resend with no item undated or outside the Dates period.' })
      if (listed) {
        const incoming = new Map(back.items.map(item => [item.option!.trim().normalize('NFC').toLowerCase(), item]))
        if (incoming.size >= member.want!) matches.clear()
        for (const [key, item] of incoming) matches.set(key, item)
        back.items = [...matches.values()].slice(0, member.want)
        if (back.items.length && back.status === 'nothing') back.status = 'partial'
      }
      const missing = Math.max(0, (member.want ?? 0) - itemCount(back.items))
      const short = back.status === 'nothing' || missing > 0
      if (short && !told()) part?.dry?.()
      if (back.status === 'nothing' && unseen() && !fresh) return JSON.stringify(NOT_LOOKED)
      if (short && !told() && (fresh || part?.dry)) { if (back.items.length || !unseen()) receive(kept(back), false); return JSON.stringify({ accepted: false, keepLooking: true, missing, ...(member.want ? ONE_EACH : {}) }) }
      if ((member.want ?? 0) > 1 && back.items.length > member.want! && !told() && !over) { over = true; receive(kept(back), false); part?.returned?.(); return JSON.stringify({ accepted: false, reason: `The count is ${member.want} and this holds ${back.items.length} items. ${ONE_EACH.reason} Hand back the ${member.want} that fit the ask best.` }) }
      if (back.status === 'partial' && !told() && !returned) { returned = true; receive(kept(back), false); part?.returned?.(); return JSON.stringify(PARTIAL_ONCE) }
      const brief = back.items.length && !told() ? part?.changed?.() : undefined
      if (brief) { matches.clear(); receive(kept(back), false); part?.returned?.(); return JSON.stringify({ ...BRIEF_CHANGED, brief }) }
      const taken = new Set(twice || told() ? [] : (part?.taken?.() ?? []).map(addressKey)), again = back.items.filter(item => item.sources.some(source => taken.has(addressKey(source))))
      if (again.length) { matches.clear(); twice = true; receive(kept(back), false); part?.returned?.(); return JSON.stringify({ ...TAKEN_SOURCE, items: again.map(item => Array.from(item.text.trim()).slice(0, 60).join('')) }) }
      const landed = !back.items.length || heldLate ? [] : part?.landed() ?? []
      if (landed.some(line => line.endsWith(SAME_ASK))) { matches.clear(); heldLate = told(); receive(kept(back), false); part?.returned?.(); return JSON.stringify({ accepted: false, landed, reason: 'This landed before yours. Send yours again if it is a different one.' }) }
      receive(kept({ ...back, status: word() }), true)
      return JSON.stringify({ accepted: true, status: missing ? 'partial' : word(), missing })
    },
  }
}
export interface MemberRedo { note: string }

export function askTeammateTool(names: readonly string[], host: { ask(who: string, question: string, signal?: AbortSignal): Promise<string> }): AgentTool {
  return sayFirst({
    name: 'ask_teammate', effect: 'act', acts: false,
    facts: true,
    description: 'Ask a teammate on the list.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['who', 'question'], properties: { who: { type: 'string', enum: [...names] }, question: { type: 'string', description: 'What you need, with what they need to answer.' } } },
    async run(args, context) {
      const who = String(args['who'] ?? '').trim(), question = String(args['question'] ?? '').trim()
      if (!who || !question) return JSON.stringify({ delivered: false, reason: 'who and question are required' })
      return host.ask(who, question, context.signal)
    },
  })
}

export function releaseAll(team: TaskTeam, at: string): string[] {
  return releaseMembers(team, at)
}

const SEARCH_PAGE = /^https?:\/\/(?:[^/\s]*\bsearch\.|[^\s?#]*\/(?:search|results)\b|\S*[?&](?:q|query|search_query|search|wd|keyword)=)/i
export const isSearchPage = (url: string): boolean => SEARCH_PAGE.test(url)
type Note = (args: Record<string, unknown>, out: string) => void
const noting = (tool: AgentTool, take: Note): AgentTool => {
  const note: Note = (args, out) => { try { take(args, out) } catch {} }
  return { ...tool, run: async (args, context) => { const out = await tool.run(args, context); note(args, out); return out }, ...(tool.runRich ? { runRich: async (args, context) => { const out = await tool.runRich!(args, context); note(args, out.text); return out } } : {}) }
}
const PAGE_TOOLS = ['search_web', 'open_page', 'read_pages']
export const WEB_READS: ReadonlySet<string> = new Set([...PAGE_TOOLS, 'read_open_page'])
export function withNotes(tool: AgentTool, take: () => string[]): AgentTool {
  const noted = (text: string): string => { const lines = take(); return lines.length ? `${text}\n\n${lines.join('\n')}` : text }
  return { ...tool, run: async (args, context) => noted(await tool.run(args, context)), ...(tool.runRich ? { runRich: async (args, context) => { const out = await tool.runRich!(args, context); return { ...out, text: noted(out.text) } } } : {}) }
}
type Row = { line: string; url: string; text: string; title?: string }
export const rowsOf = (out: string): Row[] => out.split('\n').flatMap(line => {
  if (!line.startsWith('- ')) return []
  const parts = line.slice(2).split(' — '), url = parts.find(part => /^https?:\/\/\S+$/.test(part)), words = parts.filter(part => part !== url)
  return url ? [{ line, url, text: words.join(' — ').slice(0, 300), ...(words[0] ? { title: words[0] } : {}) }] : []
})
export function keepSources(tool: AgentTool, seen: Set<string>, titles?: Map<string, string>): AgentTool {
  if (!PAGE_TOOLS.includes(tool.name)) return tool
  return noting(tool, (args, out) => {
    if (tool.name === 'search_web') { const at = /^results for "[^\n]*" at (https?:\/\/\S+):(?:\n|$)/.exec(out)?.[1]; if (at) { seen.add(at); for (const row of rowsOf(out)) if (row.title) titles?.set(lettersOf(row.url), row.title) } }
    else if (tool.name === 'open_page') { const head = /^https?:\/\/\S+ /.test(out) ? null : /^page "(?:(.*)" at https?:\/\/)?/m.exec(out); if (head && typeof args['url'] === 'string' && /^https?:\/\//i.test(args['url'])) { seen.add(args['url']); if (head[1]) titles?.set(lettersOf(args['url']), head[1]) } }
    else for (const page of (JSON.parse(out.replace(/^that did not work: /, '')) as { pages?: { url?: unknown; ready?: unknown }[] }).pages ?? []) if (page.ready === true && typeof page.url === 'string') seen.add(page.url)
  })
}

const sourceName = (name: string): string => name.trim().normalize('NFC')
export function keepNames(tool: AgentTool, names: Set<string>): AgentTool {
  const naming = async <T>(context: AgentToolContext, work: (own: AgentToolContext) => Promise<T>): Promise<T> => {
    const found: string[] = []
    const out = await work({ ...context, onSources: more => { found.push(...more) } })
    for (const name of found) names.add(sourceName(name))
    return out
  }
  return { ...tool, run: (args, context) => naming(context, own => tool.run(args, own)), ...(tool.runRich ? { runRich: (args, context) => naming(context, own => tool.runRich!(args, own)) } : {}) }
}

export function settleMember(member: TeamMember, outcome: MemberOutcome, at: string): void {
  member.finishedAt = at
  if (outcome.files?.length) member.cards = structuredClone(outcome.files)
  if (outcome.handBack) {
    member.handBack = { ...structuredClone(outcome.handBack), status: itemCount(outcome.handBack.items) < (member.want ?? 0) ? 'partial' : outcome.handBack.status }
    member.result = [...outcome.handBack.items.map(handedText), outcome.handBack.gap].filter(Boolean).join('\n')
    member.sources = outcome.handBack.items.flatMap(item => item.sources)
    member.state = 'done'
    member.review = { ok: true, note: AUTO_REVIEW }
    return
  }
  if (outcome.asked) { member.state = 'waiting'; member.result = outcome.answer.trim(); return }
  member.state = 'done'
  const made = member.own ? outcome.answer.trim() : ''
  if (made) member.result = made
  else member.unfinished = true
}

export const memberLifecycle = {
  create: createMember,
  start: startMember,
  finish: settleMember,
  release: releaseMember,
  cancel: releaseMembers,
}

export interface Teammate { role?: string; work?: string; how?: string; memory?: string }
const partWho = (name: string, role = ''): string => `You are ${name}${role ? `, ${role}` : ''}, on this person's team. A colleague who talks with the person gave you one part of a job: hand it back. You never write to the person.`
export const memberPersona = (member: Partial<TeamMember> & Pick<TeamMember, 'role'>): Persona => ({ who: partWho(member.role), rule: MEMBER_RULE })
export const peerPersona = (name: string, mate: Teammate = {}): Persona => ({ who: partWho(name, mate.role), rule: MEMBER_RULE })

type Period = [words: RegExp, name: string, means: string, inQuery: boolean, from: Date, to: Date]
function periods(now: Date): Period[] {
  const day = (offset: number): Date => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)
  const full = (at: Date): string => `${at.getFullYear()}년 ${at.getMonth() + 1}월 ${at.getDate()}일`
  const pair = (from: Date, to: Date, between: string, tags: [string, string] = ['', '']): string => `${full(from)}${tags[0]}${between}${to.getFullYear() === from.getFullYear() ? full(to).replace(/^\d+년 /, '') : full(to)}${tags[1]}`
  const month = (offset: number): string => { const at = new Date(now.getFullYear(), now.getMonth() + offset, 1); return `${at.getFullYear()}년 ${at.getMonth() + 1}월` }
  const monday = -((now.getDay() + 6) % 7)
  const months = (offset: number): [Date, Date] => [new Date(now.getFullYear(), now.getMonth() + offset, 1), new Date(now.getFullYear(), now.getMonth() + offset + 1, 0)]
  const years = (offset: number): [Date, Date] => [new Date(now.getFullYear() + offset, 0, 1), new Date(now.getFullYear() + offset, 11, 31)]
  return [
    [/다음\s?달|내달|\bnext month\b/i, '다음 달', month(1), true, ...months(1)],
    [/이번\s?달|이달|\bthis month\b/i, '이번 달', month(0), true, ...months(0)],
    [/지난\s?달|\blast month\b/i, '지난달', month(-1), true, ...months(-1)],
    [/내년|\bnext year\b/i, '내년', `${now.getFullYear() + 1}년`, true, ...years(1)],
    [/올해|금년|\bthis year\b/i, '올해', `${now.getFullYear()}년`, true, ...years(0)],
    [/이번\s?주말|\bthis weekend\b/i, '이번 주말', pair(day(monday + 5), day(monday + 6), ', ', ['(토)', '(일)']), false, day(monday + 5), day(monday + 6)],
    [/다음\s?주(?!말)|\bnext week\b/i, '다음 주', pair(day(monday + 7), day(monday + 13), '~'), false, day(monday + 7), day(monday + 13)],
    [/이번\s?주(?!말)|금주|\bthis week\b/i, '이번 주', pair(day(monday), day(monday + 6), '~'), false, day(monday), day(monday + 6)],
    [/내일|\btomorrow\b/i, '내일', full(day(1)), false, day(1), day(1)],
  ]
}
export const periodSpans = (text: string, now = new Date()): { name: string; from: Date; to: Date }[] => periods(now).filter(([words]) => words.test(text)).map(([, name, , , from, to]) => ({ name, from, to }))
export function calendarLine(now = new Date(), week = true): string {
  const days = Array.from({ length: 14 }, (_, i) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + i))
  const short = (at: Date, i: number): string => `${at.toLocaleDateString('sv-SE').slice(i ? 5 : 0)} ${at.toLocaleDateString('en-US', { weekday: 'short' })}`
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1).toLocaleDateString('sv-SE').slice(0, 7)
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getDay() + 6) % 7).toLocaleDateString('sv-SE')
  return `${Intl.DateTimeFormat().resolvedOptions().timeZone} calendar, today first: ${days.map(short).join(', ')}.${week ? ` This week began on Mon ${monday}.` : ''} Next month is ${next}. A yearless day is ahead; never say how a date was worked out.`
}
export const handedPart = (brief: string): string => { const handed = handedFrom(brief); return handed ? `${brief.slice(0, brief.length - handed.result.length)}${outside(handed.result, handed.from)}` : brief }
export const partAsk = (part: Pick<TeamMember, 'brief' | 'title'>): string => part.title && part.title !== jobTitle(part.brief) && !part.brief.includes(part.title) ? `${part.title}\n${part.brief}` : part.brief
const ASK_CHARS = 1_200
export const SENT_AGAIN = 'This part is sent to you again: an earlier try of it ended without a result. What stopped it then may be gone, so do the work again now with your tools; nothing from that try stands.'
export function memberTask(member: Partial<TeamMember> & Pick<TeamMember, 'brief'>, goal: string, redo?: MemberRedo, now = new Date(), mate: Teammate = {}, board = ''): string {
  return [
    calendarLine(now, false), '',
    'Your part:', handedPart(partAsk(member)),
    ...(member.attempts?.length ? ['', SENT_AGAIN] : []),
    ...(member.want ? ['', `Count: ${member.want}.`] : []),
    ...(member.period ? [`Dates: ${windows(member.period).map(datesOf).join(', ')}.`] : []),
    ...(member.deliverable ? ['', 'Deliver:', member.deliverable] : []),
    ...(redo ? ['', 'Your previous result:', member.result ?? '(none)', '', redo.note] : []),
    '', 'The whole ask:', goal.slice(0, ASK_CHARS),
    ...(board ? ['', board] : []),
    ...(mate.work || mate.how || mate.memory ? [''] : []),
    ...(mate.work ? [`How you work: ${mate.work.slice(0, 600)}`] : []),
    ...(mate.how ? [`How you put things: ${mate.how.slice(0, 300)}`] : []),
    ...(mate.memory ? [mate.memory] : []),
  ].join('\n')
}

const noteName = (m: TeamMember): string => m.own ? OWN_WORK : partName(m)
export function teamTree(team: TaskTeam | undefined): string {
  if (!team?.members.length) return 'No team on this task.'
  const lines: string[] = []
  const walk = (parentId: string | null) => {
    for (const m of team.members.filter(one => one.parentId === parentId)) {
      lines.push(`${'  '.repeat(m.depth - 1)}- ${noteName(m)} [${m.unfinished ? 'unfinished' : m.state}]${m.result ? ` — ${m.result.replace(/\s+/g, ' ').slice(0, 120)}` : ''}`)
      walk(m.id)
    }
  }
  walk(null)
  return [...lines, `hires ${team.hires}/${hireCap(team)}`].join('\n')
}

export function teamNote(team: TaskTeam | undefined): string {
  if (!team?.members.length) return ''
  const open = team.members.filter(m => jobPart(m) && !m.unfinished && ['done', 'failed', 'waiting'].includes(m.state))
  return ['The hidden team on this task:', teamTree(team), ...(team.members.some(m => m.state === 'failed') ? ['Members marked failed were lost; finish with what exists.'] : []),
    ...open.map(m => m.state === 'waiting' ? `${noteName(m)} asked the person: ${m.result ?? ''}` : `${noteName(m)} handed back:\n${m.result ?? ''}`)].join('\n')
}

export const TAKEN_OFF = 'Taken off: the person changed the ask while it worked.'
export const withTheirs = (task: DelegatedTask, parts: readonly TeamMember[]): TeamMember[] => {
  const taken = [...parts]
  for (const m of task.team?.members ?? []) if (m.state !== 'released' && m.givenBy?.task === task.id && !taken.includes(m) && taken.some(one => one.id === m.givenBy!.part)) taken.push(m)
  return taken
}
export function takeOff(parts: readonly TeamMember[], at: string): void {
  for (const m of parts) { if (memberOpen(m)) m.ended = 'stopped'; releaseMember(m, at); m.review = { ok: false, note: TAKEN_OFF }; delete m.result; delete m.data; delete m.handBack }
}
