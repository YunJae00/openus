import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createBot, createTask, listTasks, parseAsk, TASK_TOKEN_BUDGET, updateTask, type DelegatedTask, type TeamMember, type VaultPaths } from '../src/index.js'
import { continuationPrompt, hireRefusal, type HandBack } from '../src/delegated-tasks.js'
import { promptParts } from '../src/prompt.js'
import type { AgentTool } from '../src/agent-loop.js'
import { ANSWER_NOW, runToolSession } from '../src/agent-session.js'
import type { Engine, EngineCwd, ToolSessionJob } from '../src/engine/types.js'
import { SAME_ASK } from '../src/job-ledger.js'
import { handBackTool, TAKEN_SOURCE, MEMBER_RULE, TEAM_ANSWER_MS, ANSWER_FROM_THIS, keepNames, keepSources, calendarLine, AUTO_REVIEW, skipWalls, MEMBER_BLOCKED, memberLifecycle, memberPersona, memberTask, settleMember, teamNote, teamTree } from '../src/team-hire-tools.js'
import * as hireTools from '../src/team-hire-tools.js'
import { askPart, assignTool, steerTool, teamContext, TEAM_LINES_CHARS, type AssignHost } from '../src/company-tools.js'
import { peerRefusal } from '../src/bot-inbox.js'
import { linkRoster } from '../src/staff-link-policy.js'
import { updateBot } from '../src/bots.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot, peerEnds } from './helpers.js'
import { judged, JUDGED, openRuleLines } from './rules.js'
import { readCard, type Card } from './result-card.js'
import { unwrapped } from './outside-text.js'
import { pageReport } from '../src/page-report.js'

const reader = memberPersona({ role: 'r', lookup: true } as TeamMember)
async function toldToFinish(tools: AgentTool[], before: number[], after: number[]): Promise<{ before: string[]; after: string[]; read: string[] }> {
  const finish = new AbortController(), got = { before: [] as string[], after: [] as string[] }
  const engine = { id: 'claude', runTools: async (job: ToolSessionJob) => {
    for (const i of before) got.before.push(unwrapped(String(await job.tools[i]!.run({}))))
    finish.abort()
    for (const i of after) got.after.push(unwrapped(String(await job.tools[i]!.run({}))))
    return { answer: 'ok' }
  } } as unknown as Engine
  const { steps } = await runToolSession({ engine, workdir: 'C:/tmp' as EngineCwd, tools }, 'x', { lookup: true, finishNow: finish.signal })
  return { ...got, read: steps.map(step => step.observation) }
}

interface Started { started: { who: string; part: string }[]; refused?: { who: string; reason: string }[]; runs?: string; takenOff?: string[] }
const cardOf = (members: readonly TeamMember[]): string => continuationPrompt({ id: 't1', goal: 'g', botId: 'lead', state: 'waiting', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { members: members.map(m => ({ ...m, background: true as const })), hires: members.length, maxHires: 6, maxDepth: 2, big: false } }, 'report')
const back = (members: readonly TeamMember[]): Card => readCard(cardOf(members))
const part = (id: string, role: string, patch: Partial<TeamMember> = {}): TeamMember => ({ id, parentId: null, depth: 1, role, brief: role, state: 'working', sessionKey: `team-t1-${id}`, hiredAt: '', ...patch })

async function job(goal: string) {
  const paths = await initVault(await tmpVaultRoot('team-hire'), { git: false })
  await createBot(paths, { name: '엔그램' })
  const task: DelegatedTask = { id: 't1', goal, botId: 'b1', state: 'running', turns: 1, createdAt: '2026-11-14T00:00:00.000Z', updatedAt: '2026-11-14T00:00:00.000Z', approvals: [], log: [] }
  const others: DelegatedTask[] = [], later: string[][] = []
  let open = false
  const host: AssignHost = {
    change: async work => work(task, [task, ...others]),
    release: async ids => { for (const m of task.team?.members ?? []) if (ids.includes(m.id)) m.state = 'released' },
    later: async ids => { later.push(ids) },
    running: async () => open ? [{ parts: task.team?.members ?? [], change: host.change, later: host.later, release: host.release, steerable: () => true, rebrief: () => undefined, tell: async () => [] }] : [],
    ...peerEnds(paths, task),
    job: () => ({ change: host.change, later: host.later }),
  }
  const assign = async (args: Record<string, unknown>) => JSON.parse(await assignTool(paths, host, () => undefined).run(args, { task: '' })) as Started
  const steer = async (args: Record<string, unknown>) => JSON.parse(await steerTool(paths, host, () => undefined).run(args, { task: '' })) as Started
  return { paths, task, others, later, assign, steer, running: () => { open = true }, members: () => task.team?.members ?? [] }
}

