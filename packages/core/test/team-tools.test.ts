import { expect, test, vi } from 'vitest'
import { ALWAYS_ON_MENU, pickTools } from '../src/agent-prompt.js'
import { loadBotMemory, recordFacts } from '../src/bot-memory.js'
import { addBotTask, createBot, loadArchivedBots, loadBots, updateBot } from '../src/bots.js'
import { TEAM_MEMORY, teamContext, voiceOf, workOf } from '../src/company-tools.js'
import { enqueue } from '../src/bot-inbox.js'
import { addsWithWork, listsHandedOver, saidFirst, teamTool } from '../src/team-tools.js'
import { initVault } from '../src/vault.js'
import type { AgentTool } from '../src/agent-loop.js'
import { tmpVaultRoot } from './helpers.js'


const HANGUL = /[가-힣]/

async function team() {
  const paths = await initVault(await tmpVaultRoot('team-tools'), { git: false })
  const own = await updateBot(paths, (await createBot(paths, { name: '항구' })).id, { primary: true })
  await addBotTask(paths, own.id, { name: 'tides', goal: 'Sum up the tides', schedule: { days: [1, 2, 3, 4, 5], hour: 8, minute: 0 } })
  const before = (await loadBots(paths))[0]!.tasks
  const changed = vi.fn()
  const tool = teamTool(paths, changed)
  const run = async (args: Record<string, unknown>) => JSON.parse(await tool.run(args, { task: '' }) as string) as Record<string, unknown>
  const named = async (name: string) => (await loadBots(paths)).find(bot => bot.name === name)
  return { paths, own, before, changed, tool, run, named }
}

test('one call adds two plain teammates side by side and returns the change as facts with no sentence for the person', async () => {
  const { run, named, changed, own, before, tool } = await team()
  expect(tool.closes).toBeUndefined()
  expect(tool.description.length).toBeLessThanOrEqual(220)
  const out = await run({ add: [{ name: '하늘', role: '배편 시간표 담당' }, { name: '바다', role: '숙소 담당', how: '가격과 위치를 표로 비교한다' }] })
  expect(out).toEqual({ changed: true, added: [{ name: '하늘', role: '배편 시간표 담당' }, { name: '바다', role: '숙소 담당' }] })
  expect(JSON.stringify(Object.keys(out))).not.toMatch(HANGUL)
  expect(await named('하늘')).toMatchObject({ label: '배편 시간표 담당' })
  expect(workOf((await named('하늘'))!.purpose)).toBe('배편 시간표 담당')
  expect(workOf((await named('바다'))!.purpose)).toBe('가격과 위치를 표로 비교한다')
  expect(voiceOf((await named('하늘'))!)).toBeUndefined()
  expect(voiceOf((await named('바다'))!)).toBeUndefined()
  expect((await named('하늘'))!.primary).toBeUndefined()
  expect((await named('항구'))!.tasks).toEqual(before)
  expect(own.primary).toBe(true)
  expect(changed).toHaveBeenCalledTimes(1)
})

test('a rename row that would change nothing is refused with what each field holds, and the team stays as it was', async () => {
  const { run, named } = await team()
  await run({ add: [{ name: '보리', role: '화분 물주기 담당' }] })
  const refused = { changed: false, refused: [{ who: '보리', reason: 'Nothing would change: name holds the new name, role, how or voice the new value.' }], onTeam: ['보리'] }
  expect(await run({ rename: [{ who: '보리' }] })).toEqual(refused)
  expect(await run({ rename: [{ who: '보리', to: '새싹' }] })).toEqual(refused)
  expect(await run({ rename: [{ who: '보리', name: '보리', role: '화분 물주기 담당' }] })).toEqual(refused)
  expect(await run({ rename: [{ who: '보리', how: '아침마다 흙을 만져 보고 준다', newName: '새싹' }] })).toEqual({ changed: true, changedTeammates: [{ name: '보리', how: true }] })
  expect((await named('보리'))!.label).toBe('화분 물주기 담당')
  expect(await run({ rename: [{ who: '보리', name: '새싹' }] })).toEqual({ changed: true, changedTeammates: [{ was: '보리', name: '새싹' }] })
})

