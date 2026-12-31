import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, expect, it, vi } from 'vitest'
import { ANSWER_FROM_THIS, NOBODY_THERE, createBot, createTask, formatAsk, jobDueMs, listTasks, runBot, updateTask, type AgentTool, type Engine, type EngineCwd, type ToolSessionJob, type ToolSessionResult, type VaultPaths } from 'core'
import { DRY_READS, peerWork } from '../src/main/part-tools.js'
import { teamRunner, tellLine, type TurnKit } from '../src/main/team-runner.js'
import { roleMenu } from '../src/main/tool-kit.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const sleep = (ms: number): Promise<void> => new Promise(go => setTimeout(go, ms))
interface Turn { job: ToolSessionJob; call(name: string, args: Record<string, unknown>): Promise<string>; say(text: string): void; cut(): Promise<string> }
function vendor(model: (turn: Turn) => Promise<string>) {
  const sessions: string[] = []
  const runTools = async (job: ToolSessionJob): Promise<ToolSessionResult> => {
    sessions.push(job.sessionKey ?? '')
    job.onStart?.()
    const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const out = await job.tools.find(tool => tool.name === name)!.run(args)
      return typeof out === 'string' ? out : out.text
    }
    const say = (text: string): void => { job.onResponseStart?.(); job.onToken?.(text) }
    const cut = async (): Promise<string> => {
      let over = false
      const beat = (): void => { if (over) return; job.onToken?.(' '); setTimeout(beat, 5_000) }
      beat()
      const text = await new Promise<string>(take => job.onSteerable?.(async words => { take(words); return true }))
      over = true
      job.onSteerable?.(null)
      return text
    }
    return { answer: await model({ job, call, say, cut }) }
  }
  return { engine: { id: 'claude', runTools } as unknown as Engine, sessions }
}

const HELD = 'Cut by the clock: this is what had arrived.'
const EMPTY = 'Cut by the clock before anything arrived.'
const bed = (name: string): string => `https://nursery.example/bed-${name}`
const leaf = (name: string): string => `page "모판 ${name}"\n모판 ${name}의 물 주는 간격은 사흘이에요`
const row = (name: string): string => `모판 ${name}은 사흘에 한 번 물을 줘요`
function reader(ms: Record<string, number> = {}, holds = new Set<string>()): AgentTool & { opened: string[] } {
  const opened: string[] = []
  return { name: 'open_page', effect: 'read', acts: false, parallel: true, description: '', argsSchema: {}, opened, run: (args, context) => {
    const name = String(args['url']).split('-').at(-1)!
    opened.push(name)
    const wait = ms[name] ?? 0
    return new Promise<string>((done, fail) => {
      const timer = setTimeout(() => done(leaf(name)), wait)
      context.signal?.addEventListener('abort', () => { clearTimeout(timer); if (holds.has(name)) done(`page "모판 ${name}"\n첫 줄만 읽혔어요`); else fail(new Error('aborted')) }, { once: true })
    })
  } }
}
const peerOf = () => ({ at: 'j1/p1', from: { id: 'b-lead', name: '소담' }, part: { brief: '모판마다 물 주는 간격 알아봐 줘', lookup: true as const }, goal: '모판마다 물 주는 간격 알아봐 줘', language: 'Korean', board: '', hop: 1 })
const asPart = (engine: Engine, work: ReturnType<typeof peerWork>, more: Record<string, unknown> = {}) => runBot({ engine, workdir: '/w' as EngineCwd, tools: work.tools }, '모판마다 물 주는 간격 알아봐 줘', { signal: work.handed, session: 'bot-seed', guided: false, role: 'teammate', onStart: () => work.begin(), ...work.limits, ...more })

