import { expect, it } from 'vitest'
import { runToolSession, withSteer } from '../src/agent-session.js'
import type { AgentTool } from '../src/agent-loop.js'
import type { Engine, EngineCwd, ToolSessionJob, ToolSessionResult } from '../src/engine/types.js'

it('hands words sent mid-turn to the brain with the next tool result, once, and leaves results alone otherwise', () => {
  expect(withSteer('page read', [])).toBe('page read')
  const text = withSteer('page read', ['서울만 봐줘', 'Also check prices'])
  expect(text.startsWith('page read')).toBe(true)
  expect(text).toContain('"서울만 봐줘", then "Also check prices"')
  expect(text).toContain('Answer them in one short line')
})

it('asks the brain itself to answer an addition, a replacement and a remark in one line, since no host line answers them, and opens with the words when there is no tool result', () => {
  const said = ['목포도 끼워 줘', '그냥 여수로 해', '다들 고생이 많네']
  const texts = said.map(one => withSteer('page read', [one]))
  for (const [at, text] of texts.entries()) {
    expect(text.startsWith('page read\n\n')).toBe(true)
    expect(text).toContain(JSON.stringify(said[at]))
    expect(text).toContain('Answer them in one short line')
    expect(text).not.toContain('already told')
  }
  expect(new Set(texts.map((text, at) => text.replace(JSON.stringify(said[at]), 'X'))).size).toBe(1)
  expect(withSteer('', ['목포도 끼워 줘']).startsWith('The person just wrote, while you work: "목포도 끼워 줘".')).toBe(true)
})

for (const id of ['claude', 'codex'] as const) {
  it(`words that come before the ${id} lead wrote or called anything reach it with the request they belong to, as one message, a second time too; once it has written or called, they come as words to answer on the way`, async () => {
    const run = async (task: string, words: string[], first: 'nothing' | 'text' | 'call'): Promise<string[]> => {
      const queue: string[] = [], given: string[] = [], wakes = new Set<() => void>()
      const look: AgentTool = { name: 'read_notes', description: 'notes', argsSchema: { type: 'object', properties: {} }, effect: 'read', run: async () => '화분 다섯 개' }
      const runTools = async (job: ToolSessionJob): Promise<ToolSessionResult> => {
        job.onResponseStart?.()
        if (first === 'text') job.onToken?.('바로 알아볼게요. ')
        if (first === 'call') await job.tools[0]!.run({})
        for (const one of words) given.push(await new Promise<string>(take => { job.onSteerable?.(async text => { take(text); return true }); queue.push(one); for (const go of [...wakes]) go() }))
        job.onSteerable?.(null)
        job.onToken?.('알겠어요.')
        return { answer: '알겠어요.' }
      }
      await runToolSession({ engine: { id, runTools } as unknown as Engine, workdir: '/w' as EngineCwd, tools: [look] }, task, { takeSteer: () => queue.splice(0), steered: signal => new Promise<void>(go => { if (queue.length) go(); wakes.add(go); signal.addEventListener('abort', () => go(), { once: true }) }) })
      return given
    }
    for (const [task, words, more] of [['온실 난방기 견적 세 군데 비교해줘', '아 전기식으로만', '설치비도'], ['등대 사진전 포스터 문구 써줘', '아니다 됐어', '아니 그냥 써줘'], ['Book a boat for Sunday', 'and one for Monday', 'not the red one']] as const) {
      const [once, twice] = await run(task, [words, more], 'nothing')
      expect(once).toContain(`${JSON.stringify(task)}, then ${JSON.stringify(words)}. Take them as one message`)
      expect(twice).toContain(`${JSON.stringify(task)}, then ${JSON.stringify(words)}, then ${JSON.stringify(more)}. Take them as one message`)
      expect(once).not.toContain('Answer them in one short line')
      for (const first of ['text', 'call'] as const) for (const later of await run(task, [words, more], first)) {
        expect(later, first).toContain('Answer them in one short line')
        expect(later, first).not.toContain(JSON.stringify(task))
      }
    }
  })
}