test('a rename keeps the teammate, their memory and their way of speaking; a removed teammate is kept and comes back whole', async () => {
  const { paths, run, named } = await team()
  await run({ add: [{ name: '하늘', role: '배편 시간표 담당' }] })
  const haneul = (await named('하늘'))!
  await recordFacts(paths, haneul.id, ['목포 배편은 아침 7시가 첫 배'])
  expect(await run({ rename: [{ who: '하늘', name: '노을', how: '짧게 핵심만 말한다' }] })).toEqual({ changed: true, changedTeammates: [{ was: '하늘', name: '노을', how: true }] })
  const dusk = (await named('노을'))!
  expect(dusk.id).toBe(haneul.id)
  expect(workOf(dusk.purpose)).toBe('짧게 핵심만 말한다')
  expect(voiceOf(dusk)).toBe(voiceOf(haneul))
  expect((await loadBotMemory(paths, haneul.id)).facts.map(f => f.text).join('\n')).toContain('7시')
  expect(await run({ remove: ['노을'] })).toEqual({ changed: true, removed: ['노을'] })
  expect(await named('노을')).toBeUndefined()
  expect((await loadArchivedBots(paths)).map(bot => bot.id)).toContain(haneul.id)
  expect(await run({ restore: ['노을'] })).toEqual({ changed: true, restored: ['노을'] })
  expect((await named('노을'))!.id).toBe(haneul.id)
  expect(await run({ remove: ['노을'] })).toEqual({ changed: true, removed: ['노을'] })
  expect(await run({ add: [{ name: '노을', role: '날씨 담당' }] })).toEqual({ changed: true, added: [{ name: '노을', role: '날씨 담당', cameBack: true }] })
  expect(await named('노을')).toMatchObject({ id: haneul.id, label: '날씨 담당' })
})

test('a taken name, an unknown name and the person\'s own bot are refused as facts and nothing changes', async () => {
  const { paths, run, named, changed } = await team()
  await run({ add: [{ name: '하늘', role: '배편 시간표 담당' }] })
  changed.mockClear()
  const before = await loadBots(paths)
  const out = await run({ add: [{ name: '하늘', role: '날씨 담당' }, { name: '구름', role: '지도 담당' }], rename: [{ who: '별', name: '달' }], remove: ['항구'] })
  expect(out['changed']).toBe(false)
  expect((out['refused'] as { who: string; reason: string }[]).map(one => one.who).sort()).toEqual(['별', '하늘', '항구'].sort())
  expect((out['refused'] as { reason: string }[]).every(one => !HANGUL.test(one.reason))).toBe(true)
  expect(await named('구름')).toBeUndefined()
  expect(await loadBots(paths)).toEqual(before)
  expect(changed).not.toHaveBeenCalled()
  expect(Object.keys(await run({}))).toEqual(['team'])
  expect(await loadBots(paths)).toEqual(before)
  expect(changed).not.toHaveBeenCalled()
})

test('the text-step fallback menu keeps no roster tool always on, so its extra tools shrink by the one new_bot took', () => {
  const tools = ['search_memory', 'read_note', 'find_procedure', 'open_skill', 'propose_note', 'search_web', 'schedule', 'team']
    .map(name => ({ name, effect: 'read' as const, description: name, argsSchema: { type: 'object' }, run: async () => '' }))
  expect(ALWAYS_ON_MENU).not.toContain('team')
  expect(ALWAYS_ON_MENU).not.toContain('new_bot')
  expect(pickTools(tools, []).map(t => t.name)).toEqual(['search_memory', 'search_web', 'open_skill', 'find_procedure', 'read_note'])
})

test('how a teammate speaks is its own argument: changing it keeps their work, and changing their work keeps their voice', async () => {
  const { run, named } = await team()
  await run({ add: [{ name: '등대', role: '야간 운항 담당', how: '결항 공지를 먼저 확인한다' }] })
  expect(await run({ rename: [{ who: '등대', voice: '느긋하고 다정하게' }] })).toEqual({ changed: true, changedTeammates: [{ name: '등대', voice: true }] })
  const calm = (await named('등대'))!
  expect(voiceOf(calm)).toBe('느긋하고 다정하게')
  expect(workOf(calm.purpose)).toBe('결항 공지를 먼저 확인한다')
  await run({ rename: [{ who: '등대', how: '운항 시간표를 표로 정리한다' }] })
  const after = (await named('등대'))!
  expect(voiceOf(after)).toBe('느긋하고 다정하게')
  expect(workOf(after.purpose)).toBe('운항 시간표를 표로 정리한다')
  await run({ add: [{ name: '파도', role: '날씨 담당', voice: '짧고 또렷하게' }] })
  expect(voiceOf((await named('파도'))!)).toBe('짧고 또렷하게')
})