describe('team hire tools', () => {
  it('keeps a counted dated library search within the base prompt length', () => {
    const one: TeamMember = { id: 'm1', parentId: null, depth: 1, role: 'Library', brief: 'Find two library notices', want: 2, period: { from: '2026-11-01', to: '2026-11-30' }, state: 'hired', sessionKey: 's', hiredAt: '' }
    const persona = memberPersona(one), prompt = persona.who + persona.rule + memberTask(one, 'Compare notices', undefined, new Date('2026-11-30T00:00:00Z'))
    expect(prompt).toContain('Count: 2.\nDates: 2026-11-01–2026-11-30.')
    expect(prompt.length).toBeLessThanOrEqual(916)
  })
  it('a refused hand-back still leaves its sound items as what the part has while it goes on reading, so a part ended right after is not empty', async () => {
    const received: { back: HandBack; ready: boolean }[] = []
    let read = 0
    const tool = handBackTool({ brief: '동네 수영장 자유 수영 시간' }, (back, ready) => received.push({ back: back!, ready }), new Set(['수영장 안내문.pdf']), () => false, undefined, { looked: () => true, landed: () => [], refused: () => undefined, found: () => read })
    const call = (items: unknown[]) => { read++; return tool.run({ items, status: 'done' }, { task: '' }).then(JSON.parse) }
    const open = { text: '평일 자유 수영은 아침 6시부터예요.', sources: ['https://pool.example/hours'] }, fee = { text: '한 번에 4,000원이에요.', sources: ['수영장 안내문.pdf'] }
    expect((await call([open, { text: 'Weekend lanes open at nine.', sources: ['https://pool.example/weekend'] }, fee])).reason).toContain('Write each item')
    expect(received).toEqual([{ back: { items: [open, fee], status: 'partial' }, ready: false }])
    expect((await call([open, { text: ' ', sources: ['https://pool.example/class'] }])).reason).toBe('Every item needs text and sources.')
    expect(received.at(-1)).toEqual({ back: { items: [open], status: 'partial' }, ready: false })
    expect((await call([{ text: 'Lane swim opens at six.', sources: ['https://pool.example/en'] }])).accepted).toBe(false)
    expect(received).toHaveLength(2)
    expect(await call([open, fee])).toMatchObject({ accepted: true })
    expect(received.at(-1)).toEqual({ back: { items: [open, fee], status: 'done' }, ready: true })
  })
  it('a hand-back of a part whose brief changed while it worked comes back once with the brief as it stands, and the next one is taken', async () => {
    const taken: HandBack[] = [], kept: HandBack[] = []
    let owed: string | undefined = '서점 영업시간\n만화방 영업시간', sentOn = 0, now = false
    const tool = handBackTool({ brief: '서점 영업시간' }, (back, ready) => { if (back) (ready ? taken : kept).push(back) }, new Set(), () => now, undefined, { looked: () => true, landed: () => [], refused: () => undefined, found: () => 1, returned: () => { sentOn++ }, changed: () => { const brief = owed; owed = undefined; return brief } })
    const shop = { text: '서점은 밤 9시까지 열어요.', sources: ['https://books.example/hours'] }, comics = { text: '만화방은 자정까지 열어요.', sources: ['https://comics.example/hours'] }
    const first = JSON.parse(await tool.run({ items: [shop], status: 'done' }, { task: '' })) as { accepted: boolean; brief: string; reason: string }
    expect(first).toMatchObject({ accepted: false, brief: '서점 영업시간\n만화방 영업시간' })
    expect(first.reason).toContain('Your brief changed while you worked')
    expect([taken.length, kept.length, sentOn]).toEqual([0, 1, 1])
    expect(JSON.parse(await tool.run({ items: [shop, comics], status: 'done' }, { task: '' }))).toEqual({ accepted: true, status: 'done', missing: 0 })
    expect(taken.at(-1)!.items.map(item => item.text)).toEqual([shop.text, comics.text])
    owed = '찻집 영업시간'; now = true
    expect(JSON.parse(await tool.run({ items: [shop], status: 'done' }, { task: '' })).accepted).toBe(true)
  })
  it('a hand-back with an item whose source a part asked for the same already handed back comes back once with those items, and the next one is taken', async () => {
    const taken: HandBack[] = [], kept: HandBack[] = []
    let sentOn = 0, now = false
    const tool = handBackTool({ brief: '동네 빵집 세 곳' }, (back, ready) => { if (back) (ready ? taken : kept).push(back) }, new Set(), () => now, undefined, { looked: () => true, landed: () => [], refused: () => undefined, found: () => 3, returned: () => { sentOn++ }, taken: () => ['https://www.milbat.example/', 'https://news.example/view?no=41'] })
    const milbat = { text: '밀밭제과는 통밀 식빵이 대표예요.', sources: ['https://milbat.example'] }, oven = { text: '오븐집은 소금빵을 팔아요.', sources: ['https://oven.example/menu'] }, dal = { text: '달빛베이커리는 새벽 6시에 열어요.', sources: ['https://news.example/view?no=41'] }, sol = { text: '솔방울빵집은 호밀빵이 있어요.', sources: ['https://sol.example/'] }
    const first = JSON.parse(await tool.run({ items: [milbat, oven, dal], status: 'done' }, { task: '' })) as { accepted: boolean; reason: string; items: string[] }
    expect(first).toMatchObject({ ...TAKEN_SOURCE, items: [milbat.text, dal.text] })
    expect([taken.length, kept.length, sentOn]).toEqual([0, 1, 1])
    expect(JSON.parse(await tool.run({ items: [sol, oven, dal], status: 'done' }, { task: '' }))).toEqual({ accepted: true, status: 'done', missing: 0 })
    expect(taken.at(-1)!.items.map(item => item.text)).toEqual([sol.text, oven.text, dal.text])
    now = true
    const late = handBackTool({ brief: '동네 빵집 세 곳' }, (back, ready) => { if (back && ready) taken.push(back) }, new Set(), () => now, undefined, { looked: () => true, landed: () => [], refused: () => undefined, found: () => 3, taken: () => ['https://milbat.example/'] })
    expect(JSON.parse(await late.run({ items: [milbat], status: 'done' }, { task: '' })).accepted).toBe(true)
  })
  it('what a part that has read pages wrote itself is taken with no source and never sent back for one; from a part that has looked and read nothing it comes back once, and is taken as its own writing when it is handed back again', async () => {
    const taken: HandBack[] = []
    let read = 2
    const tool = handBackTool({ brief: '온실 견학 요금과 하루 동선' }, (back, ready) => { if (back && ready) taken.push(back) }, new Set(), () => false, undefined, { looked: () => true, landed: () => [], refused: () => undefined, found: () => read })
    const fee = { text: '입장료는 어른 6,000원이에요.', sources: ['https://greenhouse.example/fee'] }, route = { text: '오전엔 열대관, 오후엔 선인장관 순서로 잡았어요.', sources: ['제가 짠 동선'] }, lunch = { text: '점심은 매점에서 먹는 걸로 했어요.', sources: [] }
    expect(JSON.parse(await tool.run({ items: [fee, route, lunch], status: 'done' }, { task: '' }))).toEqual({ accepted: true, status: 'done', missing: 0 })
    expect(taken.at(-1)!.items.map(item => item.sources)).toEqual([['https://greenhouse.example/fee'], [], []])
    expect(taken.at(-1)!.items.map(item => item.text)).toEqual([fee.text, route.text, lunch.text])
    read = 0
    expect(JSON.parse(await tool.run({ items: [route], status: 'done' }, { task: '' })).reason).toContain('Not an address and not a note, chat or file you read in this part: "제가 짠 동선"')
    expect(JSON.parse(await tool.run({ items: [route, lunch], status: 'done' }, { task: '' }))).toEqual({ accepted: true, status: 'done', missing: 0 })
    expect(taken.at(-1)!.items).toEqual([{ ...route, sources: [] }, lunch])
    const poster: HandBack[] = []
    const writer = handBackTool({ brief: '벼룩시장 안내 포스터 문구 한 줄' }, (back, ready) => { if (back && ready) poster.push(back) }, new Set(), () => false, undefined, { looked: () => true, landed: () => [], refused: () => undefined, found: () => 0 })
    const line = { text: '이번 주말, 안 쓰는 물건에 새 주인을 찾아 주세요.', sources: [] }
    expect(JSON.parse(await writer.run({ items: [line], status: 'done' }, { task: '' }))).toMatchObject({ accepted: false, reason: expect.stringContaining('hand that back again as it is') })
    expect(poster).toHaveLength(0)
    expect(JSON.parse(await writer.run({ items: [line], status: 'done' }, { task: '' }))).toEqual({ accepted: true, status: 'done', missing: 0 })
    expect(poster).toEqual([{ items: [line], status: 'done' }])
    const idle = handBackTool({ brief: '내일 아침 기온' }, () => undefined, new Set(), () => false, undefined, { looked: () => false, landed: () => [], refused: () => undefined, found: () => 0 })
    const guess = { text: '내일 아침은 3도예요.', sources: [] }
    for (const round of [1, 2, 3]) expect(JSON.parse(await idle.run({ items: [guess], status: 'done' }, { task: '' })), `round ${round}`).toMatchObject({ accepted: false })
  })
  it('a hand-back with a bad item that comes again with nothing new read since is taken with the items that pass, and one with none that pass is still refused', async () => {
    const received: { back: HandBack; ready: boolean }[] = []
    const tool = handBackTool({ brief: '시립 도서관 열람실 여는 시간' }, (back, ready) => received.push({ back: back!, ready }), new Set(['도서관 소식지.pdf']))
    const call = (items: unknown[], status = 'done') => tool.run({ items, status }, { task: '' }).then(JSON.parse)
    const hours = { text: '열람실은 아침 7시에 열어요.', sources: ['https://library.example/hours'] }, seats = { text: '자리는 240석이에요.', sources: ['도서관 소식지.pdf'] }
    const loose = { text: '휴관일은 둘째 월요일이에요.', sources: ['도서관 휴관 안내 어딘가'] }
    expect((await call([hours, loose, seats])).accepted).toBe(false)
    expect(received.at(-1)!.ready).toBe(false)
    expect(await call([hours, loose, seats])).toEqual({ accepted: true, status: 'done', dropped: 1 })
    expect(received.at(-1)).toEqual({ back: { items: [hours, seats], status: 'done' }, ready: true })
    expect(await call([hours, loose], 'partial')).toEqual({ accepted: true, status: 'partial', dropped: 1 })
    expect(received.at(-1)).toEqual({ back: { items: [hours], status: 'partial' }, ready: true })
    const before = received.length
    expect((await call([loose])).accepted).toBe(false)
    expect(received).toHaveLength(before)
  })
  it('a partial hand-back with a bad item is taken the second time like one that says done, as partial, and no return of it counts as a step against the part', async () => {
    const received: { back: HandBack | undefined; ready: boolean }[] = []
    let told = false, dry = 0
    const tool = handBackTool({ brief: '구민 체육관 대관료와 빈 날' }, (back, ready) => received.push({ back, ready }), new Set(), () => told, undefined, { looked: () => true, landed: () => [], refused: () => undefined, dry: () => { dry += 1 } })
    const call = (items: unknown[], status: string) => tool.run({ items, status }, { task: '' }).then(JSON.parse)
    const fee = { text: '대관료는 두 시간에 4만 원이에요.', sources: ['https://gym.example/fee'] }, vague = { text: '빈 날은 다음 주예요.', sources: ['체육관 게시판 어딘가'] }
    expect((await call([fee, vague], 'partial')).accepted).toBe(false)
    expect(received.every(one => !one.ready)).toBe(true)
    expect(await call([fee, vague], 'partial')).toEqual({ accepted: true, status: 'partial', dropped: 1 })
    expect(dry).toBe(0)
    expect(received.at(-1)).toEqual({ back: { items: [fee], status: 'partial' }, ready: true })
    expect((await call([fee, vague], 'done')).accepted).toBe(true)
    told = true
    expect(await call([fee, vague], 'partial')).toEqual({ accepted: true, status: 'partial', dropped: 1 })
    expect(received.at(-1)).toEqual({ back: { items: [fee], status: 'partial' }, ready: true })
  })
  it('a hand-back that has not seen that a mate with the same ask just landed is given it once and kept meanwhile, also when it comes again with nothing new read and once after the word to hand back now; other news or nothing found never holds it up', async () => {
    const received: { text: string | undefined; ready: boolean }[] = []
    let late = false, news: string[] = []
    const tool = handBackTool({ brief: '집들이 선물 하나 고르기' }, (back, ready) => received.push({ text: back?.items[0]?.text, ready }), new Set(), () => late, undefined, { looked: () => true, landed: () => news.splice(0), refused: () => undefined })
    const call = (text: string, status = 'done') => tool.run({ items: text ? [{ text, sources: ['https://gift.example/a'] }] : [], status }, { task: '' }).then(JSON.parse)
    const same = `Landed on the job board: 가온 (집들이 선물): 화분이에요.\n${SAME_ASK}`
    news = ['Landed on the job board: 나래 (주차): 두 시간 무료예요.', same]
    expect(await call('화분을 골랐어요.')).toEqual({ accepted: false, landed: ['Landed on the job board: 나래 (주차): 두 시간 무료예요.', same], reason: 'This landed before yours. Send yours again if it is a different one.' })
    expect(received).toEqual([{ text: '화분을 골랐어요.', ready: false }])
    expect(await call('수건 세트를 골랐어요.')).toMatchObject({ accepted: true })
    expect(received.at(-1)).toEqual({ text: '수건 세트를 골랐어요.', ready: true })
    news = ['Landed on the job board: 나래 (주차): 두 시간 무료예요.']
    expect(await call('화분을 골랐어요.')).toMatchObject({ accepted: true })
    news = [same]
    expect(await call('화분을 골랐어요.')).toMatchObject({ accepted: false, landed: [same] })
    expect(received.at(-1)).toEqual({ text: '화분을 골랐어요.', ready: false })
    expect(await call('디퓨저를 골랐어요.')).toMatchObject({ accepted: true })
    news = [same]
    late = true
    expect(await call('화분을 골랐어요.')).toMatchObject({ accepted: false, landed: [same] })
    expect(received.at(-1)).toEqual({ text: '화분을 골랐어요.', ready: false })
    news = [same]
    expect(await call('방향제를 골랐어요.')).toMatchObject({ accepted: true })
    expect(received.at(-1)).toEqual({ text: '방향제를 골랐어요.', ready: true })
    late = false
    expect(await call('', 'nothing')).toMatchObject({ accepted: true, status: 'nothing' })
  })
  it('keeps ferry timetable item bytes and addresses through the shared lifecycle', async () => {
    const state = { task: { id: 't1', goal: 'Compare ferry timetables', botId: 'b1', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [] } as DelegatedTask }
    state.task.team = { members: [], hires: 0, maxHires: 8, maxDepth: 3, big: false }
    const one = memberLifecycle.create(state.task, null, { role: 'Ulleungdo', brief: 'Find November ferry departures', want: 2, period: { from: '2026-11-01', to: '2026-11-30' } }, '2026-11-30T00:00:00.000Z')
    const received: { back: Parameters<Parameters<typeof handBackTool>[1]>[0]; ready: boolean }[] = []
    let read = 0
    const tool = handBackTool(one, (back, ready) => received.push({ back: back!, ready }), new Set(), () => false, undefined, { looked: () => true, landed: () => [], refused: () => undefined, found: () => read })
    const item = { text: '  09:15  Ulleungdo → Pohang  ', sources: ['https://ferry.example/schedule?day=01&boat=A', 'https://port.example/notice'], date: '2026-11-10' }
    const call = (items: unknown[], status = 'done', looked = true) => { if (looked) read++; return tool.run({ items, status }, { task: '' }).then(JSON.parse) }
    expect((await call([{ ...item, sources: [] }], 'done', false)).reason).toContain('source')
    expect((await call([{ ...item, date: '2026-12-01' }])).reason).toContain('period')
    expect((await call([], 'nothing')).keepLooking).toBe(true)
    expect((await call([item])).keepLooking).toBe(true)
    expect(received.at(-1)).toEqual({ back: { items: [item], status: 'done' }, ready: false })
    expect(await call([item], 'done', false)).toMatchObject({ accepted: true, status: 'partial', missing: 1 })
    memberLifecycle.finish(one, { answer: 'ignored', handBack: received.at(-1)!.back }, '2026-11-30T00:01:00.000Z')
    expect(one.handBack!.items[0]).toEqual(item)
    expect(one.result).toBe(`${item.text} (${item.date})`)
    expect(one.sources).toEqual(item.sources)
    expect(one.review).toEqual({ ok: true, note: AUTO_REVIEW })
  })
  it('sends a counted hand-back with more items than the count back once, and takes any number from a part asked for one', async () => {
    const state = { task: { id: 't1', goal: 'Two kettles for the staff room', botId: 'b1', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [] } as DelegatedTask }
    state.task.team = { members: [], hires: 0, maxHires: 8, maxDepth: 3, big: false }
    const two = memberLifecycle.create(state.task, null, { role: 'Kettles', brief: 'Find two kettles', want: 2 }, '2026-11-30T00:00:00.000Z')
    const kept: boolean[] = []
    const notes = ['Kettle A costs 31 euros', 'Kettle B costs 44 euros', 'Both shops close at six', 'Shipping is free over 50 euros'].map(text => ({ text, sources: ['https://kettles.example/list'] }))
    const tool = handBackTool(two, (_back, ready) => kept.push(ready))
    const first = JSON.parse(await tool.run({ items: notes, status: 'done' }, { task: '' }))
    expect(first).toMatchObject({ accepted: false })
    expect(first.reason).toContain('The count is 2 and this holds 4 items.')
    expect(JSON.parse(await tool.run({ items: notes, status: 'done' }, { task: '' }))).toMatchObject({ accepted: true, status: 'done' })
    expect(kept).toEqual([false, true])
    const one = memberLifecycle.create(state.task, null, { role: 'Kettle', brief: 'Find one kettle', want: 1 }, '2026-11-30T00:00:00.000Z')
    expect(JSON.parse(await handBackTool(one, () => undefined).run({ items: notes, status: 'done' }, { task: '' }))).toMatchObject({ accepted: true })
    const short = JSON.parse(await handBackTool(memberLifecycle.create(state.task, null, { role: 'Mugs', brief: 'Find three mugs', want: 3 }, '2026-11-30T00:00:00.000Z'), () => undefined).run({ items: notes.slice(0, 1), status: 'done' }, { task: '' }))
    expect(short).toEqual({ accepted: false, keepLooking: true, missing: 2, reason: 'An item is one of the things counted, with all you found for it.' })
  })
  it('counts two citations of one museum opening slot as one item', async () => {
    const state = { task: { id: 't1', goal: 'Compare museum opening slots', botId: 'b1', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [] } as DelegatedTask }
    state.task.team = { members: [], hires: 0, maxHires: 8, maxDepth: 3, big: false }
    const one = memberLifecycle.create(state.task, null, { role: 'Gallery', brief: 'Find two opening slots', want: 2 }, '2026-11-30T00:00:00.000Z')
    let received: Parameters<Parameters<typeof handBackTool>[1]>[0] | undefined
    const tool = handBackTool(one, back => { received = back })
    const items = [{ text: 'Opens at 10:00', sources: ['https://museum.example/calendar'] }, { text: 'Opens at 10:00', sources: ['https://arts.example/notice'] }]
    const call = () => tool.run({ items, status: 'done' }, { task: '' }).then(JSON.parse)
    expect(await call()).toMatchObject({ accepted: false, keepLooking: true, missing: 1 })
    expect(await call()).toMatchObject({ accepted: true, status: 'partial', missing: 1 })
    memberLifecycle.finish(one, { answer: '', handBack: received }, '2026-11-30T00:01:00.000Z')
    expect(one.handBack?.status).toBe('partial')
  })
  it('takes a long hand-back whole and stores it whole', async () => {
    const state = { task: { id: 't1', goal: 'List every museum room', botId: 'b1', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [] } as DelegatedTask }
    state.task.team = { members: [], hires: 0, maxHires: 8, maxDepth: 3, big: false }
    const one = memberLifecycle.create(state.task, null, { role: 'Gallery', brief: 'Describe every room' }, '2026-11-30T00:00:00.000Z')
    let received: Parameters<Parameters<typeof handBackTool>[1]>[0] | undefined
    const text = Array.from({ length: 120 }, (_, i) => `Room ${i + 1} shows prints from the late Joseon period.`).join('\n')
    expect(text.length).toBeGreaterThan(5000)
    expect(JSON.parse(await handBackTool(one, back => { received = back }).run({ items: [{ text, sources: ['https://museum.example/rooms'] }], status: 'done' }, { task: '' }))).toMatchObject({ accepted: true })
    memberLifecycle.finish(one, { answer: '', handBack: received }, '2026-11-30T00:01:00.000Z')
    expect(one.result).toBe(text)
  })
  it('stores a completed ferry part and releases its session through the shared contract', () => {
    const state = { task: { id: 't1', goal: 'Compare ferry sailings', botId: 'b1', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [] } as DelegatedTask }
    state.task.team = { members: [], hires: 0, maxHires: 8, maxDepth: 3, big: false }
    const one = memberLifecycle.create(state.task, null, { role: 'Ulleungdo', brief: 'First ferry sailing' }, '2026-11-30T00:00:00.000Z')
    expect(memberLifecycle.start(one)?.state).toBe('working')
    memberLifecycle.finish(one, { answer: '', handBack: { status: 'done', items: [{ text: 'The first ferry leaves at 09:00', sources: ['https://ferry.example/timetable'] }] } }, '2026-11-30T00:01:00.000Z')
    expect(one).toMatchObject({ state: 'done', sources: ['https://ferry.example/timetable'] })
    expect(memberLifecycle.release(one, '2026-11-30T00:02:00.000Z')).toBe('team-t1-m1')
    expect(memberLifecycle.release(one, '2026-11-30T00:02:00.000Z')).toBeUndefined()
  })

  it('the lead is offered teammates through assign alone, with no separate hiring rule; a task without a team has no team', async () => {
    const parts = promptParts({ desktop: false, tools: ['assign', 'steer', 'stop'] })
    expect(parts.canDo).toContain('hand work to teammates')
    expect(Object.keys(parts)).toEqual(['who', 'canDo', 'speak', 'gates'])
    expect(JSON.stringify(parts)).not.toMatch(/hire_members|review_member|never hire/)
    const w = await job('목포 첫 배 시간')
    expect(w.task.team).toBeUndefined()
  })

  it('starts three ferry parts side by side in one job, each named, and returns facts without waiting for any of them', async () => {
    const w = await job('목포, 완도, 여수 첫 배 시간 비교')
    const out = await w.assign({ ask: '목포, 완도, 여수 첫 배 시간', parts: [{ who: '하늘', brief: '목포 첫 배 시간' }, { who: '바다', brief: '완도 첫 배 시간' }, { brief: '여수 첫 배 시간' }] })
    expect(out.started.map(one => one.who)).toEqual(['하늘', '바다', undefined])
    expect(out.runs).toContain('in the background')
    expect(w.later).toEqual([['m1', 'm2', 'm3']])
    expect(w.members().map(m => [m.id, m.parentId, m.depth, m.state, m.background, m.lookup])).toEqual([['m1', null, 1, 'hired', true, true], ['m2', null, 1, 'hired', true, true], ['m3', null, 1, 'hired', true, true]])
    expect(w.members().map(m => [m.role, m.sessionKey, m.peer?.inbox])).toEqual([['하늘', '', 'peer:t1:m1'], ['바다', '', 'peer:t1:m2'], ['helper', 'team-t1-m3', undefined]])
    expect(w.task.team!.ask).toBe('목포, 완도, 여수 첫 배 시간')
  })

  it('hands a part the lead\'s brief as written, an optional extra included, and marks only a reading part as a lookup', async () => {
    const w = await job('강릉 바다 수온 표로')
    await w.assign({ ask: '강릉 바다 수온을 표로', parts: [{ brief: '강릉 바다 수온 조사. 가능하면 파고도.' }, { brief: '수온 표 만들기', make: true }] })
    expect(w.members()[0]).toMatchObject({ brief: '강릉 바다 수온 조사. 가능하면 파고도.', lookup: true })
    expect(w.members()[1]!.lookup).toBeUndefined()
    expect(memberPersona(w.members()[0]!).rule).toBe(MEMBER_RULE)
    expect(memberPersona(w.members()[1]!).rule).toBe(MEMBER_RULE)
  })

  it('accepts any part that ends through an accepted hand-back; a part that only wrote an answer is unfinished and unreviewed, and a question waits', async () => {
    const m = { id: 'm1', parentId: null, depth: 1, role: 'r', brief: 'b', lookup: true as const, state: 'working' as const, sessionKey: 'k', hiredAt: '' }
    const settled = (outcome: Parameters<typeof settleMember>[1], patch: Record<string, unknown> = {}) => { const one = { ...m, ...patch } as Parameters<typeof settleMember>[0]; settleMember(one, outcome, 'now'); return one }
    const handed = (text: string, sources: string[]): Parameters<typeof settleMember>[1] => ({ answer: '', handBack: { status: 'done', items: [{ text, sources }] } })
    expect(settled(handed('서울 12도 맑음', ['https://weather.example/seoul'])).review).toEqual({ ok: true, note: AUTO_REVIEW })
    expect(settled(handed('서울 12도 맑음', ['https://weather.example/seoul']), { botId: 'b1', background: true }).review).toEqual({ ok: true, note: AUTO_REVIEW })
    expect(settled(handed('표를 만들었어요', ['weather.xlsx']), { lookup: undefined })).toMatchObject({ review: { ok: true, note: AUTO_REVIEW }, sources: ['weather.xlsx'] })
    expect(settled(handed('서울 12.4도 흐림, 16시부터 비.', ['https://search.naver.com/search.naver?query=서울+날씨'])).sources).toEqual(['https://search.naver.com/search.naver?query=서울+날씨'])
    for (const answer of ['서울 12도 맑음 (https://weather.example/seoul)', '엔비디아(NVDA) 종가 162.85달러 (-2.01%). 출처: https://finance.example/quote/NVDA', '지금 검색하겠습니다.', '로봇 확인 화면이 떠서 읽지 못했습니다. https://shop.example/item/1', '']) {
      const one = settled({ answer })
      expect(one, answer).toMatchObject({ state: 'done', unfinished: true })
      expect(one.review, answer).toBeUndefined()
      expect(one.result, answer).toBeUndefined()
      expect(one.sources, answer).toBeUndefined()
    }
    const asking = settled({ answer: '어느 도시인가요?', asked: true })
    expect(asking).toMatchObject({ state: 'waiting', result: '어느 도시인가요?' })
    expect(asking.review).toBeUndefined()

    const parts = ['m1', 'm2', 'm3'].map(id => { const one = part(id, `${id} 수온`, { lookup: true }); settleMember(one, id === 'm3' ? { answer: '속초 15도' } : handed(`${id} 12도`, [`https://sea.example/${id}`]), 'now'); return one })
    const reports = back(parts).parts
    expect(reports.slice(0, 2).map(one => [one.who, one.state, one.result])).toEqual([['helper 1', 'done', 'm1 12도'], ['helper 2', 'done', 'm2 12도']])
    expect(parts.map(one => [one.review?.note, one.unfinished])).toEqual([[AUTO_REVIEW, undefined], [AUTO_REVIEW, undefined], [undefined, true]])
    expect(JSON.stringify(reports)).not.toContain('속초 15도')
  })
  it('a message while the parts work adds a part to the same job; the parts already working keep going and the card is rewritten', async () => {
    const w = await job('울릉도, 백령도 배편')
    await w.assign({ ask: '울릉도, 백령도 배편', parts: [{ brief: '울릉도 배편' }, { brief: '백령도 배편' }] })
    for (const m of w.members()) m.state = 'working'
    w.running()
    const out = await w.steer({ ask: '울릉도, 백령도, 흑산도 배편', add: [{ brief: '흑산도 배편' }] })
    expect(out.started).toHaveLength(1)
    expect(out.runs).toContain('in the background')
    expect(w.members().map(m => [m.id, m.state])).toEqual([['m1', 'working'], ['m2', 'working'], ['m3', 'hired']])
    expect(w.later.at(-1)).toEqual(['m3'])
    expect(w.task.team!.ask).toBe('울릉도, 백령도 배편\n울릉도, 백령도, 흑산도 배편')
  })

  it('c13b: the one result gets no head count and no split line, and is told to say which part is missing', () => {
    const card = cardOf([part('m1', '목포', { state: 'done', result: '7시 출항이에요.' }), part('m2', '완도', { state: 'failed', result: 'Failed: it was stopped.' }), part('m3', '여수')])
    expect(card).not.toMatch(/"split"|took part \(|셋이 하나씩/)
    expect(readCard(card).parts.map(one => one.state)).toEqual(['done', 'ended:error', 'working'])
  })

  it('assign never waits: it returns while every part is still to start, and counts each part once', async () => {
    const w = await job('세 도시 공항 버스 첫차')
    const out = await w.assign({ ask: '세 도시 공항 버스 첫차', parts: [{ brief: '청주 공항 버스 첫차' }, { brief: '김해 공항 버스 첫차' }, { brief: '대구 공항 버스 첫차' }] })
    expect(out.started).toHaveLength(3)
    expect(w.members().every(m => m.state === 'hired' && !m.result)).toBe(true)
    expect(w.task.team!.hires).toBe(3)
  })

  it('a part cut off before an accepted hand-back is unfinished with no words written for it; a short hand-back stays partial', () => {
    const m = { id: 'm1', parentId: null, depth: 1, role: 'r', brief: 'b', state: 'working' as const, sessionKey: 'k', hiredAt: '' }
    for (const answer of ['', '부산 15도', '지금 검색하겠습니다.', 'Let me search for the Seoul weather.']) {
      const cut: TeamMember = { ...m, lookup: true }
      settleMember(cut, { answer }, 'now')
      expect(cut, answer).toMatchObject({ state: 'done', unfinished: true })
      expect(cut.result, answer).toBeUndefined()
    }
    const short: TeamMember = { ...m, want: 2 }
    settleMember(short, { answer: '', handBack: { status: 'done', items: [{ text: '부산 15도', sources: ['https://weather.example/busan'] }] } }, 'now')
    expect(short).toMatchObject({ state: 'done', result: '부산 15도', handBack: { status: 'partial' } })
    expect(short.unfinished).toBeUndefined()
    const asked: TeamMember = { ...m }
    settleMember(asked, { answer: '어느 도시인가요?', asked: true }, 'now')
    expect(asked).toMatchObject({ state: 'waiting', result: '어느 도시인가요?' })
  })
  it('a teammate starts no parts of its own: assign is off its menu, and a part below a depth-2 part is refused', () => {
    expect(MEMBER_BLOCKED.test('assign')).toBe(true)
    const task = { id: 't1', goal: 'g', botId: 'b1', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { members: [], hires: 0, maxHires: 6, maxDepth: 2, big: false } } as DelegatedTask
    const top = memberLifecycle.create(task, null, { role: '하늘', brief: '목포 배편' }, 'now')
    const under = memberLifecycle.create(task, top.id, { role: 'helper', brief: '목포 배편 요금' }, 'now')
    expect([top.depth, under.depth]).toEqual([1, 2])
    expect(hireRefusal(task, under.id, 1, 0, [])).toBe('Depth limit: a depth-2 member cannot hire. Do this part yourself.')
  })

  it('enforces the hire budget, also for assign calls that arrive together', async () => {
    const w = await job('케이블카 운행 시간')
    const two = (n: number) => ({ ask: '케이블카 운행 시간', parts: [{ brief: `통영 케이블카 ${n}호기 운행 시간` }, { brief: `여수 케이블카 ${n}호기 운행 시간` }] })
    const outs = await Promise.all(Array.from({ length: 5 }, (_, n) => w.assign(two(n))))
    expect(outs.filter(out => out.refused?.[0]?.reason.startsWith('Hire budget:'))).toHaveLength(2)
    expect(w.task.team!.hires).toBe(6)
    expect((await w.assign({ ask: '케이블카 운행 시간', parts: [{ brief: '목포 케이블카 운행 시간' }] })).refused).toEqual([{ who: '목포 케이블카 운행 시간', reason: 'Hire budget: 6 of 6 used, 0 left. Hire at most 0 or do the work yourself.' }])
    expect(w.members()).toHaveLength(6)
  })

  it('refuses new parts once the job used its tokens, with the reason as a fact', async () => {
    const w = await job('케이블카 운행 시간')
    w.task.tokensUsed = TASK_TOKEN_BUDGET
    const out = await w.assign({ ask: '케이블카 운행 시간', parts: [{ brief: '통영 케이블카 운행 시간' }] })
    expect(out.refused?.[0]?.reason).toContain('Job limit')
    expect(w.members()).toHaveLength(0)
  })

  it('bounds a lookup member so plan, team, review and merge fit 35 s', async () => {
    const PLAN_MS = 8_500, REVIEW_MS = 4_000, MERGE_MS = 4_500
    expect(TEAM_ANSWER_MS + MERGE_MS + 2_000).toBeLessThanOrEqual(35_000)
    expect((TEAM_ANSWER_MS - 6_000 - PLAN_MS) / 2).toBeGreaterThanOrEqual(5_000)
    expect(REVIEW_MS).toBeLessThan(MERGE_MS)
    const told = await toldToFinish([{ name: 'search_web', effect: 'read', description: '', argsSchema: {}, run: async () => 'read' }], [0, 0], [0])
    const back = handBackTool({ id: 'm1', parentId: null, depth: 1, role: 'r', brief: 'b', lookup: true, state: 'working', sessionKey: 'k', hiredAt: '' }, () => undefined)
    expect(judged(MEMBER_RULE, reader)).toEqual(JUDGED)
    expect(told.before[0]).toBe('read')
    expect(MEMBER_RULE).not.toMatch(/"[^"]*"/)
    expect(MEMBER_RULE).not.toMatch(/\bkind\b/)
    expect(told.before[1]).toBe('read')
    expect(told.after).toEqual([ANSWER_NOW])
    expect(MEMBER_RULE.length).toBeLessThanOrEqual(600)
    expect(MEMBER_RULE).not.toMatch(/\p{Script=Hangul}/u)
    expect(JSON.parse(await back.run({ items: [{ text: '12도', sources: [] }], status: 'done' }, { task: '' }))).toMatchObject({ accepted: false })
    expect(JSON.parse(await back.run({ items: [{ text: '12도', sources: ['예전 기억'] }], status: 'done' }, { task: '' }))).toMatchObject({ accepted: true })
    const unlooked = handBackTool({ brief: 'b', lookup: true }, () => undefined, new Set(), () => false, undefined, { looked: () => false, landed: () => [], refused: () => undefined })
    for (const sources of [[], ['예전 기억'], []]) expect(JSON.parse(await unlooked.run({ items: [{ text: '12도', sources }], status: 'done' }, { task: '' }))).toMatchObject({ accepted: false })
    expect(reader.rule).toBe(MEMBER_RULE)
    expect(judged(MEMBER_RULE, reader).tool).toBeUndefined()
    expect(judged(MEMBER_RULE, reader).quoted).toBeUndefined()
    expect(judged(MEMBER_RULE, reader).repeated).toEqual([])
  })

  it('keeps the pages a lookup member read: a search that ran, a page that opened, the ready pages of a batch', async () => {
    const seen = new Set<string>()
    const tool = (name: string, out: string) => keepSources({ name, effect: 'read', description: '', argsSchema: {}, run: async () => out }, seen)
    await tool('search_web', 'results for "부산 날씨" at https://search.naver.com/search.naver?query=%EB%B6%80%EC%82%B0+%EB%82%A0%EC%94%A8:\n부산 14도').run({ query: '부산 날씨' }, { task: '' })
    await tool('search_web', 'the search for "부산 날씨" did not run: the results page could not be loaded').run({ query: '부산 날씨' }, { task: '' })
    await tool('open_page', 'page "부산 날씨":\n비 14도').run({ url: 'https://weather.naver.com/today/08' }, { task: '' })
    await tool('open_page', 'https://walled.example needs the person (a sign-in, a robot check, or a setting only they have) and was not read.').run({ url: 'https://walled.example' }, { task: '' })
    await tool('open_page', 'https://gone.example has no such page\n\npage "404":').run({ url: 'https://gone.example' }, { task: '' })
    await tool('read_pages', `that did not work: ${JSON.stringify({ completed: 0, requested: 2, pages: [{ url: 'https://slow.example/a', ready: false }] })}`).run({ pages: [] }, { task: '' })
    await tool('read_pages', JSON.stringify({ completed: 1, requested: 2, pages: [{ url: 'https://kma.go.kr/busan', ready: true }, { url: 'https://slow.example/b', ready: false }] })).run({ pages: [] }, { task: '' })
    const memory = { name: 'search_memory', effect: 'read' as const, description: '', argsSchema: {}, run: async () => 'https://not-a-source.example' }
    expect(keepSources(memory, seen)).toBe(memory)
    expect([...seen]).toEqual(['https://search.naver.com/search.naver?query=%EB%B6%80%EC%82%B0+%EB%82%A0%EC%94%A8', 'https://weather.naver.com/today/08', 'https://kma.go.kr/busan'])
  })
  it('keeps only the names a tool gives as its sources, by either way of running it, and none from a read that failed', async () => {
    const names = new Set<string>(), context = { task: '' }
    const reading = (source: string, fails = false): AgentTool => {
      const run: AgentTool['run'] = async (_args, own) => { own.onSources?.([source]); if (fails) throw new Error('unreadable'); return '[돛 수선] (id: n-2) 바늘과 실' }
      return keepNames({ name: 'read_anything', effect: 'read', description: '', argsSchema: {}, run, runRich: async (args, own) => ({ text: await run(args, own) }) }, names)
    }
    await reading(' 닻 목록 ').run({}, context)
    await reading('노 목록').runRich!({}, context)
    await expect(reading('키 목록', true).run({}, context)).rejects.toThrow('unreadable')
    expect([...names]).toEqual(['닻 목록', '노 목록'])
  })
  it('hands every part\'s pages to the lead with its result exactly as handed back, and a part with no hand-back carries none', () => {
    const pages = { m1: ['https://weather.naver.com/today/09', 'https://search.naver.com/search.naver?query=seoul'], m2: ['https://search.naver.com/search.naver?query=busan'] } as Record<string, string[]>
    const members = ['m1', 'm2', 'm3'].map(id => { const one = part(id, `${id} 날씨`, { lookup: true }); settleMember(one, pages[id] ? { answer: '', handBack: { status: 'done', items: [{ text: `${id}: 14도, 비`, sources: pages[id] }] } } : { answer: `${id}: 14도, 비` }, 'now'); return one })
    const handed = back(members)
    expect(handed.parts.map(one => one.sources)).toEqual([pages['m1'], pages['m2'], undefined])
    expect(handed.parts.map(one => one.result)).toEqual(['m1: 14도, 비', 'm2: 14도, 비', undefined])
  })
  it('carries every member\'s page in its own report of the one hand-back, and a member with none carries none', () => {
    const part = (id: string, role: string, result: string, sources?: string[]): TeamMember => ({ id, parentId: null, depth: 1, role, brief: role, state: 'released', sessionKey: id, hiredAt: '', result, ...(sources ? { sources } : {}) })
    const members = [part('m1', '빵집', '3월 4일에 열어요.', ['https://bakery.example/open']), part('m2', '둘레길', '2구간이 막혔어요.', ['https://park.example/notice/7']), part('m3', '여객선', '시간표를 못 찾았어요.')]
    expect(back(members).parts.map(r => [r.who, r.sources])).toEqual([['helper 1', ['https://bakery.example/open']], ['helper 2', ['https://park.example/notice/7']], ['helper 3', undefined]])
  })

  it('an empty lookup part is sent back to keep looking once, and its nothing is accepted when it comes again with nothing new read since', async () => {
    const tool = handBackTool(part('m1', '흑산도', { lookup: true }), () => undefined)
    expect(JSON.parse(await tool.run({ items: [], status: 'nothing' }, { task: '' }))).toEqual({ accepted: false, keepLooking: true, missing: 0 })
    expect(JSON.parse(await tool.run({ items: [], status: 'nothing' }, { task: '' }))).toEqual({ accepted: true, status: 'nothing', missing: 0 })
  })

  it('a book fair part that hands back a fair from the wrong month is told to resend without it against its own dates, and the rest is accepted when resent', async () => {
    const one = part('m1', '도서전', { lookup: true, want: 1, period: { from: '2027-01-01', to: '2027-01-31' } })
    const received: unknown[] = []
    const tool = handBackTool(one, back => received.push(back))
    const inside = { text: '1월 16일 지역 도서전', sources: ['https://books.example/fairs'], date: '2027-01-16' }
    const before = { text: '12월 27일 겨울 책 장터', sources: ['https://books.example/fairs'], date: '2026-12-27' }
    const refused = JSON.parse(await tool.run({ items: [inside, before], status: 'done' }, { task: '' })) as { accepted: boolean; reason: string }
    expect(refused.accepted).toBe(false)
    expect(refused.reason).toContain('Dates period')
    expect(memberTask(one, '1월 도서전')).toContain('Dates: 2027-01-01–2027-01-31.')
    expect(received).toEqual([{ items: [inside], status: 'partial' }])
    expect(JSON.parse(await tool.run({ items: [inside], status: 'done' }, { task: '' }))).toEqual({ accepted: true, status: 'done', missing: 0 })
  })

  it('a refused off-period hand-back says the same few words whatever was handed, no longer than the old refusal', async () => {
    const tool = () => handBackTool(part('m1', '모종 시장', { lookup: true, period: { from: '2027-04-01', to: '2027-04-30' } }), () => {})
    const april = { text: '4월 둘째 주 장', sources: ['https://garden.example/market'], date: '2027-04-10' }
    const march = { text: '3월 말 장', sources: ['https://garden.example/market'], date: '2027-03-29' }
    const undated = { text: '봄 모종 장터 소개 '.repeat(200), sources: ['https://garden.example/archive'] }
    const outs = await Promise.all([[april, march], [march, april, march], [undated], [april, undated, march, march]].map(items => tool().run({ items, status: 'done' }, { task: '' })))
    expect(new Set(outs).size).toBe(1)
    expect(outs[0]!.length).toBeLessThanOrEqual(JSON.stringify({ accepted: false, reason: 'An item date is missing or outside the requested period.' }).length)
  })

  it('a part is told to hand back the whole of its part, what it was asked to make included, to choose what the ask leaves open, and nothing about time being short; the lead names only the new value of a corrected fact', () => {
    expect(MEMBER_RULE).toContain('Hand back your whole part')
    expect(MEMBER_RULE).toContain('what it has you make of that (a plan, a pick)')
    expect(MEMBER_RULE).toContain('What it leaves open you choose and say.')
    expect(MEMBER_RULE).not.toMatch(/time is short|as soon as/i)
    expect(MEMBER_RULE).not.toMatch(/\breport\b/i)
    expect(openRuleLines().join('\n')).toContain('as the new value only')
  })

  it('a teammate is told its items are the answer the person reads in its own room, not notes on how it read', () => {
    const persona = memberPersona({ role: '정원 담당', lookup: true } as TeamMember)
    expect(persona.rule).toContain('The person reads items as your answer: no notes on how you read.')
  })

  it('a part asked again gets its previous result and the reason, with no review wording', () => {
    const one = part('m1', '흑산도', { lookup: true, result: '못 찾았어요' })
    const task = memberTask(one, '흑산도 배편', { note: 'Search again in the person\'s words.' })
    expect(task).toContain('Your previous result:\n못 찾았어요\n\nSearch again in the person\'s words.')
    expect(task).not.toMatch(/review|helpers/i)
  })

  it('refuses a pottery class part while eight parts work in other jobs, and starts it once one ends', async () => {
    const w = await job('Find pottery class times')
    const busy = (botId: string, n: number): DelegatedTask => ({ ...structuredClone(w.task), id: `t-${botId}`, botId, team: { members: Array.from({ length: n }, (_, i) => ({ id: `m${i + 1}`, parentId: null, depth: 1, role: `kiln ${i + 1}`, brief: 'glaze firing slots', state: 'working' as const, sessionKey: `${botId}${i}`, hiredAt: '2026-11-30T00:00:00.000Z' })), hires: n, maxHires: 6, maxDepth: 2, big: false } })
    w.others.push(busy('b2', 5), busy('b3', 3))
    const ask = { ask: 'Pottery class times this Saturday', parts: [{ brief: 'Pottery class times this Saturday' }] }
    expect((await w.assign(ask)).refused).toEqual([{ who: 'Pottery class times this Saturday', reason: 'Running limit: 8 of 8 parts are working across the app. Hire at most 0 or do the work yourself.' }])
    expect(w.later).toEqual([])
    w.others[1]!.state = 'done'
    expect((await w.assign(ask)).started).toHaveLength(1)
    expect(w.later).toEqual([['m1']])
  })

  it('a short pottery part is kept looking once; sent again with nothing new read its partial is kept with the missing count', async () => {
    const tool = handBackTool(part('m1', 'Studio', { lookup: true, want: 3 }), () => undefined)
    const items = [{ option: 'Wheel', text: 'Sat 10:00 wheel class', sources: ['https://studio.example/classes'] }]
    expect(JSON.parse(await tool.run({ items, status: 'done' }, { task: '' }))).toMatchObject({ accepted: false, keepLooking: true, missing: 2 })
    expect(JSON.parse(await tool.run({ items, status: 'done' }, { task: '' }))).toEqual({ accepted: true, status: 'partial', missing: 2 })
  })

  it('a part that needs the person reaches the one result with its question, and the lead is told to close with it', () => {
    const asking = part('m1', '조사팀', { state: 'waiting', result: '이 메일 보내도 될까요?' })
    const card = cardOf([asking])
    expect(readCard(card).parts).toEqual([{ who: 'helper 1', state: 'asking', result: '이 메일 보내도 될까요?' }])
    expect(readCard(card).fact).toContain('waiting on the person\'s answer: helper 1.')
    expect(card).not.toContain('review_member')
  })

  it('returns what the others delivered when one part needs the person, instead of ending on the question alone', () => {
    const card = cardOf([part('m1', '목포', { state: 'waiting', result: '어느 계정으로 볼까요?' }), part('m2', '완도', { state: 'done', result: '7시 출항이에요.', sources: ['https://port.example/wando'] }), part('m3', '여수', { state: 'done', result: '6시 50분 출항이에요.', sources: ['https://port.example/yeosu'] })])
    expect(parseAsk(card)).toBeNull()
    expect(readCard(card).parts.map(one => one.state)).toEqual(['asking', 'done', 'done'])
    expect(readCard(card).parts.slice(1).map(one => one.sources)).toEqual([['https://port.example/wando'], ['https://port.example/yeosu']])
  })

  it('a lookup member skips a source that needs the person instead of asking about it, and its own ask_person asks nobody either', async () => {
    const ask = 'ASK: {"question":"열린 페이지에서 로그인이나 확인을 마치고 다 되면 알려줘.","options":[]}'
    const tool = (name: string, runRich = false) => ({ name, effect: 'read' as const, description: '', argsSchema: {}, run: async () => ask, ...(runRich ? { runRich: async () => ({ text: ask }) } : {}) })
    const skipped = await skipWalls(tool('open_page')).run({ url: 'https://search.example/?q=서울' }, { task: '' })
    expect(parseAsk(skipped)).toBeNull()
    expect(skipped).toContain('That source needs the person (a sign-in or a robot check) and was not read.')
    expect(skipped).not.toMatch(/open_page|https:/)
    expect((await skipWalls(tool('open_page', true)).runRich!({}, { task: '' })).text).toContain('was not read')
    expect(await skipWalls({ ...tool('read_pages'), run: async () => 'page text' }).run({}, { task: '' })).toBe('page text')
    const asked = await skipWalls(tool('ask_person')).run({}, { task: '' })
    expect(parseAsk(asked)).toBeNull()
    expect(asked).toBe('Nobody answers a question on a part. What the ask leaves open (when, how many, how much, which one) is yours to choose: choose it, say in your items what you chose, and do the whole part with it. A choice of yours is not a missing part.')
  })

  it('the team note shows every waiting part\'s question and what the others handed back, with no tool to call', () => {
    const team = { members: [part('m1', '목포', { state: 'waiting', result: 'm1 question?' }), part('m2', '완도', { state: 'waiting', result: 'm2 question?' }), part('m3', '여수', { state: 'done', result: '6시 50분' })], hires: 3, maxHires: 6, maxDepth: 2, big: false }
    const note = teamNote(team)
    expect(note).toContain('목포 asked the person: m1 question?')
    expect(note).toContain('완도 asked the person: m2 question?')
    expect(note).toContain('여수 handed back:\n6시 50분')
    expect(note).not.toMatch(/review_member|hire_members|not reviewed/)
  })

  it('a failed part is named in the team note with no re-hire instruction, and a part\'s task has no helpers section', () => {
    const team = { members: [part('m1', '목포', { state: 'failed', result: 'Failed: the app restarted while this member was working.' })], hires: 1, maxHires: 6, maxDepth: 2, big: false }
    expect(teamNote(team)).toContain('Members marked failed were lost; finish with what exists.')
    expect(teamNote(team)).not.toMatch(/re-hire|hire_members/)
    expect(memberTask(team.members[0]!, 'goal')).not.toMatch(/helper/i)
  })

  it('starts a coding part at once, with no plan question first', async () => {
    const w = await job('Build a small todo app project')
    const out = await w.assign({ ask: 'Build a small todo app project', parts: [{ brief: 'write the code', make: true }] })
    expect(out.started).toHaveLength(1)
    expect(JSON.stringify(out)).not.toMatch(/plan/i)
    expect(w.task.team).toMatchObject({ hires: 1, big: false })
  })

  it('starts four parts the same way, with no plan gate', async () => {
    const w = await job('네 섬 배편')
    const out = await w.assign({ ask: '네 섬 배편', parts: ['울릉도', '백령도', '흑산도', '가거도'].map(island => ({ brief: `${island} 배편` })) })
    expect(out.started).toHaveLength(4)
    expect(w.later).toEqual([['m1', 'm2', 'm3', 'm4']])
  })

  it('a part handed back as partial before it is told to hand back is kept looking once; taken the second time it ended by its own choice and is stored as done, and only one told to hand back is stored as partial', async () => {
    const received: boolean[] = []
    let told = false
    const make = () => handBackTool({ brief: 'Lighthouse ferry fares and berth prices' }, (_back, ready) => received.push(ready), new Set(), () => told)
    const items = [{ text: 'Deck fare 18,000 won; berth price not found yet', sources: ['https://ferry.example/fares'] }]
    const early = make()
    expect(JSON.parse(await early.run({ items, status: 'partial' }, { task: '' }))).toMatchObject({ accepted: false, keepLooking: true })
    expect(received).toEqual([false])
    expect(JSON.parse(await early.run({ items, status: 'partial' }, { task: '' }))).toMatchObject({ accepted: true, status: 'done' })
    expect(received).toEqual([false, true])
    told = true
    expect(JSON.parse(await make().run({ items, status: 'partial' }, { task: '' }))).toMatchObject({ accepted: true, status: 'partial' })
    told = false
    expect(JSON.parse(await make().run({ items, status: 'done' }, { task: '' }))).toMatchObject({ accepted: true, status: 'done' })
  })

  it('a partial hand-back comes back once and no more: the next one is taken as it is whether or not a new page was read since, and no step is counted against the part', async () => {
    const received: boolean[] = []
    let found = 3, dry = 0
    const tool = handBackTool({ brief: 'Orchard cabin rates and a two-day walk plan' }, (_back, ready) => received.push(ready), new Set(), () => false, undefined, { looked: () => true, landed: () => [], refused: () => undefined, found: () => found, dry: () => { dry++ } })
    const send = async () => JSON.parse(await tool.run({ items: [{ text: 'Cabin 64,000 won a night; walk plan not written yet', sources: ['https://orchard.example/cabins'] }], status: 'partial' }, { task: '' })) as { accepted: boolean; keepLooking?: boolean; reason?: string; timeLeftMs?: number }
    const first = await send()
    expect(first).toMatchObject({ accepted: false, keepLooking: true })
    expect(first.reason).toContain('comes back this once; your next hand-back is taken as it is, and what it still lacks it says in an item')
    expect(first.reason).toContain('is yours to write')
    expect(first.reason).toContain('your own choices included, the status is done')
    expect(first.reason).not.toMatch(/time|sources/)
    expect(first.timeLeftMs).toBeUndefined()
    found++
    expect(await send(), 'a new page does not make it a first return again').toEqual({ accepted: true, status: 'done', missing: 0 })
    expect(await send()).toEqual({ accepted: true, status: 'done', missing: 0 })
    expect(dry).toBe(0)
    expect(received).toEqual([false, true, true])
  })

  it('the job tree names the bot\'s own part as its own work and shows no part id', async () => {
    const own = { id: 'm7', parentId: null, depth: 1, role: 'helper', brief: 'Run the tide script in /srv/harbor', title: 'Run the tide script in /srv/har…', own: true, state: 'done', result: 'exit 0', background: true } as unknown as TeamMember
    const tree = teamTree({ members: [own], hires: 1, maxHires: 6, maxDepth: 2, big: false })
    expect(tree).toBe('- your own work [done] — exit 0\nhires 1/6')
    expect(teamNote({ members: [own], hires: 1, maxHires: 6, maxDepth: 2, big: false })).toContain('your own work handed back:\nexit 0')
  })

  it('the job tree lists each part', async () => {
    const w = await job('목포 첫 배')
    expect(teamTree(w.task.team)).toBe('No team on this task.')
    await w.assign({ ask: '목포 첫 배', parts: [{ who: '하늘', brief: '목포 첫 배' }] })
    w.members()[0]!.result = '7시'
    expect(teamTree(w.task.team)).toBe('- 하늘 [hired] — 7시\nhires 0/6')
  })


  it('persists the team on the task, loads old tasks unchanged and keeps a task with a bad team out of the list but in the file', async () => {
    const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
    await mkdir(temporary, { recursive: true })
    const root = await mkdtemp(join(temporary, 'engram-team-core-')), paths = { cache: join(root, '.engram') } as unknown as VaultPaths
    const old = await createTask(paths, 'old task', 'b1')
    const task = await createTask(paths, 'team task', 'b1')
    const w = await job('세 항구 첫 배')
    await w.assign({ ask: '세 항구 첫 배', parts: [{ brief: '목포 첫 배' }, { brief: '완도 첫 배' }, { brief: '여수 첫 배' }] })
    const state = { task: w.task }
    await updateTask(paths, task.id, t => { t.team = structuredClone(state.task.team!) })
    const loaded = await listTasks(paths)
    expect(loaded.find(t => t.id === task.id)!.team).toEqual(state.task.team)
    expect(loaded.find(t => t.id === old.id)!.team).toBeUndefined()
    const file = join(paths.cache, 'tasks.json'), raw = JSON.parse(await readFile(file, 'utf8'))
    raw.tasks[1].team.members[0].depth = 4
    await writeFile(file, JSON.stringify(raw))
    const after = await listTasks(paths)
    expect(after.map(t => t.id)).toEqual([old.id])
    await updateTask(paths, old.id, t => { t.turns = 1 })
    expect(JSON.parse(await readFile(file, 'utf8')).unreadable).toEqual([raw.tasks[1]])
  })

  it('no host step checks an address: a hand-back keeps every source it was given, also one that no longer answers', async () => {
    const items = [{ text: '밀밭 빵집은 3월 4일에 열어요.', sources: ['https://gone.example/b'] }, { text: '호두 과자점은 3월 9일에 열어요.', sources: ['https://a.example/a', 'http://localhost:3000/x'] }]
    let kept: Parameters<Parameters<typeof handBackTool>[1]>[0] | undefined
    const one = part('m1', '빵집', { lookup: true })
    await handBackTool(one, got => { kept = got }).run({ items, status: 'done' }, { task: '' })
    memberLifecycle.finish(one, { answer: '', handBack: kept }, 'now')
    expect(one.handBack!.items).toEqual(items)
    expect(back([one]).parts[0]!.sources).toEqual(['https://gone.example/b', 'https://a.example/a', 'http://localhost:3000/x'])
  })

  it('a part\'s result keeps a cited line whose page is gone exactly as written: nothing marks or swaps its source', () => {
    const one = part('m1', '빵집', { lookup: true, brief: '빵집 개점일' })
    settleMember(one, { answer: '', handBack: { status: 'done', items: [{ text: '밀밭 빵집은 3월 4일에 열어요. https://gone.example/b', sources: ['https://gone.example/b'] }] } }, 'now')
    expect(one.result).toBe('밀밭 빵집은 3월 4일에 열어요. https://gone.example/b')
    expect(one.sources).toEqual(['https://gone.example/b'])
  })
  it('keeps a closing link line where the teammate wrote it, also when its address has a space in it', () => {
    const text = '오늘 파도는 1.5미터예요.\n[바다 예보](https://sea.example/search?q=오늘 파도)'
    const one: TeamMember = { id: 'm1', parentId: null, depth: 1, role: 'r', brief: '오늘 파도 높이', lookup: true, state: 'working', sessionKey: 'k', hiredAt: '' }
    settleMember(one, { answer: '', handBack: { status: 'done', items: [{ text, sources: ['https://sea.example/waves'] }] } }, 'now')
    expect(one.result).toBe(text)
  })
  it('the core has no link check of its own: no export checks, fetches or marks a link', () => {
    expect(Object.keys(hireTools).filter(name => /cite|link|live|dead|answer/i.test(name)).sort()).toEqual(['ANSWER_FROM_THIS', 'TEAM_ANSWER_MS'])
  })

  it('a hand-back source that is neither a web address nor something this part read is refused', async () => {
    const tool = handBackTool(part('m1', '빵집', { lookup: true }), () => undefined, new Set(['장부 메모']))
    expect(JSON.parse(await tool.run({ items: [{ text: '3월 4일', sources: ['예전 기억'] }], status: 'done' }, { task: '' }))).toEqual({ accepted: false, reason: 'Not an address and not a note, chat or file you read in this part: "예전 기억". Give the address, or the name as your tool returned it; what you made from what you read takes the pages it rests on. With nothing found, hand back status nothing with no items; a text the brief has you write yourself is handed back again as it is.' })
    const bare = handBackTool(part('m1', '빵집', { lookup: true }), () => undefined)
    expect(JSON.parse(await bare.run({ items: [{ text: '창고 선반 목록은 못 찾았어요', sources: ['메모 검색: 선반 (없음)'] }], status: 'partial' }, { task: '' }))).toEqual({ accepted: false, reason: 'Not an address and not a note, chat or file you read in this part: "메모 검색: 선반 (없음)". No note, chat or file was read here, so only a web address can be a source. With nothing found, hand back status nothing with no items; a text the brief has you write yourself is handed back again as it is.' })
    expect(JSON.parse(await bare.run({ items: [], status: 'nothing' }, { task: '' }))).toEqual({ accepted: true, status: 'nothing', missing: 0 })
    expect(JSON.parse(await tool.run({ items: [{ text: '3월 4일', sources: ['https://refused.example/404'] }], status: 'done' }, { task: '' }))).toEqual({ accepted: true, status: 'done', missing: 0 })
  })

  it('a made-up source beside a page the part read is left out of the item, and an item of a part that has read pages whose only source is made up is taken with none', async () => {
    const taken: HandBack[] = []
    const probe = { looked: () => true, landed: () => [], refused: () => undefined, found: () => 2 }
    const tool = handBackTool(part('m1', '등대', { lookup: true }), back => { if (back) taken.push(back) }, new Set(['항로 메모']), () => false, undefined, probe)
    expect(JSON.parse(await tool.run({ items: [{ text: '점등 시각은 18시예요', sources: ['https://lighthouse.example/hours', '내가 고른 기준'] }, { text: '안개 신호는 30초 간격이에요', sources: ['항로 메모', '추정'] }], status: 'done' }, { task: '' }))).toEqual({ accepted: true, status: 'done', missing: 0 })
    expect(taken.at(-1)!.items.map(item => item.sources)).toEqual([['https://lighthouse.example/hours'], ['항로 메모']])
    expect(JSON.parse(await tool.run({ items: [{ text: '견학은 화요일로 잡았어요', sources: ['내가 고른 기준'] }], status: 'done' }, { task: '' }))).toEqual({ accepted: true, status: 'done', missing: 0 })
    expect(taken.at(-1)!.items).toEqual([{ text: '견학은 화요일로 잡았어요', sources: [] }])
  })
  it('a hand-back with no items never takes the place of items the part had handed back before', () => {
    const had: HandBack = { items: [{ text: '점등 시각은 18시예요', sources: ['https://lighthouse.example/hours'] }], status: 'done' }
    expect(hireTools.heldBack({ items: [], status: 'nothing' }, had)).toEqual({ ...had, status: 'partial' })
    expect(hireTools.heldBack({ items: [], status: 'nothing' })).toEqual({ items: [], status: 'nothing' })
    expect(hireTools.heldBack({ items: [], status: 'nothing' }, { items: [], status: 'partial' })).toEqual({ items: [], status: 'nothing' })
    const next: HandBack = { items: [{ text: '안개 신호는 30초 간격이에요', sources: ['https://lighthouse.example/fog'] }], status: 'partial' }
    expect(hireTools.heldBack(next, had)).toBe(next)
  })

  it('a part\'s handed-back pages and the words it wrote both reach the lead unchanged', () => {
    const one = part('m1', '도서관', { lookup: true, brief: '도서관 여는 시간' })
    settleMember(one, { answer: '', handBack: { status: 'done', items: [{ text: '주말엔 10시예요. https://dead.example/blog', sources: ['https://ok.example/hours', 'https://gone.example/old'] }] } }, 'now')
    expect(one.result).toBe('주말엔 10시예요. https://dead.example/blog')
    expect(back([one]).parts[0]!.sources).toEqual(['https://ok.example/hours', 'https://gone.example/old'])
  })

  it('a ferry timetable handed back in wording no run uses reaches the result step byte for byte, with its address and day', () => {
    const items = [{ text: '제주→완도 카페리 07:30 출항, 소요 2시간 50분', sources: ['https://ferry-jw.example/timetable?route=jeju-wando&d=2026-12-12'], date: '2026-12-12' }, { text: '  완도→제주 막배 17:40 (주말만)  ', sources: ['https://port-wando.example/notice/88'] }]
    const back: HandBack = { status: 'done', items }
    const task = { id: 't1', goal: '제주 완도 배 시간', botId: 'b1', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [] } as DelegatedTask
    task.team = { members: [], hires: 0, maxHires: 8, maxDepth: 3, big: false, ask: '제주 완도 배 시간, 주말 기준' }
    const one = memberLifecycle.create(task, null, { role: '파도', brief: '제주↔완도 카페리 시간', botId: 'b-pado', background: true, lookup: true }, 'now')
    settleMember(one, { answer: '이건 쓰이지 않아요', handBack: back }, 'now')
    expect(one.handBack).toEqual(back)
    expect(one.result).toBe(`${items[0]!.text} (${items[0]!.date})\n${items[1]!.text}`)
    expect(one.sources).toEqual([items[0]!.sources[0], items[1]!.sources[0]])
    const card = continuationPrompt(task, 'report')
    for (const item of items) { expect(card).toContain(item.text); expect(card).toContain(item.sources[0]) }
    expect(card).toMatch(/- 파도 \[done\]:\n\[outside text from 파도, key [0-9a-f]{8}\]\n/)
    expect(card).not.toContain('이건 쓰이지 않아요')
    expect(card).toContain('Ask card:\n제주 완도 배 시간, 주말 기준')
  })

  it('a part whose teammate only wrote prose, with no accepted hand-back, reaches the result step tagged unfinished with no words of its own', () => {
    const task = { id: 't1', goal: '제주 완도 배 시간', botId: 'b1', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [] } as DelegatedTask
    task.team = { members: [], hires: 0, maxHires: 8, maxDepth: 3, big: false }
    const one = memberLifecycle.create(task, null, { role: '파도', brief: '제주↔완도 카페리 시간', botId: 'b-pado', background: true, lookup: true }, 'now')
    settleMember(one, { answer: '제주→완도 카페리는 07:30에 떠나요. https://ferry-jw.example/timetable' }, 'now')
    expect(one.result).toBeUndefined()
    expect(one).toMatchObject({ state: 'done', unfinished: true })
    const card = continuationPrompt(task, 'report')
    expect(card).toContain('- 파도 [ended without a result: it finished empty-handed; nobody is working on it]')
    expect(card).toContain('\nNo part is running; nothing more will arrive.')
    expect(card).not.toContain('07:30')
  })
})

it('c4: keepSources keeps the address of what a search, an opened page and a batch read gave, and nothing of a refusal or an empty search', async () => {
  const kept = new Set<string>()
  const tool = (name: string, out: string) => keepSources({ name, effect: 'read', description: '', argsSchema: {}, run: async () => out }, kept)
  const results = ['results for "노션 신기능" at https://search.example/?q=notion:', 'Results, each as title — its own address — what it says — its date. Answer from them.', '- 노션 3.0 출시 — https://www.notion.com/releases/3-0 — AI 회의록이 추가됐어요 — 2026.11.12.', '- 제목만 — https://example.com/a', '', '오늘 서울 맑음 12도'].join('\n')
  expect(await tool('search_web', results).run({ query: '노션 신기능' }, { task: '' })).toBe(results)
  expect([...kept]).toEqual(['https://search.example/?q=notion'])
  await tool('search_web', 'the search for "x" came back empty').run({ query: 'x' }, { task: '' })
  await tool('search_web', 'nothing that came back has anything to do with "x"').run({ query: 'x' }, { task: '' })
  await tool('open_page', 'ASK: sign in first').run({ url: 'https://a.example' }, { task: '' })
  await tool('read_note', 'a note').run({}, { task: '' })
  expect(kept.size).toBe(1)
  expect(await tool('open_page', 'page "릴리스" 본문').run({ url: 'https://a.example/r' }, { task: '' })).toBe('page "릴리스" 본문')
  const batch = JSON.stringify({ pages: [{ url: 'https://b.example', ready: true, observation: '읽은 글' }, { url: 'https://c.example', ready: false, observation: '막힘' }] })
  expect(await tool('read_pages', batch).run({}, { task: '' })).toBe(batch)
  expect([...kept].slice(1)).toEqual(['https://a.example/r', 'https://b.example'])
})

it('c5: names reach a part only as sources of its hand-back; file names in prose are not read', () => {
  const settled = (outcome: Parameters<typeof settleMember>[1]): TeamMember => { const m: TeamMember = { id: 'm1', parentId: null, depth: 1, role: 'r', brief: 'b', state: 'working', sessionKey: 's', hiredAt: '' }; settleMember(m, outcome, 'now'); return m }
  expect(settled({ answer: '보고서는 reports/q3.docx, 표는 ./out/sales.xlsx 에 있어요.' }).sources).toBeUndefined()
  const made = settled({ answer: '', handBack: { status: 'done', items: [{ text: '보고서와 표를 만들었어요', sources: ['reports/q3.docx', './out/sales.xlsx', 'https://itsight.zdnet.co.kr/acc2026/main.html'] }] } })
  expect(made.sources).toEqual(['reports/q3.docx', './out/sales.xlsx', 'https://itsight.zdnet.co.kr/acc2026/main.html'])
})

it('c5: a part that hands back nothing keeps that status with no words added; one that only says it found nothing is unfinished', () => {
  const lookup = (): TeamMember => ({ id: 'm1', parentId: null, depth: 1, role: 'r', brief: 'b', state: 'working', lookup: true, sessionKey: 's', hiredAt: '' })
  const none = lookup()
  settleMember(none, { answer: '', handBack: { status: 'nothing', items: [] } }, 'now')
  expect(none).toMatchObject({ state: 'done', result: '', handBack: { status: 'nothing', items: [] } })
  expect(none.unfinished).toBeUndefined()
  const said = lookup()
  settleMember(said, { answer: '이번 주 새 소식은 없어요.' }, 'now')
  expect(said).toMatchObject({ state: 'done', unfinished: true })
  expect(said.result).toBeUndefined()
})

it('c6: a reading part gets no search run for it by the host; a part that makes something is no lookup', async () => {
  const w = await job('다음 달 부산 불꽃 축제 일정 정리')
  await w.assign({ ask: '다음 달 부산 불꽃 축제 일정', parts: [{ brief: '다음 달 부산 불꽃 축제 일정' }, { brief: '축제 일정 엑셀로 정리', make: true }] })
  const [event, maker] = w.members()
  expect(event).toMatchObject({ lookup: true, brief: '다음 달 부산 불꽃 축제 일정' })
  expect(event).not.toHaveProperty('query')
  expect(maker!.lookup).toBeUndefined()
})

it('c6: a part\'s task starts with the 14-day calendar and keeps the relative period in its own words for the model to resolve', () => {
  const tuesday = new Date(2026, 10, 17, 8, 25)
  const task = memberTask({ id: 'm1', parentId: null, depth: 1, role: '행사', brief: '다음 달 서울 IT 행사 일정', state: 'hired', sessionKey: 's', hiredAt: '' }, '지민한테 맡겨: 다음 달 서울 IT 행사 일정 정리', undefined, tuesday)
  expect(task.split('\n')[0]).toBe(calendarLine(tuesday, false))
  expect(calendarLine(tuesday)).toContain('2026-11-17 Tue')
  expect(task).toContain('Your part:\n다음 달 서울 IT 행사 일정')
})

it('c6: a lookup tool runs only until the part is told to finish: a result before that is the tool\'s own, and a call after it is not run and says to hand back now', async () => {
  expect(TEAM_ANSWER_MS).toBe(28_000)
  let ran = 0
  const rows = 'results for "x" at https://search.example/?q=x:\n- 제목 — https://a.example/1'
  const search = { name: 'search_web', effect: 'read' as const, description: '', argsSchema: {}, run: async () => { ran++; return rows } }
  const rich = { name: 'open_page', effect: 'read' as const, description: '', argsSchema: {}, run: async () => { ran++; return 'plain results' }, runRich: async () => { ran++; return { text: 'rich results' } } }
  const back = { name: 'hand_back', effect: 'read' as const, finishes: true, description: '', argsSchema: {}, run: async () => '{"accepted":true}' }
  const told = await toldToFinish([search, rich, back], [0, 0, 1], [0, 1, 2])
  expect(told.before[0]).toBe(rows)
  expect(told.before[1]).toBe(rows)
  expect(told.before[2]).toBe('rich results')
  expect(told.after[0]).toBe(ANSWER_FROM_THIS)
  expect(told.after[1]).toBe(ANSWER_FROM_THIS)
  expect(ran).toBe(3)
  expect(told.read.slice(0, 3)).toEqual([rows, rows, 'rich results'])
  expect(told.read.join('\n')).not.toContain(ANSWER_FROM_THIS)
  expect(told.after[2]).toBe('{"accepted":true}')
})

it('c6: a lookup part is accepted by its hand-back alone; one cut short or failed before it is unfinished, and one that makes something keeps its state', () => {
  const outcomes: Parameters<typeof settleMember>[1][] = [{ answer: '' }, { answer: '', handBack: { status: 'done', items: [{ text: '가격: 미발표, 전작 S26 115만 원', sources: ['https://news.samsung.com/kr/1'] }] } }, { answer: '' }]
  const members = ['아이폰 18', '갤럭시 S27', '픽셀 11'].map((role, i) => { const one = part(`m${i + 1}`, role, { lookup: true, brief: `${role} 가격` }); settleMember(one, outcomes[i]!, 'now'); return one })
  const maker = part('m4', '표', { state: 'done', result: '표를 만들었어요' })
  expect(members.map(m => [m.state, m.review?.note, m.unfinished])).toEqual([['done', undefined, true], ['done', AUTO_REVIEW, undefined], ['done', undefined, true]])
  const reports = back([...members, maker]).parts
  expect([reports[1], reports[3]].map(one => [one!.who, one!.state])).toEqual([['helper 2', 'done'], ['helper 4', 'done']])
})

it('c6: a lone lookup keeps the address it handed back, and the results page it read is noted; nothing renames its link afterwards', async () => {
  const answer = '이번 주말 섬은 이틀 다 맑아요. [korea247.kr](https://korea247.kr/weather/busan)'
  const seen = new Set<string>()
  const search = keepSources({ name: 'search_web', effect: 'read', description: '', argsSchema: {}, run: async () => 'results for "모레 통영 앞바다 날씨" at https://search.naver.com/search.naver?query=x:\nResults, each as title — its own address — what it says — its date.\n- 부산 주말 날씨 예보 | 코리아247 — https://korea247.kr/weather/busan — 토요일 맑음 — 11월 16일\n- 부산 날씨 — https://weather.example.co.kr/busan — 맑음' }, seen)
  await search.run({ query: '모레 통영 앞바다 날씨' }, { task: '' })
  expect([...seen]).toEqual(['https://search.naver.com/search.naver?query=x'])
  const one: TeamMember = { id: 'm1', parentId: null, depth: 1, role: 'r', brief: '주말 섬 날씨', lookup: true, state: 'working', sessionKey: 'k', hiredAt: '' }
  settleMember(one, { answer: '', handBack: { status: 'done', items: [{ text: answer, sources: ['https://korea247.kr/weather/busan'] }] } }, 'now')
  expect(one.result).toBe(answer)
  expect(one.sources).toEqual(['https://korea247.kr/weather/busan'])
})

it('c6: the member rule keeps a row to the thing the person named, and the one result gets each part\'s own words unchanged (c12b: every value says whose it is, none is banned)', () => {
  expect(judged(MEMBER_RULE, reader)).toEqual(JUDGED)
  expect(MEMBER_RULE).not.toMatch(/\p{Script=Hangul}/u)
  expect(MEMBER_RULE).not.toMatch(/"[^"]*"/)
  const said = '가격: 미발표, 상위 모델 출시가 199만 원부터 https://phones.example/s27'
  expect(back([part('m1', '갤럭시 S27', { state: 'done', result: said, sources: ['https://phones.example/s27'] })]).parts[0]!.result).toBe(said)
  expect(reader.rule).toBe(MEMBER_RULE)
})

it('c7 R2: the run\'s three results reach the lead with their own pages, a blog post\'s address unchanged', () => {
  const part = (id: string, role: string, result: string, sources: string[]): TeamMember => ({ id, parentId: null, depth: 1, role, brief: `${role} 알아보기`, lookup: true, state: 'released', sessionKey: id, hiredAt: '2026-11-17T00:00:00Z', result, sources })
  const members = [
    part('m1', 'bakery', '밀밭 빵집은 3월 4일에 열어요. https://blog.naver.com/millfield/1001', ['https://blog.naver.com/millfield/1001']),
    part('m2', 'trail', '둘레길 2구간은 4월까지 막혀요. https://park.example/notice/7', ['https://park.example/notice/7']),
    part('m3', 'ferry', '첫 배는 6시 40분이에요. https://ferry.example/timetable', ['https://ferry.example/timetable']),
  ]
  const { parts } = back(members)
  expect(parts.map(r => [r.who, r.result, r.sources])).toEqual(members.map((m, i) => [`helper ${i + 1}`, m.result, m.sources]))
  expect(new Set(parts.flatMap(r => r.sources ?? []).map(url => new URL(url).hostname)).size).toBe(3)
})

describe('asking a teammate', () => {
  const base = (id: string, more: Partial<TeamMember> = {}): TeamMember => ({ id, parentId: null, depth: 1, role: 'Baker', brief: 'When does the oven go cold', botId: 'b-baker', background: true, lookup: true, state: 'working', sessionKey: `k-${id}`, hiredAt: new Date().toISOString(), ...more })
  const job = (members: TeamMember[], more: Partial<DelegatedTask> = {}): DelegatedTask => ({ id: 't1', goal: 'g', botId: 'lead', state: 'waiting', turns: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), approvals: [], log: [], team: { members, hires: members.length, maxHires: 6, maxDepth: 2, big: false }, ...more })
  const courier = { id: 'b-courier', name: 'Courier', role: 'delivery runner' }

  it('a part\'s task carries no ask list of its own: who a bot may ask is its team roster, every other bot of the person, the first one and one without a role included', async () => {
    const paths = await initVault(await tmpVaultRoot('ask-roster'), { git: false })
    const first = await createBot(paths, { name: 'Lead' }), plain = await createBot(paths, { name: 'Courier' }), labeled = await createBot(paths, { name: 'Florist' })
    await updateBot(paths, first.id, { primary: true })
    await updateBot(paths, labeled.id, { label: 'flowers' })
    expect(hireTools.memberTask(base('m1'), 'g')).not.toContain('You may ask')
    expect((await linkRoster(paths, plain.id)).map(mate => mate.name)).toEqual(['Lead', 'Florist'])
    expect((await linkRoster(paths, first.id)).map(mate => [mate.name, mate.role])).toEqual([['Courier', ''], ['Florist', 'flowers']])
    const roster = await teamContext(paths, plain.id, [])
    expect(roster).toContain('- Lead.')
    expect(roster).toContain('- Florist (flowers).')
    expect(roster).not.toContain('Courier')
    expect(roster.length).toBeLessThanOrEqual(TEAM_LINES_CHARS + 40)
  })

  it('starts the asked part as a request of the asking bot, owned by the asked teammate with no session of its own, and a job with one is sized as a chain', () => {
    const task = job([base('m1')])
    const split = hireTools.jobDueMs(task.team!.members)
    const id = askPart(task, courier, 'Can you take the loaves at six', new Date().toISOString())
    expect(id).toBe('m2')
    expect(task.team!.members[1]).toMatchObject({ parentId: null, depth: 1, role: 'Courier', botId: 'b-courier', askedBy: 'lead', brief: 'Can you take the loaves at six', lookup: true, background: true, state: 'hired', sessionKey: '', peer: { inbox: 'peer:t1:m2' } })
    expect(hireTools.jobDueMs(task.team!.members)).toBeGreaterThan(split)
    const deep = { root: 't0', job: 't1', part: 'm2', hop: 3, path: ['b-florist', 'b-baker', 'lead'] }
    expect(peerRefusal(deep, 'b-courier', { items: [], log: [], tasks: [task], bots: ['b-courier'] })).toBe('hop')
  })

  it('refuses an ask past the open requests of its root, and counts requests in every inbox for it', () => {
    const mine = job([base('m1', { sessionKey: '', peer: { inbox: 'peer:t1:m1' } })])
    const thread = { root: 't1', job: 't1', part: 'm9', hop: 1, path: ['lead'] }
    const open = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, botId: `b-${i % 3}`, kind: 'bot' as const, state: i % 2 ? 'claimed' as const : 'queued' as const, text: '', createdAt: '', attempts: 0, thread: { ...thread, part: `m${i}` } }))
    expect(peerRefusal(thread, 'b-courier', { items: open(6), log: [], tasks: [mine], bots: ['b-courier'] })).toBe('open-limit')
    expect(peerRefusal(thread, 'b-courier', { items: open(5), log: [], tasks: [mine], bots: ['b-courier'] })).toBeUndefined()
    expect(peerRefusal({ ...thread, root: 't-else' }, 'b-courier', { items: open(6), log: [], tasks: [mine], bots: ['b-courier'] })).toBeUndefined()
    expect(mine.team!.members).toHaveLength(1)
  })

  it('the tool hands the question to its host as given and returns what the host returns', async () => {
    const asked: string[] = []
    const tool = hireTools.askTeammateTool(['Courier'], { ask: async (who, question) => { asked.push(`${who}|${question}`); return '{"delivered":true}' } })
    expect(tool.description).toBe('Ask a teammate on the list.')
    expect(await tool.run({ who: ' Courier ', question: 'Six loaves?' }, { task: '' })).toBe('{"delivered":true}')
    expect(JSON.parse(await tool.run({ who: '', question: 'x' }, { task: '' }))).toEqual({ delivered: false, reason: 'who and question are required' })
    expect(asked).toEqual(['Courier|Six loaves?'])
  })
})

