import { expect, test } from 'vitest'
import { jobChangeCalls, jobChangePrompt, jobChangeSchema, readJobChange } from '../src/job-change.js'
import type { DelegatedTask, TeamMember } from '../src/delegated-tasks.js'

const member = (id: string, more: object) => ({ id, role: 'helper', brief: `${id} brief`, background: true, state: 'working', parentId: null, depth: 1, sessionKey: id, hiredAt: '', ...more })
const job = { id: 't1', goal: '옥상 텃밭 준비물 세 가지 알아봐줘', botId: 'b1', state: 'waiting', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { ask: '준비물', told: ['배송되는 곳만'], hires: 4, maxHires: 8, maxDepth: 2, big: false, members: [
  member('m1', { title: '상토' }), member('m2', { role: '하람', botId: 'b2', title: '화분 가격' }), member('m3', { title: '지지대', state: 'done' }), member('m4', { title: '비료', state: 'released' }),
] } } as unknown as DelegatedTask

test('every part still on the job can be named, by its teammate or its label, one that handed back included and one already off left out', () => {
  expect((jobChangeSchema(job) as { properties: { off: { items: { enum: string[] } } } }).properties.off.items.enum).toEqual(['상토', '하람', '지지대'])
  const prompt = jobChangePrompt(job, { messages: ['지지대는 있어'], before: '세 가지를 찾아볼게요.', language: 'Korean' })
  for (const line of ['- 하람: 화분 가격', '- 배송되는 곳만', 'Last said to them: 세 가지를 찾아볼게요.', 'Their message: 지지대는 있어']) expect(prompt).toContain(line)
  expect(prompt).not.toContain('비료')
  expect(jobChangePrompt(job, { messages: ['삽도 봐줘', '아니다 삽은 됐어'], language: 'Korean' })).toContain('on one and the same item the later one counts:\n- 삽도 봐줘\n- 아니다 삽은 됐어\n')
})

const at = (now: DelegatedTask = job, more: { last?: DelegatedTask; apart?: boolean } = {}) => ({ first: job, last: job, now, apart: false, ...more })
const changed = (work: (members: TeamMember[]) => TeamMember[], told = job.team!.told!): DelegatedTask => ({ ...job, team: { ...job.team!, told, members: work(structuredClone(job.team!.members)) } })
const joined = (id: string, more: object): TeamMember => member(id, more) as unknown as TeamMember

test('a reading becomes calls on the parts by their ids: two parts off, one swapped, one more item, a condition, and nothing for a name that is no part', () => {
  const read = readJobChange({ off: ['상토', '지지대', '상토', '물뿌리개'], swap: [{ part: '하람', to: '텃밭 상자' }, { part: '없는 것', to: '삽' }], add: [{ name: ' 물조리개 봇 ', covers: ' 물조리개 가격 ' }, { name: '빈 줄', covers: ' ' }], condition: ' 오만 원 안쪽 ' }, job)
  expect(read).toEqual({ off: ['m1', 'm3'], swap: [{ part: 'm2', to: '텃밭 상자' }], add: [{ who: '물조리개 봇', covers: '물조리개 가격' }], condition: '오만 원 안쪽' })
  expect(jobChangeCalls(read, at())).toEqual([{ off: 'm1' }, { off: 'm3' }, { job: 'm2', replace: [{ covers: '텃밭 상자', brief: '텃밭 상자' }] }, { add: [{ who: '', covers: '물조리개 가격' }] }, { tell: '오만 원 안쪽' }])
})

test('a part named both as unwanted and as swapped is swapped, and an answer of another shape changes nothing', () => {
  expect(readJobChange({ off: ['상토'], swap: [{ part: '상토', to: '배양토' }], condition: null }, job)).toEqual({ off: [], swap: [{ part: 'm1', to: '배양토' }], add: [], condition: '' })
  for (const raw of [undefined, null, 'off', [], { off: '상토', swap: {}, add: '삽', condition: 3 }]) expect(jobChangeCalls(readJobChange(raw, job), at())).toEqual([])
})

test('an item wanted beside the parts joins as a named teammate when every part is a teammate\'s, and as a helper when one is not', () => {
  const read = readJobChange({ off: [], swap: [], add: [{ name: '모종 봇', covers: '모종 가격' }, { name: '흙 봇', covers: '흙 가격' }], condition: null }, job)
  const named = { ...job, team: { ...job.team!, members: job.team!.members.map(m => ({ ...m, botId: m.id })) } }
  expect(jobChangeCalls(read, { ...at(named), first: named, last: named })).toEqual([{ add: [{ who: '모종 봇', covers: '모종 가격' }, { who: '흙 봇', covers: '흙 가격' }] }])
  expect(jobChangeCalls(read, at())).toEqual([{ add: [{ who: '', covers: '모종 가격' }, { who: '', covers: '흙 가격' }] }])
})

