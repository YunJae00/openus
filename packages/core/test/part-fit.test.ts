import { beforeEach, expect, test, vi } from 'vitest'
import { createBot, loadBots, type Bot } from '../src/bots.js'
import { assignTool, MADE_FOR_OTHER, steerTool, teamContext, type AssignHost } from '../src/company-tools.js'
import type { DelegatedTask } from '../src/delegated-tasks.js'
import { teamTool } from '../src/team-tools.js'
import { initVault, type VaultPaths } from '../src/vault.js'
import { peerEnds, tmpVaultRoot } from './helpers.js'

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T09:00:00Z') }) })

const job = (id: string, lead: Bot, goal: string): DelegatedTask => ({ id, goal, botId: lead.id, state: 'running', turns: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), approvals: [], log: [] })
type Facts = { started: { who?: string; part: string }[]; refused?: { who?: string; part?: string; reason: string; madeFor?: string }[]; addedToTeam?: string[] }

async function desk() {
  const paths = await initVault(await tmpVaultRoot('part-fit'), { git: false })
  const lead = await createBot(paths, { name: '바다' })
  const assign = async (task: DelegatedTask, parts: Record<string, unknown>[], said = task.goal, since = new Date().toISOString()): Promise<Facts> => {
    const host: AssignHost = { change: async work => work(task, [task]), release: async () => undefined, later: async () => undefined, running: async () => [], ...peerEnds(paths, task), said: () => said, since, job: () => ({ change: async () => undefined, later: async () => undefined }) }
    return JSON.parse(await assignTool(paths, host, () => undefined).run({ ask: task.goal, parts }, { task: '' }) as string) as Facts
  }
  return { paths, lead, assign, named: async (name: string) => (await loadBots(paths)).find(bot => bot.name === name) }
}
const roster = (paths: VaultPaths, lead: Bot): Promise<string> => teamContext(paths, lead.id, [], true)

test('a bot that assign adds takes the part\'s label as its role and records the job and label it was made for; one added by team alone carries no such record', async () => {
  const d = await desk(), first = job('t1', d.lead, '김장 준비 갈라서 살펴줘')
  const out = await d.assign(first, [{ who: '배추 담당', covers: '절임배추 시세', brief: '이번 주 절임배추 20kg 시세를 알아봐줘' }])
  expect(out.started).toEqual([{ who: '배추 담당', part: '절임배추 시세' }])
  expect(await d.named('배추 담당')).toMatchObject({ label: '절임배추 시세', madeFor: { job: 't1', covers: '절임배추 시세' } })
  await teamTool(d.paths, () => undefined).run({ add: [{ name: '소금', role: '장보기 담당' }] }, { task: '' })
  const plain = (await d.named('소금'))!
  expect(plain.label).toBe('장보기 담당')
  expect(plain.madeFor).toBeUndefined()
})

test('a teammate team adds in the turn that then hands it a part is recorded as made for that part, and one added in an earlier turn is not', async () => {
  const d = await desk(), team = teamTool(d.paths, () => undefined)
  await team.run({ add: [{ name: '한결', role: '서류 담당' }] }, { task: '' })
  vi.setSystemTime(new Date('2026-12-25T09:05:00Z'))
  const turn = new Date().toISOString(), task = job('t1', d.lead, '이사 준비 갈라서 살펴줘')
  vi.setSystemTime(new Date('2026-12-25T09:05:02Z'))
  await team.run({ add: [{ name: '누리', role: '이사 담당' }] }, { task: '' })
  const out = await d.assign(task, [{ who: '누리', covers: '포장이사 견적', brief: '포장이사 견적 세 곳을 알아봐줘' }, { who: '한결', covers: '전입신고 서류', brief: '전입신고에 필요한 서류를 알아봐줘' }], task.goal, turn)
  expect(out.started.map(one => one.who)).toEqual(['누리', '한결'])
  expect(await d.named('누리')).toMatchObject({ label: '포장이사 견적', madeFor: { job: 't1', covers: '포장이사 견적' } })
  expect(await d.named('한결')).toMatchObject({ label: '서류 담당' })
  expect((await d.named('한결'))!.madeFor).toBeUndefined()
})