test('a busy fortnight: done lists every finished job between the two days asked, however many, by the local day it finished, and none outside them', async () => {
  const { paths, run } = await team()
  await run({ add: [{ name: '노을', role: '도서관 담당' }, { name: '등대', role: '자전거 담당' }] })
  const subjects = ['시립 도서관 휴관일', '자전거 대여소 요금', '구립 수영장 강습', '동네 서점 낭독회', '공원 야외 영화', '체육관 배드민턴 예약', '어린이 박물관 체험', '하천 산책로 공사', '주민센터 요가반', '전통시장 장날', '천문대 관측회', '도서관 북토크', '자전거 수리 교실', '마을 텃밭 분양']
  for (const [i, subject] of subjects.entries()) await recordFacts(paths, TEAM_MEMORY, [`${subject} 알아보기 → 찾았어요 (${i % 2 ? '등대' : '노을'}, 2027-03-${String(1 + (i % 7)).padStart(2, '0')})`], new Date(2027, 2, 1 + (i % 7), i % 7 ? 15 : 0, 20))
  await recordFacts(paths, TEAM_MEMORY, ['캠핑장 예약 알아보기 → 찾았어요 (노을, 2027-02-28)'], new Date(2027, 1, 28, 23, 50))
  await recordFacts(paths, TEAM_MEMORY, ['벚꽃 축제 알아보기 → 찾았어요 (등대, 2027-03-08)'], new Date(2027, 2, 8, 0, 10))
  const said = await run({ done: ['2027-03-01', '2027-03-07'] }) as { done: string[] }
  expect(said.done).toHaveLength(subjects.length)
  for (const subject of subjects) expect(said.done.some(line => line.startsWith(subject))).toBe(true)
  expect(said.done.join('\n')).not.toMatch(/캠핑장|벚꽃/)
  expect(Object.keys(said)).toEqual(['team', 'done'])
  expect((await run({ done: ['2027-04-01', '2027-04-30'] }))['done']).toEqual([])
})

test('an ordinary turn carries only who is on the team and what they are on now: a long record of finished jobs adds nothing to it', async () => {
  const { paths, run, own } = await team()
  await run({ add: [{ name: '파도', role: '날씨 담당' }] })
  const before = await teamContext(paths, own.id, [])
  for (let day = 1; day <= 20; day++) await recordFacts(paths, TEAM_MEMORY, [`${day}일 바람 예보 정리 → 정리했어요 (파도, 2027-05-${String(day).padStart(2, '0')})`], new Date(2027, 4, day, 12))
  expect(await teamContext(paths, own.id, [])).toBe(before)
  expect(before).toBe('Your team:\n- 파도 (날씨 담당).')
  expect((await run({ done: ['2027-05-01', '2027-05-31'] }) as { done: string[] }).done).toHaveLength(20)
})

test('what the person once told a teammate about their way of working stays readable later, though the turn itself carries only names and roles', async () => {
  const { paths, run, own, changed } = await team()
  await run({ add: [{ name: '윤슬', role: '항공권 담당', how: '출발 시각이 이른 편부터 세 개를 비교한다', voice: '느리고 꼼꼼하게' }, { name: '모래', role: '렌터카 담당' }] })
  await run({ rename: [{ who: '모래', how: '보험 포함 가격만 본다' }] })
  changed.mockClear()
  const context = await teamContext(paths, own.id, [])
  expect(context).not.toContain('출발 시각')
  expect(context).not.toContain('보험 포함')
  const read = await run({})
  expect(read).toEqual({ team: [
    { name: '윤슬', role: '항공권 담당', how: '출발 시각이 이른 편부터 세 개를 비교한다', voice: '느리고 꼼꼼하게' },
    { name: '모래', role: '렌터카 담당', how: '보험 포함 가격만 본다', voice: voiceOf((await loadBots(paths)).find(bot => bot.name === '모래')!) },
  ] })
  expect(JSON.stringify(read)).not.toContain('항구')
  expect(changed).not.toHaveBeenCalled()
})