test('each change is carried out unless the job itself shows it was made, whatever else the turn changed', () => {
  const read = readJobChange({ off: ['지지대'], swap: [{ part: '상토', to: '배양토' }], add: [{ name: '모종', covers: '모종 가격' }, { name: '흙', covers: '흙 가격' }], condition: '당일 배송만' }, job)
  const off = { off: 'm3' }, swap = { job: 'm1', replace: [{ covers: '배양토', brief: '배양토' }] }, seedling = { who: '', covers: '모종 가격' }, soil = { who: '', covers: '흙 가격' }, tell = { tell: '당일 배송만' }
  const gone = (id: string) => (members: TeamMember[]) => members.map(m => m.id === id ? { ...m, state: 'released' as const } : m)
  expect(jobChangeCalls(read, at(changed(gone('m3')))), 'only the part came off').toEqual([swap, { add: [seedling, soil] }, tell])
  expect(jobChangeCalls(read, at(changed(all => [...all, joined('m5', { title: '봄 모종' })]))), 'one of two items joined').toEqual([off, swap, { add: [soil] }, tell])
  expect(jobChangeCalls(read, at(changed(all => [...all, joined('m5', { title: '씨앗' }), joined('m6', { title: '거름' })]))), 'two joined under other labels').toEqual([off, swap, tell])
  expect(jobChangeCalls(read, at(changed(all => all.map(m => m.id === 'm1' ? { ...m, title: '배양토', brief: '배양토' } : m)))), 'the swap was made in place').toEqual([off, { add: [seedling, soil] }, tell])
  expect(jobChangeCalls(read, at(changed(all => [...gone('m1')(all), joined('m5', { title: '배양토' })]))), 'the swap was made by a new part').toEqual([off, { add: [seedling, soil] }, tell])
  expect(jobChangeCalls(read, at(changed(gone('m1')))), 'the part came off and nothing took its place').toEqual([off, { add: [seedling, soil, { who: '', covers: '배양토' }] }, tell])
  expect(jobChangeCalls(read, at(changed(all => all, ['배송되는 곳만', '오늘 오는 것만']))), 'a line was told').toEqual([off, swap, { add: [seedling, soil] }])
})

test('a condition told before their last message does not stand for the one in it, one given as every part\'s new brief is not told again, and one for a job of its own stays off this job', () => {
  const read = readJobChange({ off: [], swap: [], add: [], condition: '당일 배송만' }, job), told = changed(all => all, ['배송되는 곳만', '오만 원 안쪽'])
  expect(jobChangeCalls(read, at(told, { last: told }))).toEqual([{ tell: '당일 배송만' }])
  expect(jobChangeCalls(read, at(changed(all => all.map(m => ({ ...m, brief: `당일 배송되는 ${m.brief}` })))))).toEqual([])
  expect(jobChangeCalls(read, at(job, { apart: true }))).toEqual([])
})

test('a swap read for the part of a bot the same turn renamed is the new name and no new work: that part is left as it is, and another part is still swapped', () => {
  const read = readJobChange({ swap: [{ part: '하람', to: '보리' }] }, job)
  expect(jobChangeCalls(read, { ...at(), renamed: ['b2'] })).toEqual([])
  expect(jobChangeCalls(read, { ...at(), renamed: ['b9'] })).toEqual([{ job: 'm2', replace: [{ covers: '보리', brief: '보리' }] }])
  expect(jobChangeCalls(readJobChange({ swap: [{ part: '상토', to: '마사토' }] }, job), { ...at(), renamed: ['b2'] })).toEqual([{ job: 'm1', replace: [{ covers: '마사토', brief: '마사토' }] }])
})

test('a further item the turn itself spread over the parts at work starts no part of its own, and one beside a line about something else still starts', () => {
  const add = { off: [], swap: [], add: [{ who: '모종삽 가격 봇', covers: '모종삽(hand trowel) 가격' }], condition: '' }
  const told = (line: string): DelegatedTask => changed(members => members.map(m => ({ ...m, brief: `${m.brief}\n${line}` })), [...job.team!.told!, line])
  expect(jobChangeCalls(add, at(told('살 것이 넷으로 늘었어요. 모종삽도 같은 기준으로 봐 주세요.')))).toEqual([])
  expect(jobChangeCalls(add, at(told('오만 원 안쪽으로만 골라 주세요.')))).toEqual([{ add: [{ who: '', covers: '모종삽(hand trowel) 가격' }] }])
})
