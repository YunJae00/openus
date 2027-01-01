import { beforeEach, expect, it, vi } from 'vitest'
import { LATE_CEILING_MS, type AgentTool } from 'core'
import { readFileSync } from 'node:fs'
import { DRY_READS, finishClock, partWrote, peerWork, RETURNED_ONCE } from '../src/main/part-tools.js'
import { inCallerSlot, WorkerPool } from '../src/main/worker-pool.js'

const rows = (query: string): string => `results for "${query}" at https://search.example/?q=${encodeURIComponent(query)}:\n- 결과 — https://a.example/1 — 요약 — 12월 17일`
const reader = (name: string, seen: string[]): AgentTool => ({ name, effect: 'read', acts: false, description: '', argsSchema: {}, run: async args => { seen.push(String(args['query'] ?? args['url'] ?? '')); return rows(String(args['query'] ?? 'page')) } })

beforeEach(() => { vi.useFakeTimers() })

function work(brief: string, seen: string[]) {
  const peer = { at: 'j1/p1', from: { id: 'a', name: '지우' }, part: { brief, lookup: true as const }, goal: brief, language: 'Korean', board: '', hop: 1 }
  return peerWork(peer, [reader('search_web', seen), reader('open_page', seen)], [])
}

it.each([
  ['내일 아침 부산행 KTX 첫차 시간 알아봐 줘', 0],
  ['테슬라 오늘 종가 찾아봐 줘', 28_000],
])('a part that waited long for a free slot still runs its first lookup and is told to keep looking (%s)', async (brief, waited) => {
  const seen: string[] = []
  const part = work(brief, seen)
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

it('no clock tells a part to hand back short of the safety cap: minutes of work leave it untold, it is told one closing time before the cap and ended at the cap', async () => {
  const seen: string[] = []
  const part = work('제주 렌터카 가격 비교해 줘', seen)
  await vi.advanceTimersByTimeAsync(120_000)
  part.begin()
  await part.tools.find(tool => tool.name === 'search_web')!.run({ query: '제주 렌터카' }, { task: '' })
  await vi.advanceTimersByTimeAsync(LATE_CEILING_MS - 90_000 - 1)
  expect(part.limits.finishNow?.aborted).toBe(false)
  expect(part.timedOut()).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(part.limits.finishNow?.aborted).toBe(true)
  expect(part.handed.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(90_000 - 1)
  expect(part.handed.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(part.handed.aborted).toBe(true)
  expect(part.timedOut()).toBe(true)
  part.end()
})

it('four parts sent at once, the last taken from the queue of its busy bot minutes later: none is told to hand back for the wait, and each hands back what it read', async () => {
  const briefs = ['리스본 3월 초 왕복 항공권 최저가 알아봐 줘', '하노이 3월 초 왕복 항공권 최저가 알아봐 줘', '시드니 3월 초 왕복 항공권 최저가 알아봐 줘', '밴쿠버 3월 초 왕복 항공권 최저가 알아봐 줘']
  const parts = briefs.slice(0, 3).map(brief => ({ brief, part: work(brief, []) }))
  const lookUp = async ({ brief, part }: (typeof parts)[number]) => { part.begin(); await part.tools.find(tool => tool.name === 'search_web')!.run({ query: brief }, { task: brief }) }
  const close = async ({ brief, part }: (typeof parts)[number]) => {
    expect(part.limits.finishNow?.aborted, brief).toBe(false)
    expect(part.cut(), brief).toBe(false)
    const back = part.tools.find(tool => tool.name === 'hand_back')!
    expect(JSON.parse(await back.run({ items: [{ text: `${brief.split(' ')[0]} 왕복 최저가 정보`, sources: ['https://a.example/1'] }], status: 'done' }, { task: brief }))).toMatchObject({ accepted: true })
    expect(part.handed.aborted, brief).toBe(true)
    part.end()
    expect(part.timedOut(), brief).toBe(false)
    expect(part.back()?.items, brief).toHaveLength(1)
  }
  for (const one of parts.slice(0, 3)) await lookUp(one)
  await vi.advanceTimersByTimeAsync(60_000)
  for (const one of parts.slice(0, 3)) await close(one)
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  parts.push({ brief: briefs[3]!, part: work(briefs[3]!, []) })
  await lookUp(parts[3]!)
  await vi.advanceTimersByTimeAsync(60_000)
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
  const part = (ask?: AgentTool) => { const made = peerWork({ at: 'j1/p1', from: { id: 'a', name: '지우' }, part: { brief: '마을 축제 날짜 알아보기', lookup: true as const }, goal: '마을 축제 날짜 알아보기', language: 'Korean', board: '', hop: 1 }, [], ask ? [ask] : []); made.begin(); return made }
  const idle = part(), passed = part(asker(true)), refused = part(asker(false))
  expect(passed.limits.owed()).toContain('"handedBack":false')
  for (const one of [passed, refused]) await one.tools.find(tool => tool.name === 'ask_teammate')!.run({ who: '한결', question: '축제가 언제예요?' }, { task: '마을 축제 날짜 알아보기' })
  expect(idle.limits.owed()).toContain('"handedBack":false')
  expect(refused.limits.owed()).toContain('"handedBack":false')
  expect(passed.limits.owed()).toBeUndefined()
  for (const one of [idle, passed, refused]) one.end()
})

it('a part handed another part\'s result has read it: what it wrote from that result is taken with no search of its own, a made-up source name left out, while a part handed nothing is still told to look first', async () => {
  const brief = '뜨개 모임 봄 전시 안내문 한 장 쓰기'
  const part = (givenBy?: { task: string; part: string }) => { const made = peerWork({ at: 'j1/p2', from: { id: 'a', name: '지우' }, part: { brief, lookup: true as const, ...(givenBy ? { givenBy } : {}) }, goal: brief, language: 'Korean', board: '', hop: 1 }, [], []); made.begin(); return made }
  const hand = (made: ReturnType<typeof part>) => made.tools.find(tool => tool.name === 'hand_back')!.run({ items: [{ text: '봄 전시는 4월 둘째 주 토요일, 마을 회관 2층에서 열어요.', sources: ['나래가 넘겨준 조사'] }], status: 'done' }, { task: brief })
  const alone = part(), handed = part({ task: 'j1', part: 'p1' })
  expect(JSON.parse(await hand(alone))).toMatchObject({ accepted: false, reason: expect.stringContaining('Nothing has been looked up') })
  expect(alone.handed.aborted).toBe(false)
  expect(JSON.parse(await hand(handed))).toMatchObject({ accepted: true, status: 'done' })
  expect(handed.handed.aborted).toBe(true)
  expect(handed.back()).toMatchObject({ status: 'done', items: [{ text: '봄 전시는 4월 둘째 주 토요일, 마을 회관 2층에서 열어요.', sources: [] }] })
  for (const one of [alone, handed]) one.end()
})

it('a part whose only page read threw has looked: its hand-back with nothing found is taken and it is not sent to look again', async () => {
  const down: AgentTool = { name: 'open_page', effect: 'read', acts: false, description: '', argsSchema: {}, run: async () => { throw new Error('the page did not open') } }
  const part = peerWork({ at: 'j1/p1', from: { id: 'a', name: '지우' }, part: { brief: '읍내 약국 여는 시간 알아보기', lookup: true as const }, goal: '읍내 약국 여는 시간 알아보기', language: 'Korean', board: '', hop: 1 }, [down], [])
  part.begin()
  expect(part.limits.owed()).toContain('"handedBack":false')
  await expect(part.tools.find(tool => tool.name === 'open_page')!.run({ url: 'https://pharmacy.example/hours' }, { task: '읍내 약국 여는 시간 알아보기' })).rejects.toThrow('the page did not open')
  const said = JSON.parse(await part.tools.find(tool => tool.name === 'hand_back')!.run({ items: [], status: 'nothing' }, { task: '읍내 약국 여는 시간 알아보기' })) as { keepLooking?: boolean; reason?: string }
  expect(said).toMatchObject({ accepted: false, keepLooking: true })
  expect(said.reason).toBeUndefined()
  expect(part.limits.owed()).toBeUndefined()
  part.end()
})

it('a part whose list came back because a mate asked for the same had just landed, and which then ends its turn on words, is sent on once like any returned hand-back, and ends with what was kept when it stops again', async () => {
  const page: AgentTool = { name: 'open_page', effect: 'read', acts: false, description: '', argsSchema: {}, run: async args => `page "Bakeries" at ${String(args['url'])}\nRye House and Oat Corner bake before seven.` }
  const brief = '아침 일찍 여는 빵집 두 곳', news: string[] = []
  const part = peerWork({ at: 'j1/p2', from: { id: 'a', name: '지우' }, part: { brief, lookup: true as const }, goal: brief, language: 'Korean', board: '', hop: 1 }, [page], [], 1, () => news.splice(0))
  part.begin()
  const call = (name: string, args: Record<string, unknown>) => part.tools.find(tool => tool.name === name)!.run(args, { task: brief })
  await call('open_page', { url: 'https://bread.example/early' })
  news.push('Landed on the job board: 다온 (아침 빵집): 라이 하우스: 여섯 시 반에 열어요.\nIt was asked for the same as you. If your pick is the one it has, hand back a different one.')
  const list = { items: [{ text: '라이 하우스는 여섯 시 반에 열어요.', sources: ['https://bread.example/early'] }, { text: '오트 코너는 일곱 시 전에 열어요.', sources: ['https://bread.example/early'] }], status: 'done' }
  expect(JSON.parse(await call('hand_back', list))).toMatchObject({ accepted: false, reason: 'This landed before yours. Send yours again if it is a different one.' })
  expect(part.limits.owed(), 'sent on once').toBe(RETURNED_ONCE)
  expect(part.limits.owed(), 'the part ends with what was kept').toBeUndefined()
  expect(part.back()?.items.map(item => item.text)).toEqual(list.items.map(item => item.text))
  part.end()
})

it('a part whose partial hand-back came back and which then ends its turn with nothing looked up since is sent on once, told its hand-back is not taken yet, and ends with what was kept when it stops again; one that looks again and hands back is taken as done', async () => {
  const page: AgentTool = { name: 'open_page', effect: 'read', acts: false, description: '', argsSchema: {}, run: async args => `page "Ferry" at ${String(args['url'])}\nFerry to the island: 07:40 and 13:10, 4,200 won one way.` }
  const brief = '섬 가는 배 시간과 요금, 하루 일정 짜기'
  const made = () => { const part = peerWork({ at: 'j1/p1', from: { id: 'a', name: '지우' }, part: { brief, lookup: true as const }, goal: brief, language: 'Korean', board: '', hop: 1 }, [page], []); part.begin(); return part }
  const call = (part: ReturnType<typeof made>, name: string, args: Record<string, unknown>) => part.tools.find(tool => tool.name === name)!.run(args, { task: brief })
  const early = { items: [{ text: '배는 07:40, 13:10에 있고 편도 4,200원이에요.', sources: ['https://ferry.example/times'] }, { text: '첫 배로 들어가 등대까지 걷고 13:10 배로 나오는 일정으로 잡았어요.', sources: ['제 판단'] }], status: 'partial' }
  const stopped = made()
  await call(stopped, 'open_page', { url: 'https://ferry.example/times' })
  const returned = JSON.parse(await call(stopped, 'hand_back', early)) as { accepted: boolean; keepLooking?: boolean; reason: string }
  expect(returned, 'the plan it wrote itself is not sent back for a source').toMatchObject({ accepted: false, keepLooking: true })
  expect(returned.reason).toContain('what it asks you to make from what you read (a plan, a pick, a summary) is yours to write')
  expect(stopped.limits.owed(), 'sent on once').toBe(RETURNED_ONCE)
  expect(stopped.limits.owed(), 'the part ends with what was kept').toBeUndefined()
  expect(stopped.back()).toMatchObject({ status: 'partial', items: [{ text: early.items[0]!.text, sources: ['https://ferry.example/times'] }, { text: early.items[1]!.text, sources: [] }] })
  stopped.end()
  const looked = made()
  await call(looked, 'open_page', { url: 'https://ferry.example/times' })
  await call(looked, 'hand_back', early)
  await call(looked, 'open_page', { url: 'https://ferry.example/fares' })
  expect(looked.handed.aborted).toBe(false)
  expect(JSON.parse(await call(looked, 'hand_back', early))).toEqual({ accepted: true, status: 'done', missing: 0 })
  expect(looked.back()).toMatchObject({ status: 'done' })
  expect(looked.handed.aborted).toBe(true)
  expect(looked.limits.owed()).toBeUndefined()
  looked.end()
})

it('a partial hand-back is returned once and no more: sent again four minutes later with no new page it is taken as it is and nothing tells the part to hand back; only a part that says it found nothing is kept looking by the steps rule, and a new page starts that count again', async () => {
  const brief = '과수원 오두막 요금과 이틀 걷기 일정 짜기'
  const page: AgentTool = { name: 'open_page', effect: 'read', acts: false, description: '', argsSchema: {}, run: async args => `page "Cabins" at ${String(args['url'])}\nCabins from 64,000 won a night.` }
  const made = (at: string) => { const part = peerWork({ at, from: { id: 'a', name: '지우' }, part: { brief, lookup: true as const }, goal: brief, language: 'Korean', board: '', hop: 1 }, [page], []); part.begin(); return part }
  const early = { items: [{ text: '오두막은 1박 64,000원부터예요.', sources: ['https://orchard.example/cabins'] }], status: 'partial' }, empty = { items: [], status: 'nothing' }
  const stuck = made('j1/p2'), call = (part: ReturnType<typeof made>, name: string, args: Record<string, unknown>) => part.tools.find(tool => tool.name === name)!.run(args, { task: brief })
  await call(stuck, 'open_page', { url: 'https://orchard.example/cabins' })
  expect(JSON.parse(await call(stuck, 'hand_back', early))).toMatchObject({ accepted: false, keepLooking: true })
  await vi.advanceTimersByTimeAsync(240_000)
  expect(stuck.limits.finishNow?.aborted, 'four minutes later nothing has told it to stop').toBe(false)
  expect(JSON.parse(await call(stuck, 'hand_back', early)), 'the part\'s second hand-back is taken').toEqual({ accepted: true, status: 'done', missing: 0 })
  expect(stuck.limits.finishNow?.aborted).toBe(false)
  expect(stuck.handed.aborted).toBe(true)
  stuck.end()
  const finding = made('j1/p3')
  await call(finding, 'open_page', { url: 'https://orchard.example/cabins' })
  expect(JSON.parse(await call(finding, 'hand_back', empty))).toMatchObject({ accepted: false, keepLooking: true })
  await call(finding, 'open_page', { url: 'https://orchard.example/walks' })
  for (let n = 1; n < DRY_READS; n++) expect(JSON.parse(await call(finding, 'hand_back', empty)), 'the new page started the count again').toMatchObject({ accepted: false, keepLooking: true })
  expect(JSON.parse(await call(finding, 'hand_back', empty)), 'five steps in a row brought nothing new').toMatchObject({ accepted: true, status: 'nothing' })
  expect(finding.limits.finishNow?.aborted).toBe(true)
  finding.end()
})

it('a part that keeps finding new pages is never told to hand back for the time it takes; one whose reads bring nothing new several times in a row is told, and a new page in between starts that count again', async () => {
  const pages = new Set<string>(), clock = finishClock(pages)
  clock.start()
  for (let n = 1; n < 40; n++) { await vi.advanceTimersByTimeAsync(10_000); pages.add(`https://tide.example/table-${n}`); clock.read() }
  expect(clock.now.aborted, 'six and a half minutes of new pages').toBe(false)
  clock.stop()
  const same = new Set<string>(['https://tide.example/table-1']), looping = finishClock(same)
  looping.start()
  for (let n = 1; n < DRY_READS; n++) looping.read()
  expect(looping.now.aborted).toBe(false)
  same.add('https://tide.example/table-2'); looping.read()
  for (let n = 1; n < DRY_READS; n++) looping.read()
  expect(looping.now.aborted, 'the new page started the count again').toBe(false)
  looping.read()
  expect(looping.now.aborted).toBe(true)
  looping.stop()
})

it('a part that never stops finding new pages is told to hand back at the safety cap, with a closing time still left before it is ended', async () => {
  const pages = new Set<string>(), clock = finishClock(pages), start = Date.now()
  clock.start()
  const told = LATE_CEILING_MS - 90_000
  for (let n = 1; n < 102; n++) { await vi.advanceTimersByTimeAsync(5_000); pages.add(`https://quay.example/log-${n}`); clock.read() }
  expect(Date.now() - start).toBe(told - 5_000)
  expect(clock.now.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(clock.now.aborted).toBe(true)
  clock.stop()
})

it('writing is never time against a part: one that read a page and then writes for minutes with no further read is not told, and neither is one that has not read anything yet', async () => {
  const pages = new Set<string>(), clock = finishClock(pages)
  clock.start()
  pages.add('https://ferry.example/timetable'); clock.read()
  await vi.advanceTimersByTimeAsync(300_000)
  expect(clock.now.aborted).toBe(false)
  clock.stop()
  const idle = finishClock(new Set<string>())
  idle.start()
  await vi.advanceTimersByTimeAsync(300_000)
  expect(idle.now.aborted).toBe(false)
  idle.stop()
})

it('reads that bring no page before the first one (its notes, earlier chats) do not tell a part to hand back, and the first page starts the count', async () => {
  const pages = new Set<string>(), clock = finishClock(pages)
  clock.start()
  for (let n = 1; n < DRY_READS; n++) clock.read()
  expect(clock.now.aborted).toBe(false)
  pages.add('https://ferry.example/timetable')
  clock.read()
  for (let n = 1; n < DRY_READS; n++) clock.read()
  expect(clock.now.aborted).toBe(false)
  clock.read()
  expect(clock.now.aborted).toBe(true)
  clock.stop()
})