test('link, unlink and links set who may ask whom by name or role, as facts, and removing a teammate drops the rules naming them', async () => {
  const { run, named, paths } = await team()
  await run({ add: [{ name: '제빵', role: '빵 굽는 담당' }, { name: '배달', role: '배송 담당' }, { name: '꽃집', role: '배송 담당' }] })
  const baker = (await named('제빵'))!.id, courier = (await named('배달'))!.id
  const linked = await run({ link: [{ from: '제빵', to: '배달', hours: { from: 9, to: 18 } }, { from: '배송 담당', to: '제빵', approve: true }] })
  expect(linked).toEqual({ changed: true, linked: [{ from: '제빵', to: '배달', hours: { from: 9, to: 18 } }, { from: '배송 담당', to: '제빵', approve: true }] })
  expect(JSON.stringify(Object.keys(linked))).not.toMatch(HANGUL)
  const { readLinks, changeLinks } = await import('../src/staff-link-policy.js')
  expect((await readLinks(paths)).rules).toEqual([{ from: baker, to: courier, hours: { from: 9, to: 18 } }, { from: '배송 담당', to: baker, approve: true }])
  await changeLinks(paths, links => { links.log.push({ at: new Date().toISOString(), from: baker, to: courier, outcome: 'blocked', reason: 'outside hours' }) })
  const read = await run({ links: true })
  expect(read['links']).toEqual([{ from: '제빵', to: '배달', hours: { from: 9, to: 18 } }, { from: '배송 담당', to: '제빵', approve: true }])
  expect(read['exchanges']).toEqual([expect.objectContaining({ from: '제빵', to: '배달', outcome: 'blocked', reason: 'outside hours' })])
  expect(await run({ link: [{ from: '제빵', to: '배달', perHour: 2 }] })).toMatchObject({ changed: true })
  expect((await readLinks(paths)).rules).toEqual([{ from: '배송 담당', to: baker, approve: true }, { from: baker, to: courier, perHour: 2 }])
  expect(await run({ unlink: [{ from: '배송 담당', to: '제빵' }] })).toEqual({ changed: true, unlinked: [{ from: '배송 담당', to: '제빵' }] })
  expect(await run({ unlink: [{ from: '배송 담당', to: '제빵' }] })).toMatchObject({ changed: false, refused: [{ who: '배송 담당', reason: 'No such rule.' }] })
  expect(await run({ link: [{ from: '제빵', to: '우체국' }] })).toMatchObject({ changed: false, refused: [{ who: '우체국', reason: 'No teammate or role by that name.' }] })
  expect(await run({ link: [{ from: '항구', to: '제빵' }] })).toMatchObject({ changed: false, refused: [{ who: '항구' }] })
  expect(await run({ link: [{ from: '제빵', to: '꽃집', hours: { from: 9, to: 9 } }] })).toMatchObject({ changed: false })
  expect((await readLinks(paths)).rules).toEqual([{ from: baker, to: courier, perHour: 2 }])
  expect(await run({ remove: ['배달'] })).toEqual({ changed: true, removed: ['배달'] })
  expect((await readLinks(paths)).rules).toEqual([])
})

test('a rule can name a teammate added in the same call', async () => {
  const { run, named, paths } = await team()
  expect(await run({ add: [{ name: '제빵', role: '빵 굽는 담당' }, { name: '배달', role: '배송 담당' }], link: [{ from: '제빵', to: '배송 담당' }] })).toMatchObject({ changed: true, linked: [{ from: '제빵', to: '배송 담당' }] })
  const { readLinks } = await import('../src/staff-link-policy.js')
  expect((await readLinks(paths)).rules).toEqual([{ from: (await named('제빵'))!.id, to: '배송 담당' }])
})

test('an add with nothing to hand over returns only who was added, with no hand-over field, whatever how-they-work text came with it', async () => {
  const { run } = await team()
  const out = await run({ add: [{ name: '보리', role: '전시 일정 담당', how: '내달 부산 전시 일정을 찾아 날짜순으로 정리한다' }] }) as { added: Record<string, unknown>[] }
  expect(out.added).toEqual([{ name: '보리', role: '전시 일정 담당' }])
  expect(JSON.stringify(out)).not.toMatch(/hand|work/)
})

