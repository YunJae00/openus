import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentTool } from '../src/agent-loop.js'
import { EMITTERS, runToolSession } from '../src/agent-session.js'
import type { Engine, EngineCwd, ToolSessionJob } from '../src/engine/types.js'
import { unwrapped } from './outside-text.js'
import { fakeClock } from '../../../apps/desktop/test/helpers/fake-clock.js'

const [, , STILL_RUNNING, , CUT_SHOWN, CUT_COMMAND, STEER_BOTH, , CUT_UNSEEN] = EMITTERS.find(row => row.row === 'message')!.texts
const POINTS = ['before the first word', 'after the first answer word', 'while a host tool runs', 'while a native command runs', 'while handed-out parts run', 'while the result is being written'] as const
type Point = (typeof POINTS)[number]
const WRITTEN = ['장날은 매달 2일과 7일이고, ', '오전 여덟 시에 열려요. ', '주차는 시장 뒤편에 있어요.']
const REPLY = ['그 장 대신 읍내 오일장으로 볼게요.\n\n', '읍내 오일장은 4일과 9일에 열려요.']
const MESSAGE = '아니 읍내 오일장으로 바꿔 줘'
const pause = (ms: number): Promise<void> => new Promise(go => setTimeout(go, ms))

interface Played { cutAt?: number; takenAt?: number; heardAt: number; inputs: string[]; shownBefore: string; shown: string[]; resets: string[]; bubblesAfter: number; answer: string; steps: { tool: string; observation: string }[]; tokenAfterCut: boolean }

async function play(engine: 'claude' | 'codex', point: Point): Promise<Played> {
  const played: Played = { heardAt: -1, inputs: [], shownBefore: '', shown: [], resets: [], bubblesAfter: 0, answer: '', steps: [], tokenAfterCut: false }
  const waiting: string[] = []
  const wakes = new Set<() => void>()
  const say = (): void => { played.heardAt = Date.now(); played.shownBefore = played.shown.join(''); waiting.push(MESSAGE); for (const go of [...wakes]) go() }
  let release = (): void => {}
  const slow = new Promise<string>(go => { release = () => go('장터 안내 페이지: 매달 2일과 7일') })
  let runs = 0
  const tool: AgentTool = { name: 'read_pages', effect: 'read', description: 'Read pages', argsSchema: {}, run: async () => point === 'while handed-out parts run' ? '두 사람에게 나눠 맡겼어요.' : slow }
  const fake: Engine = {
    id: engine, desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: () => { throw new Error('not used') },
    runTools: async (job: ToolSessionJob) => {
      let cut: string | undefined, next = (): void => {}
      const taken = new Promise<void>(go => { next = go })
      played.inputs.push(job.prompt)
      if (runs++ > 0) { job.onResponseStart?.(); for (const word of REPLY) { job.onToken?.(word); await pause(50) } return { answer: REPLY.join('') } }
      job.onSteerable?.(async text => { if (cut !== undefined) return false; cut = text; played.cutAt = Date.now(); next(); return true })
      const write = async (words: string[]): Promise<void> => { for (const word of words) { if (cut !== undefined) return; job.onToken?.(word); await pause(50) } }
      job.onResponseStart?.()
      if (point === 'before the first word') { setTimeout(say, 100); await Promise.race([pause(400), taken]) }
      if (point === 'after the first answer word' || point === 'while the result is being written') { setTimeout(say, 30); await write(point === 'while the result is being written' ? [...WRITTEN, ...WRITTEN] : WRITTEN) }
      if (point === 'while a host tool runs') {
        setTimeout(say, 100)
        played.inputs.push(String(await job.tools.find(one => one.name === 'read_pages')!.run({})))
        setTimeout(release, 500)
        await pause(1_000)
      }
      if (point === 'while a native command runs') {
        job.native!.onCall?.('Bash', { command: 'sh tally.sh' })
        setTimeout(say, 100)
        await Promise.race([pause(1_000), taken])
        job.native!.onResult?.('Bash', false)
      }
      if (point === 'while handed-out parts run') {
        played.inputs.push(String(await job.tools.find(one => one.name === 'read_pages')!.run({})))
        job.onResponseStart?.()
        setTimeout(say, 30)
        await write(WRITTEN)
      }
      if (cut === undefined) return { answer: played.shown.join('') }
      job.onResponseStart?.()
      played.inputs.push(cut)
      for (const word of REPLY) { job.onToken?.(word); await pause(50) }
      return { answer: REPLY.join('') }
    },
  }
  const session = runToolSession({ engine: fake, workdir: '/w' as EngineCwd, tools: [tool] }, '장날 언제인지 찾아서 정리해 줘', {
    guided: false, session: `cut-${engine}-${point}`,
    native: { cwd: '/w', readRoots: [], decide: async () => ({ behavior: 'allow' }) },
    takeSteer: () => { if (waiting.length) played.takenAt ??= Date.now(); return waiting.splice(0) },
    steered: signal => new Promise<void>(go => { if (waiting.length) { go(); return } const done = (): void => { wakes.delete(done); go() }; wakes.add(done); signal.addEventListener('abort', done, { once: true }) }),
    onToken: text => { if (played.cutAt !== undefined && !played.inputs.some(input => input.includes(MESSAGE))) played.tokenAfterCut = true; played.shown.push(text) },
    onReset: tool => { played.resets.push(tool ?? ''); if (played.heardAt >= 0) played.bubblesAfter++ },
  }).then(result => { played.answer = result.answer; played.steps = result.steps })
  await session
  return played
}

