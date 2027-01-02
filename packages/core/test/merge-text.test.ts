import { describe, expect, it } from 'vitest'
import { HANDED_BACK, promptFor } from '../src/prompt.js'
import { ITEM_TABLE, LIST_TABLE, RESULT_TABLE, wholeResult } from '../src/job-ledger.js'
import { ANSWER_NOW } from '../src/agent-session.js'
import { appTurn, continuationPrompt, type DelegatedTask, type TeamMember } from '../src/delegated-tasks.js'
import { assignTool, steerTool } from '../src/company-tools.js'
import { scheduleTool } from '../src/schedule-tools.js'
import type { VaultPaths } from '../src/vault.js'

const part = (id: string, role: string, rest: Partial<TeamMember>): TeamMember => ({ id, parentId: null, depth: 1, role, brief: `${role} part`, botId: `bot-${id}`, background: true, state: 'done', sessionKey: id, hiredAt: '', ...rest })
const parts = [
  part('m1', '하람', { title: '전시', result: '시립미술관 겨울 기획전은 1월 9일에 열려요. https://museum.example/winter', sources: ['https://museum.example/winter'], review: { ok: true, note: 'auto' } }),
  part('m2', '이든', { title: '공연', state: 'working' }),
]
const task = { id: 't1', goal: '이번 겨울 시립 전시랑 공연 일정 모아줘', botId: 'b1', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { ask: '겨울 시립 전시와 공연 일정, 날짜와 링크', members: parts, hires: 2, maxHires: 8, maxDepth: 2, big: false } } as unknown as DelegatedTask
const host = {} as Parameters<typeof assignTool>[1]
const SCHEDULE = { list: async () => [], add: async () => { throw new Error('unused') }, remove: async () => false, rewrite: async () => undefined, change: async () => false }