test('a whole job given as a new teammate\'s role adds them with their name as the role and nothing refused, while a rename to a whole job is refused with the reason', async () => {
  const { run, named } = await team()
  const added = await run({ add: [{ name: '구름', role: '강릉 안목해변 근처 카페 다섯 곳 영업시간 확인' }, { name: '들판', role: '꽃시장 담당' }] })
  expect(added).toMatchObject({ changed: true, added: [{ name: '구름', role: '구름' }, { name: '들판', role: '꽃시장 담당' }] })
  expect(added['refused']).toBeUndefined()
  expect(await named('구름')).toMatchObject({ label: '구름' })
  expect(await named('들판')).toMatchObject({ label: '꽃시장 담당' })
  const renamed = await run({ rename: [{ who: '들판', role: '양재 꽃시장 장미 도매가 매일 아침 정리' }] })
  expect(renamed).toMatchObject({ changed: false, refused: [{ who: '들판', reason: expect.stringMatching(/at most 4 words/) }] })
  expect((renamed['refused'] as { reason: string }[])[0]!.reason).not.toMatch(HANGUL)
  expect(await named('들판')).toMatchObject({ label: '꽃시장 담당' })
})

test('the lead is told each teammate\'s purpose clipped to a line, that a bot has no job when it has none, and how many items wait for each', async () => {
  const { paths, run, own, named } = await team()
  await run({ add: [{ name: '보리', role: '기차표 담당', how: `${'새벽 첫차부터 막차까지 좌석이 남은 열차만 고른다. '.repeat(6)}` }] })
  const blank = await createBot(paths, { name: '새 봇' })
  const bori = (await named('보리'))!
  for (const text of ['울산행 첫차', '포항행 막차']) await enqueue(paths, { botId: bori.id, kind: 'scheduled', text })
  const lead = await teamContext(paths, own.id, [], true)
  const line = lead.split('\n').find(one => one.startsWith('- 보리'))!
  expect(line).toMatch(/^- 보리 \(기차표 담당\)\. Purpose: 새벽 첫차부터[^\n]*…\. Inbox: 2 waiting\.$/)
  expect(Array.from(/Purpose: (.*)\. Inbox/.exec(line)![1]!).length).toBeLessThanOrEqual(81)
  expect(lead).toMatch(new RegExp(`^- ${blank.name}\\.$`, 'm'))
  expect(await teamContext(paths, own.id, [])).not.toMatch(/Purpose|Inbox/)
})

test('the team tool is offered for changing the team and sends work asked now to assign, so making teammates is not a step in front of handing work out', async () => {
  const paths = await initVault(await tmpVaultRoot('team-tool-offer'), { git: false })
  const { description } = teamTool(paths, () => {})
  expect(description.startsWith('Their team: add,')).toBe(true)
  expect(description).not.toMatch(/reads it/)
  expect(description.endsWith('Not for work asked now: assign adds a new teammate.')).toBe(true)
})

test('beside the hand-off tool, a teammate added with the part it starts on is handed to that tool in the same call, so nothing waits for a second step or a question; one added with no part is only added, and the part is never a field that must be filled', async () => {
  const paths = await initVault(await tmpVaultRoot('team-tool-now'), { git: false })
  const handed: Record<string, unknown>[] = []
  const assign: AgentTool = { name: 'assign', effect: 'act', description: '', argsSchema: { type: 'object' }, run: async args => { handed.push(args); return JSON.stringify({ started: (args['parts'] as { who: string }[]).map(part => ({ who: part.who })), added: (args['parts'] as { who: string }[]).map(part => ({ name: part.who })) }) } }
  const alone = teamTool(paths, () => {})
  expect(addsWithWork([alone], () => '')[0]).toBe(alone)
  const [team] = addsWithWork([alone, assign], () => '포구 세 곳 물때 알아봐줘')
  expect(alone.description).toBe(`${team!.description} Not for work asked now: assign adds a new teammate.`)
  expect(JSON.stringify(team!.argsSchema)).toContain('"firstTask":{"type":"string","description":"A task their message gives this bot to do right now. Making the bot is no task: then empty."}')
  expect(JSON.stringify(team!.argsSchema)).toContain('"required":["name","role"]')
  expect(JSON.stringify(alone.argsSchema)).not.toContain('"firstTask"')
  const empty = JSON.parse(await team!.run({ add: [], rename: [], done: [] }, { task: '' }) as string) as Record<string, unknown>
  expect(empty['team']).toEqual([])
  expect(empty['nobody'], 'a team with nobody on it is told as no obstacle').toMatch(/holds no work up.*already their yes/)
  const out = JSON.parse(await team!.run({ add: [{ name: '갯바위', role: '물때 담당', firstTask: '동쪽 포구 물때' }, { name: '등대', role: '물때 담당', firstTask: '서쪽 포구 물때' }, { name: '부표', role: '날씨 담당' }] }, { task: '' }) as string) as { started: { who: string }[]; added: { name: string }[] }
  expect(handed).toEqual([{ ask: '포구 세 곳 물때 알아봐줘', parts: [{ who: '갯바위', covers: '동쪽 포구 물때' }, { who: '등대', covers: '서쪽 포구 물때' }] }])
  expect(out.started.map(one => one.who)).toEqual(['갯바위', '등대'])
  expect(out.added.map(one => one.name)).toEqual(['부표', '갯바위', '등대'])
  expect((await loadBots(paths)).map(bot => bot.name)).toEqual(['부표'])
  handed.length = 0
  const LONG = '다음 달 동쪽 포구의 물때와 배 뜨는 시각, 바람, 파도 높이, 쉬는 날을 찾아 표로 정리하기'
  await team!.run({ add: [{ name: '썰물', role: '물때 담당', firstTask: LONG }] }, { task: '' })
  expect(handed.at(-1)!.parts, 'a first task longer than a label reaches assign whole, which cuts its label at a word and keeps the rest as the brief').toEqual([{ who: '썰물', covers: LONG }])
  handed.length = 0
  await team!.run({ add: [{ name: '닻', role: '장비 담당' }, { name: '돛', role: '일지 담당', firstTask: ' ' }] }, { task: '' })
  expect(JSON.parse(await team!.run({}, { task: '' }) as string)).not.toHaveProperty('nobody')
  expect(handed).toEqual([])
})

