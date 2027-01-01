import type { AgentTool } from './agent-loop.js'
import { loadBots, markBotTask, type BotTask, type TaskWatch } from './bots.js'
import { EVERY_MAX, EVERY_MIN, isSchedule, keptAt, localDay, localTime, nextDue, type Schedule } from './schedule.js'
import type { VaultPaths } from './vault.js'
import type { RunLine } from './schedule-runs.js'

export type KeptTask = BotTask & { owner?: string }
type DaysOff = NonNullable<BotTask['off']>

export interface ScheduleDeps {
  list(): Promise<KeptTask[]>
  runs?(): Promise<RunLine[]>
  add(input: { name: string; goal: string; schedule?: Schedule; watch?: TaskWatch }): Promise<BotTask>
  remove(id: string): Promise<boolean>
  change(id: string, to: 'pause' | 'resume' | 'run', off?: DaysOff): Promise<boolean>
  rewrite(id: string, to: { goal: string; schedule?: Schedule }): Promise<BotTask | undefined>
  watchable?: string[]
  now?(): Date
}

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function scheduleWords(schedule: Schedule): string {
  const time = `${String(schedule.hour).padStart(2, '0')}:${String(schedule.minute).padStart(2, '0')}`
  if (schedule.on) return `${schedule.on} ${time}, once`
  const days = [...schedule.days].sort((a, b) => a - b)
  const when = days.length === 7 ? 'every day' : days.length === 5 && days.every(d => d >= 1 && d <= 5) ? 'weekdays' : days.map(d => DAY_NAMES[d]).join(', ')
  return schedule.every ? `${when} every ${schedule.every} min from ${time}` : `${when} ${time}`
}

export const keptItem = (task: BotTask): boolean => !!(task.schedule || task.watch) && !task.routineId

export const offOn = (task: Pick<BotTask, 'off'>, day: string): boolean => !!task.off && task.off.from <= day && day <= task.off.to
const offAhead = (task: Pick<BotTask, 'off'>, now: Date): DaysOff | undefined => task.off && task.off.to >= localDay(now) ? task.off : undefined

export async function pauseKept(paths: VaultPaths, id: string, paused: boolean, now: Date, off?: DaysOff): Promise<boolean> {
  const owner = (await loadBots(paths)).find(bot => (bot.tasks ?? []).some(task => task.id === id && keptItem(task)))
  if (owner) await markBotTask(paths, owner.id, id, off ? { off } : paused ? { paused: true } : { paused: undefined, off: undefined, since: keptAt(now) })
  return !!owner
}

export async function rewriteKept(paths: VaultPaths, id: string, to: { goal: string; schedule?: Schedule }, now: Date): Promise<BotTask | undefined> {
  const owner = (await loadBots(paths)).find(bot => (bot.tasks ?? []).some(task => task.id === id && keptItem(task)))
  if (!owner) return undefined
  await markBotTask(paths, owner.id, id, { name: to.goal.slice(0, 60), goal: to.goal, ...(to.schedule ? { schedule: to.schedule, since: keptAt(now) } : {}) })
  return (await loadBots(paths)).find(bot => bot.id === owner.id)?.tasks?.find(task => task.id === id)
}