describe('the merge turn and the team tools: one result text in both merge turns, facts in the hand-back, final descriptions', () => {
  it('every turn the app starts by itself tells the lead, right under its instruction and the row names of a result, to reply in the language the person writes in, not the note\'s', () => {
    for (const reason of ['limit', 'restart', 'answer', 'approved', 'report'] as const) for (const detail of ['', 'They approved the second press.']) {
      const lines = continuationPrompt(task, reason, detail).split('\n')
      expect(lines[1], reason).toBe(reason === 'report' ? 'Rows, each one\'s first cell as written here: 하람 (전시); 이든 (공연).' : appTurn(task.goal))
      expect(lines[reason === 'report' ? 2 : 1], reason).toBe(appTurn(task.goal))
      expect(lines.filter(line => line === appTurn(task.goal)), reason).toHaveLength(1)
    }
    expect(appTurn(task.goal)).toBe('The app wrote this; write every sentence for the person in Korean, whatever language the results are in.')
    expect(appTurn('Gather the winter exhibition dates')).toContain(' in English, ')
    expect(appTurn('')).toContain(' in their language, ')
  })

  it('a turn the app starts by itself describes what to say and never hands the lead English words to repeat: no quoted phrase, no sentence dictated in the first person', () => {
    const quoted = /(^|[\s(:])["'“‘][A-Za-z][^"'”’\n]*["'”’]/
    const dictated = /\b(say|tell|write|reply|answer)\b[^.;\n]{0,40}\bthat (you|we|i|it)('re| are| is| am)\b/i
    const texts = [appTurn(task.goal), HANDED_BACK, ANSWER_NOW, ...(['limit', 'restart', 'answer', 'approved', 'report'] as const).map(reason => continuationPrompt(task, reason))]
    for (const text of texts) {
      expect(text).not.toMatch(quoted)
      expect(text).not.toMatch(dictated)
    }
    expect('Say in one short sentence that you are back on it').toMatch(dictated)
    expect('Reply with "On it" first').toMatch(quoted)
  })

  it('a job whose every part was asked for a count of items gets a row per item, and a job with an uncounted part a row per part', () => {
    const counted = (want?: number): DelegatedTask => ({ ...task, goal: '동네 도예 공방 여덟 곳 찾아줘. 봇 둘이 나눠서', team: { ...task.team!, ask: '도예 공방 여덟 곳, 이름과 수업료', members: [part('m1', '가마 공방 1', { title: '강북 공방 네 곳', want: 4, result: '흙손 공방, 수업료 6만 원' }), part('m2', '가마 공방 2', { title: '강남 공방 네 곳', ...(want ? { want } : {}), result: '물레방, 수업료 7만 원' })] } })
    const first = continuationPrompt(counted(4), 'report').split('\n')[0]!
    expect(first).toBe(`${HANDED_BACK} ${ITEM_TABLE}`)
    expect(first).toContain('a row per item they handed back, each item in a row of its own: its first cell says who found it, as written in Rows, and nothing else; then what the item itself is called, in a column of its own')
    expect(first).not.toContain('a row per part')
    expect(continuationPrompt(counted(), 'report').split('\n')[0]).toBe(`${HANDED_BACK} ${RESULT_TABLE}`)
  })

  it('parts each asked for one item are a row per part: a count of one on every part asks for no list of items', () => {
    const single: DelegatedTask = { ...task, goal: '작업실 가마를 빌리는 쪽과 사는 쪽 중 어디가 덜 드는지', team: { ...task.team!, ask: '가마 대여와 구입 비용', members: [part('m1', '대여 담당', { title: '가마 대여 비용', want: 1, result: '월 12만 원' }), part('m2', '구입 담당', { title: '가마 구입 비용', want: 1, result: '본체 180만 원' })] } }
    expect(continuationPrompt(single, 'report').split('\n')[0]).toBe(`${HANDED_BACK} ${RESULT_TABLE}`)
  })

  it('one part asked for a count of items is a table with a row per item and no column for who found it; one part with no count has no table', () => {
    const alone = (want?: number): DelegatedTask => ({ ...task, goal: '주말에 갈 만한 온실 카페 네 곳', team: { ...task.team!, ask: '온실 카페 네 곳, 이름과 입장료', members: [part('m1', 'helper', { title: '온실 카페 네 곳', ...(want ? { want } : {}), result: '유리정원, 입장료 8천 원' })] } })
    const first = continuationPrompt(alone(4), 'report').split('\n')[0]!
    expect(first).toBe(`${HANDED_BACK} ${LIST_TABLE}`)
    expect(first).toContain('a row per item they handed back, each item in a row of its own: first what the item itself is called')
    expect(first).not.toContain('who found it')
    expect(continuationPrompt(alone(), 'report').split('\n')[0]).toBe(HANDED_BACK)
    expect(continuationPrompt(alone(1), 'report').split('\n')[0]).toBe(HANDED_BACK)
  })

  it('every item of a part holds the link of each page it cites, a page an earlier item of that part cited too', () => {
    const page = 'https://kiln.example/list', items = [{ text: '흙손 공방, 수업료 6만 원', sources: [page] }, { text: '물레방, 수업료 7만 원', sources: [page] }]
    const listed = continuationPrompt({ ...task, team: { ...task.team!, members: [part('m1', '하람', { title: '공방', want: 2, handBack: { items, status: 'done' } as TeamMember['handBack'] })] } }, 'report')
    expect(listed.split('\n').filter(line => line.includes(`](${page})`))).toHaveLength(2)
    const byPart = continuationPrompt({ ...task, team: { ...task.team!, members: [part('m1', '하람', { title: '공방', handBack: { items, status: 'done' } as TeamMember['handBack'] })] } }, 'report')
    expect(byPart.split('\n').filter(line => line.includes(`](${page})`))).toHaveLength(1)
    expect(byPart).toContain('물레방, 수업료 7만 원[1]')
  })

  it('a part whose result was handed on to the next bot is no row of a table: its line says who worked from it and that the result is what that bot made, with the first credited', () => {
    const chain = (second: Partial<TeamMember>): DelegatedTask => ({ ...task, goal: '하람이 동네 빵집 신메뉴 알아보고, 그걸로 이든이 시식 모임 안내문 써줘', team: { ...task.team!, ask: '빵집 신메뉴로 쓴 시식 모임 안내문', members: [
      part('m1', '하람', { title: '빵집 신메뉴', then: { botId: 'bot-m2', who: '이든', brief: '안내문' }, result: '밤 크림 식빵이 새로 나왔어요. https://bakery.example/new', sources: ['https://bakery.example/new'] }),
      part('m2', '이든', { title: '시식 모임 안내문', givenBy: { task: 't1', part: 'm1' }, ...second }),
    ] } })
    const done = continuationPrompt(chain({ result: '토요일 3시, 밤 크림 식빵 시식 모임에 오세요.' }), 'report')
    expect(done.split('\n')[0]).toBe(HANDED_BACK)
    expect(done).not.toContain('Rows, each one')
    expect(done.split('\n').filter(line => line.startsWith('- '))).toEqual(['- 하람 (빵집 신메뉴) [done], handed on to 이든 (시식 모임 안내문), who worked from it: that result is the result of both and the answer is what that bot wrote, all of it and never only a remark that it is written, so credit this part in a few words and do not tell it again:', '- 이든 (시식 모임 안내문) [done]:'])
    expect(done).toContain('밤 크림 식빵이 새로 나왔어요')
    expect(done).toContain('토요일 3시, 밤 크림 식빵 시식 모임에 오세요.')
    const done3 = chain({ result: '토요일 3시, 밤 크림 식빵 시식 모임에 오세요.' })
    done3.team!.members.push(part('m3', '소율', { title: '떡집 신메뉴', result: '우리 동네 떡집은 인절미가 새로 나왔어요.' }))
    const beside = continuationPrompt(done3, 'report')
    expect(beside.split('\n')[0]).toBe(`${HANDED_BACK} ${RESULT_TABLE}`)
    expect(beside.split('\n').filter(line => line.startsWith('- '))).toEqual(['- 하람 (빵집 신메뉴) [done]:', '- 이든 (시식 모임 안내문) [done]:', '- 소율 (떡집 신메뉴) [done]:'])
    const open = continuationPrompt(chain({ state: 'working' }), 'report')
    expect(open.split('\n')[0]).toBe(`${HANDED_BACK} ${RESULT_TABLE}`)
    expect(open.split('\n').filter(line => line.startsWith('- '))).toEqual(['- 하람 (빵집 신메뉴) [done]:', '- 이든 (시식 모임 안내문) [still working]'])
  })

  it('a text one bot wrote from another\'s findings is the job\'s result as it was written, every line and link of it; a list, a cut part, a later condition, a second result or another language goes to the result step', () => {
    const page = 'https://bakery.example/new', notice = '시식 모임 안내\n\n- 토요일 3시, 마을회관\n- 밤 크림 식빵 네 조각씩\n- 신청은 금요일까지'
    const wrote = (item: Partial<NonNullable<TeamMember['handBack']>['items'][number]> = {}, status: 'done' | 'partial' = 'done'): Partial<TeamMember> => ({ handBack: { status, items: [{ text: notice, sources: [page], titles: { [page]: '새로 나온 빵' }, ...item }] }, result: notice })
    const chain = (second: Partial<TeamMember>, more: TeamMember[] = [], told?: string[]): DelegatedTask => ({ ...task, goal: '하람이 동네 빵집 신메뉴 알아보고, 그걸로 이든이 시식 모임 안내문 써줘', team: { ...task.team!, ...(told ? { told } : {}), members: [
      part('m1', '하람', { title: '빵집 신메뉴', result: '밤 크림 식빵이 새로 나왔어요.' }),
      part('m2', '이든', { title: '시식 모임 안내문', givenBy: { task: 't1', part: 'm1' }, ...second }), ...more,
    ] } })
    expect(wholeResult(chain(wrote()))).toBe(`${notice}\n\n[새로 나온 빵](${page})`)
    expect(wholeResult(chain(wrote({ option: '밤 크림 식빵' })))).toBeUndefined()
    expect(wholeResult(chain(wrote({}, 'partial')))).toBeUndefined()
    expect(wholeResult(chain({ ...wrote(), state: 'working' }))).toBeUndefined()
    expect(wholeResult(chain(wrote({ text: 'Tasting on Saturday at three', sources: [] })))).toBeUndefined()
    expect(wholeResult(chain(wrote(), [], ['견과류는 빼고']))).toBeUndefined()
    expect(wholeResult(chain(wrote(), [part('m3', '소율', { title: '떡집 신메뉴', result: '인절미가 새로 나왔어요.' })]))).toBeUndefined()
    expect(wholeResult({ ...chain(wrote()), team: { ...task.team!, members: [part('m2', '이든', { title: '시식 모임 안내문', ...wrote() })] } })).toBeUndefined()
  })

  it('the merge turn opens with the one constant, and its result card says each part\'s state plainly', () => {
    const inReport = continuationPrompt(task, 'report')
    expect(inReport.split('\n')[0]).toBe(`${HANDED_BACK} ${RESULT_TABLE}`)
    expect(`${HANDED_BACK} ${RESULT_TABLE}`.length).toBe(757)
    expect(HANDED_BACK).toContain('not how it was made. Send it as one message with no blank line: the answer first')
    expect(inReport.split('\n').filter(line => line.startsWith('- '))).toEqual(['- 하람 (전시) [done]:', '- 이든 (공연) [still working]'])
    const failed = continuationPrompt({ ...task, team: { ...task.team!, members: [part('m3', '소라', { title: '축제', state: 'failed', result: 'Failed: it ended without an answer.' })] } }, 'report')
    expect(failed.split('\n').filter(line => line.startsWith('- '))).toEqual(['- 소라 (축제) [ended without a result: it hit an error; nobody is working on it]:'])
    expect(inReport).toContain('겨울 시립 전시와 공연 일정, 날짜와 링크')
  })

  it('assign, steer and schedule say what one call does and returns, at most 220, with no Korean and no other tool\'s name; schedule ends no turn', () => {
    const assign = assignTool({} as VaultPaths, host, () => undefined), steer = steerTool({} as VaultPaths, host, () => undefined)
    const duty = scheduleTool({ ...SCHEDULE, watchable: ['notifications'] }), plain = scheduleTool(SCHEDULE)
    expect([assign, steer, duty, plain].map(tool => tool.description.length)).toEqual([181, 127, 210, 210])
    for (const tool of [assign, steer, duty]) expect(tool.description).not.toMatch(/\p{Script=Hangul}|\b(?:assign|steer|schedule|stop)\b/u)
    expect(duty.closes).toBeUndefined()
    const args = assign.argsSchema as { properties: { ask: { description: string }; parts: { items: { properties: Record<string, { description: string }> } }; then: { properties: { after: { description: string } } } } }
    expect([args.properties.ask.description, ...['who', 'covers', 'brief', 'want', 'period', 'make'].map(name => args.properties.parts.items.properties[name]!.description), args.properties.then.properties.after.description]).toEqual([
      'Count, period, constraints, in their words.',
      'A teammate, or a bot they want: a new name, after its work. Else empty.',
      'A few words.',
      'Only what the ask lacks.',
      'Count asked.',
      'Only dated news and events, YYYY-MM-DD.',
      'Make or change a file, or act on a page.',
      'Whose; default first.',
    ])
  })

  it('the time of a routine says it comes with days or a date, and the days say how every day is given: a call for a daily routine that left the days out was refused', () => {
    const fields = (scheduleTool(SCHEDULE).argsSchema as { properties: Record<string, { description: string }> }).properties
    expect(fields['time']!.description).toBe('HH:MM, 24-hour, always with days or date.')
    expect(fields['days']!.description).toBe('0 Sunday to 6 Saturday; all seven for every day.')
  })

  it('a message with team words and one without build the same turn around the task: no host reader chooses a team text', () => {
    const turn = (task: string) => promptFor({ task, flags: { desktop: false } }).prompt.replace(`Task: ${task}`, '')
    expect(turn('도윤이랑 하람한테 나눠서 동네 도서관 휴관일 알아봐 줘')).toBe(turn('동네 도서관 휴관일 알아봐 줘'))
  })
})

it('hands the writer a comparison with a facts cell even when the ask names no columns', () => {
  const items = [{ option: 'Harbour', text: 'Day pass £24 | lunch included', sources: ['https://spa.example/day'] }]
  const member = part('m1', 'Spa', { want: 2, handBack: { items, gap: 'No weekend availability elsewhere.', status: 'partial' } })
  const prompt = continuationPrompt({ ...task, team: { ...task.team!, ask: 'Compare two spas', members: [member] } }, 'report')
  expect(prompt).toContain('| Option | Facts and prices | Sources |')
  expect(prompt).toContain('| Harbour | Day pass £24 \\| lunch included | [1:[spa.example](https://spa.example/day)] |')
  expect(prompt).toContain('\nNot found: No weekend availability elsewhere.')
})
