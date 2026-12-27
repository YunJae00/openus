import { contextExcerpt } from './context-excerpt.js'
import type { DelegatedTask } from './delegated-tasks.js'
import { jobParts } from './job-ledger.js'

export interface JobChange { off: string[]; swap: { part: string; to: string }[]; add: { who: string; covers: string }[]; condition: string }
interface JobSaid { message: string; before?: string; language: string }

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

export function jobChangePrompt(job: DelegatedTask, { message, before, language }: JobSaid): string {
  return [
    'A person asked for a job and it is under way. Read what their new message changes in it, and nothing else.',
    `The job: ${contextExcerpt(job.goal, WORDS)}`,
    'Its parts:', ...[...partsByName(job)].map(([name, { covers }]) => `- ${name}${covers === name ? '' : `: ${contextExcerpt(covers, WORDS)}`}`),
    ...(job.team?.told?.length ? ['Conditions already given:', ...job.team.told.map(line => `- ${line}`)] : []),
    ...(before ? [`Last said to them: ${contextExcerpt(before, WORDS)}`] : []),
    `Their message: ${contextExcerpt(message, WORDS * 2)}`,
    'off: parts they no longer want, with nothing in their place.',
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

export function jobChangeCalls({ off, swap, add, condition }: JobChange, changed: boolean, job: DelegatedTask): Record<string, unknown>[] {
  const bots = jobParts(job).every(m => m.botId)
  return [
    ...off.map(part => ({ off: part })),
    ...changed ? [] : [
      ...swap.map(({ part, to }) => ({ job: part, replace: [{ covers: to, brief: to }] })),
      ...(add.length ? [{ add: add.map(({ who, covers }) => ({ who: bots ? who : '', covers })) }] : []),
      ...(condition ? [{ tell: condition }] : []),
    ],
  ]
}