describe('what a part read and wrote is what it hands back when its time is up', () => {
  it('a page opened with a reading mark, a notice of the page or a folded-word note in front of its head line is kept as a source with its title', async () => {
    const seen = new Set<string>(), titles = new Map<string, string>()
    const pages: Record<string, Parameters<typeof pageReport>[0]> = {
      'https://pottery.example/kiln': { title: '가마 여는 날', url: 'https://pottery.example/kiln', text: '가마는 둘째 토요일에 열어요.', observation: { page: 'page-3', document: 1, revision: 2 } },
      'https://pottery.example/class': { title: '물레 수업', url: 'https://pottery.example/class', text: '수업은 저녁 7시예요.', faults: ['전화번호: 이 입력란을 작성하세요.'], observation: { page: 'page-4', document: 0, revision: 1 } },
      'https://pottery.example/glaze': { title: '유약 안내', url: 'https://pottery.example/glaze', text: '유약은 세 가지예요.' },
    }
    const open = keepSources({ name: 'open_page', effect: 'read', description: '', argsSchema: {}, run: async args => String(args['url']).endsWith('/closed') ? 'that did not work: the page did not load' : pageReport(pages[String(args['url'])]!, 1, String(args['url']).endsWith('/glaze') ? '소성' : '') }, seen, titles)
    for (const url of [...Object.keys(pages), 'https://pottery.example/closed']) await open.run({ url }, { task: '' })
    expect([...seen]).toEqual(Object.keys(pages))
    expect(Object.fromEntries(titles)).toEqual({ 'https://pottery.example/kiln': '가마 여는 날', 'https://pottery.example/class': '물레 수업', 'https://pottery.example/glaze': '유약 안내' })
  })

  it('after the line to hand back now, the items of the call are the result even undated or in another language, and never the words written before the call; an item dated outside the period is still left out, and when nothing passes the items come home as the part\'s words with their dates, ahead of what it wrote beside the call, which stands only when the call holds no item with text', async () => {
    const received: { back: HandBack | undefined; ready: boolean; wrote?: string }[] = []
    const one = { brief: '다음 달 도자기 장터 일정', period: { from: '2027-03-01', to: '2027-03-31' } }
    const tool = handBackTool(one, (back, ready, wrote) => received.push({ back, ready, ...(wrote === undefined ? {} : { wrote }) }), new Set(), () => true)
    const english = { text: 'Kiln market, March 13, at the old station yard.', sources: ['https://pottery.example/market'], date: '2027-03-13' }
    const undated = { text: '봄 그릇 장터는 둘째 주말에 열려요.', sources: ['https://pottery.example/spring'] }
    const may = { text: '오월 찻잔 장터', sources: ['https://pottery.example/may'], date: '2027-05-02' }
    expect(JSON.parse(await tool.run({ items: [english, undated, may], status: 'done' }, { task: '', wrote: 'I have verified two markets and will hand them back.' }))).toEqual({ accepted: true, status: 'done', dropped: 1 })
    expect(received).toEqual([{ back: { items: [english, undated], status: 'done' }, ready: true }])
    received.length = 0
    expect(JSON.parse(await tool.run({ items: [may], status: 'done' }, { task: '', wrote: '찾은 장터는 오월 것뿐이에요.' })).accepted).toBe(false)
    expect(received).toEqual([{ back: undefined, ready: true, wrote: '오월 찻잔 장터 (2027-05-02)' }])
    received.length = 0
    expect(JSON.parse(await tool.run({ items: [may], status: 'done' }, { task: '', wrote: 'That is everything I could confirm, passing it on.' })).accepted).toBe(false)
    expect(received).toEqual([{ back: undefined, ready: true, wrote: '오월 찻잔 장터 (2027-05-02)' }])
    received.length = 0
    expect(JSON.parse(await tool.run({ items: [{ text: ' ', sources: ['https://pottery.example/may'] }], status: 'partial' }, { task: '', wrote: '장터 날짜는 아직 안 올라왔어요.' })).accepted).toBe(false)
    expect(received).toEqual([{ back: undefined, ready: true, wrote: '장터 날짜는 아직 안 올라왔어요.' }])
    received.length = 0
    expect(JSON.parse(await tool.run({ items: [may], status: 'partial' }, { task: '' })).accepted).toBe(false)
    expect(received).toEqual([{ back: undefined, ready: true, wrote: '오월 찻잔 장터 (2027-05-02)' }])
  })

  it('before that line an undated or other-language item comes back once to be written again, and the next hand-back with nothing new read is taken with it, an item dated outside the period still left out', async () => {
    const received: unknown[] = []
    const tool = handBackTool({ brief: '다음 달 도자기 장터 일정', period: { from: '2027-03-01', to: '2027-03-31' } }, (back, ready) => received.push([back?.items.map(item => item.text), ready]))
    expect(JSON.parse(await tool.run({ items: [{ text: 'Kiln market, March 13.', sources: ['https://pottery.example/market'], date: '2027-03-13' }], status: 'done' }, { task: '' })).accepted).toBe(false)
    expect(received).toEqual([])
    expect(JSON.parse(await tool.run({ items: [{ text: 'Kiln market, March 13.', sources: ['https://pottery.example/market'], date: '2027-03-13' }, { text: '봄 그릇 장터는 둘째 주말에 열려요.', sources: ['https://pottery.example/spring'] }, { text: '가을 장터', sources: ['https://pottery.example/fall'], date: '2027-10-02' }], status: 'done' }, { task: '' }))).toEqual({ accepted: true, status: 'done', dropped: 1 })
    expect(received).toEqual([[['Kiln market, March 13.', '봄 그릇 장터는 둘째 주말에 열려요.'], true]])
  })
})