test('a field a model fills with nothing asks for nothing: an empty avatar list or a rename row with every field blank does not refuse the teammates added in the same call', async () => {
  const { run, named } = await team()
  const out = await run({ add: [{ name: '꽃집 포장', role: '포장 담당' }, { name: '꽃집 배달', role: '배달 담당' }], rename: [{ who: '', name: '', role: '' }], remove: [], avatar: [] })
  expect(out['refused']).toBeUndefined()
  expect((out['added'] as { name: string }[]).map(one => one.name)).toEqual(['꽃집 포장', '꽃집 배달'])
  expect(await named('꽃집 배달')).toBeTruthy()
  expect((await run({ add: [{ name: '꽃집 장부', role: '장부 담당' }], avatar: ['', ''] }))['changed']).toBe(true)
  expect((await run({ rename: [{ who: '', name: '새 이름' }] }))['refused']).toEqual([{ who: '', reason: 'No teammate by that name.' }])
  expect((await run({ avatar: ['없는 봇', 'none'] }))['refused']).toEqual([{ who: '없는 봇', reason: 'No teammate by that name.' }])
})

test('whether an added bot has work for now is the field alone: code compares its words with nothing, so a filled one starts and a blank one adds', async () => {
  const paths = await initVault(await tmpVaultRoot('team-tool-now-role'), { git: false })
  const handed: Record<string, unknown>[] = []
  const assign: AgentTool = { name: 'assign', effect: 'act', description: '', argsSchema: { type: 'object' }, run: async args => { handed.push(args); return JSON.stringify({ started: (args['parts'] as { who: string }[]).map(part => ({ who: part.who })) }) } }
  const [tool] = addsWithWork([teamTool(paths, () => {}), assign], () => '꽃집 봇 둘 만들고 포장봇은 리본 재고부터 세어 줘')
  const out = JSON.parse(await tool!.run({ add: [{ name: '포장봇', role: '리본 재고 세기', firstTask: '리본 재고 세기' }, { name: '배달봇', role: '배달 담당', how: '배달 경로를 짜요.', firstTask: '  ' }] }, { task: '' }) as string) as { added: { name: string }[]; started: { who: string }[] }
  expect(handed).toEqual([{ ask: '꽃집 봇 둘 만들고 포장봇은 리본 재고부터 세어 줘', parts: [{ who: '포장봇', covers: '리본 재고 세기' }] }])
  expect(out.started).toEqual([{ who: '포장봇' }])
  expect(out.added.map(one => one.name)).toEqual(['배달봇'])
})

