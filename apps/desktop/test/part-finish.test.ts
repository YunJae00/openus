import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, expect, it, vi } from 'vitest'
import { ANSWER_FROM_THIS, LATE_CEILING_MS, createBot, createTask, jobDueMs, listTasks, runBot, updateTask, type AgentTool, type Engine, type EngineCwd, type ToolSessionJob, type ToolSessionResult, type VaultPaths } from 'core'
import { answer, openWorld } from '../src/main/answer.js'
import { DRY_READS, finishClock, peerWork } from '../src/main/part-tools.js'
import { teamRunner, type TurnKit } from '../src/main/team-runner.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const LOOKS_MS = 18_000, WRITES_MS = 10_000, STALE = 'https://harbour.example/berth-0'
interface Turn { job: ToolSessionJob; call(name: string, args: Record<string, unknown>): Promise<string>; cut(): Promise<string> }
function vendor(id: 'claude' | 'codex', model: (turn: Turn) => Promise<string>) {
  const sessions: string[] = [], given: string[] = []
  const runTools = async (job: ToolSessionJob): Promise<ToolSessionResult> => {
    sessions.push(job.sessionKey ?? '')
    given.push(job.prompt)
    job.onStart?.()
    const began = Date.now()
    const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
      given.push(JSON.stringify(args))
      const out = await job.tools.find(tool => tool.name === name)!.run(args)
      const text = typeof out === 'string' ? out : out.text
      given.push(text)
      return text
    }
    const cut = async (): Promise<string> => {
      let over = false
      const beat = (): void => { if (over) return; job.onToken?.('읽는 중 '); setTimeout(beat, 5_000) }
      beat()
      const wait = LOOKS_MS - (Date.now() - began)
      if (wait > 0) await new Promise(go => setTimeout(go, wait))
      const told = new Promise<string>(take => job.onSteerable?.(async words => { take(words); return true }))
      let line = ''
      for (let n = 0; n <= DRY_READS && !line; n++) {
        const out = await Promise.resolve(job.tools.find(tool => tool.name === 'open_page')!.run({ url: STALE })).catch(() => '')
        const read = typeof out === 'string' ? out : out.text
        if (read.includes(ANSWER_FROM_THIS)) line = read
      }
      const text = line || await told
      over = true
      job.onSteerable?.(null)
      given.push(text)
      return text
    }
    return { answer: await model({ job, call, cut }) }
  }
  return { engine: { id, runTools } as unknown as Engine, sessions, given }
}

const address = (n: number): string => `https://harbour.example/berth-${n}`
const tail = (n: number): string => `선석 ${n}번 끝 줄: 접안료 ${n}4,${n}00원`
const body = (n: number, size: number): string => `page "선석 ${n}"\n${'물때와 접안 순서를 적은 줄. '.repeat(Math.ceil(size / 16)).slice(0, size)}\n${tail(n)}`
function pages(size: number, slow = new Set<number>()) {
  const opened: string[] = [], dropped: number[] = []
  const open: AgentTool = { name: 'open_page', effect: 'read', acts: false, parallel: true, description: '', argsSchema: {}, run: (args, context) => {
    const n = Number(String(args['url']).split('-').at(-1))
    opened.push(String(args['url']))
    if (!slow.has(n)) return Promise.resolve(body(n, size))
    return new Promise<string>((_, fail) => context.signal?.addEventListener('abort', () => { dropped.push(Date.now()); fail(new Error('aborted')) }, { once: true }))
  } }
  return { open, opened, dropped }
}
const peerOf = () => ({ at: 'j1/p1', from: { id: 'b-lead', name: '미르' }, part: { brief: '선석별 접안료 알아봐 줘', lookup: true as const }, goal: '선석별 접안료 알아봐 줘', language: 'Korean', board: '', hop: 1 })
const SHAPES: [number, number][] = [[1, 3_000], [3, 2_600], [3, 1_000], [5, 1_500], [5, 300]]

