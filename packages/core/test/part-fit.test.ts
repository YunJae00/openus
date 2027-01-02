import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, test, vi } from 'vitest'
import { createBot, loadBots, type Bot } from '../src/bots.js'
import { assignTool, MADE_FOR_OTHER, steerTool, teamContext, type AssignHost } from '../src/company-tools.js'
import type { DelegatedTask } from '../src/delegated-tasks.js'
import { handBackTool, memberTask } from '../src/team-hire-tools.js'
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
  expect(lines.find(line => line.startsWith('- 텐트 조사'))).toBe('- 텐트 조사 (made for "4인용 텐트 가격": hand them anything more on it; a new subject gets a new bot). Inbox: 1 waiting.')
  expect(lines.find(line => line.startsWith('- 마루'))).toBe('- 마루 (요리 담당).')
})

test('a part that names a bot made for another job\'s part is that bot\'s, with or without its name in the person\'s words, and what it was made for is kept', async () => {
  const d = await desk(), first = job('t1', d.lead, '김장 준비 갈라서 살펴줘')
  await d.assign(first, [{ who: '배추 담당', covers: '절임배추 시세', brief: '이번 주 절임배추 20kg 시세를 알아봐줘' }])
  await teamTool(d.paths, () => undefined).run({ add: [{ name: '소금', role: '장보기 담당' }] }, { task: '' })
  vi.setSystemTime(new Date('2026-12-25T09:10:00Z'))
  const rows = [{ who: '배추 담당', covers: '눈썰매장 요금', brief: '근교 눈썰매장 요금을 알아봐줘' }, { who: '소금', covers: '썰매 대여', brief: '썰매 대여 가격을 알아봐줘' }, { covers: '주차', brief: '눈썰매장 주차 요금을 알아봐줘' }]
  const unnamed = await d.assign(job('t2', d.lead, '주말 눈썰매장 갈라서 살펴줘'), rows)
  expect(unnamed.refused).toBeUndefined()
  expect(unnamed.started).toEqual([{ who: '배추 담당', part: '눈썰매장 요금' }, { who: '소금', part: '썰매 대여' }, { part: '주차' }])
  expect(unnamed.addedToTeam).toBeUndefined()
  expect(await d.named('눈썰매장 요금')).toBeUndefined()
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

test('a call whose every row names a bot of an earlier job starts every row with the bot it names, an item added later for a bot whose part has not started joins that part and is a part of its own once the bot is at work, and a hand-over still comes from the row it was given to', async () => {
  const d = await desk(), old = ['장작', '화로', '의자']
  await d.assign(job('t1', d.lead, '캠핑 준비 봇 셋한테 나눠서'), old.map(who => ({ who, covers: `${who} 고르기`, brief: `${who} 고르는 법을 알아봐줘` })))
  const second = job('t2', d.lead, '집들이도 봇 셋한테 하나씩 부탁해')
  const out = await d.assign(second, [{ who: '장작', covers: '음식' }, { who: '화로', covers: '음악' }, { who: '의자', covers: '장작' }])
  expect(out.refused).toBeUndefined()
  expect(out.started).toEqual([{ who: '장작', part: '음식' }, { who: '화로', part: '음악' }, { who: '의자', part: '장작' }])
  expect((await loadBots(d.paths)).map(bot => bot.name).sort()).toEqual(['바다', ...old].sort())
  const host: AssignHost = { change: async work => work(second, [second]), release: async () => undefined, later: async () => undefined, ...peerEnds(d.paths, second), said: () => '선물도 하나 봐줘', job: () => ({ change: async () => undefined, later: async () => undefined }), running: async () => [{ parts: second.team!.members, change: async work => work(second, [second]), later: async () => undefined, release: async () => undefined, steerable: () => true, rebrief: () => undefined, tell: async () => [] }] }
  const added = JSON.parse(await steerTool(d.paths, host, () => undefined).run({ ask: '', add: [{ who: '화로', covers: '선물' }] }, { task: '' }) as string) as Facts & { changedInPlace?: string[] }
  expect(added.refused).toBeUndefined()
  expect(added.changedInPlace).toEqual(['화로'])
  expect(second.team!.members.filter(m => m.role === '화로').map(m => m.title)).toEqual(['음악, 선물'])
  for (const m of second.team!.members) m.state = 'working'
  const closing: AssignHost = { ...host, running: async () => (await host.running()).map(one => ({ ...one, steerable: () => false })) }
  expect((JSON.parse(await steerTool(d.paths, closing, () => undefined).run({ ask: '', add: [{ who: '화로', covers: '꽃' }] }, { task: '' }) as string) as Facts).started).toEqual([{ who: '화로', part: '꽃' }])
  expect(second.team!.members.filter(m => m.role === '화로').map(m => m.title)).toEqual(['음악, 선물', '꽃'])
  const third = job('t3', d.lead, '김밥 재료랑 도시락 봐줘')
  const chained: Facts = JSON.parse(await assignTool(d.paths, { ...host, change: async work => work(third, [third]), running: async () => [], ...peerEnds(d.paths, third), said: () => third.goal }, () => undefined).run({ ask: third.goal, parts: [{ who: '의자', covers: '김밥 재료' }, { who: '새봄', covers: '도시락 순서' }], then: { who: '새봄', brief: '도시락 순서로 정리' } }, { task: '' }) as string) as Facts
  expect(chained.started).toEqual([{ who: '의자', part: '김밥 재료', thenTo: '새봄' }])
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

test('rows that all carry one new name, or one that differs by its number alone, carry no name: a bot each named after its part when bots were asked for and helpers when not, and words that are not in the message still ask for bots', async () => {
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
  expect((await run('t3', { newBots: 'two bots, one pot each', parts: [{ covers: '받침' }, { covers: '삽' }] })).started.map(row => row.who)).toEqual(['받침', '삽'])
})

test('work that goes on with a subject stays with the bot that has it, in a new job after the result and in a change to it, and only a new subject makes a bot, also when the row for it carries no name', async () => {
  const d = await desk(), first = job('t1', d.lead, '악기 셋 봇 하나씩 붙여서 입문용 알아봐줘'), old = ['첼로 조사', '플루트 조사', '드럼 조사']
  await d.assign(first, old.map(who => ({ who, covers: `${who.split(' ')[0]} 입문용`, brief: `${who.split(' ')[0]} 입문용 모델을 알아봐줘` })))
  const ids = new Map((await loadBots(d.paths)).map(bot => [bot.name, bot.id]))
  first.state = 'done'
  for (const m of first.team!.members) m.state = 'done'
  vi.setSystemTime(new Date('2026-12-25T09:20:00Z'))
  const second = job('t2', d.lead, '응 조금만 더 파봐. 하프도 하나 붙여줘'), host: AssignHost = { change: async work => work(second, [first, second]), release: async () => undefined, later: async () => undefined, running: async () => [], ...peerEnds(d.paths, second), said: () => second.goal, since: new Date().toISOString(), job: () => ({ change: async () => undefined, later: async () => undefined }) }
  const more = old.map(who => ({ who, covers: `${who.split(' ')[0]} 중고 시세`, brief: `${who.split(' ')[0]} 중고 시세도 알아봐줘` }))
  const out = JSON.parse(await assignTool(d.paths, host, () => undefined).run({ ask: second.goal, newBots: 'none', parts: [...more, { covers: '하프 입문용' }] }, { task: '' }) as string) as Facts
  expect(out.refused).toBeUndefined()
  expect(out.addedToTeam).toEqual(['하프 입문용'])
  expect(out.started.map(one => one.who)).toEqual([...old, '하프 입문용'])
  expect(second.team!.members.slice(0, 3).map(m => m.botId), 'the bots that had the subjects').toEqual(old.map(who => ids.get(who)))
  const running: AssignHost = { ...host, said: () => '오보에도 하나 더 넣어서 알려줘', running: async () => [{ parts: second.team!.members, change: async work => work(second, [first, second]), later: async () => undefined, release: async () => undefined, steerable: () => true, rebrief: () => undefined, tell: async () => [] }] }
  const added = JSON.parse(await steerTool(d.paths, running, () => undefined).run({ ask: '', add: [{ covers: '오보에 입문용' }] }, { task: '' }) as string) as Facts
  expect(added.started).toEqual([{ who: '오보에 입문용', part: '오보에 입문용' }])
  const team = await loadBots(d.paths)
  expect(team.filter(bot => bot.id !== d.lead.id).map(bot => bot.name).sort()).toEqual([...old, '오보에 입문용', '하프 입문용'].sort())
  expect(team.filter(bot => old.includes(bot.name)).map(bot => bot.madeFor?.job), 'what each was made for is kept').toEqual(['t1', 't1', 't1'])
})

test('a single bot whose work ended goes on with it, and a bot at work for another room is left there: the row starts under a new bot named after the part, with a number when the name is taken', async () => {
  const d = await desk(), first = job('t1', d.lead, '우리 동네 수영장 강습 시간표 봇 하나 시켜서 알아봐줘')
  await d.assign(first, [{ who: '수영장 조사', covers: '강습 시간표' }])
  const bot = (await d.named('수영장 조사'))!
  first.state = 'done'
  first.team!.members[0]!.state = 'done'
  const again = await d.assign(job('t2', d.lead, '거기 수강료도 마저 봐줘'), [{ who: '수영장 조사', covers: '수강료' }])
  expect(again.addedToTeam).toBeUndefined()
  expect(again.started).toEqual([{ who: '수영장 조사', part: '수강료' }])
  const mate = await createBot(d.paths, { name: '노을' }), theirs = job('t4', mate, '수영장 조사한테 셔틀 시간 물어봐줘')
  await d.assign(theirs, [{ who: '수영장 조사', covers: '셔틀 시간' }])
  expect(theirs.team!.members.map(m => m.botId)).toEqual([bot.id])
  const mine = job('t5', d.lead, '주차도 마저 봐줘'), host: AssignHost = { change: async work => work(mine, [mine, theirs]), release: async () => undefined, later: async () => undefined, running: async () => [], ...peerEnds(d.paths, mine), said: () => mine.goal, job: () => ({ change: async () => undefined, later: async () => undefined }) }
  const busy = JSON.parse(await assignTool(d.paths, host, () => undefined).run({ ask: mine.goal, parts: [{ who: '수영장 조사', covers: '주차' }, { who: '수영장 조사', covers: '수영장 조사' }] }, { task: '' }) as string) as Facts
  expect(busy.started).toEqual([{ who: '주차', part: '주차' }, { who: '수영장 조사 2', part: '수영장 조사' }])
  expect((await d.named('수영장 조사'))!.madeFor).toEqual({ job: 't1', covers: '강습 시간표' })
})

test('bots are made in the known places only, so a new one has to take the rule of assign', () => {
  const root = join(import.meta.dirname, '..', '..', '..'), files = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(one => one.isDirectory() ? files(join(dir, one.name)) : /\.tsx?$/.test(one.name) ? [join(dir, one.name)] : [])
  const makers = ['packages/core/src', 'apps/desktop/src/main'].flatMap(files).flatMap(file => Array.from(readFileSync(join(root, file), 'utf8').matchAll(/\b(?:createBot|createCustomBot)\(/g), () => file.split('\\').join('/')))
  expect(makers.sort()).toEqual(['apps/desktop/src/main/answer.ts', 'apps/desktop/src/main/ipc.ts', 'apps/desktop/src/main/routine-chat.ts', 'packages/core/src/bot-templates.ts', 'packages/core/src/bots.ts', 'packages/core/src/company-tools.ts', 'packages/core/src/team-tools.ts'])
})

test('a bot a part makes is named by the head of the row\'s label, or of the new name the row gives, never by a whole sentence, and the part keeps the label', async () => {
  const d = await desk(), task = job('t1', d.lead, '차 세 가지를 봇들한테 갈라서 살펴줘')
  const host: AssignHost = { change: async work => work(task, [task]), release: async () => undefined, later: async () => undefined, running: async () => [], ...peerEnds(d.paths, task), said: () => task.goal, job: () => ({ change: async () => undefined, later: async () => undefined }) }
  const labels = ['보리차 끓이는 법, 물 양과 시간', '옥수수차와 결명자차를 오래 두고 마시는 방법', '감잎차: 우리는 온도', '감잎차: 두는 기간', '둥굴레차']
  const out = JSON.parse(await assignTool(d.paths, host, () => undefined).run({ ask: task.goal, newBots: 'a bot per tea', parts: labels.map(covers => covers === '둥굴레차' ? { who: '둥굴레차 끓이는 법과 두는 곳, 그리고 마시는 때까지 살피는 봇', covers } : { covers }) }, { task: '' }) as string) as Facts
  const names = ['보리차 끓이는 법', '옥수수차와 결명자차를 오래 두고', '감잎차: 우리는 온도', '감잎차: 두는 기간', '둥굴레차 끓이는 법과 두는 곳']
  expect(out.started).toEqual(names.map((who, at) => ({ who, part: labels[at] })))
  expect(names.every(name => [...name].length <= 20)).toBe(true)
  expect((await loadBots(d.paths)).filter(bot => bot.id !== d.lead.id).map(bot => [bot.name, bot.madeFor?.covers])).toEqual(names.map((who, at) => [who, labels[at]]))
})

test('a hand-out whose opening sentence names teammates while every row goes to an unnamed helper starts nothing and comes back as a fact with the names; the same rows with a name on each start, a sentence that names nobody starts the helpers, and a bot made for a job\'s part, whose name is a subject, is not such a name', async () => {
  const d = await desk()
  await createBot(d.paths, { name: '가람' })
  await createBot(d.paths, { name: '누리' })
  await d.assign(job('t1', d.lead, '화분 하나 봇 만들어서 살펴줘'), [{ who: '화분 조사', covers: '몬스테라 물 주기', brief: '몬스테라 물 주는 간격' }])
  const before = (await loadBots(d.paths)).map(bot => bot.id).sort()
  const call = async (id: string, say: string, parts: Record<string, unknown>[]) => {
    const task = job(id, d.lead, '가람이랑 누리한테 현악기 대여료 알아보게 해줘')
    const host: AssignHost = { change: async work => work(task, [task]), release: async () => undefined, later: async () => undefined, running: async () => [], ...peerEnds(d.paths, task), said: () => task.goal, job: () => ({ change: async () => undefined, later: async () => undefined }) }
    return { task, out: JSON.parse(await assignTool(d.paths, host, () => undefined).run({ say, ask: task.goal, newBots: 'none', parts }, { task: '' }) as string) as Facts }
  }
  const rows = [{ covers: '첼로 대여료' }, { covers: '비올라 대여료' }]
  const promised = await call('t2', '가람, 누리에게 나눠서 알아보게 할게요.', rows)
  expect(promised.out.started).toEqual([])
  expect(promised.out.refused).toEqual([{ reason: 'say-names-a-teammate-and-no-row-names-anyone', teammates: ['가람', '누리'], forTheirWork: 'their name as who on that row', forHelpers: 'a say that names no teammate' }])
  expect(promised.task.team).toBeUndefined()
  expect((await loadBots(d.paths)).map(bot => bot.id).sort()).toEqual(before)
  expect((await call('t3', '가람, 누리에게 나눠서 알아보게 할게요.', [{ who: '가람', covers: '첼로 대여료' }, { who: '누리', covers: '비올라 대여료' }])).out.started).toEqual([{ who: '가람', part: '첼로 대여료' }, { who: '누리', part: '비올라 대여료' }])
  expect((await call('t4', '대여료를 나눠서 알아볼게요.', rows)).out.started).toEqual([{ part: '첼로 대여료' }, { part: '비올라 대여료' }])
  expect((await call('t5', '화분 조사 말고 악기 대여료를 알아볼게요.', [{ covers: '하프 대여료' }])).out.started).toEqual([{ part: '하프 대여료' }])
})

test('a teammate\'s name among other words of the whom-field never chooses whom a nameless row goes to: such a call starts nothing, makes no bot and comes back as a fact with the name, and the same rows with a name on each start; a field that is a teammate\'s stored name and nothing else gives that teammate the rows; with a named row or no stored name in the field the nameless rows make their own bots', async () => {
  const d = await desk()
  await d.assign(job('t1', d.lead, '화분 하나 봇 만들어서 살펴줘'), [{ who: '화분 조사', covers: '몬스테라 물 주기', brief: '몬스테라 물 주는 간격' }])
  await d.assign(job('t0', d.lead, '화분 흙도 봇 하나'), [{ who: '화분', covers: '분갈이 흙', brief: '분갈이 흙 종류' }])
  await d.assign(job('t9', d.lead, '거름도 봇 하나'), [{ who: '거름 담당', covers: '거름 주는 때', brief: '거름 주는 때' }])
  const before = (await loadBots(d.paths)).map(bot => bot.id).sort()
  const call = async (id: string, newBots: string, parts: Record<string, unknown>[]) => {
    const task = job(id, d.lead, '그럼 이어서 분갈이 때랑 비료도 마저 봐줘')
    const host: AssignHost = { change: async work => work(task, [task]), release: async () => undefined, later: async () => undefined, running: async () => [], ...peerEnds(d.paths, task), said: () => task.goal, job: () => ({ change: async () => undefined, later: async () => undefined }) }
    return { task, out: JSON.parse(await assignTool(d.paths, host, () => undefined).run({ ask: task.goal, newBots, parts }, { task: '' }) as string) as Facts }
  }
  const rows = [{ covers: '어항 물갈이 때' }, { covers: '연필 깎는 법' }]
  for (const [id, newBots, teammates] of [['t2', '기존 화분 조사 봇에게 맡겨줘', ['화분 조사']], ['t3', '화분 조사와 별개로 봇 두 개', ['화분 조사']], ['t4', "two new bots apart from '화분 조사'", ['화분 조사']], ['t5', '화분 조사랑 거름 담당에게', ['화분 조사', '거름 담당']]] as const) {
    const { task, out } = await call(id, newBots, rows)
    expect(out.started, newBots).toEqual([])
    expect(out.refused, newBots).toEqual([{ reason: 'newBots-holds-a-teammate-and-no-row-names-anyone', teammates, forTheirWork: 'their name as who on that row', forANewBot: 'a new name as who on that row' }])
    expect(task.team, newBots).toBeUndefined()
    expect((await loadBots(d.paths)).map(bot => bot.id).sort(), newBots).toEqual(before)
  }
  const apart = await call('ta', '화분 조사와 별개로 봇 두 개', [{ who: '어항 살핌', covers: '어항 물갈이 때' }, { who: '연필 살핌', covers: '연필 깎는 법' }])
  expect(apart.out.started).toEqual([{ who: '어항 살핌', part: '어항 물갈이 때' }, { who: '연필 살핌', part: '연필 깎는 법' }])
  expect(apart.out.addedToTeam).toEqual(['어항 살핌', '연필 살핌'])
  expect(apart.task.team!.members.some(m => m.botId === before.find(id => id === m.botId))).toBe(false)
  const on = await call('tb', '기존 화분 조사 봇에게 맡겨줘', [{ who: '화분 조사', covers: '몬스테라 분갈이 때' }, { who: '화분 조사', covers: '몬스테라 비료' }])
  expect(on.out.started).toEqual([{ who: '화분 조사', part: '몬스테라 분갈이 때, 몬스테라 비료' }])
  expect(on.out.addedToTeam).toBeUndefined()
  for (const [id, newBots] of [['tc', '화분 조사'], ['td', ' 화분  조사 ']] as const) {
    const exact = await call(id, newBots, [{ covers: '몬스테라 가지치기' }, { covers: '몬스테라 지지대' }])
    expect(exact.out.started, newBots).toEqual([{ who: '화분 조사', part: '몬스테라 가지치기, 몬스테라 지지대' }])
    expect(exact.out.addedToTeam, newBots).toBeUndefined()
  }
  expect((await call('te', '화분', [{ covers: '분갈이 흙 섞는 비율' }])).out.started).toEqual([{ who: '화분', part: '분갈이 흙 섞는 비율' }])
  expect((await call('t6', '화분 조사처럼 하나 더', [{ who: '화분 조사', covers: '몬스테라 잎 닦기' }, { covers: '고무나무 물 주기' }])).out.started).toEqual([{ who: '화분 조사', part: '몬스테라 잎 닦기' }, { who: '고무나무 물 주기', part: '고무나무 물 주기' }])
  expect((await call('t7', '봇 하나', [{ covers: '스투키 물 주기' }])).out.addedToTeam).toEqual(['스투키 물 주기'])
  expect((await call('t8', 'none', [{ covers: '산세베리아 물 주기' }])).out.addedToTeam).toBeUndefined()
})

test('rows of one call that name one teammate are one part for that teammate with every row\'s words, a row that repeats one of them is refused alone, and a later row for that bot is a second part of its own', async () => {
  const d = await desk()
  await d.assign(job('t1', d.lead, '마당 꾸미기 봇 하나 만들어서 살펴줘'), [{ who: '마당 조사', covers: '잔디 고르기', brief: '마당에 깔 잔디 종류를 알아봐줘' }])
  const next = job('t2', d.lead, '거기서 물 주는 법이랑 깎는 때도 이어서 봐줘')
  const out = await d.assign(next, [{ who: '마당 조사', covers: '물 주기', brief: '잔디 물 주는 간격', want: 2 }, { who: '마당 조사', covers: '깎는 때', brief: '잔디를 언제 깎는지', want: 1 }, { who: '마당 조사', covers: '물 주기', brief: '잔디 물 주는 간격' }])
  expect(out.started).toEqual([{ who: '마당 조사', part: '물 주기, 깎는 때' }])
  expect(out.refused).toEqual([{ who: '마당 조사', part: '물 주기', reason: 'same-part', owner: '마당 조사' }])
  expect(next.team!.members.map(m => [m.role, m.title, m.brief, m.want])).toEqual([['마당 조사', '물 주기, 깎는 때', '물 주기\n잔디 물 주는 간격\n깎는 때\n잔디를 언제 깎는지', 3]])
  expect((await loadBots(d.paths)).map(bot => bot.name).sort()).toEqual(['마당 조사', '바다'])
  expect((await d.assign(next, [{ who: '마당 조사', covers: '비료', brief: '잔디 비료' }])).started).toEqual([{ who: '마당 조사', part: '비료' }])
  expect(next.team!.members.map(m => [m.role, m.title])).toEqual([['마당 조사', '물 주기, 깎는 때'], ['마당 조사', '비료']])
})

test('rows of one call for one teammate, and rows of a teammate a hand-over names, keep every row\'s words to the last one however long they are together', async () => {
  const d = await desk(), long = (word: string, end: string): string => `${`${word} `.repeat(280)}${end}`
  await teamTool(d.paths, () => undefined).run({ add: [{ name: '텃밭 조사', role: '텃밭' }, { name: '온실 조사', role: '온실' }, { name: '씨앗 조사', role: '씨앗' }] }, { task: '' })
  const beds = job('t1', d.lead, '텃밭 일 한 봇한테 모아서 봐줘'), rows = [long('상추', '솎는 때까지'), long('당근', '북 주는 깊이까지'), long('고추', '지지대 높이까지')]
  expect(rows.every(row => row.length > 800 && row.length <= 1500)).toBe(true)
  await d.assign(beds, rows.map((brief, at) => ({ who: '텃밭 조사', covers: `이랑 ${at + 1}`, brief })))
  expect(beds.team!.members.map(m => m.brief)).toEqual([rows.map((brief, at) => `이랑 ${at + 1}\n${brief}`).join('\n')])
  const glass = job('t2', d.lead, '온실 일 봐주고 씨앗 봇한테 넘겨줘'), own = [long('환기', '창 여는 시각까지'), long('차광', '막 걷는 달까지')], handed = long('모종', '옮겨 심는 간격까지')
  const host: AssignHost = { change: async work => work(glass, [glass]), release: async () => undefined, later: async () => undefined, ...peerEnds(d.paths, glass), said: () => glass.goal, job: () => ({ change: async () => undefined, later: async () => undefined }), running: async () => [] }
  await assignTool(d.paths, host, () => undefined).run({ ask: glass.goal, parts: [{ who: '온실 조사', covers: '온실 온도' }, ...own.map((brief, at) => ({ who: '씨앗 조사', covers: `씨앗 ${at + 1}`, brief }))], then: { who: '씨앗 조사', brief: handed } }, { task: '' })
  const next = glass.team!.members.find(m => m.then)!.then!
  expect(next.own!.brief).toBe(own.join('\n'))
  expect(next.brief).toBe([...own, handed].join('\n'))
})

test('rows of one call for one teammate that each give their own dates keep every window: the part is told each row\'s dates, an item dated between two windows is refused, and a row with no dates beside a dated one leaves the dates in the words', async () => {
  const d = await desk(), fairs = job('t1', d.lead, '도예 장터 일정 한 봇한테 모아서 알아봐줘')
  await teamTool(d.paths, () => undefined).run({ add: [{ name: '장터 조사', role: '장터' }, { name: '전시 조사', role: '전시' }, { name: '체험 조사', role: '체험' }] }, { task: '' })
  const spring = { from: '2027-03-01', to: '2027-03-14' }, autumn = { from: '2027-10-04', to: '2027-10-17' }
  await d.assign(fairs, [{ who: '장터 조사', covers: '봄 장터', brief: '봄에 열리는 도예 장터', period: spring }, { who: '장터 조사', covers: '가을 장터', brief: '가을에 열리는 도예 장터', period: autumn }])
  const part = fairs.team!.members[0]!
  expect(part.period).toEqual({ ...spring, more: [autumn] })
  expect(part.brief).toBe('봄 장터\n봄에 열리는 도예 장터\nDates: 2027-03-01–2027-03-14.\n가을 장터\n가을에 열리는 도예 장터\nDates: 2027-10-04–2027-10-17.')
  expect(memberTask(part, fairs.goal)).toContain('Dates: 2027-03-01–2027-03-14, 2027-10-04–2027-10-17.')
  const got: unknown[] = [], tool = handBackTool(part, back => got.push(back))
  const hand = (date: string) => tool.run({ items: [{ text: '공방 거리 장터', sources: ['https://fair.example/pots'], date }], status: 'done' }, { task: '' }).then(JSON.parse)
  expect((await hand('2027-06-20')).reason).toContain('period')
  expect(await hand('2027-10-10')).toMatchObject({ accepted: true })
  expect(await hand('2027-03-02')).toMatchObject({ accepted: true })
  const same = job('t2', d.lead, '옹기 전시 한 봇한테 알아봐줘')
  await d.assign(same, [{ who: '전시 조사', covers: '서울 전시', brief: '서울 옹기 전시', period: spring }, { who: '전시 조사', covers: '부산 전시', brief: '부산 옹기 전시', period: spring }])
  expect([same.team!.members[0]!.period, same.team!.members[0]!.brief]).toEqual([spring, '서울 전시\n서울 옹기 전시\n부산 전시\n부산 옹기 전시'])
  const mixed = job('t3', d.lead, '가마 체험 한 봇한테 알아봐줘')
  await d.assign(mixed, [{ who: '체험 조사', covers: '체험 행사', brief: '가마에 불 때는 날', period: autumn }, { who: '체험 조사', covers: '가는 길', brief: '공방까지 버스 노선' }])
  expect([mixed.team!.members[0]!.period, mixed.team!.members[0]!.brief]).toEqual([undefined, '체험 행사\n가마에 불 때는 날\nDates: 2027-10-04–2027-10-17.\n가는 길\n공방까지 버스 노선'])
})

test('a new name or label whose short form is the name of a bot the person already has makes a bot of its own under the whole of it, the label a bot was made for is still that bot\'s, and a removed bot is not brought back by a short form', async () => {
  const d = await desk(), team = teamTool(d.paths, () => undefined), ids = async (): Promise<string[]> => (await loadBots(d.paths)).map(bot => bot.id)
  const call = async (id: string, goal: string, parts: Record<string, unknown>[]): Promise<Facts> => {
    const task = job(id, d.lead, goal), host: AssignHost = { change: async work => work(task, [task]), release: async () => undefined, later: async () => undefined, running: async () => [], ...peerEnds(d.paths, task), said: () => goal, job: () => ({ change: async () => undefined, later: async () => undefined }) }
    return JSON.parse(await assignTool(d.paths, host, () => undefined).run({ ask: goal, newBots: 'a bot each', parts }, { task: '' }) as string) as Facts
  }
  await team.run({ add: [{ name: 'abcdefghijklmnopqrst', role: '뜨개질 담당' }, { name: '화분 분갈이 하는 때 말고 어항 물', role: '화분 담당' }] }, { task: '' })
  const before = await ids()
  const named = await call('t1', '새로 두 가지 알아봐줘', [{ who: 'abcdefghijklmnopqrst Beta', covers: '자전거 바퀴 바람 넣는 법', brief: '자전거 바퀴에 바람 넣는 법을 알아봐줘' }, { covers: '화분 분갈이 하는 때 말고 어항 물 가는 주기', brief: '어항 물을 얼마 만에 가는지 알아봐줘' }])
  expect(named.started.map(one => one.who)).toEqual(['abcdefghijklmnopqrst Beta', '화분 분갈이 하는 때 말고 어항 물 가는 주기'])
  const after = await loadBots(d.paths)
  expect(after.filter(bot => !before.includes(bot.id)).map(bot => bot.madeFor?.covers)).toEqual(['자전거 바퀴 바람 넣는 법', '화분 분갈이 하는 때 말고 어항 물 가는 주기'])
  expect(after.filter(bot => before.includes(bot.id)).every(bot => !bot.madeFor)).toBe(true)
  const label = '매실청 담그는 법, 설탕 비율과 숙성 기간'
  expect((await call('t2', '매실청 알아봐줘', [{ covers: label, brief: '매실청 담그는 법을 알아봐줘' }])).started).toEqual([{ who: '매실청 담그는 법', part: label }])
  const made = (await d.named('매실청 담그는 법'))!, count = (await ids()).length
  expect((await call('t3', '매실청 더 알아봐줘', [{ covers: label, brief: '매실청 숙성 기간을 더 알아봐줘' }])).started).toEqual([{ who: '매실청 담그는 법', part: label }])
  expect((await call('t4', '매실청 선물도 알아봐줘', [{ covers: '매실청 담그는 법, 선물용 병 고르기', brief: '선물용 병을 알아봐줘' }])).started).toEqual([{ who: '매실청 담그는 법, 선물용 병 고르기', part: '매실청 담그는 법, 선물용 병 고르기' }])
  expect((await ids()).length).toBe(count + 1)
  await team.run({ remove: ['abcdefghijklmnopqrst'] }, { task: '' })
  const gone = await call('t5', '하나 더 알아봐줘', [{ who: 'abcdefghijklmnopqrst Gamma', covers: '연필 깎는 법', brief: '연필 깎는 법을 알아봐줘' }])
  expect(gone.started.map(one => one.who)).toEqual(['abcdefghijklmnopqrst Gamma'])
  expect((await loadBots(d.paths)).some(bot => bot.name === 'abcdefghijklmnopqrst')).toBe(false)
  expect((await d.named('매실청 담그는 법'))!.id).toBe(made.id)
})
