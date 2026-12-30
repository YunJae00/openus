import { beforeEach, expect, it, vi } from 'vitest'
import { HAND_BACK_MS, LATE_CEILING_MS, TEAM_ANSWER_MS, type AgentTool } from 'core'
import { readFileSync } from 'node:fs'
import { KEPT_LOOKING, finishClock, partWrote, peerWork, PROGRESS_MS, WRITING_GAP_MS } from '../src/main/part-tools.js'
import { inCallerSlot, WorkerPool } from '../src/main/worker-pool.js'

const rows = (query: string): string => `results for "${query}" at https://search.example/?q=${encodeURIComponent(query)}:\n- 결과 — https://a.example/1 — 요약 — 12월 17일`
const reader = (name: string, seen: string[]): AgentTool => ({ name, effect: 'read', acts: false, description: '', argsSchema: {}, run: async args => { seen.push(String(args['query'] ?? args['url'] ?? '')); return rows(String(args['query'] ?? 'page')) } })

beforeEach(() => { vi.useFakeTimers() })

function work(brief: string, window: number, seen: string[]) {
  const peer = { at: 'j1/p1', from: { id: 'a', name: '지우' }, part: { brief, lookup: true as const }, goal: brief, language: 'Korean', board: '', window, hop: 1 }
  return peerWork(peer, [reader('search_web', seen), reader('open_page', seen)], [])
}

it.each([
  ['내일 아침 부산행 KTX 첫차 시간 알아봐 줘', 0],
  ['테슬라 오늘 종가 찾아봐 줘', TEAM_ANSWER_MS],
])('a part that waited for a free slot long past the job\'s due still runs its first lookup and is told to keep looking (%s)', async (brief, waited) => {
  const seen: string[] = []
  const part = work(brief, TEAM_ANSWER_MS, seen)
  await vi.advanceTimersByTimeAsync(waited + 60_000)
  part.begin()
  const search = part.tools.find(tool => tool.name === 'search_web')!
  const out = await search.run({ query: brief }, { task: brief })
  expect(seen).toEqual([brief, 'https://a.example/1'])
  expect(part.limits.finishNow?.aborted).toBe(false)
  expect(out).toContain('https://a.example/1')
  const back = part.tools.find(tool => tool.name === 'hand_back')!
  expect(JSON.parse(await back.run({ items: [], status: 'nothing' }, { task: brief }))).toMatchObject({ accepted: false, keepLooking: true })
  part.end()
})