for (const id of ['claude', 'codex'] as const) {
  it.each(SHAPES)(`${id}: a named teammate that read %i pages of %i characters and then reads nothing new is told to finish and does so in its own session with every page and address, and its accepted hand-back ends the call with its own answer kept in the session`, async (count, size) => {
    const { open, opened } = pages(size)
    const work = peerWork(peerOf(), [open], [])
    let started = 0, line = '', refused = '', accepted = '', after: boolean | undefined
    const urls = Array.from({ length: count }, (_, i) => address(i + 1))
    const { engine, sessions, given } = vendor(id, async turn => {
      for (const url of urls) await turn.call('open_page', { url })
      line = await turn.cut()
      started = Date.now() - started
      refused = await turn.call('open_page', { url: address(9) })
      accepted = await turn.call('hand_back', { items: urls.map((url, i) => ({ text: tail(i + 1), sources: [url] })), status: 'partial' }).catch(() => 'no result: the call was ended')
      after = turn.job.signal?.aborted
      return ''
    })
    const ran = runBot({ engine, workdir: '/w' as EngineCwd, tools: work.tools }, '선석별 접안료 알아봐 줘', { signal: work.handed, session: 'bot-berth', guided: false, role: 'teammate', onStart: () => { started = Date.now(); work.begin() }, ...work.limits }).catch(() => undefined)
    await vi.waitFor(() => expect(after).toBeDefined())
    await ran
    work.end()
    expect(sessions).toEqual(['bot-berth'])
    expect(line).toContain(ANSWER_FROM_THIS)
    expect(started).toBeLessThan(LOOKS_MS + 1_000)
    expect(refused).toBe(ANSWER_FROM_THIS)
    expect(opened.filter(url => url !== STALE)).toEqual(urls)
    expect(opened.filter(url => url === STALE)).toHaveLength(DRY_READS + 1)
    const session = given.join('\n')
    for (const [i, url] of urls.entries()) { expect(session).toContain(url); expect(session).toContain(tail(i + 1)) }
    expect(JSON.parse(accepted)).toMatchObject({ accepted: true })
    expect(after).toBe(true)
    expect(work.back()?.items.flatMap(item => item.sources)).toEqual(urls)
    expect(work.cut()).toBe(false)
    expect(work.timedOut()).toBe(false)
  })

  it(`${id}: a read still running when the part is told to finish, that holds nothing, is ended, says it was cut with nothing and gives the finish line, in the same session`, async () => {
    const { open, dropped } = pages(900, new Set([2]))
    const work = peerWork(peerOf(), [open], [])
    let late = '', done = false
    const { engine, sessions } = vendor(id, async turn => {
      await turn.call('open_page', { url: address(1) })
      for (let n = 1; n < DRY_READS; n++) await turn.call('open_page', { url: address(1) })
      const slow = turn.call('open_page', { url: address(2) })
      await turn.call('open_page', { url: address(1) })
      late = await slow
      await turn.call('hand_back', { items: [{ text: tail(1), sources: [address(1)] }], status: 'partial' }).catch(() => undefined)
      done = true
      return ''
    })
    const ran = runBot({ engine, workdir: '/w' as EngineCwd, tools: work.tools }, '선석별 접안료 알아봐 줘', { signal: work.handed, session: 'bot-berth', guided: false, role: 'teammate', onStart: () => work.begin(), ...work.limits }).catch(() => undefined)
    await vi.waitFor(() => expect(done).toBe(true))
    await ran
    work.end()
    expect(late).toBe(`Cut by the clock before anything arrived.\n\n${ANSWER_FROM_THIS}`)
    expect(dropped).toHaveLength(1)
    expect(sessions).toEqual(['bot-berth'])
    expect(work.back()?.items).toHaveLength(1)
  })

  it(`${id}: two reads one model step issues run at the same time`, async () => {
    const running: number[] = []
    let now = 0, release = (): void => {}
    const both = new Promise<void>(go => { release = go })
    const open: AgentTool = { name: 'open_page', effect: 'read', acts: false, parallel: true, description: '', argsSchema: {}, run: async args => { running.push(++now); if (now === 2) release(); await both; now--; return body(Number(String(args['url']).at(-1)), 300) } }
    const work = peerWork(peerOf(), [open], [])
    const { engine } = vendor(id, async turn => { await Promise.all([turn.call('open_page', { url: address(1) }), turn.call('open_page', { url: address(2) })]); await turn.call('hand_back', { items: [{ text: tail(1), sources: [address(1)] }], status: 'done' }).catch(() => undefined); return '' })
    await runBot({ engine, workdir: '/w' as EngineCwd, tools: work.tools }, '선석별 접안료 알아봐 줘', { signal: work.handed, session: 'bot-berth', guided: false, role: 'teammate', onStart: () => work.begin(), ...work.limits }).catch(() => undefined)
    work.end()
    expect(running).toEqual([1, 2])
  })
}