test('the roster says what a job-made bot was made for and no longer offers every listed bot for splitting work', async () => {
  const d = await desk()
  await d.assign(job('t1', d.lead, '캠핑 준비 갈라서 살펴줘'), [{ who: '텐트 조사', covers: '4인용 텐트 가격', brief: '4인용 텐트 가격대를 알아봐줘' }])
  await teamTool(d.paths, () => undefined).run({ add: [{ name: '마루', role: '요리 담당' }] }, { task: '' })
  const lines = (await roster(d.paths, d.lead)).split('\n')
  expect(lines[0]).toBe('Your team:')
  expect(lines.find(line => line.startsWith('- 텐트 조사'))).toBe('- 텐트 조사 (made for one part of a job, "4인용 텐트 가격"; other work is theirs only when the person names them). Inbox: 1 waiting.')
  expect(lines.find(line => line.startsWith('- 마루'))).toBe('- 마루 (요리 담당).')
})

test('a part for a bot made for another job\'s part starts under a new bot named after the part unless the person\'s words name that bot or it is the same work again, and its own job still takes it', async () => {
  const d = await desk(), first = job('t1', d.lead, '김장 준비 갈라서 살펴줘')
  await d.assign(first, [{ who: '배추 담당', covers: '절임배추 시세', brief: '이번 주 절임배추 20kg 시세를 알아봐줘' }])
  await teamTool(d.paths, () => undefined).run({ add: [{ name: '소금', role: '장보기 담당' }] }, { task: '' })
  vi.setSystemTime(new Date('2026-12-25T09:10:00Z'))
  const rows = [{ who: '배추 담당', covers: '눈썰매장 요금', brief: '근교 눈썰매장 요금을 알아봐줘' }, { who: '소금', covers: '썰매 대여', brief: '썰매 대여 가격을 알아봐줘' }, { covers: '주차', brief: '눈썰매장 주차 요금을 알아봐줘' }]
  const unnamed = await d.assign(job('t2', d.lead, '주말 눈썰매장 갈라서 살펴줘'), rows)
  expect(unnamed.refused).toBeUndefined()
  expect(unnamed.started).toEqual([{ who: '눈썰매장 요금', part: '눈썰매장 요금' }, { who: '소금', part: '썰매 대여' }, { part: '주차' }])
  expect(unnamed.addedToTeam).toEqual(['눈썰매장 요금'])
  expect(await d.named('눈썰매장 요금')).toMatchObject({ madeFor: { job: 't2', covers: '눈썰매장 요금' } })
  const same = await d.assign(job('t4', d.lead, '배추 값 다시 봐줘'), [{ who: '배추 담당', covers: '절임배추 시세', brief: '오늘 절임배추 시세를 알아봐줘' }])
  expect(same.started).toEqual([{ who: '배추 담당', part: '절임배추 시세' }])
  const named = await d.assign(job('t3', d.lead, '눈썰매장은 배추 담당한테도 하나 맡겨줘'), rows)
  expect(named.refused).toBeUndefined()
  expect(named.started.map(one => one.who)).toEqual(['배추 담당', '소금', undefined])
  first.team!.members[0]!.state = 'done'
  const again = await d.assign(first, [{ who: '배추 담당', covers: '고춧가루 시세', brief: '고춧가루 1kg 시세를 알아봐줘' }], '고춧가루도 넣어줘')
  expect(again.refused).toBeUndefined()
  expect(again.started).toEqual([{ who: '배추 담당', part: '고춧가루 시세' }])
  expect((await d.named('배추 담당'))!.madeFor).toEqual({ job: 't1', covers: '절임배추 시세' })
})