it('the time a part has is counted from when its bot starts on it, and it is told to finish one hand-back before that time is up', async () => {
  const seen: string[] = []
  const part = work('제주 렌터카 가격 비교해 줘', 2 * TEAM_ANSWER_MS, seen)
  await vi.advanceTimersByTimeAsync(TEAM_ANSWER_MS)
  part.begin()
  await vi.advanceTimersByTimeAsync(TEAM_ANSWER_MS)
  await part.tools.find(tool => tool.name === 'search_web')!.run({ query: '제주 렌터카' }, { task: '' })
  expect(part.limits.finishNow?.aborted).toBe(false)
  expect(part.timedOut()).toBe(false)
  await vi.advanceTimersByTimeAsync(TEAM_ANSWER_MS - HAND_BACK_MS - 1)
  expect(part.limits.finishNow?.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(part.limits.finishNow?.aborted).toBe(true)
  expect(part.handed.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(HAND_BACK_MS + LATE_CEILING_MS - 1)
  expect(part.handed.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(part.handed.aborted).toBe(true)
  expect(part.timedOut()).toBe(true)
  part.end()
})

it('four parts sent at once, the last taken from the queue of its busy bot long after the job was due, each hands back what it read instead of running out of time empty', async () => {
  const briefs = ['리스본 3월 초 왕복 항공권 최저가 알아봐 줘', '하노이 3월 초 왕복 항공권 최저가 알아봐 줘', '시드니 3월 초 왕복 항공권 최저가 알아봐 줘', '밴쿠버 3월 초 왕복 항공권 최저가 알아봐 줘']
  const parts = briefs.slice(0, 3).map(brief => ({ brief, part: work(brief, TEAM_ANSWER_MS, []) }))
  const lookUp = async ({ brief, part }: (typeof parts)[number]) => { part.begin(); await part.tools.find(tool => tool.name === 'search_web')!.run({ query: brief }, { task: brief }) }
  const close = async ({ brief, part }: (typeof parts)[number]) => {
    expect(part.limits.finishNow?.aborted, brief).toBe(true)
    expect(part.handed.aborted, brief).toBe(false)
    expect(part.cut(), brief).toBe(true)
    const back = part.tools.find(tool => tool.name === 'hand_back')!
    expect(JSON.parse(await back.run({ items: [{ text: `${brief.split(' ')[0]} 왕복 최저가 정보`, sources: ['https://a.example/1'] }], status: 'partial' }, { task: brief }))).toMatchObject({ accepted: true })
    expect(part.handed.aborted, brief).toBe(true)
    part.end()
    expect(part.cut(), brief).toBe(false)
    expect(part.timedOut(), brief).toBe(false)
    expect(part.back()?.items, brief).toHaveLength(1)
  }
  for (const one of parts.slice(0, 3)) await lookUp(one)
  await vi.advanceTimersByTimeAsync(TEAM_ANSWER_MS - HAND_BACK_MS)
  for (const one of parts.slice(0, 3)) await close(one)
  await vi.advanceTimersByTimeAsync(5 * TEAM_ANSWER_MS)
  parts.push({ brief: briefs[3]!, part: work(briefs[3]!, TEAM_ANSWER_MS, []) })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(parts[3]!.part.timedOut()).toBe(false)
  await lookUp(parts[3]!)
  await vi.advanceTimersByTimeAsync(TEAM_ANSWER_MS - HAND_BACK_MS)
  await close(parts[3]!)
})

it('a part cut for time that answers in plain words keeps those words, and an empty answer after the cut is no result', () => {
  const words = { answer: '빵집은 아침 7시에 열어요. [가게 안내](https://bakery.example/hours)' }, first = { answer: '우체국은 6시에 닫아요.' }
  expect(partWrote(words, true)).toBe(words)
  expect(partWrote({ answer: '  ' }, true)).toBeUndefined()
  expect(partWrote(undefined, true)).toBeUndefined()
  expect(partWrote(first, false)).toBe(first)
})

it('a part cut for time finishes in its own turn: no second answer is started for it, so it waits behind no other bot for a free worker', async () => {
  const pool = new WorkerPool({ base: 1, sample: async () => ({ freePct: 80, swapGrowthBytes: 0, cpuBusyPct: 10 }), log: () => undefined })
  const held = await pool.acquire()
  let queued = false
  void pool.lease().then(() => { queued = true })
  const own = await inCallerSlot(() => pool.lease())
  expect(own).not.toBeNull()
  expect(queued).toBe(false)
  own!.end()
  held!()
  pool.stop()
  for (const file of ['ipc.ts', 'runner.ts']) {
    const source = readFileSync(new URL(`../src/main/${file}`, import.meta.url), 'utf8')
    expect(source).not.toMatch(/closing\.prompt|\.last\(\)|inCallerSlot/)
    expect(source.match(/partWrote\(/g)).toHaveLength(1)
  }
})

it('a part that passed its work on to another bot waits for that reply: only a part that started nothing is told that nothing is handed back', async () => {
  const asker = (delivered: boolean): AgentTool => ({ name: 'ask_teammate', effect: 'act', acts: true, description: '', argsSchema: {}, run: async () => JSON.stringify(delivered ? { delivered: true, to: '한결' } : { delivered: false, reason: 'hop' }) })
  const part = (ask?: AgentTool) => { const made = peerWork({ at: 'j1/p1', from: { id: 'a', name: '지우' }, part: { brief: '마을 축제 날짜 알아보기', lookup: true as const }, goal: '마을 축제 날짜 알아보기', language: 'Korean', board: '', window: TEAM_ANSWER_MS, hop: 1 }, [], ask ? [ask] : []); made.begin(); return made }
  const idle = part(), passed = part(asker(true)), refused = part(asker(false))
  expect(passed.limits.owed()).toContain('"handedBack":false')
  for (const one of [passed, refused]) await one.tools.find(tool => tool.name === 'ask_teammate')!.run({ who: '한결', question: '축제가 언제예요?' }, { task: '마을 축제 날짜 알아보기' })
  expect(idle.limits.owed()).toContain('"handedBack":false')
  expect(refused.limits.owed()).toContain('"handedBack":false')
  expect(passed.limits.owed()).toBeUndefined()
  for (const one of [idle, passed, refused]) one.end()
})

it('a part whose only page read threw has looked: its hand-back with nothing found is taken and it is not sent to look again', async () => {
  const down: AgentTool = { name: 'open_page', effect: 'read', acts: false, description: '', argsSchema: {}, run: async () => { throw new Error('the page did not open') } }
  const part = peerWork({ at: 'j1/p1', from: { id: 'a', name: '지우' }, part: { brief: '읍내 약국 여는 시간 알아보기', lookup: true as const }, goal: '읍내 약국 여는 시간 알아보기', language: 'Korean', board: '', window: TEAM_ANSWER_MS, hop: 1 }, [down], [])
  part.begin()
  expect(part.limits.owed()).toContain('"handedBack":false')
  await expect(part.tools.find(tool => tool.name === 'open_page')!.run({ url: 'https://pharmacy.example/hours' }, { task: '읍내 약국 여는 시간 알아보기' })).rejects.toThrow('the page did not open')
  const said = JSON.parse(await part.tools.find(tool => tool.name === 'hand_back')!.run({ items: [], status: 'nothing' }, { task: '읍내 약국 여는 시간 알아보기' })) as { keepLooking?: boolean; reason?: string }
  expect(said).toMatchObject({ accepted: false, keepLooking: true })
  expect(said.reason).toBeUndefined()
  expect(part.limits.owed()).toBeUndefined()
  part.end()
})

it('a part whose early partial was returned and which then ends its turn with nothing looked up since goes on once in the same session; one that looked again, or was already sent on, is not told twice', async () => {
  const page: AgentTool = { name: 'open_page', effect: 'read', acts: false, description: '', argsSchema: {}, run: async () => 'Ferry to the island: 07:40 and 13:10, 4,200 won one way.' }
  const brief = '섬 가는 배 시간과 요금, 하루 일정 짜기'
  const made = () => { const part = peerWork({ at: 'j1/p1', from: { id: 'a', name: '지우' }, part: { brief, lookup: true as const }, goal: brief, language: 'Korean', board: '', window: TEAM_ANSWER_MS, hop: 1 }, [page], []); part.begin(); return part }
  const call = (part: ReturnType<typeof made>, name: string, args: Record<string, unknown>) => part.tools.find(tool => tool.name === name)!.run(args, { task: brief })
  const early = { items: [{ text: '배는 07:40, 13:10에 있고 편도 4,200원이에요.', sources: ['https://ferry.example/times'] }], status: 'partial' }
  const stopped = made()
  await call(stopped, 'open_page', { url: 'https://ferry.example/times' })
  const returned = JSON.parse(await call(stopped, 'hand_back', early)) as { accepted: boolean; keepLooking?: boolean; reason: string }
  expect(returned).toMatchObject({ accepted: false, keepLooking: true })
  expect(returned.reason).toContain('what it asks you to make from what you read (a plan, a pick, a summary) is yours to write')
  expect(stopped.limits.owed()).toBe(KEPT_LOOKING)
  expect(stopped.limits.owed(), 'sent on once, then the part ends with what was kept').toBeUndefined()
  expect(stopped.back()).toMatchObject({ status: 'partial', items: [{ text: early.items[0]!.text }] })
  stopped.end()
  const looked = made()
  await call(looked, 'open_page', { url: 'https://ferry.example/times' })
  await call(looked, 'hand_back', early)
  await call(looked, 'open_page', { url: 'https://ferry.example/fares' })
  expect(looked.limits.owed(), 'it looked again after the return, so nothing more is owed').toBeUndefined()
  looked.end()
})

it('a part whose partial hand-back is returned gets the progress window anew from that moment, a second return with no new page read since gives no more time, and a part not yet at its first moment is not moved', async () => {
  const pages = new Set<string>(['https://orchard.example/cabins']), clock = finishClock(pages), start = Date.now()
  clock.start(start + TEAM_ANSWER_MS)
  const first = clock.at()
  clock.more()
  expect(clock.at(), 'the first moment is further off than a window, so nothing moves').toBe(first)
  await vi.advanceTimersByTimeAsync(first - start - 2_000)
  clock.more()
  expect(clock.at()).toBe(Date.now() + PROGRESS_MS)
  await vi.advanceTimersByTimeAsync(PROGRESS_MS - 1)
  expect(clock.now.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(clock.now.aborted).toBe(true)
  clock.stop()

  const brief = '과수원 오두막 요금과 이틀 걷기 일정 짜기'
  const page: AgentTool = { name: 'open_page', effect: 'read', acts: false, description: '', argsSchema: {}, run: async () => 'Cabins from 64,000 won a night.' }
  const part = peerWork({ at: 'j1/p2', from: { id: 'a', name: '지우' }, part: { brief, lookup: true as const }, goal: brief, language: 'Korean', board: '', window: TEAM_ANSWER_MS, hop: 1 }, [page], [])
  part.begin()
  const call = (name: string, args: Record<string, unknown>) => part.tools.find(tool => tool.name === name)!.run(args, { task: brief })
  const early = { items: [{ text: '오두막은 1박 64,000원부터예요.', sources: ['https://orchard.example/cabins'] }], status: 'partial' }
  await call('open_page', { url: 'https://orchard.example/cabins' })
  await vi.advanceTimersByTimeAsync(TEAM_ANSWER_MS - HAND_BACK_MS - 1_000)
  expect(JSON.parse(await call('hand_back', early))).toMatchObject({ accepted: false, keepLooking: true })
  await vi.advanceTimersByTimeAsync(PROGRESS_MS - 7_000)
  expect(part.limits.finishNow?.aborted, 'the return gave a window of its own').toBe(false)
  expect(JSON.parse(await call('hand_back', early)).reason).toContain('again with no new page or address read since')
  await vi.advanceTimersByTimeAsync(2_000)
  expect(JSON.parse(await call('hand_back', early)), 'no round fits any more').toMatchObject({ accepted: true, status: 'partial' })
  part.end()
})

it('a part that keeps finding new pages is not told to hand back at the first moment: it goes on while each new page comes inside the progress window, is told once the window passes with nothing new, and a part that only reads the same page again is told at the first moment', async () => {
  const pages = new Set<string>(), clock = finishClock(pages), start = Date.now()
  clock.start(start + TEAM_ANSWER_MS)
  for (let n = 1; n < 13; n++) { await vi.advanceTimersByTimeAsync(10_000); pages.add(`https://tide.example/table-${n}`); clock.read() }
  expect(Date.now() - start).toBe(120_000)
  expect(clock.now.aborted).toBe(false)
  expect(clock.moved()).toBeGreaterThan(90_000)
  await vi.advanceTimersByTimeAsync(PROGRESS_MS - 1)
  expect(clock.now.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(clock.now.aborted).toBe(true)
  clock.stop()
  const same = new Set<string>(['https://tide.example/table-1']), looping = finishClock(same)
  looping.start(Date.now() + TEAM_ANSWER_MS)
  for (let n = 0; n < 3; n++) { await vi.advanceTimersByTimeAsync(6_000); same.add('https://tide.example/table-1'); looping.read() }
  expect(looping.now.aborted).toBe(true)
  expect(looping.moved()).toBe(0)
  looping.stop()
})

it('a part that never stops finding new pages is told to hand back at the safety cap, with the time one hand-back takes still left before it is ended', async () => {
  const pages = new Set<string>(), clock = finishClock(pages), start = Date.now()
  clock.start(start + TEAM_ANSWER_MS)
  const told = TEAM_ANSWER_MS - HAND_BACK_MS + LATE_CEILING_MS - 90_000
  for (let n = 1; n < 106; n++) { await vi.advanceTimersByTimeAsync(5_000); pages.add(`https://quay.example/log-${n}`); clock.read() }
  expect(Date.now() - start).toBe(told - 3_000)
  expect(clock.now.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(5_000)
  pages.add('https://quay.example/log-last'); clock.read()
  expect(clock.now.aborted).toBe(true)
  expect(Date.now() - start).toBeLessThanOrEqual(told + 5_000)
  clock.stop()
})


it('the time a part spends writing is not time without progress: it is told only after a window of looking with nothing new, and a write after a silence or after a read earns nothing', async () => {
  const pages = new Set<string>(), clock = finishClock(pages), start = Date.now()
  clock.start(start + TEAM_ANSWER_MS)
  pages.add('https://ferry.example/timetable')
  const first = clock.at()
  await vi.advanceTimersByTimeAsync(first - start)
  expect(clock.at(), 'the page found before the first moment opens one window').toBe(first + PROGRESS_MS)
  clock.wrote()
  for (let n = 0; n < 20; n++) { await vi.advanceTimersByTimeAsync(1_000); clock.wrote() }
  expect(clock.now.aborted, 'twenty seconds of writing, longer than a window').toBe(false)
  expect(clock.at()).toBe(first + PROGRESS_MS + 20_000)
  await vi.advanceTimersByTimeAsync(WRITING_GAP_MS + 1)
  clock.wrote()
  expect(clock.at(), 'a silence longer than the gap is not writing').toBe(first + PROGRESS_MS + 20_000)
  await vi.advanceTimersByTimeAsync(1_000)
  clock.read()
  await vi.advanceTimersByTimeAsync(1_000)
  clock.wrote()
  expect(clock.at(), 'the time up to the first words after a read is the read\'s').toBe(first + PROGRESS_MS + 20_000)
  await vi.advanceTimersByTimeAsync(first + PROGRESS_MS + 20_000 - Date.now() - 1)
  expect(clock.now.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(clock.now.aborted, 'looking with nothing new still ends it').toBe(true)
  clock.stop()
})

it('writing never carries a part past the safety cap, and a part told to hand back stays told', async () => {
  const pages = new Set<string>(), clock = finishClock(pages), start = Date.now()
  clock.start(start + TEAM_ANSWER_MS)
  pages.add('https://ferry.example/fares')
  const first = clock.at()
  clock.wrote()
  expect(first + LATE_CEILING_MS - 90_000 - start).toBe(528_000)
  for (let n = 1; n < 528; n++) { await vi.advanceTimersByTimeAsync(1_000); clock.wrote() }
  expect(clock.now.aborted, 'a second before the cap').toBe(false)
  await vi.advanceTimersByTimeAsync(1_000); clock.wrote()
  expect(clock.now.aborted).toBe(true)
  const at = clock.at()
  await vi.advanceTimersByTimeAsync(1_000); clock.wrote()
  expect(clock.at()).toBe(at)
  clock.stop()
})

it('a part whose first pages arrive only after its first moment is not told at once: the read that brought them starts the progress window, and it is told when that window passes with nothing new', async () => {
  const pages = new Set<string>(), clock = finishClock(pages), start = Date.now()
  clock.start(start + HAND_BACK_MS + 4_000)
  await vi.advanceTimersByTimeAsync(9_000)
  expect(clock.now.aborted).toBe(false)
  pages.add('https://ferry.example/timetable')
  clock.read()
  expect(clock.now.aborted).toBe(false)
  expect(clock.left()).toBe(PROGRESS_MS)
  await vi.advanceTimersByTimeAsync(PROGRESS_MS - 1)
  pages.add('https://ferry.example/timetable')
  clock.read()
  expect(clock.now.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(clock.now.aborted).toBe(true)
  clock.stop()
})