beforeEach(() => { fakeClock(); vi.setSystemTime(0) })

describe('a message at any point of a turn is read at once, in one result, and nothing shown is erased', () => {
  for (const engine of ['claude', 'codex'] as const) for (const point of POINTS) {
    it(`${engine}, ${point}`, async () => {
      const played = await play(engine, point)
      const host = point === 'while a host tool runs'
      const delivered = played.inputs.findIndex(input => input.includes(JSON.stringify(MESSAGE)))
      expect(delivered, 'b: the message is an input').toBeGreaterThan(0)
      expect(played.takenAt! - played.heardAt, 'a: the message leaves the queue, so its acknowledgement starts, within 100 ms').toBeLessThanOrEqual(100)
      if (host) {
        expect(played.cutAt, 'a host call answers with the message instead of a cut').toBeUndefined()
        expect(played.inputs[delivered]!.startsWith(STILL_RUNNING!)).toBe(true)
        expect(unwrapped(played.inputs.at(-1)!), 'a result that lands with no message is a step of that result alone').toBe('The read_pages call that was still running has finished:\n장터 안내 페이지: 매달 2일과 7일')
      } else {
        expect(played.cutAt! - played.heardAt, 'a: the cut leaves within 100 ms').toBeLessThanOrEqual(100)
        expect(played.tokenAfterCut, 'b: nothing the cut call writes after the cut is shown before the message is read').toBe(false)
        expect(delivered).toBe(played.inputs.length - 1)
      }
      expect(played.resets.every(tool => typeof tool === 'string'), 'c: no reset drops text').toBe(true)
      expect(played.shown.join('').startsWith(played.shownBefore), 'c: what was shown before the message stays byte for byte').toBe(true)
      for (const sentence of WRITTEN.map(word => word.trim()).filter(Boolean)) for (const input of played.inputs) expect(input, 'd: no prompt holds a written sentence').not.toContain(sentence)
      expect(played.answer, 'e: one result with the new scope').toBe(REPLY.join(''))
      expect(played.bubblesAfter + 1, 'f: at most 3 bubbles after the message').toBeLessThanOrEqual(3)
      const cutInput = played.inputs[delivered]!
      if (point === 'after the first answer word' || point === 'while the result is being written') expect(cutInput).toContain(CUT_SHOWN!)
      if (point === 'before the first word') expect(cutInput).not.toContain(CUT_SHOWN!)
      if (point === 'while a native command runs') {
        expect(cutInput, 'g: the next input says a command was stopped').toContain(CUT_COMMAND!)
        expect(played.steps.find(step => step.tool === 'Bash')!.observation).toContain('may have partly happened')
      } else expect(cutInput).not.toContain(CUT_COMMAND!)
    })
  }
})

it('words sent while a call waits for the person to press a card are answered from the fact that the call has not run and that words do not press it; the call\'s own result still arrives after the press', async () => {
  const UNPRESSED = EMITTERS.find(row => row.row === 'message')!.texts.at(-1)!
  const waiting: string[] = [], inputs: string[] = [], wakes = new Set<() => void>()
  let press = (): void => {}, open = false
  const pressed = new Promise<string>(go => { press = () => { open = false; go('moved to the bin') } })
  const tool: AgentTool = { name: 'delete_file', effect: 'act', description: 'Delete a file', argsSchema: {}, run: async () => { open = true; return pressed } }
  const engine: Engine = {
    id: 'claude', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: () => { throw new Error('not used') },
    runTools: async job => {
      inputs.push(job.prompt)
      if (inputs.length > 1) return { answer: '지웠어요.' }
      setTimeout(() => { waiting.push('어 그래'); for (const go of [...wakes]) go() }, 100)
      inputs.push(String(await job.tools[0]!.run({})))
      setTimeout(press, 500)
      await pause(1_000)
      return { answer: '카드에서 눌러 주세요.' }
    },
  }
  await runToolSession({ engine, workdir: '/w' as EngineCwd, tools: [tool] }, '모종 목록 파일 지워 줘', {
    guided: false, session: 'card-words', waitingForPerson: () => open, takeSteer: () => waiting.splice(0),
    steered: signal => new Promise<void>(go => { const done = (): void => { wakes.delete(done); go() }; wakes.add(done); signal.addEventListener('abort', done, { once: true }) }),
  })
  expect(inputs[1]!.startsWith(UNPRESSED)).toBe(true)
  expect(inputs[1]).toContain('어 그래')
  expect(UNPRESSED).toMatch(/has not run/)
  expect(UNPRESSED).toMatch(/ask them to press it there; you cannot see its buttons, so name none/)
  expect(unwrapped(inputs.at(-1)!)).toContain('moved to the bin')
})

