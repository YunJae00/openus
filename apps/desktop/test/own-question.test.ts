import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { createTask, initVault, updateTask, type Engine, type EngineJob, type TeamMember, type VaultPaths } from 'core'
import { flog } from '../src/main/flog.js'
import { gateModelCalls } from '../src/main/model-call-gate.js'
import { withModelCallContext } from '../src/main/model-call-metrics.js'
import { ownQuestionReader } from '../src/main/own-question.js'

const vault = async (): Promise<VaultPaths> => initVault(await mkdtemp(join(tmpdir(), 'own-question-')), { git: false })
const open = async (paths: VaultPaths): Promise<void> => {
  const task = await createTask(paths, '중고 자전거 세 대 비교해줘', 'one')
  await updateTask(paths, task.id, job => {
    job.state = 'waiting'
    job.team = { members: [{ id: 'm1', parentId: null, depth: 1, role: 'helper', title: '접이식', brief: '접이식 자전거', background: true, state: 'working', sessionKey: 'k', hiredAt: '2026-12-01T00:00:00.000Z' } as TeamMember], hires: 1, maxHires: 8, maxDepth: 2, big: false }
  })
}
const vendor = (says: () => string) => {
  const asked: EngineJob[] = []
  return { asked, engine: { id: 'claude', run: async function* (job: EngineJob) { asked.push(job); yield { type: 'result', text: says() } } } as unknown as Engine }
}

it('reads a message against the open job alone, and only a question that has nothing to do with it is its own', async () => {
  const paths = await vault()
  await open(paths)
  for (const [kind, own] of [['question', true], ['work', false], ['talk', false], ['', false]] as const) {
    const { asked, engine } = vendor(() => JSON.stringify({ wants: 'x', kind }))
    expect(await ownQuestionReader(paths, async () => engine)('one', '지구 둘레가 얼마지')).toBe(own)
    expect(asked).toHaveLength(1)
    expect(asked[0]!.prompt).toContain('중고 자전거 세 대 비교해줘')
    expect(asked[0]!.prompt).toContain('지구 둘레가 얼마지')
  }
})

it('makes no call with no job open, and a call that fails leaves the message to the running turn', async () => {
  const paths = await vault(), quiet = vendor(() => '{"kind":"question"}')
  expect(await ownQuestionReader(paths, async () => quiet.engine)('one', '지구 둘레가 얼마지')).toBe(false)
  expect(quiet.asked).toEqual([])
  await open(paths)
  const down = vendor(() => { throw new Error('offline') })
  expect(await ownQuestionReader(paths, async () => down.engine)('one', '지구 둘레가 얼마지')).toBe(false)
  expect(flog).toHaveBeenCalledWith('own-question', expect.any(Error))
})

it.each(['claude', 'codex'] as const)('%s: is read at once while the bots are at work on the same account, not held back like upkeep', async id => {
  const paths = await vault()
  await open(paths)
  let finish!: () => void
  const working = new Promise<void>(resolve => { finish = resolve })
  const engine = gateModelCalls({ id, run: async function* (job: EngineJob) {
    if (job.prompt === 'part') await working
    yield { type: 'result', text: '{"kind":"question"}' }
  } } as unknown as Engine)
  const part = withModelCallContext({ channel: 'team-part', purpose: 'task' }, async () => { for await (const _ of engine.run({ prompt: 'part' } as EngineJob)) { void _ } })
  expect(await ownQuestionReader(paths, async () => engine)('one', '지구 둘레가 얼마지')).toBe(true)
  finish()
  await part
})