it('reads in flight when a part is told to hand back, after its reads stopped bringing anything new: the search that had its rows gave them when they came, the page that had text returns it marked as cut, the read with nothing says so, and the hand-back that cites them is taken at once', async () => {
  const open = reader({ a: 1_000, b: 90_000, fern: 90_000 }, new Set(['b']))
  const search: AgentTool = { name: 'search_web', effect: 'read', acts: false, parallel: true, description: '', argsSchema: {}, run: (args, context) => new Promise<string>((done, fail) => {
    const query = String(args['query'])
    if (query === 'fern') setTimeout(() => done(`results for "fern" at https://find.example/s?q=fern:\n- 고사리 모판 물주기 — ${bed('fern')}`), 8_000)
    context.signal?.addEventListener('abort', () => fail(new Error('aborted')), { once: true })
  }) }
  const work = peerWork(peerOf(), [open, search], [])
  let fern = '', ivy = '', late = '', at = 0
  const { engine, sessions } = vendor(async turn => {
    const began = Date.now()
    await turn.call('open_page', { url: bed('a') })
    fern = await turn.call('search_web', { query: 'fern' })
    for (let n = 1; n < DRY_READS; n++) await turn.call('open_page', { url: bed('a') })
    const second = turn.call('search_web', { query: 'ivy' }), slow = turn.call('open_page', { url: bed('b') })
    await turn.call('open_page', { url: bed('a') })
    late = await slow
    at = Date.now() - began
    ivy = await second
    await turn.call('hand_back', { items: [{ text: row('고사리'), sources: [bed('fern')] }, { text: row('b'), sources: [bed('b')] }], status: 'partial' }).catch(() => undefined)
    return ''
  })
  await asPart(engine, work).catch(() => undefined)
  work.end()
  expect(work.handed.aborted).toBe(true)
  expect(at).toBe(1_000 + 8_000 + DRY_READS * 1_000)
  expect(fern).toContain(`- 고사리 모판 물주기 — ${bed('fern')}`)
  expect(fern).not.toContain(HELD)
  expect(fern).not.toContain(ANSWER_FROM_THIS)
  expect(late).toContain('첫 줄만 읽혔어요')
  expect(late).toContain(HELD)
  expect(ivy).toContain(EMPTY)
  expect(ivy).not.toContain(HELD)
  expect(work.back()?.items.map(item => item.sources[0])).toEqual([bed('fern'), bed('b')])
  expect(sessions).toEqual(['bot-seed'])
})

it('a part has the rows of its search while the page that search opened by itself is still loading, gets that page with its next tool result, and may cite it', async () => {
  const open = reader({ moss: 3_000, reed: 90_000 })
  const search: AgentTool = { name: 'search_web', effect: 'read', acts: false, parallel: true, description: '', argsSchema: {}, run: async args => `results for "${String(args['query'])}" at https://find.example/s?q=${String(args['query'])}:\n- 이끼 모판 물주기 — ${bed('moss')}\n- 갈대 모판 물주기 — ${bed('reed')}` }
  const work = peerWork(peerOf(), [open, search], [])
  let rows = '', waited = -1, next = '', taken = ''
  const { engine } = vendor(async turn => {
    const began = Date.now()
    rows = await turn.call('search_web', { query: 'moss' })
    waited = Date.now() - began
    await sleep(3_500)
    next = await turn.call('open_page', { url: bed('a') })
    taken = await turn.call('hand_back', { items: [{ text: row('이끼'), sources: [bed('moss')] }], status: 'done' }).catch(() => 'ended')
    return ''
  })
  await asPart(engine, work).catch(() => undefined)
  work.end()
  expect(waited).toBe(0)
  expect(rows).toContain(`- 이끼 모판 물주기 — ${bed('moss')}`)
  expect(rows).not.toContain('opened and read')
  expect(open.opened).toEqual(['moss', 'reed', 'a'])
  expect(next).toContain(leaf('a'))
  expect(next).toContain(`The page at ${bed('moss')}, opened and read:\npage "모판 moss"\n모판 moss의 물 주는 간격은 사흘이에요`)
  expect(next).not.toContain(bed('reed'))
  expect(taken).not.toContain('made-up')
  expect(work.back()?.items.map(item => item.sources[0])).toEqual([bed('moss')])
})