for (const id of ['claude', 'codex'] as const) {
  const asTeammate = async (engine: Engine, work: ReturnType<typeof peerWork>) => {
    const root = fileURLToPath(new URL('../../../tmp', import.meta.url))
    await mkdir(root, { recursive: true })
    return (await answer(await openWorld(await mkdtemp(join(root, 'engram-part-')), engine), '선석별 접안료 알아봐 줘', { signal: work.handed, internal: true, role: 'teammate', teammate: { who: 'You are 보리.', rule: 'Hand back.' }, language: 'Korean', tools: work.tools, onStart: () => work.begin(), ...work.limits })).result
  }

  it(`${id}: a named teammate that answers a change with a promise has not ended its part: it is told nothing is handed back, an empty hand-back before any read does not end it either, and it does the part`, async () => {
    const { open, opened } = pages(300)
    const work = peerWork(peerOf(), [open], [])
    let rounds = 0
    const { engine, given } = vendor(id, async turn => {
      if (++rounds === 1) return '네, 야간 접안료 위주로 알아볼게요.'
      if (rounds === 2) { expect(await turn.call('hand_back', { items: [], status: 'nothing' })).toContain('"keepLooking":true'); return '아직 찾은 것이 없어요.' }
      await turn.call('open_page', { url: address(1) })
      await turn.call('hand_back', { items: [{ text: tail(1), sources: [address(1)] }], status: 'done' }).catch(() => undefined)
      return ''
    })
    await asTeammate(engine, work)
    work.end()
    expect(rounds).toBe(3)
    expect(given.join('\n')).toContain('"handedBack":false')
    expect(opened).toEqual([address(1)])
    expect(work.back()).toMatchObject({ status: 'done', items: [{ text: tail(1), sources: [address(1)] }] })
  })

  it(`${id}: a part that hands back what it only believes, before any look, is sent to look and not told to give nothing; what it wrote there is its partial result when it never looks`, async () => {
    for (const looks of [true, false]) {
      const { open } = pages(300)
      const work = peerWork(peerOf(), [open], [])
      const guess = { items: [{ text: '야간 접안료는 낮의 두 배로 알고 있어요.', sources: ['항만 상식'] }], status: 'done' }
      const said: string[] = []
      const { engine } = vendor(id, async turn => {
        if (said.length) return ''
        said.push(await turn.call('hand_back', guess))
        if (!looks) { await new Promise(go => setTimeout(go, 9_000)); said.push(await turn.call('hand_back', { items: [], status: 'nothing' })); return '' }
        await turn.call('open_page', { url: address(1) })
        await turn.call('hand_back', { items: [{ text: tail(1), sources: [address(1)] }], status: 'done' }).catch(() => undefined)
        return ''
      })
      await asTeammate(engine, work)
      work.end()
      for (const out of said) { expect(JSON.parse(out)).toMatchObject({ accepted: false }); expect(out).toContain('Look it up with your tools first'); expect(out).not.toContain('status nothing') }
      expect(work.back()).toMatchObject(looks ? { status: 'done', items: [{ text: tail(1) }] } : { status: 'partial', items: [{ text: guess.items[0]!.text, sources: [] }] })
    }
  })

  it(`${id}: a part that read a page and never hands back keeps its words with the page it read, and one that made a file is not asked again`, async () => {
    const { open } = pages(300)
    const read = peerWork(peerOf(), [open], [])
    let rounds = 0
    const reader = vendor(id, async turn => { if (++rounds === 1) await turn.call('open_page', { url: address(1) }); return tail(1) })
    const ran = await asTeammate(reader.engine, read)
    read.end()
    expect(rounds).toBeGreaterThan(1)
    expect(read.back(ran!.answer)).toMatchObject({ status: 'partial', items: [{ text: tail(1), sources: [address(1)] }] })
    const making = peerWork({ ...peerOf(20_000), part: { brief: '접안료 표 만들어 줘' } }, [{ name: 'write_file', effect: 'write', acts: false, description: '', argsSchema: {}, run: async () => 'wrote 접안료.md' }], [])
    let turns = 0
    const maker = vendor(id, async turn => { turns++; await turn.call('write_file', {}); return '접안료 표를 만들었어요.' })
    const made = await asTeammate(maker.engine, making)
    making.end()
    expect(turns).toBe(1)
    expect(making.back(made!.answer)).toBeUndefined()
    expect(made!.answer).toBe('접안료 표를 만들었어요.')
  })
}