test('one assign call with four new names makes four teammates and starts four parts, with no team call before it', async () => {
  const d = await desk(), task = job('t1', d.lead, '동네 도서관 네 곳 겨울 프로그램 알아봐줘')
  const names = ['숲속 조사', '강변 조사', '언덕 조사', '역앞 조사']
  const out = await d.assign(task, names.map(who => ({ who, covers: `${who.split(' ')[0]} 도서관`, brief: `${who.split(' ')[0]} 도서관 겨울 프로그램을 알아봐줘` })))
  expect(out.addedToTeam).toEqual(names)
  expect(out.started).toEqual(names.map(who => ({ who, part: `${who.split(' ')[0]} 도서관` })))
  expect(out.refused).toBeUndefined()
  expect((await loadBots(d.paths)).filter(bot => names.includes(bot.name)).map(bot => bot.madeFor?.job)).toEqual(['t1', 't1', 't1', 't1'])
  expect(task.team!.members.map(m => [m.role, m.title, m.state])).toEqual(names.map(who => [who, `${who.split(' ')[0]} 도서관`, 'hired']))
})

test('a call whose every row names a bot of an earlier job starts every row, an item added later as well, a taken name gets a number, and a hand-over still comes from the row it was given to', async () => {
  const d = await desk(), old = ['장작', '화로', '의자']
  await d.assign(job('t1', d.lead, '캠핑 준비 봇 셋한테 나눠서'), old.map(who => ({ who, covers: `${who} 고르기`, brief: `${who} 고르는 법을 알아봐줘` })))
  const second = job('t2', d.lead, '집들이도 봇 셋한테 하나씩 부탁해')
  const out = await d.assign(second, [{ who: '장작', covers: '음식' }, { who: '화로', covers: '음악' }, { who: '의자', covers: '장작' }])
  expect(out.refused).toBeUndefined()
  expect(out.started).toEqual([{ who: '음식', part: '음식' }, { who: '음악', part: '음악' }, { who: '장작 2', part: '장작' }])
  const host: AssignHost = { change: async work => work(second, [second]), release: async () => undefined, later: async () => undefined, ...peerEnds(d.paths, second), said: () => '선물도 하나 봐줘', job: () => ({ change: async () => undefined, later: async () => undefined }), running: async () => [{ parts: second.team!.members, change: async work => work(second, [second]), later: async () => undefined, release: async () => undefined, steerable: () => true, rebrief: () => undefined, tell: async () => [] }] }
  expect((JSON.parse(await steerTool(d.paths, host, () => undefined).run({ ask: '', add: [{ who: '화로', covers: '선물' }] }, { task: '' }) as string) as Facts).started).toEqual([{ who: '선물', part: '선물' }])
  const third = job('t3', d.lead, '김밥 재료랑 도시락 봐줘')
  const chained: Facts = JSON.parse(await assignTool(d.paths, { ...host, change: async work => work(third, [third]), running: async () => [], ...peerEnds(d.paths, third), said: () => third.goal }, () => undefined).run({ ask: third.goal, parts: [{ who: '의자', covers: '김밥 재료' }, { who: '새봄', covers: '도시락 순서' }], then: { who: '새봄', brief: '도시락 순서로 정리' } }, { task: '' }) as string) as Facts
  expect(chained.started).toEqual([{ who: '김밥 재료', part: '김밥 재료', thenTo: '새봄' }])
  const kept = await assignTool(d.paths, { ...host, change: async work => work(job('t5', d.lead, ''), []), running: async () => [], said: () => '정리해줘' }, () => undefined).run({ ask: '정리', parts: [{ covers: '목록' , who: '도윤' }], then: { who: '의자', brief: '표로 정리' } }, { task: '' }) as string
  expect((JSON.parse(kept) as Facts).refused).toEqual([{ who: '의자', reason: MADE_FOR_OTHER, madeFor: '의자 고르기' }])
})