it('before the line a hand-back whose items all fail is refused and the part goes on; after the line the same call ends the part, with the words it wrote in that call or as time ran out', async () => {
  for (const words of ['', '모판 a는 사흘 간격이에요.']) {
    const work = peerWork(peerOf(), [reader()], [])
    const bad = { items: [{ text: row('a') }], status: 'done' }
    let before = '', aborted: boolean | undefined
    const { engine, sessions } = vendor(async turn => {
      await turn.call('open_page', { url: bed('a') })
      before = await turn.call('hand_back', bad)
      aborted = work.handed.aborted
      await turn.cut()
      if (words) turn.say(words)
      await turn.call('hand_back', bad).catch(() => undefined)
      return ''
    })
    await asPart(engine, work).catch(() => undefined)
    work.end()
    expect(JSON.parse(before)).toMatchObject({ accepted: false })
    expect(aborted).toBe(false)
    expect(work.handed.aborted).toBe(true)
    expect(sessions).toHaveLength(1)
    if (words) expect(work.back()).toEqual({ items: [{ text: words, sources: [bed('a')] }], status: 'partial' })
    else { expect(work.back()).toBeUndefined(); expect(work.cut()).toBe(true) }
  }
})

it('a part that has made seven reads inside its time is not refused the eighth', async () => {
  const open = reader()
  const work = peerWork(peerOf(), [open], [])
  const read: string[] = []
  const { engine } = vendor(async turn => { for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) read.push(await turn.call('open_page', { url: bed(name) })); await turn.call('hand_back', { items: [{ text: leaf('a'), sources: [bed('a')] }], status: 'done' }).catch(() => undefined); return '' })
  await asPart(engine, work).catch(() => undefined)
  work.end()
  expect(read.map((out, i) => out.includes(leaf('abcdefgh'[i]!)))).toEqual(Array(8).fill(true))
})

const ask: AgentTool = { name: 'ask_person', effect: 'act', acts: false, description: '', argsSchema: {}, run: async args => formatAsk(String(args['question']), []) }
const WRAPPED = /just wrote|Answer them|one short line/

it('a line for a named teammate comes with its next tool result as data, with no order to answer anyone; its ask_person returns that nobody is there; a lead\'s ask_person still waits for the person', async () => {
  const lines: string[] = [], line = tellLine('흙은 물 빠짐 좋은 것만')
  const work = peerWork(peerOf(), [reader({ a: 2_000 }), ask], [])
  let next = '', asked = ''
  const { engine } = vendor(async turn => {
    const reading = turn.call('open_page', { url: bed('a') })
    await sleep(1_000)
    lines.push(line)
    next = await reading
    asked = await turn.call('ask_person', { question: '어느 온실 말씀이세요?' })
    return ''
  })
  const part = await asPart(engine, work, { takeSteer: () => lines.splice(0), steered: () => new Promise<void>(() => undefined) })
  work.end()
  expect(next).toContain(leaf('a'))
  expect(next.endsWith(`\n\n${line}`)).toBe(true)
  expect(next).not.toMatch(WRAPPED)
  expect(asked).toContain(NOBODY_THERE)
  expect(part.asked).toBeUndefined()
  const lead = vendor(async turn => { await turn.call('ask_person', { question: '어느 온실 말씀이세요?' }); return '' })
  const led = await runBot({ engine: lead.engine, workdir: '/w' as EngineCwd, tools: [ask] }, '온실 물 주는 날 정해줘', { guided: false })
  expect(led).toMatchObject({ asked: true, answer: '어느 온실 말씀이세요?' })
})