it('a part whose first read never arrives is not told to finish by any clock of the part: the read ends at the tool\'s own limit and the part goes on', async () => {
  const { open, dropped } = pages(900, new Set([1]))
  const work = peerWork(peerOf(), [open], [])
  let started = 0
  const { engine, given } = vendor('claude', async turn => turn.call('open_page', { url: address(1) }))
  await runBot({ engine, workdir: '/w' as EngineCwd, tools: work.tools }, '선석별 접안료 알아봐 줘', { signal: work.handed, session: 'bot-berth', guided: false, role: 'teammate', onStart: () => { started ||= Date.now(); work.begin() }, ...work.limits }).catch(() => undefined)
  work.end()
  expect(dropped.length).toBeGreaterThan(0)
  expect(dropped[0]).toBeGreaterThan(started + 20_000)
  expect(given.join('\n')).not.toContain(ANSWER_FROM_THIS)
  expect(work.cut()).toBe(false)
})

it('the job has a time for its first result and a part has none: nothing gives a part a window, a due time or a time left', () => {
  const at = Date.parse('2026-12-28T01:00:00.000Z'), iso = (ms: number): string => new Date(at + ms).toISOString()
  const member = (hiredAt: string) => ({ id: 'm1', parentId: null, depth: 1, role: '도우미', brief: '', state: 'hired' as const, sessionKey: '', background: true as const, lookup: true as const, hiredAt })
  expect(jobDueMs([member(iso(6_000)), member(iso(23_500))])).toBe(35_000 - 7_000)
  const source = (file: string): string => readFileSync(new URL(file, import.meta.url), 'utf8')
  expect(source('../src/main/part-tools.ts')).not.toMatch(/\bdue\b|windowMs|left\(\)|PROGRESS_MS/)
  expect(source('../../../packages/core/src/team-hire-tools.ts')).not.toMatch(/partWindowMs|timeLeftMs|HAND_BACK_MS|ROUND_LEFT_MS/)
  expect(source('../../../packages/core/src/teammate-search.ts')).not.toMatch(/\bdue\b/)
})