test('the call that makes bots and starts their work opens with what the bot does now: the sentence is the call\'s first field, it is shown only once the call being written holds work for someone, it reaches the hand-off as the words the person was told, and a call that only adds shows none', async () => {
  const paths = await initVault(await tmpVaultRoot('team-tool-say'), { git: false })
  const handed: { args: Record<string, unknown>; say: string | undefined }[] = []
  const assign: AgentTool = { name: 'assign', effect: 'act', description: '', argsSchema: { type: 'object' }, run: async (args, context) => { handed.push({ args, say: context.say }); return JSON.stringify({ started: [{ who: '모종삽' }] }) } }
  const [team] = addsWithWork([teamTool(paths, () => {}), assign], () => '텃밭 두 군데 흙 상태 봐줘')
  const schema = team!.argsSchema as { required: string[]; properties: Record<string, unknown> }
  expect(schema.required).toEqual(['say'])
  expect(Object.keys(schema.properties)[0]).toBe('say')
  await team!.run({ say: ' 모종삽한테 앞밭 흙부터 보게 할게요. ', add: [{ name: '모종삽', role: '흙 담당', firstTask: '앞밭 흙 상태' }] }, { task: '' })
  expect(handed).toEqual([{ args: { ask: '텃밭 두 군데 흙 상태 봐줘', parts: [{ who: '모종삽', covers: '앞밭 흙 상태' }] }, say: '모종삽한테 앞밭 흙부터 보게 할게요.' }])
  const added = JSON.parse(await team!.run({ say: '물뿌리개를 팀에 넣을게요.', add: [{ name: '물뿌리개', role: '물 담당' }] }, { task: '' }) as string) as { added: { name: string }[] }
  expect(added.added.map(one => one.name)).toEqual(['물뿌리개'])
  expect(handed).toHaveLength(1)
  const opening = '{"say":"모종삽한테 앞밭 흙부터 보게 할게요.","add":[{"name":"모종삽","role":"흙 담당"'
  expect(saidFirst('team', opening), 'no work in the call yet: nothing is shown').toBeUndefined()
  expect(saidFirst('team', `${opening},"firstTask":"앞`)).toBe('모종삽한테 앞밭 흙부터 보게 할게요.')
  expect(saidFirst('team', '{"add":[{"name":"모종삽","firstTask":"앞'), 'a call with work and no sentence still counts as a hand-off').toBe('')
  expect(saidFirst('team', `${opening},"firstTask":""}]}`)).toBeUndefined()
})

test('a search for a list is a part only where work can be handed over: with no hand-off tool on the menu the search tool is untouched, and beside one a search for several things starts one counted part and is run only when that started nothing', async () => {
  const seen: Record<string, unknown>[] = [], handed: Record<string, unknown>[] = []
  let starts = true
  const search: AgentTool = { name: 'search_web', effect: 'read', description: '', argsSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }, run: async args => { seen.push(args); return 'rows' } }
  const assign: AgentTool = { name: 'assign', effect: 'act', description: '', argsSchema: { type: 'object' }, run: async args => { handed.push(args); return JSON.stringify({ started: starts ? [{ who: 'helper' }] : [] }) } }
  expect(listsHandedOver([search], () => false, () => '')[0]).toBe(search)
  let free = false
  const [counted] = listsHandedOver([search, assign], () => free, () => '동네 자전거 수리점 다섯 곳만')
  expect((counted!.argsSchema as { required: string[] }).required).toEqual(['query', 'listOf'])
  expect(JSON.parse(await counted!.run({ query: '자전거 수리점 다섯 곳', listOf: 5 }, { task: '' }) as string)).toEqual({ started: [{ who: 'helper' }] })
  expect(handed, 'the count is the message\'s, so the part covers the message and not the words of one search').toEqual([{ ask: '동네 자전거 수리점 다섯 곳만', newBots: 'none', parts: [{ covers: '동네 자전거 수리점 다섯 곳만', want: 5 }] }])
  expect(await counted!.run({ query: '자전거 바퀴 규격', listOf: 1 }, { task: '' })).toBe('rows')
  expect(await counted!.run({ query: '자전거 바퀴 규격' }, { task: '' })).toBe('rows')
  starts = false
  expect(await counted!.run({ query: '자전거 수리점 다섯 곳', listOf: 5 }, { task: '' })).toBe('rows')
  free = true
  expect(await counted!.run({ query: '자전거 수리점 다섯 곳', listOf: 5 }, { task: '' })).toBe('rows')
  expect(handed).toHaveLength(2)
  expect(seen).toEqual([{ query: '자전거 바퀴 규격' }, { query: '자전거 바퀴 규격' }, { query: '자전거 수리점 다섯 곳' }, { query: '자전거 수리점 다섯 곳' }])
})