test('a member of the room keeps a share given there, whatever job it was made for', async () => {
  const d = await desk()
  await d.assign(job('t1', d.lead, '화단 봇 둘한테'), [{ who: '장미', covers: '장미 심기' }])
  const task = job('t2', d.lead, '다들 하나씩 골라줘'), host: AssignHost = { change: async work => work(task, [task]), release: async () => undefined, later: async () => undefined, running: async () => [], ...peerEnds(d.paths, task), said: () => task.goal, members: async () => ['바다', '장미'], job: () => ({ change: async () => undefined, later: async () => undefined }) }
  const out = JSON.parse(await assignTool(d.paths, host, () => undefined).run({ say: '저는 수국으로 할게요.', ask: task.goal, allWord: '다들', each: '꽃 하나 고르기', parts: [] }, { task: '', say: '저는 수국으로 할게요.' }) as string) as Facts
  expect(out.refused).toBeUndefined()
  expect(out.started.map(one => one.who)).toEqual(['바다', '장미'])
  expect(task.team!.members.map(m => [m.self ?? m.role, m.brief.includes('저는 수국으로 할게요.')]), 'what the bot told them about its own share is in that share').toEqual([['바다', true], ['장미', false]])
})

test('rows that all carry one new name, or one that differs by its number alone, carry no name: a bot each named after its part when bots were asked for and helpers when not, and nearly copied words still ask for bots while invented ones do not', async () => {
  const d = await desk(), ask = '화분 고르기를 봇 둘한테 하나씩 맡겨 줘'
  const run = async (id: string, args: Record<string, unknown>, message = ask): Promise<Facts> => { const task = job(id, d.lead, message), host: AssignHost = { change: async work => work(task, [task]), release: async () => undefined, later: async () => undefined, running: async () => [], ...peerEnds(d.paths, task), said: () => message, job: () => ({ change: async () => undefined, later: async () => undefined }) }; return JSON.parse(await assignTool(d.paths, host, () => undefined).run({ ask, ...args }, { task: '' }) as string) as Facts }
  const one = await run('t1', { newBots: '봇 둘한테', parts: [{ who: '봇', covers: '큰 화분' }, { who: '봇', covers: '작은 화분' }] })
  expect(one.refused).toBeUndefined()
  expect(one.started.map(row => row.who)).toEqual(['큰 화분', '작은 화분'])
  const numbered = [{ who: 'bot 1', covers: '창가 화분' }, { who: 'bot 2', covers: '문 앞 화분' }]
  expect((await run('t4', { newBots: '봇 둘', parts: numbered })).started.map(row => row.who)).toEqual(['창가 화분', '문 앞 화분'])
  expect((await run('t5', { newBots: '', parts: numbered }, '화분은 bot 1이랑 bot 2한테 맡겨 줘')).started.map(row => row.who), 'names the person gave').toEqual(['bot 1', 'bot 2'])
  expect((await run('t6', { newBots: '', parts: [{ who: '도우미', covers: '거름' }, { who: '도우미', covers: '물받이' }] }, '새 봇 말고 거름이랑 물받이 나눠서 봐 줘')).started, 'no bots asked for').toEqual([{ part: '거름' }, { part: '물받이' }])
  for (const [id, newBots] of [['t7', 'none'], ['t8', 'none: helpers, no bots']] as const) expect((await run(id, { newBots, parts: [{ covers: `${id} 비료` }, { covers: `${id} 호스` }] }, 'no new bots please, none at all: helpers can look at 비료 and 호스')).started.map(row => row.who), newBots).toEqual([undefined, undefined])
  expect((await run('t2', { newBots: '봇 둘한테 하나씩 맡아', parts: [{ covers: '토분' }, { covers: '유리 화분' }] })).started.map(row => row.who)).toEqual(['토분', '유리 화분'])
  expect((await run('t3', { newBots: 'two helpers each', parts: [{ covers: '받침' }, { covers: '삽' }] })).started.map(row => row.who)).toEqual([undefined, undefined])
})