it('however long a part goes on finding pages it is not told to finish: it is told only when its reads stop bringing anything new', async () => {
  const { open } = pages(400)
  const work = peerWork(peerOf(), [open], [])
  let began = 0, told = 0, untold: boolean | undefined
  const { engine } = vendor('codex', async turn => {
    for (let n = 1; n <= 12; n++) { await turn.call('open_page', { url: address(n) }); turn.job.onToken?.('·'); await new Promise(go => setTimeout(go, 10_000)) }
    untold = work.limits.finishNow?.aborted === false
    await turn.cut(); told = Date.now()
    await turn.call('hand_back', { items: [{ text: tail(1), sources: [address(1)] }], status: 'partial' }).catch(() => undefined)
    return ''
  })
  await runBot({ engine, workdir: '/w' as EngineCwd, tools: work.tools }, '선석별 접안료 알아봐 줘', { signal: work.handed, session: 'bot-berth', guided: false, role: 'teammate', onStart: () => { began = Date.now(); work.begin() }, ...work.limits }).catch(() => undefined)
  work.end()
  expect(untold).toBe(true)
  expect(told - began).toBeGreaterThanOrEqual(120_000)
  expect(work.back()?.items).toHaveLength(1)
})

async function room(tag: string, engine: Engine, open: AgentTool) {
  const root = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(root, { recursive: true })
  const paths = { cache: join(await mkdtemp(join(root, `engram-finish-${tag}-`)), '.engram') } as unknown as VaultPaths
  await createBot(paths, { name: '미르' })
  const created = await createTask(paths, '선석별 접안료 알아봐 줘', 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const reported: number[] = []
  const team = teamRunner({ paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined })
  const kit: TurnKit = { engine, workdir: '/w' as EngineCwd, guided: false, said: () => '', toolsFor: async lane => [...team.tools(lane, kit, () => undefined), open] }
  team.reportTo(() => { reported.push(Date.now()) })
  const members = async () => (await listTasks(paths)).find(t => t.id === created.id)?.team?.members ?? []
  const assign = (briefs: string[]) => team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')!.run({ ask: '선석별 접안료', parts: briefs.map(brief => ({ brief })) }, { task: '' })
  return { members, assign, reported, created: Date.parse(created.createdAt) }
}

it.each(SHAPES)('an unnamed helper that read %i pages of %i characters and then reads nothing new is told to finish and does so in its own session with every page and address', async (count, size) => {
  const { open } = pages(size)
  const urls = Array.from({ length: count }, (_, i) => address(i + 1))
  let line = '', after: boolean | undefined
  const { engine, sessions, given } = vendor('claude', async turn => {
    for (const url of urls) await turn.call('open_page', { url })
    line = await turn.cut()
    await turn.call('hand_back', { items: urls.map((url, i) => ({ text: tail(i + 1), sources: [url] })), status: 'partial' }).catch(() => undefined)
    after = turn.job.signal?.aborted
    return ''
  })
  const w = await room(`helper-${count}-${size}`, engine, open)
  await w.assign(['선석별 접안료 알아봐 줘'])
  await vi.waitFor(() => expect(w.reported.length).toBeGreaterThan(0))
  const [one] = await w.members()
  expect(sessions).toEqual([one!.sessionKey])
  expect(line).toContain(ANSWER_FROM_THIS)
  const session = given.join('\n')
  for (const [i, url] of urls.entries()) { expect(session).toContain(url); expect(session).toContain(tail(i + 1)) }
  expect(after).toBe(true)
  expect(one).toMatchObject({ state: 'done', handBack: { status: 'partial' } })
  expect(one!.handBack!.items.flatMap(item => item.sources)).toEqual(urls)
  expect(one).not.toHaveProperty('ended')
})

it('a part added twelve seconds in does not hold the first result: it is written when the first parts are home and once more when the added part lands', async () => {
  const { open } = pages(700)
  let jobs = 0
  const { engine } = vendor('claude', async turn => {
    const mine = ++jobs
    await turn.call('open_page', { url: address(mine) })
    await turn.cut()
    await turn.call('hand_back', { items: [{ text: tail(mine), sources: [address(mine)] }], status: 'done' }).catch(() => undefined)
    return ''
  })
  const w = await room('added', engine, open)
  await w.assign(['첫째 선석 접안료', '둘째 선석 접안료'])
  await new Promise(go => setTimeout(go, 12_000 - (Date.now() - w.created)))
  await w.assign(['셋째 선석 접안료'])
  await vi.waitFor(() => expect(w.reported.length).toBe(2))
  const [first, second, added] = await w.members()
  expect(added).toMatchObject({ askedAt: expect.any(String), state: 'done' })
  expect(first!.askedAt).toBeUndefined()
  expect(w.reported[0]! - w.created).toBeLessThan(jobDueMs([first!, second!]))
  expect(w.reported[1]! - w.created).toBeGreaterThanOrEqual(12_000 + LOOKS_MS)
})

it('first parts that land a moment after the due time, while a part added later still works, get the first result then and not when the added part lands', async () => {
  const { open } = pages(700)
  let jobs = 0
  const { engine } = vendor('claude', async turn => {
    const mine = ++jobs
    await turn.call('open_page', { url: address(mine) })
    await turn.cut()
    await new Promise(go => setTimeout(go, WRITES_MS - 500))
    await turn.call('hand_back', { items: [{ text: tail(mine), sources: [address(mine)] }], status: 'partial' }).catch(() => undefined)
    return ''
  })
  const slowStart = { ...engine, runTools: async (job: ToolSessionJob) => { await new Promise(go => setTimeout(go, 1_500)); return engine.runTools(job) } } as Engine
  const w = await room('after-due', slowStart, open)
  await w.assign(['동쪽 부두 계류비', '서쪽 부두 계류비'])
  await new Promise(go => setTimeout(go, 14_000 - (Date.now() - w.created)))
  await w.assign(['남쪽 부두 계류비'])
  await vi.waitFor(() => expect(w.reported.length).toBe(2))
  const [first, second, added] = await w.members()
  expect(added).toMatchObject({ state: 'done', late: true })
  expect(Date.parse(second!.finishedAt!) - w.created).toBeGreaterThan(jobDueMs([first!, second!]))
  expect(Date.parse(first!.finishedAt!) - w.created).toBeGreaterThan(jobDueMs([first!, second!]))
  expect(w.reported[0]!).toBeLessThan(Date.parse(added!.finishedAt!) - 5_000)
  expect(w.reported[1]!).toBeGreaterThanOrEqual(Date.parse(added!.finishedAt!) - 50)
})

const writing = async (tag: string, over: number) => {
  const { open } = pages(700)
  let jobs = 0
  const { engine } = vendor('claude', async turn => {
    const mine = ++jobs
    await turn.call('open_page', { url: address(mine) })
    await turn.cut()
    if (mine === 2) for (let wrote = 0; wrote < WRITES_MS + over; wrote += 100) { turn.job.onToken?.('접'); await new Promise(go => setTimeout(go, 100)) }
    await turn.call('hand_back', { items: [{ text: tail(mine), sources: [address(mine)] }], status: 'partial' }).catch(() => undefined)
    return ''
  })
  const w = await room(tag, engine, open)
  await w.assign(['북쪽 선착장 정박료', '갯벌 쪽 선착장 정박료'])
  return w
}

it.each([1_200, 2_500, 6_500])('a helper told to hand back and still writing at the due time, %i ms past it, is waited for: the one result is written once, when it lands, with what it handed back', async over => {
  const w = await writing(`writing-${over}`, over)
  await vi.waitFor(() => expect(w.reported.length).toBe(1))
  const [quick, slow] = await w.members()
  expect(quick).toMatchObject({ state: 'done', handBack: { status: 'partial' } })
  expect(slow).toMatchObject({ state: 'done', handBack: { status: 'partial', items: [{ text: tail(2), sources: [address(2)] }] } })
  expect(slow).not.toHaveProperty('ended')
  expect(slow).not.toHaveProperty('late')
  expect(w.reported[0]! - w.created).toBeGreaterThan(jobDueMs([quick!, slow!]))
  expect(w.reported[0]!).toBeGreaterThanOrEqual(Date.parse(slow!.finishedAt!) - 50)
  await new Promise(go => setTimeout(go, 20_000))
  expect(w.reported.length).toBe(1)
})

it.each([9_000, 14_000])('a helper still writing its hand-back %i ms past the due time is waited for 8 s and no longer: it is not ended there, the first result is written then with the part that was home and once more when this one lands', async over => {
  const w = await writing(`writing-${over}`, over)
  await vi.waitFor(() => expect(w.reported.length).toBe(2))
  const [quick, slow] = await w.members()
  expect(quick).toMatchObject({ state: 'done', handBack: { status: 'partial' } })
  expect(slow).toMatchObject({ state: 'done', late: true, handBack: { status: 'partial', items: [{ text: tail(2), sources: [address(2)] }] } })
  expect(slow).not.toHaveProperty('ended')
  expect(w.reported[0]! - w.created).toBeGreaterThanOrEqual(jobDueMs([quick!, slow!]) + 8_000)
  expect(w.reported[0]! - w.created).toBeLessThanOrEqual(jobDueMs([quick!, slow!]) + 8_000 + 300)
  expect(w.reported[1]!).toBeGreaterThanOrEqual(Date.parse(slow!.finishedAt!) - 50)
})

it('a part that has read nothing by the due time was not told to hand back and is not waited for: the first result is written at the due time with it still working', async () => {
  const { open } = pages(700)
  let jobs = 0
  const { engine } = vendor('codex', async turn => {
    const mine = ++jobs
    if (mine === 2) { for (let waited = 0; waited < 33_000; waited += 500) { turn.job.onToken?.('·'); await new Promise(go => setTimeout(go, 500)) } await turn.call('open_page', { url: address(2) }); await turn.call('hand_back', { items: [{ text: tail(2), sources: [address(2)] }], status: 'partial' }).catch(() => undefined); return '' }
    await turn.call('open_page', { url: address(mine) })
    await turn.call('hand_back', { items: [{ text: tail(mine), sources: [address(mine)] }], status: 'done' }).catch(() => undefined)
    return ''
  })
  const w = await room('not-told', engine, open)
  await w.assign(['등대 쪽 잔교 사용료', '방파제 쪽 잔교 사용료'])
  await vi.waitFor(() => expect(w.reported.length).toBeGreaterThan(0))
  const [quick, slow] = await w.members()
  expect(w.reported[0]! - w.created).toBeLessThanOrEqual(jobDueMs([quick!, slow!]) + 50)
  expect(slow).toMatchObject({ state: 'working', late: true })
})

it('a helper that read pages and ended with no hand-back and no words keeps the addresses it found and read, without the address of the results page', async () => {
  const { open } = pages(700)
  const search: AgentTool = { name: 'search_web', effect: 'read', acts: false, description: '', argsSchema: {}, run: async () => `results for "잔교" at https://search.example/?q=pier:\n- 잔교 사용료 — ${address(7)} — 사용료 안내` }
  const { engine } = vendor('codex', async turn => { await turn.call('search_web', { query: '잔교' }); await turn.call('open_page', { url: address(3) }); throw new Error('the model stopped') })
  const root = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  const paths = { cache: join(await mkdtemp(join(root, 'engram-finish-silent-')), '.engram') } as unknown as VaultPaths
  await createBot(paths, { name: '미르' })
  const created = await createTask(paths, '잔교 사용료 알아봐 줘', 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const reported: number[] = []
  const team = teamRunner({ paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined })
  const kit: TurnKit = { engine, workdir: '/w' as EngineCwd, guided: false, said: () => '', toolsFor: async lane => [...team.tools(lane, kit, () => undefined), open, search] }
  team.reportTo(() => { reported.push(Date.now()) })
  await team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')!.run({ ask: '잔교 사용료', parts: [{ brief: '등대 쪽 잔교 사용료' }] }, { task: '' })
  await vi.waitFor(() => expect(reported.length).toBeGreaterThan(0))
  const [one] = (await listTasks(paths)).find(t => t.id === created.id)!.team!.members
  expect(one).toMatchObject({ state: 'done', unfinished: true })
  expect(one!.handBack).toBeUndefined()
  expect(one!.sources).toEqual([address(7), address(3)])
})

it('named teammates that land a moment after the due time, while a teammate added later still works, get the first result when the last of them is home', async () => {
  const root = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(root, { recursive: true })
  const paths = { cache: join(await mkdtemp(join(root, 'engram-finish-named-after-due-')), '.engram') } as unknown as VaultPaths
  for (const name of ['미르', '가람', '나래', '다솜']) await createBot(paths, { name })
  const created = await createTask(paths, '부두별 계류비 알아봐 줘', 'b1'), start = Date.parse(created.createdAt)
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const reported: number[] = []
  const team = teamRunner({ paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, sendPeer: async () => ({ ok: true, position: 0 }) as never })
  const kit: TurnKit = { engine: {} as Engine, workdir: '/w' as EngineCwd, guided: false, said: () => '', toolsFor: async () => [] }
  team.reportTo(() => { reported.push(Date.now()) })
  const assign = (names: string[]) => team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')!.run({ ask: '부두별 계류비', parts: names.map(who => ({ who, covers: `${who} 부두 계류비` })) }, { task: '' })
  const home = (id: string) => team.peerBack(created.id, id, { state: 'done', handBack: { items: [{ text: tail(1), sources: [address(1)] }], status: 'partial' } })
  const at = (ms: number) => new Promise(go => setTimeout(go, ms - (Date.now() - start)))
  await assign(['가람', '나래'])
  await at(14_000)
  await assign(['다솜'])
  const due = jobDueMs((await listTasks(paths)).find(t => t.id === created.id)!.team!.members)
  await at(due + 1_000)
  await home('m1')
  await at(due + 2_000)
  expect(reported).toEqual([])
  await home('m2')
  await vi.waitFor(() => expect(reported.length).toBe(1))
  expect(reported[0]! - start).toBeLessThan(due + 3_000)
  await at(due + 12_000)
  await home('m3')
  await vi.waitFor(() => expect(reported.length).toBe(2))
})

it('the safety cap comes with its timer, also when the timer wakes a moment before the clock says so', () => {
  const clock = finishClock(new Set(['https://harbour.example/berth-1'])), start = Date.now()
  clock.start()
  const wall = vi.spyOn(Date, 'now').mockReturnValue(start + LATE_CEILING_MS - 90_000 - 1)
  vi.advanceTimersToNextTimer()
  wall.mockRestore()
  expect(clock.now.aborted).toBe(true)
  clock.stop()
})

it('a teammate whose hand-back was returned and who then hands back nothing keeps the items it had, as a partial result', async () => {
  const { open } = pages(300)
  const work = peerWork(peerOf(), [open], [])
  const run = (name: string, args: Record<string, unknown>) => Promise.resolve(work.tools.find(tool => tool.name === name)!.run(args, { task: '' })).then(out => JSON.parse(typeof out === 'string' ? out : out.text))
  await work.tools.find(tool => tool.name === 'open_page')!.run({ url: address(1) }, { task: '' })
  const item = { text: '1번 선석 접안료는 하루 4만 원이에요', sources: [address(1)] }
  expect(await run('hand_back', { items: [item], status: 'partial' })).toMatchObject({ accepted: false, keepLooking: true })
  expect(await run('hand_back', { items: [], status: 'nothing' })).toMatchObject({ accepted: false, keepLooking: true })
  work.end()
  expect(work.back('')).toMatchObject({ status: 'partial', items: [item] })
})