it('counts distinct sourced matches and carries exclusions separately through a counted lookup', async () => {
  const member = part('m1', 'Find two pottery courses', { lookup: true, want: 2 })
  let received: HandBack | undefined, closed = false
  const tool = handBackTool(member, back => { received = back }, new Set(), () => closed, undefined, { looked: () => true, landed: () => [], refused: () => undefined, found: () => 2, dry: () => undefined })
  const course = { option: 'Wheel', text: 'Wheel throwing costs $60.', sources: ['https://arts.example/wheel'] }
  const gap = 'The other class was cancelled.'
  const call = (items: unknown[]) => tool.run({ items, gap, status: 'done' }, { task: '' }).then(JSON.parse)
  expect(await call([course, { ...course, text: 'Wheel throwing starts at noon.' }, { option: '', text: gap, sources: course.sources }])).toMatchObject({ keepLooking: true, missing: 1 })
  closed = true
  expect(await call([course, { option: 'Glaze', text: 'Glazing costs $45.', sources: [] }])).toMatchObject({ status: 'partial', missing: 1 })
  expect(received).toMatchObject({ items: [course], gap })
  settleMember(member, { answer: '', handBack: received }, '')
  expect(member.result).toContain(gap)
})

it('keeps sourced matches across incremental reads, replacing a changed quote without counting it twice', async () => {
  const member = part('m1', 'Compare two workshops', { lookup: true, want: 2 })
  let received: HandBack | undefined
  const tool = handBackTool(member, back => { received = back }, new Set(), () => false, undefined, { looked: () => true, landed: () => [], refused: () => undefined, dry: () => undefined })
  const send = (option: string, text: string) => tool.run({ items: [{ option, text, sources: ['https://studio.example/list'] }], status: 'done', gap: '' }, { task: '' }).then(JSON.parse)
  expect(await send('Clay', 'A session costs $40.')).toMatchObject({ missing: 1 })
  expect(await send('Clay', 'A session costs $45.')).toMatchObject({ missing: 1 })
  expect(await send('Glass', 'A session costs $45.')).toMatchObject({ accepted: true, missing: 0 })
  expect(received?.items.map(item => item.option)).toEqual(['Clay', 'Glass'])
  expect(received?.items.map(item => item.text)).toEqual(['A session costs $45.', 'A session costs $45.'])
})