const TIMETABLE_SHOWN = 12
export function timetableLine(tasks: readonly KeptTask[], now = new Date()): string {
  const kept = tasks.filter(keptItem)
  const rows = kept.slice(0, TIMETABLE_SHOWN).map((task, at) => `${at + 1}. ${JSON.stringify(task.goal.slice(0, 80))} ${task.schedule ? scheduleWords(task.schedule) : 'when something new appears'}${task.paused ? ', paused' : ''}${offAhead(task, now) ? `, off ${task.off!.from} to ${task.off!.to}` : ''}${task.owner ? `, ${task.owner}'s` : ''}`)
  return rows.length ? `Their timetable, ${kept.length} kept by schedule: ${rows.join('; ')}. Asked what is on their schedule, answer from this list first; a calendar in an app or on a page is opened only when they name it. A condition for one of these, or moving it, is schedule add with its number in changes; other work, also at another time, is a new routine with changes 0.` : ''
}

const watchWords = (watch: TaskWatch): string => watch.tool === 'files' && typeof watch.args['folder'] === 'string' ? `files in ${watch.args['folder']}` : watch.tool

const CHANGED = { remove: 'removed', pause: 'paused', resume: 'resumed', run: 'started' } as const
const RUNS_SHOWN = 5
const EARLIER_SHOWN = 10
const ENDS = new Set(['started', 'done', 'failed', 'stopped'])

const short = (iso: string) => localTime(new Date(iso)).slice(5)

function shown(line: RunLine): string {
  if (line.state === 'missed' && line.due) return `${short(line.due)} missed`
  return `${short(line.at)} ${line.state}${line.late && line.due ? `, late for ${short(line.due)}` : ''}`
}

function described(task: KeptTask, lines: RunLine[], now: Date): Record<string, unknown> {
  const own = lines.filter(line => line.task === task.id)
  const off = offAhead(task, now), first = task.schedule && nextDue(task.schedule, now)
  const next = first && off && task.schedule && offOn(task, localDay(first)) ? nextDue(task.schedule, new Date(`${off.to}T23:59:59`)) : first
  const missed = own.filter(line => ENDS.has(line.state)).at(-1)?.missed
  return {
    id: task.id, ...(task.owner ? { owner: task.owner } : {}), what: task.goal, ...(task.paused ? { paused: true } : {}), ...(off ? { off } : {}), when: task.schedule ? scheduleWords(task.schedule) : 'when something new appears',
    ...(task.watch ? { onlyWhenNew: watchWords(task.watch) } : {}),
    ...(next ? { next: short(next.toISOString()) } : {}),
    ...(own.length ? { lastState: own.at(-1)!.state, ...(missed ? { missed } : {}), runs: own.slice(-RUNS_SHOWN).map(shown) } : task.lastRunAt ? { lastRun: short(task.lastRunAt) } : {}),
  }
}

export function scheduleFrom(args: Record<string, unknown>, now: Date): Schedule {
  const every = args['every']
  if (every !== undefined && (!Number.isInteger(every) || (every as number) < EVERY_MIN || (every as number) > EVERY_MAX)) throw new Error(`every is whole minutes, ${EVERY_MIN} to ${EVERY_MAX}.`)
  const time = TIME.exec(typeof args['time'] === 'string' ? args['time'].trim() : every !== undefined && args['time'] === undefined ? '00:00' : '')
  if (!time) throw new Error('time is the local time as HH:MM, 24-hour.')
  const date = typeof args['date'] === 'string' ? args['date'].trim() : undefined
  if (date && every !== undefined) throw new Error('every repeats on days; leave date out.')
  const days = Array.isArray(args['days']) ? [...new Set(args['days'] as number[])].sort((a, b) => a - b) : every !== undefined ? [0, 1, 2, 3, 4, 5, 6] : []
  if (!date && !days.length) throw new Error('Give days (0 Sunday to 6 Saturday) for a repeat, or date (YYYY-MM-DD) for once.')
  const schedule: Schedule = { days: date ? [] : days, hour: Number(time[1]), minute: Number(time[2]), ...(date ? { on: date } : {}), ...(every !== undefined ? { every: every as number } : {}) }
  if (!isSchedule(schedule)) throw new Error('days are whole numbers 0 to 6 and date is a real day as YYYY-MM-DD.')
  if (date && (date < localDay(now) || (date === localDay(now) && schedule.hour * 60 + schedule.minute < now.getHours() * 60 + now.getMinutes())))
    throw new Error(`That time has passed; it is now ${localDay(now)} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}.`)
  return schedule
}

function daysOff(args: Record<string, unknown>, now: Date): DaysOff {
  const day = (value: unknown): string => typeof value === 'string' ? value.trim() : '', today = localDay(now)
  const to = day(args['until']), from = day(args['date'])
  if (![from, to].every(one => /^\d{4}-\d{2}-\d{2}$/.test(one) && !Number.isNaN(Date.parse(one))) || to < from || to < today) throw new Error(`pause for days takes date, the first day off, and until, the last, as YYYY-MM-DD; until is not before date or today, ${today}.`)
  return { from, to }
}

export function scheduleTool(deps: ScheduleDeps): AgentTool {
  const watchable = deps.watchable ?? []
  return {
    name: 'schedule', effect: 'act', acts: false,
    facts: true,
    description: 'The person\'s timetable and routines: work that runs by itself at a local time, once on a date or on given days, maybe repeating, or when something new appears. list: all of it, whose, how it ran. run: once now.',
    argsSchema: {
      type: 'object', additionalProperties: false, required: ['action', 'changes'],
      properties: {
        action: { type: 'string', enum: ['add', 'list', ...Object.keys(CHANGED)] },
        what: { type: 'string', description: 'The work of one run in their words, enough to run alone, with no days or time in it.' }, time: { type: 'string', description: 'HH:MM, 24-hour, always with days or date.' },
        days: { type: 'array', description: '0 Sunday to 6 Saturday; all seven for every day.', items: { type: 'integer', minimum: 0, maximum: 6 } },
        date: { type: 'string', description: 'YYYY-MM-DD, for once.' }, id: { type: 'string', description: 'Or its timetable number.' },
        until: { type: 'string', description: 'pause: none, or when they name the days off the last one, with date the first; it runs again after.' },
        changes: { type: 'integer', minimum: 0, maximum: TIMETABLE_SHOWN, description: 'add: 0 for a new routine. Else the timetable number of the one routine this rewrites: same work, new condition or time.' },
        every: { type: 'integer', description: 'Repeat every this many minutes from time.', minimum: EVERY_MIN, maximum: EVERY_MAX },
        ...(watchable.length ? { onlyWhenNew: { type: 'object', description: 'For what came in or is new: runs only on something new, at time or every if set. files: args.folder as they name it.', required: ['tool'], properties: { tool: { type: 'string', enum: watchable }, args: { type: 'object' } } } } : {}),
      },
    },
    async run(args) {
      const action = args['action']
      if (action === 'list') {
        const kept = (await deps.list()).filter(keptItem)
        const lines = await deps.runs?.() ?? [], ids = new Set(kept.map(task => task.id)), now = deps.now?.() ?? new Date()
        const earlier = lines.filter(line => !ids.has(line.task)).slice(-EARLIER_SHOWN).map(line => ({ what: line.what.slice(0, 80), run: shown(line) }))
        return JSON.stringify({ scheduled: kept.map(task => described(task, lines, now)), ...(earlier.length ? { earlier } : {}) })
      }
      if (typeof action === 'string' && Object.hasOwn(CHANGED, action)) {
        const given = typeof args['id'] === 'string' ? args['id'].trim() : '', to = action as keyof typeof CHANGED
        const kept = (await deps.list()).filter(keptItem), numbered = (n: unknown): string => kept[Number(n) - 1]?.id ?? ''
        const id = kept.some(task => task.id === given) ? given : /^\d+$/.test(given) ? numbered(given) : given || numbered(args['changes'])
        const off = to === 'pause' && typeof args['until'] === 'string' && !/^(none)?$/i.test(args['until'].trim()) ? daysOff(args, deps.now?.() ?? new Date()) : undefined
        if (!id || !await (to === 'remove' ? deps.remove(id) : deps.change(id, to, off))) throw new Error('No scheduled task has that id or timetable number here; call schedule with action "list".')
        return JSON.stringify({ [CHANGED[to]]: id, ...(off ? { off } : {}) })
      }
      if (action !== 'add') throw new Error(`action is one of add, list, ${Object.keys(CHANGED).join(', ')}.`)
      const what = typeof args['what'] === 'string' ? args['what'].trim() : ''
      if (!what || what.length > 500) throw new Error('what is the request to run, 1 to 500 characters.')
      const asked = args['onlyWhenNew']
      const schedule = (asked !== undefined || Number(args['changes']) > 0) && ['time', 'days', 'date', 'every'].every(key => args[key] === undefined) ? undefined : scheduleFrom(args, deps.now?.() ?? new Date())
      const changes = args['changes']
      if (typeof changes === 'number' && changes > 0) {
        const old = (await deps.list()).filter(keptItem)[changes - 1]
        if (!old || asked !== undefined) throw new Error(old ? 'onlyWhenNew cannot be changed; remove that routine and add it anew.' : `The timetable has no number ${changes}; call schedule with action "list".`)
        const task = await deps.rewrite(old.id, { goal: what, ...(schedule ? { schedule } : {}) })
        if (!task) throw new Error('That routine is gone; call schedule with action "list".')
        return JSON.stringify({ changed: described(task, [], deps.now?.() ?? new Date()) })
      }
      let watch: TaskWatch | undefined
      if (asked !== undefined) {
        const record = typeof asked === 'object' && asked !== null && !Array.isArray(asked) ? asked as Record<string, unknown> : {}
        const tool = typeof record['tool'] === 'string' ? record['tool'] : ''
        if (!watchable.includes(tool)) throw new Error(watchable.length ? `onlyWhenNew.tool is one of ${watchable.join(', ')}.` : 'Nothing can be watched here.')
        const toolArgs = record['args'] ?? {}
        if (typeof toolArgs !== 'object' || toolArgs === null || Array.isArray(toolArgs)) throw new Error('onlyWhenNew.args is an object.')
        watch = { tool, args: toolArgs as Record<string, unknown> }
      }
      const task = await deps.add({ name: what.slice(0, 60), goal: what, ...(schedule ? { schedule } : {}), ...(watch ? { watch } : {}) })
      return JSON.stringify({ scheduled: described(task, [], deps.now?.() ?? new Date()) })
    },
  }
}