describe('messages sent while a reply is still unseen', () => {
  const run = async (texts: string[], unseen: number, step = false): Promise<{ inputs: string[]; answer: string }> => {
    const waiting: string[] = [], inputs: string[] = [], wakes = new Set<() => void>()
    const tool: AgentTool = { name: 'read_pages', effect: 'read', description: 'Read pages', argsSchema: {}, run: async () => '화요일 휴관' }
    const engine: Engine = {
      id: 'claude', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: () => { throw new Error('not used') },
      runTools: async job => {
        inputs.push(job.prompt)
        job.onResponseStart?.()
        if (step) { await job.tools[0]!.run({}); job.onResponseStart?.() }
        for (const next of texts) {
          const cut = new Promise<string>(go => { job.onSteerable?.(async text => { go(text); return true }) })
          job.onToken?.('쓰다 만 답')
          setTimeout(() => { waiting.push(next); for (const go of [...wakes]) go() }, 30)
          inputs.push(await cut)
          job.onResponseStart?.()
        }
        job.onToken?.('한 번에 답해요.')
        return { answer: '한 번에 답해요.' }
      },
    }
    let resets = 0
    const result = await runToolSession({ engine, workdir: '/w' as EngineCwd, tools: [tool] }, '한 시간은 몇 초야?', {
      guided: false, session: `unseen-${texts.length}-${unseen}-${step}`, takeSteer: () => waiting.splice(0), onReset: (_tool, cut) => cut ? resets++ >= unseen : undefined,
      steered: signal => new Promise<void>(go => { const done = (): void => { wakes.delete(done); go() }; wakes.add(done); signal.addEventListener('abort', done, { once: true }) }),
    })
    return { inputs, answer: result.answer }
  }

  it('every message whose reply was never seen is given again with the next one as one message, so none is left out', async () => {
    const got = await run(['도서관 몇 시에 닫아?', '아 토요일 말고 일요일'], 2)
    expect(got.answer).toBe('한 번에 답해요.')
    expect(got.inputs).toHaveLength(3)
    expect(got.inputs[1]!.startsWith(`${CUT_UNSEEN} ${STEER_BOTH}`)).toBe(true)
    for (const said of ['한 시간은 몇 초야?', '도서관 몇 시에 닫아?', '아 토요일 말고 일요일']) expect(got.inputs[2]!.split(said).length - 1, said).toBe(1)
    for (const input of got.inputs) expect(input).not.toContain('쓰다 만 답')
  })

  it('a message whose reply was seen is not given again', async () => {
    const got = await run(['도서관 몇 시에 닫아?', '아 토요일 말고 일요일'], 0)
    expect(got.inputs[1]).toContain(CUT_SHOWN!)
    expect(got.inputs[1]).not.toContain('한 시간은 몇 초야?')
    expect(got.inputs[2]).not.toContain('도서관 몇 시에 닫아?')
  })

  it('after a step has run, a message whose reply was never seen is still given again, beside the work done', async () => {
    const got = await run(['도서관 몇 시에 닫아?', '아 토요일 말고 일요일'], 2, true)
    expect(got.inputs[1]).toContain(CUT_UNSEEN!)
    expect(got.inputs[1]).not.toContain(STEER_BOTH!)
    expect(got.inputs[2]).toContain('도서관 몇 시에 닫아?')
    expect(got.inputs[2]).toContain('아 토요일 말고 일요일')
  })
})

it('a cut tells the model that nothing after the shown words was said or run, so undone work is carried on instead of written up as done or in progress', () => {
  expect(CUT_SHOWN).toMatch(/nothing after it was said or run/)
  expect(CUT_SHOWN).toMatch(/carry on .*: do what is undone, then write the whole result once/)
  expect(CUT_SHOWN).not.toMatch(/your answer/i)
})
