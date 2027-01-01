import { contextExcerpt } from './context-excerpt.js'
import { memberOpen, type DelegatedTask, type TeamMember } from './delegated-tasks.js'
import { fold } from './desk-skills.js'
import { jobParts } from './job-ledger.js'

export interface JobChange { off: string[]; swap: { part: string; to: string }[]; add: { who: string; covers: string }[]; condition: string }
interface JobSaid { messages: readonly string[]; before?: string; language: string }

const WORDS = 300
const partsByName = (job: DelegatedTask): Map<string, { id: string; covers: string }> => new Map(jobParts(job).filter(m => m.state !== 'released').map(m => [m.botId || m.friend || !m.title ? m.role : m.title, { id: m.id, covers: m.title ?? m.brief }]))
const text = { type: 'string' } as const
const record = (value: unknown): Record<string, unknown> => typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const words = (value: unknown): string => typeof value === 'string' ? value.trim() : ''

export function jobChangeSchema(job: DelegatedTask): object {
  const part = { type: 'string', enum: [...partsByName(job).keys()] }
  return {
    type: 'object', additionalProperties: false, required: ['off', 'swap', 'add', 'condition'],
    properties: {
      off: { type: 'array', items: part },
      swap: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['part', 'to'], properties: { part, to: text } } },
      add: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'covers'], properties: { name: text, covers: text } } },
      condition: { type: ['string', 'null'] },
    },
  }
}

export function jobChangePrompt(job: DelegatedTask, { messages, before, language }: JobSaid): string {
  return [
    'A person asked for a job and it is under way. Read what their new message changes in it, and nothing else.',
    `The job: ${contextExcerpt(job.goal, WORDS)}`,
    'Its parts:', ...[...partsByName(job)].map(([name, { covers }]) => `- ${name}${covers === name ? '' : `: ${contextExcerpt(covers, WORDS)}`}`),
    ...(job.team?.told?.length ? ['Conditions already given:', ...job.team.told.map(line => `- ${line}`)] : []),
    ...(before ? [`Last said to them: ${contextExcerpt(before, WORDS)}`] : []),
    ...(messages.length > 1 ? ['Their new messages, in the order sent; on one and the same item the later one counts:', ...messages.map(message => `- ${contextExcerpt(message, WORDS * 2)}`)] : [`Their message: ${contextExcerpt(messages[0] ?? '', WORDS * 2)}`]),
    'off: every part they no longer want.',
    'swap: a part they want replaced by something else, and to: what takes its place.',
    `add: one more item of the very kind the parts are about, wanted beside them for this job's one result: its name and what it covers, in ${language}, worded like the parts' own.`,
    `condition: something new that every part has to keep to from now on, such as a limit or a wish, as one line in ${language}; null when there is none.`,
    'A question, thanks, a complaint, small talk or work of another kind changes none of these: leave them empty.',
  ].join('\n')
}

export function readJobChange(raw: unknown, job: DelegatedTask): JobChange {
  const said = record(raw), parts = partsByName(job), idOf = (name: unknown): string => typeof name === 'string' && parts.get(name)?.id || ''
  const swap = list(said['swap']).map(record).map(row => ({ part: idOf(row['part']), to: words(row['to']) })).filter(row => row.part && row.to)
  return { off: [...new Set(list(said['off']).map(idOf))].filter(id => id && !swap.some(row => row.part === id)), swap, add: list(said['add']).map(record).map(row => ({ who: words(row['name']), covers: words(row['covers']) })).filter(row => row.covers), condition: words(said['condition']) }
}

const labels = (m: TeamMember): string[] => [m.botId ? m.role : '', m.title ?? ''].map(fold).filter(Boolean)
const about = (item: { who: string; covers: string }, m: TeamMember): boolean => [item.who, item.covers].map(fold).filter(Boolean).some(name => labels(m).some(label => label.includes(name) || name.includes(label)))

export function jobChangeCalls({ off, swap, add, condition }: JobChange, { first, last, now, apart, renamed = [] }: { first: DelegatedTask; last: DelegatedTask; now: DelegatedTask; apart: boolean; renamed?: readonly string[] }): Record<string, unknown>[] {
  const parts = jobParts(now).filter(m => m.state !== 'released'), here = (id: string): boolean => parts.some(m => m.id === id)
  const changed = (id: string, since: DelegatedTask): boolean => { const was = jobParts(since).find(m => m.id === id), is = parts.find(m => m.id === id); return !!was && !!is && (was.title !== is.title || !is.brief.startsWith(was.brief)) }
  const joined = parts.filter(m => !jobParts(first).some(one => one.id === m.id))
  const held = (job: DelegatedTask): string => fold([...job.team?.told ?? [], ...jobParts(job).filter(m => jobParts(first).some(one => one.id === m.id)).flatMap(m => [m.title ?? '', m.brief])].join(' ')), was = held(first), is = held(now)
  const spread = (item: { who: string; covers: string }): boolean => `${item.who} ${item.covers}`.split(/[^\p{L}\p{N}]+/u).map(fold).some(word => word.length > 1 && is.includes(word) && !was.includes(word))
  const missing = [...add.filter(item => !spread(item)), ...swap.filter(({ part }) => !here(part)).map(({ to }) => ({ who: to, covers: to }))].filter(item => { const at = joined.findIndex(m => about(item, m)); if (at >= 0) joined.splice(at, 1); return at < 0 }).slice(joined.length)
  const open = jobParts(last).filter(m => memberOpen(m) && here(m.id)), told = (now.team?.told?.length ?? 0) > (last.team?.told?.length ?? 0) || !swap.length && !!open.length && open.every(m => changed(m.id, last))
  const bots = parts.every(m => m.botId)
  return [
    ...off.filter(here).map(part => ({ off: part })),
    ...swap.filter(({ part }) => here(part) && !changed(part, first) && !renamed.includes(parts.find(m => m.id === part)?.botId ?? '')).map(({ part, to }) => ({ job: part, replace: [{ covers: to, brief: to }] })),
    ...(missing.length ? [{ add: missing.map(({ who, covers }) => ({ who: bots ? who : '', covers })) }] : []),
    ...(condition && !told && !apart ? [{ tell: condition }] : []),
  ]
}