async function room(tag: string, engine: Engine, tools: AgentTool[]) {
  const root = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(root, { recursive: true })
  const paths = { cache: join(await mkdtemp(join(root, `engram-once-${tag}-`)), '.engram') } as unknown as VaultPaths
  await createBot(paths, { name: '소담' })
  const created = await createTask(paths, '모판마다 물 주는 간격 알아봐 줘', 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const reported: number[] = []
  const team = teamRunner({ paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined })
  const kit: TurnKit = { engine, workdir: '/w' as EngineCwd, guided: false, said: () => '', toolsFor: async lane => [...team.tools(lane, kit, () => undefined), ...tools] }
  team.reportTo(() => { reported.push(Date.now()) })
  const members = async () => (await listTasks(paths)).find(t => t.id === created.id)?.team?.members ?? []
  const use = (name: string, args: Record<string, unknown>) => team.tools('bot-b1', kit, () => undefined).find(t => t.name === name)!.run(args, { task: '' })
  const assign = (briefs: string[]) => use('assign', { ask: '모판 물 주는 간격', parts: briefs.map(brief => ({ brief })) })
  return { members, assign, use, reported, created: Date.parse(created.createdAt) }
}

it('a helper that writes prose and no hand-back after the line is home once with those words as a partial result, in one session', async () => {
  const words = '모판 a는 사흘에 한 번 물을 주면 돼요.'
  const { engine, sessions } = vendor(async turn => { await turn.call('open_page', { url: bed('a') }); await turn.cut(); return words })
  const w = await room('prose', engine, [reader()])
  await w.assign(['모판 a 물 주는 간격'])
  await vi.waitFor(() => expect(w.reported.length).toBeGreaterThan(0))
  const [one] = await w.members()
  expect(sessions).toHaveLength(1)
  expect(one).toMatchObject({ state: 'done', handBack: { status: 'partial', items: [{ text: words, sources: [bed('a')] }] } })
  expect(one).not.toHaveProperty('ended')
  expect(one).not.toHaveProperty('unfinished')
})

it('a helper that read a page and ends its turn on prose with no hand-back before the line is home with those words as a partial result; one that read nothing is not', async () => {
  const words = '모판 c는 닷새에 한 번이면 충분해요.'
  for (const reads of [true, false]) {
    const { engine } = vendor(async turn => { if (reads) await turn.call('open_page', { url: bed('c') }); return words })
    const w = await room(reads ? 'early' : 'unread', engine, [reader()])
    await w.assign(['모판 c 물 주는 간격'])
    await vi.waitFor(() => expect(w.reported.length).toBeGreaterThan(0))
    const [one] = await w.members()
    if (reads) { expect(one).toMatchObject({ state: 'done', handBack: { status: 'partial', items: [{ text: words, sources: [bed('c')] }] } }); expect(one).not.toHaveProperty('unfinished') }
    else expect(one).not.toHaveProperty('handBack')
  }
})

it('a line for the whole job reaches a working helper with its next tool result as data, and its ask_person makes no row wait for an answer', async () => {
  let next = '', asked = '', state = ''
  const hold: { w?: Awaited<ReturnType<typeof room>> } = {}
  const { engine } = vendor(async turn => {
    next = await turn.call('open_page', { url: bed('a') })
    asked = await turn.call('ask_person', { question: '알겠어요, 그렇게 할까요?' })
    state = (await hold.w!.members())[0]!.state
    await turn.call('hand_back', { items: [{ text: row('a'), sources: [bed('a')] }], status: 'done' }).catch(() => undefined)
    return ''
  })
  const w = hold.w = await room('line', engine, [reader({ a: 4_000 }), ask])
  await w.assign(['모판 a 물 주는 간격'])
  await sleep(1_500)
  await w.use('steer', { job: '', tell: '흙은 물 빠짐 좋은 것만' })
  await vi.waitFor(() => expect(w.reported.length).toBeGreaterThan(0))
  expect(next).toContain(tellLine('흙은 물 빠짐 좋은 것만'))
  expect(next).not.toMatch(WRAPPED)
  expect(asked).toContain(NOBODY_THERE)
  expect(state).toBe('working')
  expect((await w.members())[0]).toMatchObject({ state: 'done', handBack: { status: 'done' } })
})

it('a job of four parts with a fifth added three seconds in: no clock tells a part to hand back, a part whose reads stop bringing anything new is told and is home once with what it read, also long after the job\'s first result, and the result is written at most twice', async () => {
  const MODEL_MS = 4_000
  const open = reader({ a1: 2_000, a2: 4_000, b1: 9_000, b2: 12_000, b3: 90_000, c1: 10_000, d1: 5_000, e1: 6_000 }, new Set(['b3']))
  const log: string[] = []
  let created = 0
  const at = (): string => ((Date.now() - created) / 1000).toFixed(1)
  const note = (who: string, what: string): void => { log.push(`${at()} ${who} ${what}`) }
  const read = async (turn: Turn, who: string, name: string): Promise<string> => { note(who, `read ${name} sent`); const out = await turn.call('open_page', { url: bed(name) }); note(who, `read ${name} ${out.includes(HELD) ? 'cut with its first line' : 'back'}`); return out }
  const again = async (turn: Turn, who: string, name: string): Promise<void> => { for (let n = 0; n < DRY_READS; n++) if ((await turn.call('open_page', { url: bed(name) })).includes(ANSWER_FROM_THIS)) note(who, 'told to hand back') }
  const hand = async (turn: Turn, who: string, names: string[], status = 'done'): Promise<string> => { await sleep(MODEL_MS); note(who, `hand_back ${names.length} items`); return turn.call('hand_back', { items: names.map(name => ({ text: row(name), sources: [bed(name)] })), status }).catch(() => '') }
  const scripts: Record<string, (turn: Turn) => Promise<string>> = {
    가: async turn => { await read(turn, '가', 'a1'); await read(turn, '가', 'a2'); await hand(turn, '가', ['a1', 'a2']); return '' },
    나: async turn => { const got = await Promise.all(['b1', 'b2', 'b3'].map(async name => (await read(turn, '나', name)).includes('page "') ? [name] : [])); await hand(turn, '나', got.flat()); return '' },
    다: async turn => { await read(turn, '다', 'c1'); await again(turn, '다', 'c1'); await sleep(MODEL_MS); note('다', 'prose, no hand_back'); return '다 모판은 열흘째 싹이 올라왔어요.' },
    라: async turn => { await read(turn, '라', 'd1'); await again(turn, '라', 'd1'); await sleep(MODEL_MS); note('라', 'hand_back 1 item good, 1 with no source'); await turn.call('hand_back', { items: [{ text: row('d1'), sources: [bed('d1')] }, { text: row('d2') }], status: 'done' }).catch(() => ''); return '' },
    마: async turn => { await read(turn, '마', 'e1'); await hand(turn, '마', ['e1']); return '' },
  }
  const { engine, sessions } = vendor(turn => scripts[/Your part:\n(.) 모판/.exec(turn.job.prompt)![1]!]!(turn))
  const w = await room('five', engine, [open])
  created = w.created
  await w.assign(['가 모판 물 주는 간격', '나 모판 물 주는 간격', '다 모판 싹 튼 날', '라 모판 물 주는 간격'])
  await sleep(3_000 - (Date.now() - w.created))
  note('lead', 'adds 마')
  await w.assign(['마 모판 물 주는 간격'])
  await vi.waitFor(async () => expect((await w.members()).every(m => !!m.finishedAt)).toBe(true))
  await sleep(2_000)
  const parts = await w.members(), first = parts.slice(0, 4), due = w.created + jobDueMs(first)
  for (const m of parts) log.push(`${((Date.parse(m.finishedAt!) - created) / 1000).toFixed(1)} ${m.brief.slice(0, 1)} home: ${m.handBack?.status ?? m.ended}, ${m.handBack?.items.length ?? 0} items`)
  for (const told of w.reported) log.push(`${((told - created) / 1000).toFixed(1)} lead result step`)
  expect(log.sort((a, b) => parseFloat(a) - parseFloat(b))).toEqual([
    '0.0 가 read a1 sent',
    '0.0 나 read b1 sent',
    '0.0 나 read b2 sent',
    '0.0 나 read b3 sent',
    '0.0 다 read c1 sent',
    '0.0 라 read d1 sent',
    '2.0 가 read a1 back',
    '2.0 가 read a2 sent',
    '3.0 lead adds 마',
    '3.0 마 read e1 sent',
    '5.0 라 read d1 back',
    '6.0 가 read a2 back',
    '9.0 나 read b1 back',
    '9.0 마 read e1 back',
    '10.0 다 read c1 back',
    '10.0 가 hand_back 2 items',
    '10.0 가 home: done, 2 items',
    '12.0 나 read b2 back',
    '13.0 마 hand_back 1 items',
    '13.0 마 home: done, 1 items',
    '28.0 lead result step',
    '30.0 라 told to hand back',
    '34.0 라 hand_back 1 item good, 1 with no source',
    '34.0 라 home: done, 1 items',
    '45.0 나 read b3 back',
    '49.0 나 hand_back 2 items',
    '49.0 나 home: done, 2 items',
    '60.0 다 told to hand back',
    '64.0 다 prose, no hand_back',
    '64.0 다 home: partial, 1 items',
    '64.0 lead result step',
  ])
  expect(sessions).toHaveLength(5)
  expect(Date.parse(parts[2]!.finishedAt!), 'still at work long after the first result').toBeGreaterThan(due + 20_000)
  expect(parts.map(m => [m.handBack?.status, m.handBack?.items.length, m.ended])).toEqual([['done', 2, undefined], ['done', 2, undefined], ['partial', 1, undefined], ['done', 1, undefined], ['done', 1, undefined]])
  expect(parts[2]!.handBack!.items[0]).toEqual({ text: '다 모판은 열흘째 싹이 올라왔어요.', sources: [bed('c1')] })
  expect(w.reported.length).toBeGreaterThanOrEqual(1)
  expect(w.reported.length).toBeLessThanOrEqual(2)
  expect(w.reported[0]).toBeLessThanOrEqual(due + 8_000)
})

it('a part that makes something has no way to wait for the person either: on a teammate\'s menu ask_person answers that nobody is there, and on the lead\'s it still asks', async () => {
  const maker = roleMenu([ask], 'teammate').find(tool => tool.name === 'ask_person')!
  expect(await maker.run({ question: '화분 색은 뭘로 할까요?' }, { task: '' })).toBe(NOBODY_THERE)
  expect(NOBODY_THERE).toContain('yours to choose')
  expect(NOBODY_THERE).toContain('not a missing part')
  expect(NOBODY_THERE).not.toMatch(/sign-in|source|robot/)
  expect(await roleMenu([ask], 'lead')[0]!.run({ question: '화분 색은 뭘로 할까요?' }, { task: '' })).toBe(formatAsk('화분 색은 뭘로 할까요?', []))
})

it('a choice the bot can make, a question before an act that has its own card, and the first question about what the ask leaves open are given back to it on the lead\'s menu only, and the same question asked again is shown: the tool a step with commands holds still asks the person before a file is deleted', async () => {
  const choice: AgentTool = { ...ask, run: async args => formatAsk(String(args['question']), ['지우기', '두기']) }, words = { question: '오래된 화분 사진을 지울까요?', why: 'a choice' }, led = roleMenu([choice], 'lead')[0]!
  expect(JSON.parse(await led.run(words, { task: '' }))).toMatchObject({ asked: false, started: false })
  expect(JSON.parse(await led.run({ ...words, why: 'before a delete, send or buy' }, { task: '' }))).toMatchObject({ asked: false, started: false })
  const open = JSON.parse(await led.run({ ...words, why: 'only they know' }, { task: '' })) as { asked: boolean; started: boolean; reason: string }
  expect(open).toMatchObject({ asked: false, started: false })
  expect(open.reason).toContain('yours to choose and say')
  expect(open.reason).toContain('ask the same question again and it is shown')
  expect(await led.run({ ...words, why: 'only they know' }, { task: '', steps: [{ tool: 'ask_person', args: words, observation: JSON.stringify(open) }] }), 'asked again in the same turn, it is shown').toBe(formatAsk(words.question, ['지우기', '두기']))
  expect(await led.run({ question: '누구한테 맡길까요?', who: true, why: 'only they know' }, { task: '' }), 'which teammate is asked at once').toBe(formatAsk('누구한테 맡길까요?', ['지우기', '두기']))
  expect(await choice.run(words, { task: '' })).toBe(formatAsk(words.question, ['지우기', '두기']))
  const answer = readFileSync(new URL('../src/main/answer.ts', import.meta.url), 'utf8')
  expect(answer).toContain("step('lead', native?.writeRoots ? { ...notes, folders: openedFolders(native.writeRoots) } : notes, lead, undefined, handed.signal)")
  expect(answer).toContain('everyTool, native)')
})
