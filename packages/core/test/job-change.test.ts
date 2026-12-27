import { expect, test } from 'vitest'
import { jobChangeCalls, jobChangePrompt, jobChangeSchema, readJobChange } from '../src/job-change.js'
import type { DelegatedTask } from '../src/delegated-tasks.js'

const member = (id: string, more: object) => ({ id, role: 'helper', brief: `${id} brief`, background: true, state: 'working', parentId: null, depth: 1, sessionKey: id, hiredAt: '', ...more })
const job = { id: 't1', goal: '옥상 텃밭 준비물 세 가지 알아봐줘', botId: 'b1', state: 'waiting', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { ask: '준비물', told: ['배송되는 곳만'], hires: 4, maxHires: 8, maxDepth: 2, big: false, members: [
  member('m1', { title: '상토' }), member('m2', { role: '하람', botId: 'b2', title: '화분 가격' }), member('m3', { title: '지지대', state: 'done' }), member('m4', { title: '비료', state: 'released' }),
] } } as unknown as DelegatedTask

test('every part still on the job can be named, by its teammate or its label, one that handed back included and one already off left out', () => {
  expect((jobChangeSchema(job) as { properties: { off: { items: { enum: string[] } } } }).properties.off.items.enum).toEqual(['상토', '하람', '지지대'])
  const prompt = jobChangePrompt(job, { message: '지지대는 있어', before: '세 가지를 찾아볼게요.', language: 'Korean' })
  for (const line of ['- 하람: 화분 가격', '- 배송되는 곳만', 'Last said to them: 세 가지를 찾아볼게요.', 'Their message: 지지대는 있어']) expect(prompt).toContain(line)
  expect(prompt).not.toContain('비료')
})

test('a reading becomes calls on the parts by their ids: two parts off, one swapped, one more item, a condition, and nothing for a name that is no part', () => {
  const read = readJobChange({ off: ['상토', '지지대', '상토', '물뿌리개'], swap: [{ part: '하람', to: '텃밭 상자' }, { part: '없는 것', to: '삽' }], add: [{ name: ' 물조리개 봇 ', covers: ' 물조리개 가격 ' }, { name: '빈 줄', covers: ' ' }], condition: ' 오만 원 안쪽 ' }, job)
  expect(read).toEqual({ off: ['m1', 'm3'], swap: [{ part: 'm2', to: '텃밭 상자' }], add: [{ who: '물조리개 봇', covers: '물조리개 가격' }], condition: '오만 원 안쪽' })
  expect(jobChangeCalls(read, false, job)).toEqual([{ off: 'm1' }, { off: 'm3' }, { job: 'm2', replace: [{ covers: '텃밭 상자', brief: '텃밭 상자' }] }, { add: [{ who: '', covers: '물조리개 가격' }] }, { tell: '오만 원 안쪽' }])
  expect(jobChangeCalls(read, true, job)).toEqual([{ off: 'm1' }, { off: 'm3' }])
})

test('a part named both as unwanted and as swapped is swapped, and an answer of another shape changes nothing', () => {
  expect(readJobChange({ off: ['상토'], swap: [{ part: '상토', to: '배양토' }], condition: null }, job)).toEqual({ off: [], swap: [{ part: 'm1', to: '배양토' }], add: [], condition: '' })
  for (const raw of [undefined, null, 'off', [], { off: '상토', swap: {}, add: '삽', condition: 3 }]) expect(jobChangeCalls(readJobChange(raw, job), false, job)).toEqual([])
})

test('an item wanted beside the parts joins as a named teammate when every part is a teammate\'s, and as a helper when one is not', () => {
  const read = readJobChange({ off: [], swap: [], add: [{ name: '모종 봇', covers: '모종 가격' }, { name: '흙 봇', covers: '흙 가격' }], condition: null }, job)
  const named = { ...job, team: { ...job.team!, members: job.team!.members.map(m => ({ ...m, botId: m.id })) } }
  expect(jobChangeCalls(read, false, named)).toEqual([{ add: [{ who: '모종 봇', covers: '모종 가격' }, { who: '흙 봇', covers: '흙 가격' }] }])
  expect(jobChangeCalls(read, false, job)).toEqual([{ add: [{ who: '', covers: '모종 가격' }, { who: '', covers: '흙 가격' }] }])
  expect(jobChangeCalls(read, true, named), 'the turn already changed the job itself').toEqual([])
})