for (const where of ['model call', 'host tool'] as const) {
  it(`a steer said during the ${where} reaches the running session once, in that same session, on both engine shapes`, async () => {
    const run = async (id: 'claude' | 'codex') => {
      const queue: string[] = [], seen: string[] = [], sessions = new Set<string>()
      let wake = (): void => {}, reached = (): void => {}, release = (): void => {}
      const at = new Promise<void>(go => { reached = go }), gate = new Promise<void>(go => { release = go })
      const notes: AgentTool = { name: 'read_notes', description: 'notes', argsSchema: { type: 'object', properties: {} }, effect: 'read', run: async () => { reached(); await gate; return '사내 체육대회 장소 후보 둘' } }
      const runTools = async (job: ToolSessionJob): Promise<ToolSessionResult> => {
        sessions.add(job.sessionKey ?? '')
        seen.push(job.prompt)
        if (seen.length === 1) {
          if (where === 'model call') seen.push(await new Promise<string>(take => { job.onSteerable?.(async text => { take(text); return true }); reached() }))
          else { job.onSteerable?.(async () => false); seen.push(String(await job.tools[0]!.run({}))) }
          job.onSteerable?.(null)
        }
        job.onToken?.('장소는 실내 체육관으로 볼게요.')
        return { answer: '장소는 실내 체육관으로 볼게요.' }
      }
      const engine = { id, runTools } as unknown as Engine
      const ran = runToolSession({ engine, workdir: '/w' as EngineCwd, tools: [notes] }, '사내 체육대회 장소 알아봐 줘', { session: 'bot-sports~team-t1-m1', takeSteer: () => queue.splice(0), steered: signal => new Promise<void>(go => { if (queue.length) go(); wake = go; signal.addEventListener('abort', () => go(), { once: true }) }) })
      await at
      queue.push('비 올 수 있으니 실내로만 봐 줘')
      wake()
      release()
      const result = await ran
      return { answer: result.answer, heard: seen.join('\n').split('"비 올 수 있으니 실내로만 봐 줘"').length - 1, sessions: [...sessions] }
    }
    const claude = await run('claude'), codex = await run('codex')
    expect(claude).toEqual({ answer: '장소는 실내 체육관으로 볼게요.', heard: 1, sessions: [expect.any(String)] })
    expect(codex).toEqual(claude)
  })
}

it('words that arrive while a tool call is being written do not cut the model call: the tool runs once and the words come with its result; a call still writing text is cut as before', async () => {
  const run = async (writing: 'call' | 'text') => {
    const queue: string[] = [], cuts: string[] = [], results: string[] = []
    let wake = (): void => {}, ran = 0, calls = 0
    const settle = async (): Promise<void> => { for (let turn = 0; turn < 50; turn++) await Promise.resolve() }
    const book: AgentTool = { name: 'book_table', description: 'book', argsSchema: { type: 'object', properties: {} }, effect: 'act', run: async () => { ran++; return '저녁 일곱 시 자리 잡음' } }
    const runTools = async (job: ToolSessionJob): Promise<ToolSessionResult> => {
      calls++
      job.onResponseStart?.()
      job.onSteerable?.(async text => { cuts.push(text); return true })
      if (writing === 'call') { job.onReset?.('book_table'); job.onInput?.('') }
      else job.onToken?.('자리부터 알아볼게요. ')
      queue.push('창가 쪽으로 잡아 줘')
      wake()
      await settle()
      if (writing === 'call') results.push(String(await job.tools[0]!.run({})))
      job.onSteerable?.(null)
      return { answer: '창가로 잡았어요.' }
    }
    const engine = { id: 'claude', runTools } as unknown as Engine
    await runToolSession({ engine, workdir: '/w' as EngineCwd, tools: [book] }, '저녁 식당 자리 좀 잡아 줘', { session: 'bot-dinner', takeSteer: () => queue.splice(0), steered: signal => new Promise<void>(go => { if (queue.length) go(); wake = go; signal.addEventListener('abort', () => go(), { once: true }) }) })
    return { cuts: cuts.length, ran, calls, inResult: results.join('\n').split('"창가 쪽으로 잡아 줘"').length - 1 }
  }
  expect(await run('call')).toEqual({ cuts: 0, ran: 1, calls: 1, inResult: 1 })
  expect(await run('text')).toMatchObject({ cuts: 1, ran: 0 })
})

it('words that cut a round the session still owes come with the owed fact again, so the reply the person never saw is not taken for said', async () => {
  const OWED = JSON.stringify({ unfinished: { reason: 'the person never saw your reply; write the whole reply again' } })
  const queue: string[] = [], prompts: string[] = [], wakes = new Set<() => void>()
  let cut = ''
  const runTools = async (job: ToolSessionJob): Promise<ToolSessionResult> => {
    prompts.push(job.prompt)
    job.onResponseStart?.()
    if (prompts.length === 1) { job.onToken?.('Three ferry times: 7, 9 and 11.'); return { answer: 'Three ferry times: 7, 9 and 11.' } }
    cut = await new Promise<string>(take => { job.onSteerable?.(async text => { take(text); return true }); queue.push('뱃시간 아직이에요?'); for (const go of [...wakes]) go() })
    job.onSteerable?.(null)
    job.onToken?.('금방 드릴게요. 배는 7시, 9시, 11시에 있어요.')
    return { answer: '금방 드릴게요. 배는 7시, 9시, 11시에 있어요.' }
  }
  let told = false
  await runToolSession({ engine: { id: 'claude', runTools } as unknown as Engine, workdir: '/w' as EngineCwd, tools: [] }, '섬 가는 배 시간 세 개만 알려줘', { owed: () => told ? undefined : (told = true, OWED), takeSteer: () => queue.splice(0), steered: signal => new Promise<void>(go => { if (queue.length) go(); wakes.add(go); signal.addEventListener('abort', () => go(), { once: true }) }) })
  expect(prompts[1]).toBe(OWED)
  expect(cut).toContain(OWED)
  expect(cut).toContain('"뱃시간 아직이에요?"')
  expect(cut.indexOf(OWED)).toBeLessThan(cut.indexOf('뱃시간'))
})
