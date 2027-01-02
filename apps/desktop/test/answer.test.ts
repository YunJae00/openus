import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentTool, Engine, ToolSessionJob } from 'core'
import { answer, openWorld } from '../src/main/answer.js'

const KOREAN_THREAD = roomLine('Korean')
import { SPEAK_RULE, roomLine } from '../../../packages/core/src/prompt.js'
import { formatAsk } from '../../../packages/core/src/ask.js'
import { PERSON_MEMORY, recordFacts } from '../../../packages/core/src/bot-memory.js'
import { addBotTask, createBot, updateBot } from '../../../packages/core/src/bots.js'
import { steerTool, tellParts, type AssignHost } from '../../../packages/core/src/company-tools.js'
import { listTasks, updateTask, type DelegatedTask } from '../../../packages/core/src/delegated-tasks.js'
import type { VaultPaths } from '../../../packages/core/src/vault.js'
import { changeRooms, newRoom } from '../../../packages/core/src/group-rooms.js'
import { calendarLine } from '../../../packages/core/src/team-hire-tools.js'
import { appTurn, continuationPrompt, type DelegatedTask } from '../../../packages/core/src/delegated-tasks.js'
import { AsyncResource } from 'node:async_hooks'
import { gateModelCalls, modelTaskScope } from '../src/main/model-call-gate.js'
import { withModelCallContext } from '../src/main/model-call-metrics.js'
import { fakeClock } from './helpers/fake-clock.js'
import { ownWork } from './helpers/own-work.js'

beforeEach(() => { fakeClock() })

const scratch: string[] = []
const temp = async () => { const dir = await mkdtemp(join(tmpdir(), 'answer-test-')); scratch.push(dir); return dir }
afterEach(async () => { await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

const wait = (ms: number) => new Promise(done => setTimeout(done, ms))
const fake = (lead: (job: ToolSessionJob) => Promise<string>): Engine => ({
  id: 'mock',
  desktopToolIsolation: true,
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (job: ToolSessionJob) => ({ answer: await lead(job) }),
}) as unknown as Engine

describe('answer is the one entry the app and the runner share', () => {
  it('hands the app\'s persona, memory, history, notes and tool list to the engine call', async () => {
    let told = '', menu: string[] = []
    const engine = fake(async job => { told = [job.system, job.opening, job.prompt].join('\n'); menu = job.tools.map(tool => tool.name); return '반납일은 금요일이에요.' })
    const shelf: AgentTool = { name: 'read_note', description: 'finds a book on the shelf', argsSchema: { type: 'object' }, acts: false, run: async () => '3층 서가' }
    const world = { ...await openWorld(await temp(), engine), history: [{ role: 'user' as const, text: '지난주에 빌린 책은 "바다의 지도"야' }, { role: 'assistant' as const, text: '"바다의 지도" 기억할게요.' }] }
    const { trace, result } = await answer(world, '그 책 반납일 언제야?', { tools: [shelf], persona: { who: 'You are 하람, the reading-room helper.', rule: '' }, memory: 'The person reads on the 3rd floor.', context: () => ({ turn: 'The library closes at 9.' }) })
    expect(told).toContain('하람, the reading-room helper')
    expect(told).toContain('The person reads on the 3rd floor.')
    expect(told).toContain('바다의 지도')
    expect(told).toContain('The library closes at 9.')
    expect(menu).toEqual(['read_note'])
    expect(result?.answer).toBe('반납일은 금요일이에요.')
    expect(trace.final.text).toBe('반납일은 금요일이에요.')
  })

  it('a teammate working a part gets its own persona and task and nothing of the lead: no lead notes, remembered facts, calendar, shell or extra tools', async () => {
    let job: ToolSessionJob | undefined
    const engine = fake(async seen => { job = seen; return '' })
    const shelf: AgentTool = { name: 'read_note', description: 'finds a seed packet', argsSchema: { type: 'object' }, acts: false, run: async () => '2번 서랍' }
    const world = await openWorld(await temp(), engine)
    await recordFacts(world.paths, PERSON_MEMORY, ['베란다에서 토마토를 키운다'])
    const task = 'Your part:\n토마토 씨앗 파종 시기 찾기'
    await answer(world, task, { internal: true, role: 'teammate', teammate: { who: 'You are 솔, seeds, on this person\'s team.', rule: 'Hand back what you found.' }, tools: [shelf], context: () => ({ turn: 'Greenhouse closes at 6.' }) })
    expect(job!.system.split('\n')[0]).toBe('You are 솔, seeds, on this person\'s team.')
    expect(job!.system).toContain('Hand back what you found.')
    expect(job!.system).not.toContain(SPEAK_RULE)
    expect(job!.prompt).toBe(`Task: ${task}`)
    expect(job!.tools.map(tool => tool.name)).toEqual(['read_note'])
    expect(job!.native).toBeUndefined()
  })

  it('the step that answers the person has their kept routines in front of it, each with its time and another bot\'s by that bot\'s name, and nothing is said when none is kept', async () => {
    const seen: ToolSessionJob[] = []
    const engine = fake(async job => { seen.push(job); return '네.' })
    const world = await openWorld(await temp(), engine), kit = { name: 'schedule', description: '', argsSchema: { type: 'object', properties: {} }, run: async () => '' } as AgentTool
    await answer(world, '이번 주에 잡힌 거 있어?', { tools: [kit] })
    const helper = await createBot(world.paths, { name: '모아' })
    await addBotTask(world.paths, world.botId, { name: '화분', goal: '베란다 화분 물 주라고 알려 줘', schedule: { days: [2, 6], hour: 7, minute: 30 } })
    await addBotTask(world.paths, helper.id, { name: '장부', goal: '반찬 가게 장부 맞춰 줘', schedule: { days: [], hour: 21, minute: 0, on: '2031-03-09' } })
    await answer(world, '이번 주에 잡힌 거 있어?', { tools: [kit] })
    await answer(world, '이번 주에 잡힌 거 있어?', { tools: [] })
    const line = 'Their timetable, 2 kept by schedule: 1. "베란다 화분 물 주라고 알려 줘" Tue, Sat 07:30; 2. "반찬 가게 장부 맞춰 줘" 2031-03-09 21:00, once, 모아\'s. Asked what is on their schedule, answer from this list first; a calendar in an app or on a page is opened only when they name it. A condition for one of these, or moving it, is schedule add with its number in changes; other work, also at another time, is a new routine with changes 0.'
    expect(seen.map(job => job.prompt.includes(line))).toEqual([false, true, false])
    expect(seen[0]!.prompt).not.toContain('Their timetable')
  })

  it('the step that answers the person is told which folders they opened to the bot, beside the task and not in its rules, and is told nothing when none is open', async () => {
    const seen: ToolSessionJob[] = []
    const engine = fake(async job => { seen.push(job); return '네.' })
    const world = await openWorld(await temp(), engine), cwd = await temp()
    await answer(world, '과수원 폴더는 이제 닫아 줘', { tools: [], native: { cwd, writeRoots: ['/srv/barn/orchard'] } })
    await answer(world, '헛간 문은 몇 시에 잠가?', { tools: [], native: { cwd } })
    const line = 'These folders are open to you now: /srv/barn/orchard. Each is open whatever was closed before: their card opened it. build reads, changes and runs commands in them; standing_approvals closes one when they want it closed.'
    expect(seen.map(job => job.prompt.includes(line))).toEqual([true, false])
    expect(seen.map(job => job.system.includes('/srv/barn/orchard'))).toEqual([false, false])
  })

  it('tells the lead the thread is Korean on every step of a Korean thread, in the turn\'s notes and not in the rules, and says nothing for another language', async () => {
    const seen: ToolSessionJob[] = []
    const engine = fake(async job => { seen.push(job); return '네.' })
    await answer(await openWorld(await temp(), engine), '옥상 텃밭 물 주는 요일 정해줘', { tools: [] })
    await answer(await openWorld(await temp(), engine), 'Pick a day to water the roof garden', { tools: [] })
    const quiet = { ...await openWorld(await temp(), engine), history: [{ role: 'user' as const, text: '모종 12개 샀어' }, { role: 'assistant' as const, text: '기억해 둘게요.' }] }
    await answer(quiet, '12 + 30?', { tools: [] })
    await answer(quiet, 'Continue the unfinished part and hand over the link.', { tools: [], internal: true })
    expect(seen.map(job => job.prompt.includes(KOREAN_THREAD))).toEqual([true, false, true, true])
    expect(seen.some(job => job.system.includes(KOREAN_THREAD))).toBe(false)
    expect(seen[0]!.system).toBe(seen[1]!.system)
  })

  it('a turn the app starts by itself gets the same calendar, year rule and thread language as a turn the person starts, and its note says the person wrote nothing new', async () => {
    const seen: ToolSessionJob[] = []
    const engine = fake(async job => { seen.push(job); return '네.' })
    const world = { ...await openWorld(await temp(), engine), history: [{ role: 'user' as const, text: '3월 4일 부두 야간 개방 여부 확인해 둬' }, { role: 'assistant' as const, text: '확인해 볼게요.' }] }
    const note = continuationPrompt({ id: 't1', goal: '부두 야간 개방', botId: 'b1', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [] } as unknown as DelegatedTask, 'restart')
    await answer(world, '그거 어떻게 됐어?', { tools: [] })
    await answer(world, note, { tools: [], internal: true })
    expect(seen).toHaveLength(2)
    for (const job of seen) {
      expect(job.prompt).toContain(calendarLine())
      expect(job.prompt).toContain('A yearless day is ahead')
      expect(job.prompt).toContain(KOREAN_THREAD)
    }
    expect(seen[1]!.prompt).toContain(appTurn('부두 야간 개방'))
  })

  it('the lead\'s own first sentence is the first text: one model call, let out once it runs past that sentence, and the lead is told of no line sent for it', async () => {
    let told = ''
    const tokens: string[] = []
    const engine = fake(async job => { told = job.system + job.opening + job.prompt; job.onToken?.('대출 기록부터 볼게요.\n'); await wait(30); job.onToken?.('반납일은 금요일이에요.'); return '대출 기록부터 볼게요.\n반납일은 금요일이에요.' })
    const { trace } = await answer(await openWorld(await temp(), engine), '빌린 책 반납일 언제야?', { onToken: text => { tokens.push(text) } })
    expect(trace.first?.text).toBe('대출 기록부터 볼게요.')
    expect(tokens).toEqual(['대출 기록부터 볼게요.\n반납일은 금요일이에요.'])
    expect(told).not.toContain('already sent')
    expect(told).toContain('빌린 책 반납일 언제야?')
    expect(trace.final.text).toBe('대출 기록부터 볼게요.\n반납일은 금요일이에요.')
  })

  it('a telling is answered by the lead in one step, with the person\'s words as the task', async () => {
    let told = ''
    const lead = vi.fn(async (job: ToolSessionJob) => { told = job.system + job.opening + job.prompt; return '모레 연차시군요.' })
    const { trace } = await answer(await openWorld(await temp(), fake(lead)), '나 모레 하루 연차 냈어')
    expect(lead).toHaveBeenCalledOnce()
    expect(trace.first?.text).toBe('모레 연차시군요.')
    expect(told).toContain('나 모레 하루 연차 냈어')
  })

  it('starts the lead at once, with no other model call waited for first', async () => {
    let startedAt = 0
    const begun = performance.now()
    const engine = fake(async () => { startedAt = performance.now() - begun; return '열람실은 밤 9시까지예요.' })
    const { trace } = await answer(await openWorld(await temp(), engine), '열람실 몇 시까지 열어?')
    expect(startedAt).toBeLessThan(140)
    expect(trace.first?.text).toBe('열람실은 밤 9시까지예요.')
    expect(trace.final.text).toBe('열람실은 밤 9시까지예요.')
  })

  it('shows no host line while a slow lead thinks; its own words are the first text', async () => {
    const tokens: string[] = []
    const engine = fake(async job => { await wait(300); job.onToken?.('신간은 세 권이에요.'); return '신간은 세 권이에요.' })
    const { trace } = await answer(await openWorld(await temp(), engine), '이번 주 신간 몇 권이야?', { onToken: text => { tokens.push(text) } })
    expect(tokens).toEqual(['신간은 세 권이에요.'])
    expect(trace.first?.text).toBe('신간은 세 권이에요.')
    expect(trace.first!.ms).toBeGreaterThanOrEqual(290)
  })

  it('a greeting of one sentence is let out whole when the step ends, as the first text', async () => {
    const engine = fake(async job => { await wait(30); job.onToken?.('반가워요, 좋은 아침이에요.'); await wait(30); return '반가워요, 좋은 아침이에요.' })
    const tokens: string[] = []
    const { trace } = await answer(await openWorld(await temp(), engine), '사서님 안녕하세요', { onToken: text => { tokens.push(text) } })
    expect(tokens).toEqual(['반가워요, 좋은 아침이에요.'])
    expect(trace.first?.text).toBe('반가워요, 좋은 아침이에요.')
    expect(trace.first!.ms).toBeLessThanOrEqual(trace.final.ms)
  })

  it('a common-knowledge question is one lead step on the small tier, and the lead\'s words are the answer', async () => {
    const tiers: unknown[] = []
    const lead = vi.fn(async (job: ToolSessionJob) => { tiers.push(job.tier); return '한 시간은 3,600초예요. 하루면 86,400초고요.' })
    const { result, trace } = await answer(await openWorld(await temp(), fake(lead)), '1시간이 몇 초인지 궁금해')
    expect(lead).toHaveBeenCalledOnce()
    expect(tiers).toEqual(['small'])
    expect(result?.answer).toBe('한 시간은 3,600초예요. 하루면 86,400초고요.')
    expect(trace.final.text).toBe('한 시간은 3,600초예요. 하루면 86,400초고요.')
  })

  it('a long earlier conversation reaches the lead itself, which reads it for a recall', async () => {
    const told: string[] = []
    const engine = fake(async job => { told.push([job.system, job.opening, job.prompt].join('\n')); return '코트는 화요일에 찾으시면 돼요.' })
    const earlier = Array.from({ length: 40 }, (_, index) => [{ role: 'user' as const, text: `세탁소 메모 ${index}: 코트는 화요일에 찾기로 했어` }, { role: 'assistant' as const, text: '알겠어요.' }]).flat()
    await answer({ ...await openWorld(await temp(), engine), history: earlier }, '코트 언제 찾으러 가면 돼?')
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('세탁소 메모 39: 코트는 화요일에 찾기로 했어')
  })

  it('a first line the lead streams before a tool call stays the first text, and the thread keeps it apart from the answer', async () => {
    const engine = fake(async job => { job.onToken?.('신간 목록부터 볼게요.'); job.onReset?.('search_web'); job.onToken?.('신간은 세 권이에요.'); return '신간은 세 권이에요.' })
    const world = await openWorld(await temp(), engine)
    const { trace } = await answer(world, '이번 주 들어온 신간 몇 권이야')
    expect(trace.first?.text).toBe('신간 목록부터 볼게요.')
    expect(world.history.filter(turn => turn.role === 'assistant').map(turn => turn.text)).toEqual(['신간 목록부터 볼게요.', '신간은 세 권이에요.'])
  })

  it('after the first line the answer streams once it runs past one sentence, and a short line a later tool call follows is never let out and reaches no step line', async () => {
    const engine = fake(async job => {
      job.onToken?.('창고 재고표부터 열어볼게요.'); job.onReset?.('read_file')
      job.onToken?.('표에 빈 칸이 있어서 '); job.onToken?.('지난달 것도 볼게요.'); job.onReset?.('read_file')
      for (const piece of ['우산은 ', '42개 남았어요. ', '[재고표](https://stock.example/umbrella)']) job.onToken?.(piece)
      return '우산은 42개 남았어요. [재고표](https://stock.example/umbrella)'
    })
    const streamed: string[] = [], kept: string[] = [], steps: string[] = []
    const { trace } = await answer(await openWorld(await temp(), engine), '우산 재고 몇 개 남았지?', { onFirst: async text => { kept.push(text) }, onToken: text => { streamed.push(text) }, onStep: line => { steps.push(line) } })
    expect(kept).toEqual(['창고 재고표부터 열어볼게요.'])
    expect(streamed).toEqual(['우산은 42개 남았어요. [재고표](https://stock.example/umbrella)'])
    expect(steps).toEqual([])
    expect(streamed.join('')).toBe(trace.final.text)
  })

  it('a sentence written before a tool that settles at once is no bubble: it is never let out and the final text is the turn\'s one row; before a reading tool it is the first bubble', async () => {
    const quick = (tool: string) => fake(async job => {
      job.onToken?.('격주 목요일 낮으로 잡아 둘게요.'); job.onReset?.(tool)
      job.onToken?.('격주 목요일 낮 열두 시 반에 재활용 내놓으라고 알려 드릴게요.')
      return '격주 목요일 낮 열두 시 반에 재활용 내놓으라고 알려 드릴게요.'
    })
    for (const tool of ['schedule', 'team', 'keep_in_mind', 'room', 'friend']) {
      const kept: string[] = [], streamed: string[] = []
      const world = await openWorld(await temp(), quick(tool))
      const done = await answer(world, '격주 목요일 낮마다 재활용 내놓으라고 알려줘', { onFirst: async text => { kept.push(text) }, onToken: text => { streamed.push(text) } })
      expect(kept, tool).toEqual([])
      expect(done.first, tool).toBeUndefined()
      expect(streamed, tool).toEqual(['격주 목요일 낮 열두 시 반에 재활용 내놓으라고 알려 드릴게요.'])
      expect(world.history.filter(row => row.role === 'assistant').map(row => row.text), tool).toEqual(['격주 목요일 낮 열두 시 반에 재활용 내놓으라고 알려 드릴게요.'])
    }
    const kept: string[] = []
    const world = await openWorld(await temp(), quick('search_web'))
    const done = await answer(world, '격주 목요일 낮마다 재활용 내놓으라고 알려줘', { onFirst: async text => { kept.push(text) } })
    expect(kept).toEqual(['격주 목요일 낮으로 잡아 둘게요.'])
    expect(done.first).toBe('격주 목요일 낮으로 잡아 둘게요.')
    expect(world.history.filter(row => row.role === 'assistant').map(row => row.text)).toEqual(['격주 목요일 낮으로 잡아 둘게요.', '격주 목요일 낮 열두 시 반에 재활용 내놓으라고 알려 드릴게요.'])
  })

  it('a reply already shown when the step keeps a fact is the turn\'s answer: what the step writes after that silent call is not shown or stored, so the room never holds the same answer twice; after any other tool the later text stays the answer', async () => {
    const shown = '베란다 화분 세 개에 물을 줬어요.\n\n- 로즈마리\n- 바질\n- 몬스테라'
    const twice = (tool: string) => fake(async job => {
      job.onToken?.(shown); job.onReset?.(tool)
      job.onToken?.('베란다 화분 세 개에 물을 주고 적어 두었어요.\n\n- 로즈마리\n- 바질\n- 몬스테라')
      return '베란다 화분 세 개에 물을 주고 적어 두었어요.\n\n- 로즈마리\n- 바질\n- 몬스테라'
    })
    const run = async (tool: string) => {
      const kept: string[] = [], streamed: string[] = [], world = await openWorld(await temp(), twice(tool))
      const done = await answer(world, '베란다 화분에 물 좀 줘', { onFirst: async text => { kept.push(text) }, onToken: text => { streamed.push(text) } })
      return { kept, streamed: streamed.join(''), done, rows: world.history.filter(row => row.role === 'assistant').map(row => row.text) }
    }
    const silent = await run('keep_in_mind')
    expect(silent.kept).toEqual([shown])
    expect(silent.streamed.trim()).toBe(shown)
    expect(silent.done.trace.final.text).toBe('')
    expect(silent.done.delegated).toBe(true)
    expect(silent.rows).toEqual([shown, ''])
    const other = await run('schedule')
    expect(other.kept).toEqual([shown])
    expect(other.rows.at(-1)).toBe('베란다 화분 세 개에 물을 주고 적어 두었어요.\n\n- 로즈마리\n- 바질\n- 몬스테라')
    expect(other.done.trace.final.text).toBe(other.rows.at(-1))
    expect(other.done.delegated).toBeUndefined()
  })

  it('a remark an engine ends before its answer, with no tool between them, is no bubble of its own: the room gets the answer once', async () => {
    const rows = async (remark: string, final: string): Promise<[string[], string[]]> => {
      const kept: string[] = [], world = await openWorld(await temp(), fake(async job => { job.onToken?.(remark); job.onReset?.(); job.onToken?.(final); return final }))
      await answer(world, '화분에 물 줬는지 봐줘', { onFirst: async text => { kept.push(text) } })
      return [kept, world.history.filter(row => row.role === 'assistant').map(row => row.text)]
    }
    expect(await rows('물은 이미 준 걸로 보여요.', '화분 흙이 젖어 있어서 물은 이미 준 상태예요.')).toEqual([[], ['화분 흙이 젖어 있어서 물은 이미 준 상태예요.']])
    expect(await rows('Checking the soil first.', '흙이 젖어 있어요.')).toEqual([[], ['흙이 젖어 있어요.']])
  })

  it('an engine that ends its sentence before it names the tool gets the same rule: held until the tool is known, a bubble before a command or a reading tool, none before a tool that settles at once, and none when the answer follows it with no work in between', async () => {
    const said = (then: (job: ToolSessionJob) => void) => fake(async job => { job.onToken?.('창고 열쇠 위치부터 볼게요.'); job.onReset?.(); then(job); job.onToken?.('열쇠는 2번 서랍에 있어요.'); return '열쇠는 2번 서랍에 있어요.' })
    const firsts = async (then: (job: ToolSessionJob) => void): Promise<string[]> => { const kept: string[] = []; await answer(await openWorld(await temp(), said(then)), '창고 열쇠 어디 있지?', { onFirst: async text => { kept.push(text) } }); return kept }
    expect(await firsts(job => job.onReset?.('keep_in_mind'))).toEqual([])
    expect(await firsts(job => job.onReset?.('read_file'))).toEqual(['창고 열쇠 위치부터 볼게요.'])
    expect(await firsts(job => job.onReset?.())).toEqual(['창고 열쇠 위치부터 볼게요.'])
    expect(await firsts(() => undefined)).toEqual([])
    expect(await firsts(job => { job.onReset?.('schedule'); job.onReset?.('open_page') })).toEqual(['창고 열쇠 위치부터 볼게요.'])
  })

  it('hands a failed lead step back as the failure, with the trace kept', async () => {
    const engine = fake(async () => { throw new Error('서가 정리 중') })
    const { trace, result, failure } = await answer(await openWorld(await temp(), engine), '신간 목록 보여줘')
    expect(result).toBeUndefined()
    expect(failure).toBeInstanceOf(Error)
    expect(trace.error).toBe('서가 정리 중')
  })

  it('gives a lookup ask the same menu and call shape as any other ask, and runs no search before the model', async () => {
    const jobs: { tools: string[]; maxCalls: number; tier?: string; effort?: string; searchedBefore: number }[] = []
    let searches = 0
    const engine = fake(async job => { jobs.push({ tools: job.tools.map(tool => tool.name), maxCalls: job.maxCalls, ...(job.tier ? { tier: job.tier } : {}), ...(job.effort ? { effort: job.effort } : {}), searchedBefore: searches }); return '알아봤어요.' })
    const search: AgentTool = { name: 'search_web', description: 'searches the web', argsSchema: { type: 'object' }, acts: false, run: async () => { searches++; return 'results for "x"\n1. x' } }
    const open: AgentTool = { name: 'open_page', description: 'opens a page', argsSchema: { type: 'object' }, acts: false, run: async () => 'page' }
    const shelf: AgentTool = { name: 'ppt_build', description: 'builds a deck', argsSchema: { type: 'object' }, acts: true, run: async () => 'unused' }
    for (const ask of ['오사카 이번 주말 비 소식 좀 찾아봐 줄래', '어제 나스닥 마감 시세랑 엔화 환율 알아봐 줘', '봇 두 개 써서 성수동 팝업이랑 연남동 전시 따로 조사해줘', '탕비실 커피머신 세척 순서 정리해 볼래']) {
      const world = await openWorld(await temp(), engine), { build } = await ownWork(world, ask, [search, open, shelf])
      await answer(world, ask, { tools: [search, open, shelf, build], maxCalls: 12 })
    }
    expect(searches).toBe(0)
    expect(jobs).toHaveLength(4)
    for (const job of jobs) expect(job).toEqual(jobs[3])
    expect(jobs[0]!.tools.slice(0, 3)).toEqual(['search_web', 'open_page', 'build'])
    expect(jobs[0]!.tier).toBe('small')
    expect(jobs[0]!.maxCalls).toBe(12)
  })

  it('gives a deck, a note, a file question, a correction and a plain telling the same chat menu and call shape: the small tier, no light effort, no shorter turn, no file read for the model, and build in place of the file-making tool', async () => {
    const jobs: { tools: string[]; maxCalls: number; tier?: string; effort?: string; system: string }[] = [], prompts: string[] = []
    const engine = fake(async job => { jobs.push({ tools: job.tools.map(tool => tool.name), maxCalls: job.maxCalls, ...(job.tier ? { tier: job.tier } : {}), ...(job.effort ? { effort: job.effort } : {}), system: job.system }); prompts.push(job.prompt); return '했어요.' })
    const reader: AgentTool = { name: 'file_read', description: 'reads a file', argsSchema: { type: 'object' }, acts: false, run: async () => 'unused' }
    const build: AgentTool = { name: 'ppt_build', description: 'builds a deck', argsSchema: { type: 'object' }, acts: true, run: async () => 'unused' }
    const dir = await temp()
    const world = await openWorld(dir, engine)
    await writeFile(join(world.paths.workspace, 'kitchen-duty.md'), '- 월: 설거지 담당 민서')
    const { build: making } = await ownWork(world, '신입 교육 일정', [reader, build])
    for (const ask of ['신입 교육 일정 슬라이드 다섯 장 만들어줘', 'kitchen-duty.md 요약해줘', 'budget-q4.csv에서 총합 얼마야?', '아니 그거 말고 엑셀로', '오늘 드디어 이사 끝냈어'])
      await answer({ ...world, history: [] }, ask, { tools: [reader, build, making], maxCalls: 12 })
    expect(jobs).toHaveLength(5)
    for (const job of jobs) expect(job).toEqual({ tools: ['file_read', 'build'], maxCalls: 12, tier: 'small', system: jobs[0]!.system })
    expect(prompts.join('\n')).not.toContain('설거지 담당 민서')
  })

  it('gives every lead turn, a plain telling or a remember ask, a keeping rule with no line to copy that says it was kept', async () => {
    const seen: string[] = []
    const engine = fake(async job => { seen.push([job.system, job.opening, job.prompt].join('\n')); return '좋네요.' })
    const world = await openWorld(await temp(), engine)
    for (const ask of ['우리 집 강아지가 어제 처음 동네 한 바퀴 돌았어', '내 자전거 보관함 번호 412번이야, 기억해 줘', '아 412 말고 421이었어'])
      await answer({ ...world, history: [] }, ask)
    expect(seen).toHaveLength(3)
    for (const input of seen) {
      expect(input).toContain(SPEAK_RULE)
      const examples = [...input.matchAll(/"([^"]*[가-힣][^"]*)"/g)].map(found => found[1]!)
      expect(examples).toEqual([])
      expect(examples.filter(line => /기억해|기억할|저장했어|적어 둘/.test(line))).toEqual([])
    }
  })

  it('gives a lookup ask the lead\'s own first line, like any other ask', async () => {
    const engine = fake(async job => { job.onToken?.('오사카 주말 예보부터 볼게요.'); job.onReset?.(); return '오사카는 토요일 오후에 비가 와요.' })
    const { trace } = await answer(await openWorld(await temp(), engine), '오사카는 토요일에 비 온대? 알아봐 줘')
    expect(trace.first?.text).toBe('오사카 주말 예보부터 볼게요.')
  })

  it('keeps no lane, first search or swap round in answer or ipc', () => {
    const ipc = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')
    const own = readFileSync(new URL('../src/main/answer.ts', import.meta.url), 'utf8')
    for (const file of [ipc, own]) expect(file).not.toMatch(/fastLane|firstSearch|swapRounds|laneToday|\bLANE_|laneSearches|laneChanged|searchFor|keepRead|skipWalls|lookup: true/)
    expect(own).not.toMatch(/firstLine|FirstLine|quick|\back:/)
  })

  it('ipc makes a bot\'s answer through answer, with no runBot call of its own', () => {
    const ipc = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')
    expect(ipc).not.toMatch(/\brunBot\b/)
    expect(ipc).not.toMatch(/beginFirstLine|endFirstLine|firstLineReady|beginAnswer/)
    expect(ipc).toContain('const ran = await answer({ paths, botId: bot.id, engine: team.leadEngine(channel, engine),')
  })

  it('has one entry and no begin-then-run split: nothing is shown before the lead speaks', async () => {
    const answering = await import('../src/main/answer.js')
    expect(answering).not.toHaveProperty('beginAnswer')
    const tokens: string[] = []
    const engine = fake(async job => { job.onToken?.('영수증부터 달별로 나눌게요.'); job.onReset?.(); return '영수증은 달별로 나눠 뒀어요.' })
    const { trace, result } = await answer(await openWorld(await temp(), engine), '영수증 폴더 달별로 나눠줘', { onToken: text => { tokens.push(text) } })
    expect(tokens).toEqual(['영수증부터 달별로 나눌게요.'])
    expect(trace.first?.text).toBe('영수증부터 달별로 나눌게요.')
    expect(result?.answer).toBe('영수증은 달별로 나눠 뒀어요.')
  })

  it('ipc calls answer once its setup is done, and the skill shortlist never holds the lead\'s start', () => {
    const ipc = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')
    const turn = ipc.slice(ipc.indexOf('async function handleChatSend('))
    const call = turn.indexOf('await answer({')
    for (const work of ['readChatAttachments(', 'await botToolSet({ channel, engine, settings, permission'])
      expect(turn.indexOf(work), work).toBeLessThan(call)
    const own = readFileSync(new URL('../src/main/answer.ts', import.meta.url), 'utf8')
    expect(own).not.toMatch(/namedText|namedBy|fileGiven|deskLane|deskKind|deskLight|closingBuilds/)
    expect(own).not.toContain('await skills()')
    expect(own).toContain('whenReady(skills ? skills() : Promise.resolve(undefined))')
    expect(ipc).not.toMatch(/\backs\b/)
  })
})

describe('a room is its own conversation', () => {
  it('a bot answering in a group room runs in that room\'s own session, whatever session its 1:1 options carried, and a result step runs in the speaker\'s own session with no tools', async () => {
    const keys: string[] = [], menus: number[] = []
    const engine = fake(async job => { keys.push(job.sessionKey ?? ''); menus.push(job.tools.length); return '좋아요.' })
    const world = await openWorld(await temp(), engine)
    const room = { id: 'room-7', name: '주말 모임', speaker: '가람' }
    await answer(world, '주말에 등산 갈까?', { internal: true })
    await answer({ ...world, room }, '주말에 등산 갈까?', { internal: true })
    await answer({ ...world, room }, '결과 정리해 줘', { internal: true, result: true })
    await answer(world, '결과 정리해 줘', { internal: true, result: true })
    expect(keys).toEqual([world.botId, `room-7@${world.botId}`, `room-7@${world.botId}`, world.botId])
    expect(menus.slice(2)).toEqual([0, 0])
    expect(menus[0]).toBeGreaterThan(0)
  })
})

describe('two tiers: the small lead hands a file to make to the big tier with build', () => {
  const build = (job: ToolSessionJob) => job.tools.find(one => one.name === 'build')!
  it('a file to make streams one sentence, calls build, and ends the turn; the big tier makes it as the bot\'s own part in its own session with the build menu', async () => {
    const jobs: ToolSessionJob[] = []
    const engine = fake(async job => {
      jobs.push(job)
      if (jobs.length > 1) return '동호회 예산 비교표를 엑셀로 만들었어요.'
      job.onToken?.('예산 비교표 만들게요.')
      job.onReset?.()
      await build(job).run({ what: '동호회 예산 비교 엑셀' }).catch(() => undefined)
      return ''
    })
    const world = await openWorld(await temp(), engine), ask = '사내 동호회 다섯 곳 올해 예산 비교표를 엑셀 파일로 만들어줘', work = await ownWork(world, ask)
    const ran = await answer(world, ask)
    expect(ran.trace.first?.text).toBe('예산 비교표 만들게요.')
    expect(ran.trace.final.text).toBe('')
    expect((await work.part()).result).toBe('동호회 예산 비교표를 엑셀로 만들었어요.')
    expect(jobs).toHaveLength(2)
    expect(jobs[0]!.tier).toBe('small')
    expect(jobs[1]!.tier).toBe('big')
    expect(jobs[1]!.sessionKey).toMatch(/:build$/)
    expect(jobs[0]!.tools.map(one => one.name)).not.toContain('file_create_workbook')
    expect(jobs[1]!.tools.map(one => one.name)).toContain('file_create_workbook')
    expect(jobs[1]!.tools.map(one => one.name)).not.toContain('build')
    expect(jobs[1]!.prompt).toContain(`Task: ${ask}`)
    expect(jobs[1]!.prompt).not.toContain('Your note on the Task')
    expect(jobs[1]!.prompt).not.toContain('동호회 예산 비교 엑셀')
  })

  it('words the person sent while the lead ran reach the lead, which hands the changed scope to its own part', async () => {
    const jobs: ToolSessionJob[] = []
    const typed = ['아 동쪽 화단도 같이 넣어줘']
    const plots: AgentTool = { name: 'read_note', description: 'reads plots', argsSchema: { type: 'object', properties: {} }, acts: false, run: async () => '북쪽, 남쪽, 서쪽 화단' }
    const deck: AgentTool = { name: 'ppt_build', description: 'builds a deck', argsSchema: { type: 'object', properties: {} }, acts: true, run: async () => 'unused' }
    const engine = fake(async job => {
      jobs.push(job)
      if (jobs.length > 1) return '네 화단 모종 배치를 발표 자료로 만들었어요.'
      expect(String(await job.tools.find(one => one.name === 'read_note')!.run({}))).toContain('동쪽 화단도')
      await build(job).run({ what: '북쪽, 남쪽, 서쪽, 동쪽 화단 모종 배치 발표 자료' }).catch(() => undefined)
      return ''
    })
    const world = await openWorld(await temp(), engine), ask = '아파트 화단 세 곳 봄 모종 배치를 발표 자료로 만들어줘', heard: string[] = [], work = await ownWork(world, ask, [plots, deck], heard)
    await answer(world, ask, { tools: [plots, deck, work.build], takeSteer: () => { const words = typed.splice(0); heard.push(...words); return words } })
    expect((await work.part()).result).toBe('네 화단 모종 배치를 발표 자료로 만들었어요.')
    expect(jobs).toHaveLength(2)
    expect(jobs[1]!.tools.map(one => one.name)).toEqual(['read_note', 'ppt_build'])
    expect(jobs[1]!.prompt).toContain('After the Task they also wrote, oldest first: "아 동쪽 화단도 같이 넣어줘". The Task is still done whole.')
    expect(jobs[1]!.prompt).not.toContain(`${ask}\n아 동쪽 화단도 같이 넣어줘`)
    expect(jobs[1]!.prompt).not.toContain('Your note on the Task')
  })

  it('a lead that said what it would do, then answered words that came in and called nothing since, gets one more round with that fact and starts the work there', async () => {
    const prompts: string[] = [], typed: string[] = [], shown: string[] = []
    const plots: AgentTool = { name: 'read_note', description: 'reads plots', argsSchema: { type: 'object', properties: {} }, acts: false, run: async () => '텃밭 네 두둑' }
    const sheet: AgentTool = { name: 'ppt_build', description: 'builds a sheet', argsSchema: { type: 'object', properties: {} }, acts: true, run: async () => 'unused' }
    const engine = fake(async job => {
      if (job.tools.every(one => one.name !== 'build')) return '두둑별 파종표를 만들었어요.'
      prompts.push(job.prompt)
      if (prompts.length === 1) {
        job.onToken?.('텃밭 두둑별 파종표를 만들게요.')
        job.onReset?.('read_note')
        typed.push('참, 달걀 한 판은 몇 개야?')
        await job.tools.find(one => one.name === 'read_note')!.run({})
        const aside = '달걀 한 판은 서른 개예요. 파종표는 이어서 만들게요.'
        job.onToken?.(aside)
        return aside
      }
      job.onReset?.('build')
      await build(job).run({ what: '텃밭 네 두둑 파종표' }).catch(() => undefined)
      job.onToken?.('파종표를 만들기 시작했어요.')
      return '파종표를 만들기 시작했어요.'
    })
    const world = await openWorld(await temp(), engine), ask = '텃밭 두둑별 봄 파종표 만들어줘', work = await ownWork(world, ask, [plots, sheet])
    const done = await answer(world, ask, { tools: [plots, sheet, work.build], takeSteer: () => typed.splice(0), onFirst: async text => { shown.push(text) }, onToken: text => { shown.push(text) } })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('called nothing for this message since')
    expect(prompts[1]).toContain(ask)
    expect((await work.part()).result).toBe('두둑별 파종표를 만들었어요.')
    expect(shown.join('|')).not.toContain('만들기 시작했어요')
    expect(shown.join('|')).toContain('달걀 한 판은 서른 개예요.')
    expect(done.delegated).toBe(true)
  })
  it('a reply that called no tool, to a message a reading of that message alone says takes one, gets one more round with that fact, and only the result reaches the person', async () => {
    const prompts: string[] = [], reads: string[] = [], shown: string[] = []
    const ferry: AgentTool = { name: 'read_note', description: 'reads the ferry times', argsSchema: { type: 'object', properties: {} }, acts: false, run: async () => '첫 배 06:40' }
    const engine = { ...fake(async job => {
      prompts.push(job.prompt)
      if (prompts.length === 1) { job.onToken?.('욕지도 가는 첫 배 시간을 찾아볼게요.'); return '욕지도 가는 첫 배 시간을 찾아볼게요.' }
      job.onReset?.('read_note')
      await job.tools.find(one => one.name === 'read_note')!.run({})
      job.onToken?.('첫 배는 6시 40분이에요.')
      return '첫 배는 6시 40분이에요.'
    }), run: async function* (call: { prompt: string }) { reads.push(call.prompt); yield { type: 'result', text: '{"start":"read_note","line":0}' } } } as unknown as Engine
    const ask = '내일 욕지도 들어가는 첫 배 몇 시야?'
    const done = await answer(await openWorld(await temp(), engine), ask, { tools: [ferry], onFirst: async text => { shown.push(text) }, onToken: text => { shown.push(text) } })
    expect(reads).toHaveLength(1)
    expect(reads[0]).toContain(ask)
    expect(reads[0]).not.toContain('찾아볼게요')
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('you called none for it')
    expect(prompts[1]).toContain(ask)
    expect(done.trace.first?.text).toBe('첫 배는 6시 40분이에요.')
    expect(shown.join('|')).not.toContain('찾아볼게요')
    expect(done.trace.final.text).toBe('첫 배는 6시 40분이에요.')
    expect(shown.join('|')).toContain('첫 배는 6시 40분이에요.')
  })
  it('a reply with no call is the whole turn when the reading says words answer the message or fails, two empty tool steps report a failure and an admitted call is never repeated', async () => {
    const ferry: AgentTool = { name: 'read_note', description: 'reads the ferry times', argsSchema: { type: 'object', properties: {} }, acts: false, run: async () => '첫 배 06:40' }
    const run = async (reading: string, lead: (job: ToolSessionJob, round: number) => Promise<string>) => {
      const prompts: string[] = [], reads: string[] = [], shown: string[] = []
      const engine = { ...fake(async job => { prompts.push(job.prompt); return lead(job, prompts.length) }), run: async function* (call: { prompt: string }) { reads.push(call.prompt); yield { type: 'result', text: reading } } } as unknown as Engine
      const done = await answer(await openWorld(await temp(), engine), '배 타면 멀미 심한 편이야', { tools: [ferry], onFirst: async text => { shown.push(text) }, onToken: text => { shown.push(text) } })
      return { prompts, reads, shown: shown.join('|'), done }
    }
    const spoken = async (job: ToolSessionJob, round: number) => { const text = round === 1 ? '멀미약은 타기 30분 전에 드세요.' : '다시 말씀드리면 멀미약을 챙기세요.'; job.onToken?.(text); return text }
    for (const reading of ['{"start":"reply","line":0}', 'not json']) {
      const plain = await run(reading, spoken)
      expect(plain.reads).toHaveLength(1)
      expect(plain.prompts).toHaveLength(1)
      expect(plain.done.trace.final.text).toBe('멀미약은 타기 30분 전에 드세요.')
    }
    const again = await run('{"start":"read_note","line":0}', spoken)
    expect(again.prompts).toHaveLength(2)
    expect(again.shown).not.toContain('다시 말씀드리면')
    expect(again.done.trace.final.text).toContain('시작하지 못했어요')
    expect(again.shown).not.toContain('멀미약')
    const called = await run('{"start":"read_note","line":0}', async job => { job.onReset?.('read_note'); await job.tools.find(one => one.name === 'read_note')!.run({}); job.onToken?.('첫 배는 6시 40분이에요.'); return '첫 배는 6시 40분이에요.' })
    expect(called.reads).toHaveLength(1)
    expect(called.done.trace.final.text).toBe('첫 배는 6시 40분이에요.')
    expect(called.prompts).toHaveLength(1)
  })
  it('a lead that answered words that came in and had called a tool since, or had said nothing of the work before them, is owed no such round', async () => {
    for (const pledge of [true, false]) {
      const prompts: string[] = [], typed: string[] = []
      const plots: AgentTool = { name: 'read_note', description: 'reads plots', argsSchema: { type: 'object', properties: {} }, acts: false, run: async () => '텃밭 네 두둑' }
      const engine = fake(async job => {
        prompts.push(job.prompt)
        if (pledge) job.onToken?.('텃밭 두둑을 먼저 볼게요.')
        job.onReset?.('read_note')
        typed.push('참, 달걀 한 판은 몇 개야?')
        await job.tools.find(one => one.name === 'read_note')!.run({})
        if (pledge) { job.onReset?.('read_note'); await job.tools.find(one => one.name === 'read_note')!.run({}) }
        const reply = '달걀 한 판은 서른 개예요. 두둑은 네 개예요.'
        job.onToken?.(reply)
        return reply
      })
      await answer(await openWorld(await temp(), engine), '텃밭 두둑이 몇 개야?', { tools: [plots], takeSteer: () => typed.splice(0), onFirst: async () => undefined })
      expect(prompts, String(pledge)).toHaveLength(1)
    }
  })
  it('a turn its caller runs as a teammate stays on the small tier and is offered no build', async () => {
    const jobs: ToolSessionJob[] = []
    const engine = fake(async job => { jobs.push(job); return '봉사 동아리 일정은 셋이 나눠 맡았어요.' })
    const { trace } = await answer(await openWorld(await temp(), engine), '봉사 동아리 이번 달 일정 셋이 나눠서 정리해줘', { role: 'teammate' })
    expect(jobs).toHaveLength(1)
    expect(jobs[0]!.tier).toBe('small')
    expect(jobs[0]!.tools.map(one => one.name)).not.toContain('build')
    expect(trace.final.text).toBe('봉사 동아리 일정은 셋이 나눠 맡았어요.')
  })

  it('a menu with nothing to make offers no build', async () => {
    const jobs: ToolSessionJob[] = []
    const engine = fake(async job => { jobs.push(job); return '반가워요.' })
    await answer(await openWorld(await temp(), engine), '안녕', { tools: [] })
    expect(jobs.map(job => job.tools.map(one => one.name))).toEqual([[]])
  })

  it('a stop during the lead step never starts the build step', async () => {
    const stop = new AbortController()
    let calls = 0
    const engine = fake(async job => {
      calls++
      job.onToken?.('정산표 시트 짤게요.')
      stop.abort()
      await build(job).run({ what: '정산표 시트' }).catch(() => undefined)
      return ''
    })
    const { trace } = await answer(await openWorld(await temp(), engine), '매출 장부로 분기 정산표 시트 짜줘', { signal: stop.signal })
    await wait(30)
    expect(calls).toBe(1)
    expect(trace.end).toBe('stop')
  })
})

describe('a correction, a file sort and a slide fix are the model\'s own tool calls; the host writes no reply', () => {
  const tool = (job: ToolSessionJob, name: string) => job.tools.find(one => one.name === name)!
  it('a correction reaches the model, whose keep_in_mind call replaces the old fact, and the thread stores the model\'s words', async () => {
    const { loadBotMemory, PERSON_MEMORY } = await import('core')
    let calls = 0
    const engine = fake(async job => {
      calls++
      if (calls === 1) { await tool(job, 'keep_in_mind').run({ kind: 'how', facts: ['내 단골 빵집은 전주점이다'] }, {}); return '알겠어요.' }
      expect(job.prompt).toContain('군산점')
      await tool(job, 'keep_in_mind').run({ kind: 'how', facts: ['내 단골 빵집은 군산점이다'], replaces: ['내 단골 빵집은 전주점이다'] }, {})
      return '군산점으로 고쳤어요.'
    })
    const world = await openWorld(await temp(), engine)
    await answer(world, '내 단골 빵집은 전주점이야, 잊지 말아줘')
    const { result } = await answer(world, '어 전주점 아니라 군산점이었어')
    expect(calls).toBe(2)
    expect(result?.answer).toBe('군산점으로 고쳤어요.')
    expect(result?.steps.map(step => step.tool)).toEqual(['keep_in_mind'])
    expect((await loadBotMemory(world.paths, PERSON_MEMORY)).facts.map(fact => fact.text)).toEqual(['내 단골 빵집은 군산점이다'])
    expect(world.history.filter(turn => turn.role === 'assistant').map(turn => turn.text)).toEqual(['알겠어요.', '군산점으로 고쳤어요.'])
  })

  it('a sort ask reaches the model with file_move on its menu, and the files move only by the model\'s call', async () => {
    const { mkdir, readdir } = await import('node:fs/promises')
    let menu: string[] = []
    const engine = fake(async job => {
      menu = job.tools.map(one => one.name)
      await tool(job, 'file_move').run({ moves: [{ from: '스캔본/영수증.jpg', to: '스캔본/사진/영수증.jpg' }, { from: '스캔본/계약서.pdf', to: '스캔본/문서/계약서.pdf' }] }, {})
      return '사진이랑 문서로 나눠 뒀어요.'
    })
    const world = await openWorld(await temp(), engine)
    await mkdir(join(world.paths.workspace, '스캔본'), { recursive: true })
    for (const name of ['영수증.jpg', '계약서.pdf']) await writeFile(join(world.paths.workspace, '스캔본', name), name)
    const { result } = await answer(world, '스캔본 안에 있는 거 사진 문서 나눠서 넣어놔')
    expect(menu).toContain('file_move')
    expect(result?.answer).toBe('사진이랑 문서로 나눠 뒀어요.')
    expect((await readdir(join(world.paths.workspace, '스캔본'))).sort()).toEqual(['문서', '사진'])
    expect(world.history.at(-1)).toEqual({ role: 'assistant', text: '사진이랑 문서로 나눠 뒀어요.' })
  })

  it('file_move tells the model no folder of the machine, and moves by a relative or an in-workspace absolute path but nothing outside', async () => {
    const { mkdir, readdir } = await import('node:fs/promises')
    const outside = join(await temp(), 'bus.pdf')
    await writeFile(outside, 'bus')
    let described = '', moved = '', refused = ''
    const engine = fake(async job => {
      const move = tool(job, 'file_move')
      described = move.description
      moved = await move.run({ moves: [{ from: 'receipts/2026-10-taxi.pdf', to: 'receipts/2026-10/taxi.pdf' }, { from: join(world.paths.workspace, 'receipts', '2026-11-lunch.pdf'), to: 'receipts/2026-11/lunch.pdf' }] }, {}) as string
      refused = await Promise.resolve(move.run({ moves: [{ from: outside, to: 'receipts/bus.pdf' }] }, {})).then(String, (error: Error) => error.message)
      return '달별 폴더로 나눴어요.'
    })
    const world = await openWorld(await temp(), engine)
    await mkdir(join(world.paths.workspace, 'receipts'), { recursive: true })
    for (const name of ['2026-10-taxi.pdf', '2026-11-lunch.pdf']) await writeFile(join(world.paths.workspace, 'receipts', name), name)
    await answer(world, '영수증을 달별 폴더로 나눠줘')
    expect(described).toBe('Move or rename their files and folders by workspace-relative paths, up to 500 at once. Makes folders, never overwrites or deletes, needs no approval.')
    expect(described).not.toContain(world.paths.workspace)
    expect(moved).toContain('"moved":2,')
    expect((await readdir(join(world.paths.workspace, 'receipts'))).sort()).toEqual(['2026-10', '2026-11'])
    expect(await readdir(join(world.paths.workspace, 'receipts', '2026-10'))).toEqual(['taxi.pdf'])
    expect(await readdir(join(world.paths.workspace, 'receipts', '2026-11'))).toEqual(['lunch.pdf'])
    expect(refused).toContain("Only the person's own files")
    expect(await readdir(dirname(outside))).toEqual(['bus.pdf'])
  })

  it('a slide title ask reaches the lead with the reading tools and build, and the build step gets the editing tool; nothing is edited before it is asked', async () => {
    const menus: string[][] = []
    let asked = ''
    const engine = fake(async job => {
      menus.push(job.tools.map(one => one.name))
      if (menus.length === 1) { asked = job.prompt; await tool(job, 'build').run({ what: '두 번째 장 제목 고치기' }).catch(() => undefined); return '' }
      return '두 번째 장 제목을 "올해 목표"로 바꿨어요.'
    })
    const world = await openWorld(await temp(), engine), ask = '아까 그 발표자료 두 번째 장 머리글 "올해 목표"로 고쳐줘', work = await ownWork(world, ask)
    await answer(world, ask)
    const result = await work.part()
    expect(asked).toContain('올해 목표')
    expect(menus[0]).toEqual(expect.arrayContaining(['file_read_package', 'build']))
    expect(menus[0]).not.toContain('file_edit_package')
    expect(menus[1]).toEqual(expect.arrayContaining(['file_read_package', 'file_edit_package']))
    expect(result.result).toBe('두 번째 장 제목을 "올해 목표"로 바꿨어요.')
  })

  it('answer.ts has no reply of its own', () => {
    const own = readFileSync(new URL('../src/main/answer.ts', import.meta.url), 'utf8')
    expect(own).not.toMatch(/desk-lane|keptFix|plainKeep|slideTitleFix|fixSlideTitle|sortByKind|keepAsk|const host/)
    expect(own).toContain("return runBot({ engine, workdir: engineCwd(paths), tools: (unheard || scheduled ? menu : listsHandedOver(menu, () => unstarted, () => message)).map(handOver).map(kept) }, message, {")
  })
})

describe('a delegating step keeps only its first line', () => {
  const handing = (said: { before?: string; after: string }): Engine => ({
    id: 'mock', desktopToolIsolation: true,
    detect: async () => ({ installed: true, loggedIn: true }),
    run: async function* () { yield { type: 'result', text: '' } },
    runTools: async (job: ToolSessionJob) => {
      if (said.before) job.onToken?.(said.before)
      const assign = job.tools.find(tool => tool.name === 'assign')!
      job.onReset?.('assign')
      await assign.run({ parts: [{ who: '서진', brief: '사내 체육대회 장소 후보 찾기' }] }, { task: '' })
      job.onToken?.(said.after)
      return { answer: said.after }
    },
  }) as unknown as Engine
  const assign: AgentTool = { name: 'assign', description: 'hands work over', argsSchema: { type: 'object' }, acts: false, facts: true, run: async () => JSON.stringify({ started: [{ who: '서진', part: '체육대회 장소' }] }) }

  it('stores the line written before the call once, streams nothing after it, and answers nothing: the first line and the item are the whole turn', async () => {
    const kept: string[] = [], streamed: string[] = []
    const done = await answer(await openWorld(await temp(), handing({ before: '서진한테 장소 찾아달라고 할게요.', after: '서진한테 넘겼어요.' })), '체육대회 장소 서진한테 알아봐 달라고 해', { tools: [assign], onFirst: async text => { kept.push(text) }, onToken: text => { streamed.push(text) } })
    expect(kept).toEqual(['서진한테 장소 찾아달라고 할게요.'])
    expect(streamed).toEqual([])
    expect(done.result?.answer).toBe('')
    expect(done.first).toBe('서진한테 장소 찾아달라고 할게요.')
    expect(done.delegated).toBe(true)
  })

  it('a turn that keeps no first bubble, as in a group room, gets its line before the call as live text at the call, and the text after the hand-off is its one answer', async () => {
    const streamed: string[] = [], steps: string[] = []
    const done = await answer(await openWorld(await temp(), handing({ before: '서진한테 대관 가능한 곳 물어볼게요.', after: '서진한테 넘겼어요.' })), '송년회 장소 서진한테 좀 부탁해 줘', { tools: [assign], onToken: text => { streamed.push(text) }, onStep: line => { steps.push(line) } })
    expect(streamed).toEqual(['서진한테 대관 가능한 곳 물어볼게요.', '서진한테 넘겼어요.'])
    expect(steps.join('\n')).not.toContain('서진한테 대관 가능한 곳 물어볼게요.')
    expect(done.first).toBeUndefined()
    expect(done.delegated).toBeUndefined()
    expect(done.result?.answer).toBe('서진한테 넘겼어요.')
  })

  it('with no line before the call, keeps no first line and the text after the call is the answer', async () => {
    const kept: string[] = []
    const done = await answer(await openWorld(await temp(), handing({ after: '서진한테 장소 후보 찾아 달라고 맡겼어요.' })), '체육대회 장소 서진한테 알아봐 달라고 해', { tools: [assign], onFirst: async text => { kept.push(text) } })
    expect(kept).toEqual([])
    expect(done.result?.answer).toBe('서진한테 장소 후보 찾아 달라고 맡겼어요.')
    expect(done.first).toBeUndefined()
    expect(done.delegated).toBeUndefined()
  })

  it('a step that read something before it handed work over keeps only its first line too: once work is handed over, nothing it writes afterwards is kept', async () => {
    const look: AgentTool = { name: 'search_web', description: 'searches', argsSchema: { type: 'object' }, acts: false, run: async () => 'results' }
    const engine = { ...handing({ before: '장소부터 볼게요.', after: '잠실 체육관이 비어 있어요. 서진한테 예약도 맡겼어요.' }) } as Engine
    const runTools = engine.runTools!
    engine.runTools = async job => { job.onToken?.('장소부터 볼게요.'); job.onReset?.('search_web'); await job.tools.find(tool => tool.name === 'search_web')!.run({}, { task: '' }); return runTools({ ...job, onToken: () => undefined }) }
    const done = await answer(await openWorld(await temp(), engine), '체육대회 장소 찾고 서진한테 예약 맡겨', { tools: [assign, look], onFirst: async () => undefined })
    expect(done.result?.answer).toBe('')
    expect(done.first).toBe('장소부터 볼게요.')
    expect(done.delegated).toBe(true)
  })

  it('a step that changes the team first, then hands work over, then writes more stores its first line at the hand-off, not at the team change, and streams nothing after the hand-off', async () => {
    const team: AgentTool = { name: 'team', description: 'changes the team', argsSchema: { type: 'object' }, acts: false, facts: true, run: async () => JSON.stringify({ added: ['라온', '보미'] }) }
    const engine = { ...handing({ after: '라온이랑 보미한테 나눠 줬어요. 다른 조건이 있으면 알려 주세요.' }) } as Engine
    const runTools = engine.runTools!
    const kept: string[] = [], streamed: string[] = []
    let keptAtTeam = -1
    engine.runTools = async job => { job.onToken?.('둘을 팀에 넣고 나눠 줄게요.'); job.onReset?.('team'); await job.tools.find(tool => tool.name === 'team')!.run({}, { task: '' }); keptAtTeam = kept.length; return runTools(job) }
    const done = await answer(await openWorld(await temp(), engine), '봄 소풍 도시락 집이랑 버스 대절 알아볼 사람 둘 만들어서 맡겨 줘', { tools: [team, assign], onFirst: async text => { kept.push(text) }, onToken: text => { streamed.push(text) } })
    expect(keptAtTeam).toBe(0)
    expect(kept).toEqual(['둘을 팀에 넣고 나눠 줄게요.'])
    expect(streamed).toEqual([])
    expect(done.result?.answer).toBe('')
    expect(done.first).toBe('둘을 팀에 넣고 나눠 줄게요.')
    expect(done.delegated).toBe(true)
  })

  it('a team change that itself starts the work shows the sentence written before it as the first line and nothing written after it; one that starts nothing keeps that sentence unseen', async () => {
    const run = async (fact: object, after: string) => {
      const team: AgentTool = { name: 'team', description: 'changes the team', argsSchema: { type: 'object' }, acts: false, facts: true, run: async () => JSON.stringify(fact) }
      const kept: string[] = [], streamed: string[] = []
      let keptAtTeam = -1
      const engine = fake(async job => { job.onToken?.('둘 만들어서 바로 알아보게 할게요.'); job.onReset?.('team'); await job.tools.find(tool => tool.name === 'team')!.run({}, { task: '' }); await Promise.resolve(); keptAtTeam = kept.length; job.onToken?.(after); return after })
      const done = await answer(await openWorld(await temp(), engine), '김장 배추 값이랑 절임 배추 파는 곳 알아볼 사람 둘 만들어서 알아봐 줘', { tools: [team], onFirst: async text => { kept.push(text) }, onToken: text => { streamed.push(text) } })
      return { done, kept, streamed, keptAtTeam }
    }
    const started = await run({ started: [{ who: '가람', part: '배추 값' }, { who: '나래', part: '절임 배추' }], addedToTeam: ['가람', '나래'] }, '가람이랑 나래가 알아보고 있어요.')
    expect(started.keptAtTeam).toBe(1)
    expect(started.kept).toEqual(['둘 만들어서 바로 알아보게 할게요.'])
    expect(started.streamed).toEqual([])
    expect(started.done.result?.answer).toBe('')
    expect(started.done.delegated).toBe(true)
    const added = await run({ added: ['가람', '나래'] }, '가람이랑 나래를 팀에 넣었어요.')
    expect(added.kept).toEqual([])
    expect(added.done.result?.answer).toBe('가람이랑 나래를 팀에 넣었어요.')
    expect(added.done.first).toBeUndefined()
  })

  it('once a step has handed work out, its own web search and page reads come back refused as a fact, its file read still runs, and a teammate\'s step is not held by it', async () => {
    const ran: string[] = []
    const tool = (name: string): AgentTool => ({ name, description: name, argsSchema: { type: 'object' }, acts: false, run: async () => { ran.push(name); return `${name} ran` } })
    const reads = ['search_web', 'open_page', 'read_pages', 'read_open_page', 'read_file', 'keep_in_mind']
    const seen: Record<string, string> = {}
    const engine = { ...handing({ after: '' }) } as Engine
    engine.runTools = async job => {
      const call = async (name: string, label: string) => { const out = await job.tools.find(one => one.name === name)!.run({}, { task: '' }); seen[label] = typeof out === 'string' ? out : out.text }
      await call('search_web', 'before')
      job.onToken?.('윤슬한테 맡길게요.')
      job.onReset?.('assign')
      await job.tools.find(one => one.name === 'assign')!.run({ parts: [{ who: '윤슬', covers: '등대 개방 시간', brief: '묵호 등대 개방 시간 찾기' }] }, { task: '' })
      for (const name of reads) await call(name, name)
      return { answer: '' }
    }
    await answer(await openWorld(await temp(), engine), '묵호 등대 언제 여는지 윤슬한테 알아봐 달라고 해', { tools: [assign, ...reads.map(tool)], onFirst: async () => undefined })
    expect(seen['before']).toContain('search_web ran')
    for (const name of ['search_web', 'open_page', 'read_pages', 'read_open_page']) { expect(seen[name]).toContain('"reason":"parts-out"'); expect(seen[name]).not.toContain(' ran') }
    expect(JSON.stringify(Object.values(seen))).not.toMatch(/[가-힣]/u)
    for (const name of ['read_file', 'keep_in_mind']) expect(seen[name]).toContain(`${name} ran`)
    expect(ran).toEqual(['search_web', 'read_file', 'keep_in_mind'])
    ran.length = 0
    await answer(await openWorld(await temp(), engine), '묵호 등대 개방 시간 찾기', { tools: [assign, ...reads.map(tool)], internal: true, role: 'teammate', teammate: { who: 'You are 윤슬.', rule: '' } })
    expect(ran).toEqual(['search_web', ...reads])
  })

  it('words the person sent after the hand-off lift the hold: the same step may search for them', async () => {
    const said = ['그리고 오늘 묵호 날씨는?'], ran: string[] = []
    const search: AgentTool = { name: 'search_web', description: 'searches', argsSchema: { type: 'object' }, acts: false, run: async () => { ran.push('search_web'); return 'results' } }
    const engine = { ...handing({ after: '' }) } as Engine
    let asked = 0
    engine.runTools = async job => {
      if (asked++) return { answer: '' }
      await job.tools.find(one => one.name === 'assign')!.run({ parts: [{ who: '윤슬', covers: '등대 개방 시간', brief: '묵호 등대 개방 시간 찾기' }] }, { task: '' })
      await job.tools.find(one => one.name === 'search_web')!.run({}, { task: '' })
      return { answer: '맑아요.' }
    }
    await answer(await openWorld(await temp(), engine), '묵호 등대 언제 여는지 윤슬한테 알아봐 달라고 해', { tools: [assign, search], takeSteer: () => said.splice(0) })
    expect(ran).toEqual(['search_web'])
  })

  it('a step that read a message the person sent meanwhile keeps the text it wrote for that message', async () => {
    const asked = ['회의실 프로젝터 리모컨 어디 있지?'], reply = '리모컨은 회의실 서랍 맨 위 칸에 있어요.'
    const engine = { ...handing({ after: '' }) } as Engine
    engine.runTools = async job => {
      job.onToken?.('서진한테 장소 찾아달라고 할게요.')
      job.onReset?.('assign')
      const seen = await job.tools.find(tool => tool.name === 'assign')!.run({ parts: [{ who: '서진', brief: '사내 체육대회 장소 후보 찾기' }] }, { task: '' })
      const text = typeof seen === 'string' ? seen : seen.text
      return { answer: text.includes('리모컨') ? reply : '' }
    }
    const done = await answer(await openWorld(await temp(), engine), '체육대회 장소 서진한테 알아봐 달라고 해', { tools: [assign], onFirst: async () => undefined, takeSteer: () => asked.splice(0) })
    expect(asked).toEqual([])
    expect(done.result?.answer).toBe(reply)
    expect(done.delegated).toBeUndefined()
  })

  it('a step that answered a message sent meanwhile in a bubble before it handed work out writes no third bubble after the hand-off', async () => {
    const typed = ['온실 환기창 수리 견적도 같이 봐줘'], firsts: string[] = []
    const search: AgentTool = { name: 'search_web', description: 'searches', argsSchema: { type: 'object' }, acts: false, run: async () => 'results' }
    const engine = { ...handing({ after: '' }) } as Engine
    engine.runTools = async job => {
      job.onToken?.('온실 난방기 견적부터 찾아볼게요.')
      job.onReset?.('search_web')
      await job.tools.find(tool => tool.name === 'search_web')!.run({}, { task: '' })
      job.onToken?.('환기창 수리 견적도 같이 맡길게요.')
      job.onReset?.('assign')
      await job.tools.find(tool => tool.name === 'assign')!.run({ parts: [{ who: '서진', covers: '난방기 견적', brief: '온실 난방기 견적 찾기' }, { who: '윤슬', covers: '환기창 견적', brief: '온실 환기창 수리 견적 찾기' }] }, { task: '' })
      return { answer: '서진과 윤슬이 견적 두 가지를 찾고 있어요. 끝나면 한 번에 정리해 드릴게요.' }
    }
    const done = await answer(await openWorld(await temp(), engine), '온실 난방기 견적 좀 알아봐줘', { tools: [assign, search], onFirst: async text => { firsts.push(text) }, takeSteer: () => typed.splice(0) })
    expect(typed).toEqual([])
    expect(firsts).toEqual(['온실 난방기 견적부터 찾아볼게요.', '환기창 수리 견적도 같이 맡길게요.'])
    expect(done.result?.answer).toBe('')
    expect(done.delegated).toBe(true)
  })
  it('a line back that was already shown when the next hand-off follows it is the bubble for the message sent meanwhile: nothing written after that hand-off is shown', async () => {
    const typed = ['옥상 방수 공사 견적도 같이 봐줘'], shown: string[] = [], line = '방수 공사 견적도 바로 넣을게요. 한 명 더 만들어서 부탁해 둘게요.'
    const facts = [{ started: [{ who: '난간 담당', part: '난간 견적' }], addedToTeam: ['난간 담당'] }, { started: [{ who: '방수 담당', part: '방수 견적' }], addedToTeam: ['방수 담당'] }]
    const team: AgentTool = { name: 'team', description: 'changes the team', argsSchema: { type: 'object' }, acts: false, facts: true, run: async () => JSON.stringify(facts.shift()) }
    const engine = fake(async job => {
      const make = async (): Promise<void> => { job.onReset?.('team'); await job.tools.find(tool => tool.name === 'team')!.run({}, { task: '' }); await Promise.resolve() }
      await make()
      job.onToken?.(line)
      await make()
      const after = '난간 담당이랑 방수 담당이 견적을 찾기 시작했어요. 끝나면 한 번에 정리해 드릴게요.'
      job.onToken?.(after)
      return after
    })
    const done = await answer(await openWorld(await temp(), engine), '옥상 난간 견적 알아볼 사람 하나 만들어서 알아봐 줘', { tools: [team], onFirst: async text => { shown.push(text) }, onToken: text => { shown.push(text) }, takeSteer: () => typed.splice(0) })
    expect(typed).toEqual([])
    expect(shown).toEqual([line])
    expect(done.result?.answer).toBe('')
    expect(done.delegated).toBe(true)
  })
  it('a step that read a message sent meanwhile and then hands work out with a sentence in the call shows that sentence as its line back, and nothing it writes after the hand-off', async () => {
    const typed = ['온실 환기창 수리 견적도 같이 봐줘'], firsts: string[] = []
    const search: AgentTool = { name: 'search_web', description: 'searches', argsSchema: { type: 'object' }, acts: false, run: async () => 'results' }
    const engine = { ...handing({ after: '' }) } as Engine
    engine.runTools = async job => {
      job.onToken?.('온실 난방기 견적부터 찾아볼게요.')
      job.onReset?.('search_web')
      await job.tools.find(tool => tool.name === 'search_web')!.run({}, { task: '' })
      job.onReset?.('assign')
      await job.tools.find(tool => tool.name === 'assign')!.run({ say: '환기창 수리 견적도 같이 맡길게요.', parts: [{ who: '서진', covers: '난방기 견적', brief: '온실 난방기 견적 찾기' }, { who: '윤슬', covers: '환기창 견적', brief: '온실 환기창 수리 견적 찾기' }] }, { task: '' })
      return { answer: 'Two teammates are on the quotes now. They will send each result back here.' }
    }
    const done = await answer(await openWorld(await temp(), engine), '온실 난방기 견적 좀 알아봐줘', { tools: [assign, search], onFirst: async text => { firsts.push(text) }, takeSteer: () => typed.splice(0) })
    expect(typed).toEqual([])
    expect(firsts).toEqual(['온실 난방기 견적부터 찾아볼게요.', '환기창 수리 견적도 같이 맡길게요.'])
    expect(done.result?.answer).toBe('')
    expect(done.delegated).toBe(true)
  })
})

describe('who a bot is told it is, and who it is told is there', () => {
  it('a speaker in a group room is given the room\'s other members and what each is doing, never the whole team; in its own room it is given the team; a role equal to the name is said once', async () => {
    const jobs: ToolSessionJob[] = []
    const world = await openWorld(await temp(), fake(async job => { jobs.push(job); return '네.' }))
    const made: Record<string, string> = {}
    for (const [name, label] of [['누리', '정산'], ['한울', '섭외'], ['다래', '번역'], ['울릉도 배편', '울릉도 배편']] as const) made[name] = (await updateBot(world.paths, (await createBot(world.paths, { name, purpose: label })).id, { label })).id
    const room = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom([made['누리']!, made['한울']!], bots); rooms.push(one); return one })
    if (!room.ok) throw new Error(room.reason)
    await answer({ ...world, botId: made['누리']!, history: [], room: { id: room.value.id, name: room.value.name, speaker: '누리' } }, '오늘 날씨 좋네', { tools: [] })
    const inRoom = jobs.at(-1)!.prompt
    expect(inRoom).toContain('The other members of this room:\n- 한울 (섭외)')
    expect(inRoom).not.toMatch(/Your team:|다래|울릉도|Openus/)
    await answer({ ...world, botId: made['누리']!, history: [] }, '오늘 날씨 좋네', { tools: [] })
    const own = jobs.at(-1)!
    for (const name of ['한울', '다래', '울릉도 배편']) expect(own.prompt).toContain(`- ${name} (`)
    expect(own.prompt).toContain('Your team:')
    expect(own.system.split('\n')[0]).toBe('You are 누리, a capable, friendly colleague on this person\'s team, talking with them on a messenger. 정산 is your work, not a limit on what you talk about.')
    expect(`${own.system}\n${own.prompt}`.split('정산').length - 1).toBe(1)
    await answer({ ...world, botId: made['울릉도 배편']!, history: [] }, '오늘 날씨 좋네', { tools: [] })
    const same = jobs.at(-1)!
    expect(same.system.split('\n')[0]).toBe('You are 울릉도 배편, a capable, friendly colleague on this person\'s team, talking with them on a messenger. That name is your work, not a limit on what you talk about.')
    expect(`${same.system}\n${same.prompt}`.split('울릉도 배편').length - 1).toBe(1)
  })
})

describe('a reply that does not read in the room\'s language is written again before anything of it is shown', () => {
  const speaking = (replies: string[], prompts: string[]): Engine => fake(async job => { prompts.push(job.prompt); const text = replies.shift()!; job.onToken?.(text); return text })
  it('a lead that answers a Korean room in English is owed one round with that fact, and the room gets only what it wrote there', async () => {
    const prompts: string[] = [], shown: string[] = []
    const world = await openWorld(await temp(), speaking(['The three seed trays are labelled now. Should I water them as well?', '모종판 세 개에 이름표를 붙였어요.'], prompts))
    const done = await answer(world, '모종판마다 이름표 붙여줘', { tools: [], onToken: text => shown.push(text) })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('not written in Korean')
    expect(prompts[1], 'the note names the message it is about').toContain('모종판마다 이름표 붙여줘')
    expect(done.result!.answer).toBe('모종판 세 개에 이름표를 붙였어요.')
    expect(shown.join('')).toBe('모종판 세 개에 이름표를 붙였어요.')
    expect(world.history.at(-1)).toMatchObject({ role: 'assistant', text: '모종판 세 개에 이름표를 붙였어요.' })
  })
  it('a plan said in another language with nothing called yet is no reply to write again: the round says nothing is started and to start it with the tools, and a reply held after a call says no such thing', async () => {
    const prompts: string[] = [], ran: string[] = []
    const shelf: AgentTool = { name: 'file_move', effect: 'act', acts: false, description: 'moves', argsSchema: { type: 'object', properties: {} }, run: async () => { ran.push('moved'); return 'moved 4 files' } }
    const planning = fake(async job => { prompts.push(job.prompt); if (prompts.length === 1) { const text = 'I will sort the glaze recipes into a folder per kiln first.'; job.onToken?.(text); return text } await job.tools.find(one => one.name === 'file_move')!.run({}); const text = '유약 레시피를 가마별 폴더로 옮겼어요.'; job.onToken?.(text); return text })
    const world = await openWorld(await temp(), planning)
    const done = await answer(world, '유약 레시피 파일들 가마별로 나눠 담아줘', { tools: [shelf] })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('No tool has been called for their message yet, so nothing is started, made or looked up for it: when it asks for work, do or start that now with the tools before you write')
    expect(ran).toEqual(['moved'])
    expect(done.result!.answer).toBe('유약 레시피를 가마별 폴더로 옮겼어요.')
    const after: string[] = []
    const called = fake(async job => { after.push(job.prompt); if (after.length === 1) { await job.tools.find(one => one.name === 'file_move')!.run({}); const text = 'The glaze recipes are in one folder per kiln now.'; job.onToken?.(text); return text } const text = '유약 레시피를 가마별 폴더에 담았어요.'; job.onToken?.(text); return text })
    await answer(await openWorld(await temp(), called), '유약 레시피 파일들 가마별로 나눠 담아줘', { tools: [shelf] })
    expect(after).toHaveLength(2)
    expect(after[1]).toContain('not written in Korean')
    expect(after[1]).not.toContain('No tool has been called')
  })
  it('a reply that opens with a remark in another language over an answer in the room\'s language is told which opening it is and to write the rest again word for word; a reply with no such answer under it gets the plain note', async () => {
    const prompts: string[] = [], shown: string[] = []
    const rest = '첫 배는 아침 7시 10분에 떠요.\n\n막배는 저녁 6시 40분이에요.'
    const world = await openWorld(await temp(), speaking([`Here is the ferry timetable I found. It has both boats.\n\n${rest}`, rest], prompts))
    const done = await answer(world, '섬 가는 배 시간 알려줘', { tools: [], onToken: text => shown.push(text) })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('opens with text that is not in Korean')
    expect(prompts[1]).toContain(JSON.stringify(JSON.stringify('Here is the ferry timetable I found. It has both boats.')).slice(1, -1))
    expect(prompts[1]).toContain('write it again as it was, all of it and word for word, beginning with its own first words')
    expect(prompts[1]).toContain(`The opening is left out, as a quote too, unless their message ${JSON.stringify(JSON.stringify('섬 가는 배 시간 알려줘')).slice(1, -1)} asked for text in another language and the opening is that text`)
    expect(prompts[1]).not.toContain('Text their message asked for in another language is not to be put into the room\'s language')
    expect(prompts[1]).not.toContain('No tool has been called')
    expect(shown.join('')).toBe(rest)
    expect(done.result!.answer).toBe(rest)
    const plain: string[] = []
    await answer(await openWorld(await temp(), speaking(['Here is the ferry timetable I found.\n\nThe first boat leaves at ten past seven.', rest], plain)), '섬 가는 배 시간 알려줘', { tools: [] })
    expect(plain[1]).toContain('is not written in Korean')
    expect(plain[1]).not.toContain('opens with text')
  })
  it('a Korean reply with one stray English word is told that word, never that the whole reply is in another language', async () => {
    const prompts: string[] = [], shown: string[] = []
    const world = await openWorld(await temp(), speaking(['화분 자리는 바꿨고 checklist 는 내일 드릴게요.', '화분 자리는 바꿨고 점검표는 내일 드릴게요.'], prompts))
    const done = await answer(world, '화분 자리 어떻게 됐어?', { tools: [], onToken: text => shown.push(text) })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain(JSON.stringify(JSON.stringify('checklist')).slice(1, -1))
    expect(prompts[1]).toContain('which is not Korean')
    expect(prompts[1]).not.toContain('not written in Korean')
    expect(shown.join('')).toBe('화분 자리는 바꿨고 점검표는 내일 드릴게요.')
    expect(done.result!.answer).toBe('화분 자리는 바꿨고 점검표는 내일 드릴게요.')
  })
  it('a name in small letters that a reply in the room already holds is no stray word in a later turn about it, while a small-letter word the room never held is still held', async () => {
    const prompts: string[] = []
    const world = await openWorld(await temp(), fake(async job => { prompts.push(job.prompt); const text = 'nimbusinn 쪽이 조식이 없어서 그만큼 싸요.\n\n달빛여관은 조식 포함이에요.'; job.onToken?.(text); return text }))
    world.history.push({ role: 'user', text: '역 근처 숙소 두 곳만 찾아줘' }, { role: 'assistant', text: 'nimbusinn 52,000원, 달빛여관 61,000원이에요.' })
    const done = await answer(world, '첫 번째는 왜 더 싸?', { tools: [] })
    expect(prompts).toHaveLength(1)
    expect(done.result!.answer).toBe('nimbusinn 쪽이 조식이 없어서 그만큼 싸요.\n\n달빛여관은 조식 포함이에요.')
    const other: string[] = []
    const fresh = await openWorld(await temp(), fake(async job => { other.push(job.prompt); const text = other.length > 1 ? '첫 번째는 조식이 없어서 그만큼 싸요.' : 'nimbusinn 쪽이 조식이 없어서 그만큼 싸요.\n\n달빛여관은 조식 포함이에요.'; job.onToken?.(text); return text }))
    await answer(fresh, '첫 번째는 왜 더 싸?', { tools: [] })
    expect(other).toHaveLength(2)
  })
  it('a seller\'s name a tool of the turn returned is no stray word: the reply that holds it is shown as written, with no second round', async () => {
    const prompts: string[] = []
    const shop: AgentTool = { name: 'search_web', effect: 'read', acts: false, description: 'searches', argsSchema: { type: 'object', properties: {} }, run: async () => 'rows: velomart 41,000원 | 달빛상회 43,500원' }
    const looked = fake(async job => { prompts.push(job.prompt); await job.tools.find(one => one.name === 'search_web')!.run({}); const text = '자전거 전조등은 velomart 41,000원이 가장 싸요.\n\n다음은 달빛상회 43,500원이에요.'; job.onToken?.(text); return text })
    const done = await answer(await openWorld(await temp(), looked), '자전거 전조등 제일 싼 데 어디야?', { tools: [shop] })
    expect(prompts).toHaveLength(1)
    expect(done.result!.answer).toBe('자전거 전조등은 velomart 41,000원이 가장 싸요.\n\n다음은 달빛상회 43,500원이에요.')
  })
  it('a toast the person asked for in English is shown once it comes as a quote: the note of the round that held it back says how, and the quoted lines are stored with the Korean around them', async () => {
    const prompts: string[] = [], shown: string[] = []
    const toast = '> To the two of you: may the kettle always be warm and the door always open.'
    const world = await openWorld(await temp(), speaking(['To the two of you: may the kettle always be warm and the door always open.', `집들이 건배사예요.\n\n${toast}\n\n잔을 들고 천천히 읽으면 돼요.`], prompts))
    const done = await answer(world, '집들이 건배사를 영어로 한 줄 써줘', { tools: [], onToken: text => shown.push(text) })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('is not to be put into the room\'s language: write that same text again, each of its lines after \\"> \\"')
    expect(prompts[1]).toContain('and it is shown as a quote, under one short sentence of yours in the room\'s language. Anything else')
    expect(prompts[1].indexOf('write that same text again')).toBeLessThan(prompts[1].indexOf('is written in Korean'))
    expect(shown.join('')).toContain(toast)
    expect(done.result!.answer).toBe(`집들이 건배사예요.\n\n${toast}\n\n잔을 들고 천천히 읽으면 돼요.`)
  })
  it('text asked for in another language that opened the reply bare comes back as a quote before the rest and is shown as written, in one round', async () => {
    const prompts: string[] = [], shown: string[] = []
    const line = 'The ferry leaves at nine every morning.', note = '선착장 안내판에 붙일 문장이에요.'
    const world = await openWorld(await temp(), speaking([`${line}\n\n${note}`, `> ${line}\n\n${note}`], prompts))
    const done = await answer(world, '"배는 매일 아침 9시에 떠요"를 영어 한 문장으로 써줘', { tools: [], onToken: text => shown.push(text) })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('your reply opens with text that is not in Korean')
    expect(shown.join('')).toBe(`> ${line}\n\n${note}`)
    expect(done.result!.answer).toBe(`> ${line}\n\n${note}`)
  })
  it('a paragraph after the shown one that is not in the room\'s language is written again from there: what was shown stays, once, and the other language is never shown; when nothing is written there the answer stands', async () => {
    for (const again of ['반음지면 하루 걸러 한 번이면 돼요.', '']) {
      const prompts: string[] = [], shown: string[] = [], rounds = ['A shaded balcony only needs water every other day, so check the soil first.', again]
      const world = await openWorld(await temp(), fake(async job => {
        prompts.push(job.prompt)
        const opening = prompts.length === 1 ? '다육이는 이 주에 한 번이면 충분해요.\n\n' : '', text = rounds.shift()!
        if (opening) { job.onToken?.(opening); await new Promise(resolve => setTimeout(resolve, 20)); job.onToken?.('고사리는 매일 조금씩 주세요.\n\n'); await new Promise(resolve => setTimeout(resolve, 20)) }
        if (text) job.onToken?.(text)
        return `${opening}${opening ? '고사리는 매일 조금씩 주세요.\n\n' : ''}${text}`
      }))
      const done = await answer(world, '다육이랑 고사리는 물을 언제 줘?', { tools: [], onToken: text => shown.push(text) })
      expect(prompts[1]).toContain('Anything else goes on from there in Korean')
      expect(prompts[1]).toContain('고사리는 매일 조금씩 주세요.')
      expect(done.result!.answer).toBe(`다육이는 이 주에 한 번이면 충분해요.\n\n고사리는 매일 조금씩 주세요.\n\n${again || 'A shaded balcony only needs water every other day, so check the soil first.'}`)
      if (again) expect(shown.join('')).toBe(done.result!.answer)
    }
  })
  it('a reply in the room\'s language, a requested English line inside a Korean reply and an English room are owed nothing', async () => {
    for (const [asked, reply] of [['물뿌리개 어디 뒀어?', '창고 선반 위에 있어요.'], ['"늦어서 미안해"를 영어로 한 줄만', '이렇게 쓰면 돼요. "I am so sorry for being late today."'], ['Where did the watering can go?', 'It is on the shed shelf.']] as const) {
      const prompts: string[] = []
      const done = await answer(await openWorld(await temp(), speaking([reply], prompts)), asked, { tools: [] })
      expect(prompts, asked).toHaveLength(1)
      expect(done.result!.answer).toBe(reply)
    }
  })
  it('asks at most twice, so a model that never switches still ends its turn', async () => {
    const prompts: string[] = []
    const done = await answer(await openWorld(await temp(), speaking(['Trays are done for today.', 'All trays are done for today.', 'Every tray is done for today.'], prompts)), '모종판 정리 끝났어?', { tools: [] })
    expect(prompts).toHaveLength(3)
    expect(done.result!.answer).toBe('Every tray is done for today.')
  })
})

describe('a change of an open job and the line about it are one call, and a reply with no call is the answer', () => {
  const steer = (facts: object[]): AgentTool => ({ name: 'steer', description: 'steer', argsSchema: { type: 'object' }, acts: false, facts: true, run: async () => JSON.stringify(facts.shift() ?? {}) })
  type Round = (job: ToolSessionJob) => Promise<string>
  const words = (text: string): Round => async job => { job.onToken?.(text); return text }
  const turn = async (rounds: Round[], given: AgentTool[] | ((paths: VaultPaths) => AgentTool[]), message: string, options: Parameters<typeof answer>[2] = {}, read = async (): Promise<string> => '{"off":[],"swap":[],"condition":null}') => {
    const prompts: string[] = [], shown: string[] = [], firsts: string[] = [], reads: string[] = []
    const world = await openWorld(await temp(), { ...fake(async job => { prompts.push(job.prompt); return rounds.shift()!(job) }), run: async function* (call) { reads.push(call.prompt); yield { type: 'result', text: await read() } } })
    const part = (id: string, title: string) => ({ id, title, role: 'helper', brief: `${title} 심는 때`, background: true, state: 'working', parentId: null, depth: 1, sessionKey: `part-${id}`, hiredAt: new Date().toISOString() })
    const job = { id: 't-garden', goal: '구근 세 가지 심는 때 알아봐줘', botId: world.botId, state: 'waiting', turns: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), approvals: [], log: [], awaitingEmployees: true, team: { members: [part('m1', '튤립'), part('m2', '수선화'), part('m3', '크로커스')], ask: '구근 세 가지', hires: 3, maxHires: 8, maxDepth: 2, big: false } }
    await writeFile(join(world.paths.cache, 'tasks.json'), JSON.stringify({ version: 2, tasks: [job] }))
    const tools = typeof given === 'function' ? given(world.paths) : given
    const done = await answer(world, message, { tools, onToken: text => shown.push(text), onFirst: async text => { firsts.push(text) }, ...options })
    expect(rounds, 'every round was used').toEqual([])
    return { done, prompts, shown: shown.join(''), firsts, reads, job: (await listTasks(world.paths))[0]! }
  }

  it.each(['고마워, 천천히 해', '장갑 어디 뒀더라?', '왜 이리 굼뜬 거야', '튤립은 이제 됐어'])('%s, answered in words, is one model call', async message => {
    const got = await turn([words('네, 알겠어요.')], [steer([])], message)
    expect(got.prompts).toHaveLength(1)
    expect(got.done.result!.answer).toBe('네, 알겠어요.')
    expect(got.shown).toBe('네, 알겠어요.')
  })

  it('a reading of words taken inside a tool call, where a vendor session has lost the turn\'s own context, is made as part of the turn and never waits for the turn that waits for it', async () => {
    const typed = ['분갈이 흙도 같이 알아봐 줄래'], reads: string[] = [], outside = new AsyncResource('tool-call')
    const look: AgentTool = { name: 'search_web', description: 'searches', argsSchema: { type: 'object' }, acts: false, run: async () => 'results' }
    const engine = gateModelCalls({ ...fake(async job => { job.onReset?.('search_web'); await outside.runInAsyncScope(() => job.tools.find(tool => tool.name === 'search_web')!.run({}, { task: '' })); job.onToken?.('흙도 같이 볼게요.'); return '흙도 같이 볼게요.' }), id: 'gated-reading', run: async function* (call) { reads.push(call.prompt); yield { type: 'result', text: '{"off":[],"swap":[],"condition":null}' } } } as Engine)
    const world = await openWorld(await temp(), engine)
    const part = { id: 'm1', title: '화분', role: 'helper', brief: '화분 고르기', background: true, state: 'working', parentId: null, depth: 1, sessionKey: 'part-m1', hiredAt: new Date().toISOString() }
    await writeFile(join(world.paths.cache, 'tasks.json'), JSON.stringify({ version: 2, tasks: [{ id: 't-pots', goal: '베란다 화분 고르기', botId: world.botId, state: 'waiting', turns: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), approvals: [], log: [], awaitingEmployees: true, team: { members: [part], ask: '화분', hires: 1, maxHires: 8, maxDepth: 2, big: false } }] }))
    const done = await modelTaskScope(() => withModelCallContext({ channel: `bot-${world.botId}`, purpose: 'task' }, () => answer(world, '화분은 어디까지 봤어?', { tools: [look, steer([])], takeSteer: () => typed.splice(0) })))
    expect(typed).toEqual([])
    expect(reads.filter(prompt => prompt.includes('분갈이 흙도 같이 알아봐 줄래'))).toHaveLength(1)
    expect(done.result!.answer).toBe('흙도 같이 볼게요.')
  })

  it('words read while the turn runs get no round after the reply either', async () => {
    const typed = ['고마워']
    const got = await turn([async job => { job.onToken?.('천만에요.'); return '천만에요.' }], [steer([])], '구근 심는 때 어디까지 봤어?', { takeSteer: () => typed.splice(0) })
    expect(got.prompts.filter(prompt => prompt.includes('unfinished'))).toEqual([])
  })

  it('the line in a steer call is the bubble, and nothing written after the change is shown', async () => {
    const got = await turn([async job => { await job.tools.find(tool => tool.name === 'steer')!.run({ say: '튤립은 뺄게요.', ask: '', off: '튤립' }, { task: '' }); job.onToken?.('튤립을 뺐습니다.'); return '튤립을 뺐습니다.' }], [steer([{ takenOff: ['튤립'] }])], '튤립은 이제 됐어')
    expect(got.firsts).toEqual(['튤립은 뺄게요.'])
    expect(got.done.delegated).toBe(true)
    expect(got.prompts).toHaveLength(1)
  })

  it('a steer that changed nothing is still answered from that fact', async () => {
    const honest = '튤립은 아직 못 뺐어요.'
    const got = await turn([async job => { job.onReset?.('steer'); await job.tools.find(tool => tool.name === 'steer')!.run({ ask: '' }, { task: '' }); job.onToken?.('네, 뺐어요.'); return '네, 뺐어요.' }, words(honest)], [steer([{ started: [], reason: 'no-such-part' }])], '튤립은 이제 됐어')
    expect(got.done.result!.answer).toBe(honest)
    expect(got.shown).toBe(honest)
  })

  it.each(['물', '물뿌리개는 창고에 있어요. 튤', '물뿌리개는 창고에 있어요.'])('a reply cut by their next message before any of it was seen is no bubble, and the session is told it was not seen: %s', async written => {
    const rest = '물뿌리개는 창고에 있어요.\n\n튤립은 뺄게요.', seen: unknown[] = []
    const got = await turn([async job => { job.onToken?.(written); seen.push(job.onReset?.(undefined, true)); job.onToken?.(rest); return rest }], [steer([])], '물뿌리개 어디 뒀더라?')
    expect(seen).toEqual([false])
    expect(got.firsts).toEqual([])
    expect(got.shown).toBe(rest)
    expect(got.done.result!.answer).toBe(rest)
    expect(got.done.trace.first?.text).toBe('물뿌리개는 창고에 있어요.')
  })

  it('a finished reply their next message overtakes before it was shown is still shown, before the reply to that message', async () => {
    const waiting: string[] = []
    const got = await turn([async job => { job.onToken?.('물뿌리개는 창고에 있어요.'); waiting.push('호스는?'); return '물뿌리개는 창고에 있어요.' }, words('호스는 마당 수도 옆에 있어요.')], [steer([])], '물뿌리개 어디 뒀더라?', { takeSteer: () => waiting.splice(0) })
    expect(got.firsts).toEqual(['물뿌리개는 창고에 있어요.'])
    expect(got.done.result!.answer).toBe('호스는 마당 수도 옆에 있어요.')
    expect(got.prompts[1]).not.toContain('물뿌리개 어디 뒀더라?')
  })

  it('a reply cut by their next message after part of it was seen keeps what was seen as a bubble, and the session is told so', async () => {
    const seen: unknown[] = [], rest = '튤립은 뺄게요.', written = `${'물뿌리개는 창고 왼쪽 선반에 있어요. '.repeat(8)}\n\n호스도 `
    const got = await turn([async job => { job.onToken?.(written); seen.push(job.onReset?.(undefined, true)); job.onToken?.(rest); return rest }], [steer([])], '물뿌리개 어디 뒀더라?')
    expect(seen).toEqual([true])
    expect(got.firsts.join('')).toContain('물뿌리개는 창고 왼쪽 선반에 있어요.')
    expect(got.done.result!.answer).toBe(rest)
  })

  const recorded = (facts: (args: Record<string, unknown>) => object = args => typeof args['off'] === 'string' ? { takenOff: [args['off']] } : { told: ['m1', 'm2', 'm3'] }) => {
    const calls: Record<string, unknown>[] = []
    return { calls, tool: { ...steer([]), run: async (args: Record<string, unknown>) => { calls.push(args); return JSON.stringify(facts(args)) } } }
  }
  const change = (said: object) => async (): Promise<string> => JSON.stringify({ off: [], swap: [], condition: null, ...said })
  const calling = (name: string, args: Record<string, unknown>, line: string): Round => async job => { await job.tools.find(tool => tool.name === name)!.run(args, { task: '' }); return line }
  const stored = (paths: VaultPaths): AgentTool[] => {
    const on = async <T>(work: (task: DelegatedTask) => T): Promise<T | undefined> => { let out: T | undefined; await updateTask(paths, 't-garden', task => { out = work(task as DelegatedTask) }); return out }
    const host: AssignHost = { self: '', change: on, release: async () => undefined, later: async () => undefined, peer: async () => ({ ok: false, reason: 'target-gone' }), job: () => ({ change: on, later: async () => undefined }), running: async () => [{ parts: (await listTasks(paths))[0]!.team!.members, change: on, release: async () => undefined, later: async () => undefined, steerable: () => true, rebrief: () => undefined, tell: async line => (await on(task => tellParts(task, line)))!.map(m => m.id) }] }
    return [steerTool(paths, host, () => undefined)]
  }
  const refusing: AgentTool = { name: 'assign', description: 'assign', argsSchema: { type: 'object' }, acts: false, facts: true, run: async () => JSON.stringify({ started: [], refused: [{ reason: 'same-part' }] }) }

  it.each<[string, Round[], number]>([
    ['words that say it is done, and no call', [words('튤립은 빼고 정리할게요.')], 0],
    ['words that say the part is still running and will be ignored', [words('튤립은 아직 찾고 있어서 결과는 빼고 볼게요.')], 0],
    ['a line for everyone that names the part', [calling('steer', { say: '튤립은 빼 달라고 전할게요.', ask: '', job: '튤립', tell: '튤립은 빼 주세요' }, '')], 1],
    ['a hand-off that is refused', [calling('assign', { ask: '튤립 빼고', parts: [{ covers: '수선화' }] }, '뺄게요.'), words('튤립은 뺄게요.')], 0],
    ['its own call that takes the part off', [calling('steer', { say: '튤립은 뺄게요.', ask: '', off: '튤립' }, '')], 1],
  ])('a part they no longer want comes off whatever the reply does: %s', async (_shape, rounds, own) => {
    const desk = recorded()
    const got = await turn(rounds, [desk.tool, refusing], '튤립은 됐고 둘만 봐줘', {}, change({ off: ['튤립'] }))
    expect(desk.calls.filter(args => args['off'] === 'm1')).toEqual([{ off: 'm1' }])
    expect(desk.calls).toHaveLength(own + 1)
    expect(got.reads).toHaveLength(1)
    expect(got.reads[0]).toContain('튤립은 됐고 둘만 봐줘')
    expect(got.reads[0]).not.toContain('뺄게요')
  })

  it('a part the reading takes off is taken off when the reading is in, while the reply is still being written, and not a second time when the turn ends', async () => {
    const desk = recorded(), during: Record<string, unknown>[][] = []
    const slow: Round = async () => { await vi.waitFor(() => expect(desk.calls.length).toBeGreaterThan(0)); during.push([...desk.calls]); return '튤립은 이제 안 볼게요.' }
    await turn([slow], [desk.tool], '튤립은 이제 안 봐도 돼', {}, change({ off: ['튤립'] }))
    expect(during).toEqual([[{ off: 'm1' }]])
    expect(desk.calls).toEqual([{ off: 'm1' }])
  })

  it('a replacement and a condition are carried out when the reply only spoke, and not a second time when the turn changed the work itself', async () => {
    const read = change({ swap: [{ part: '수선화', to: '히아신스' }], condition: '화분에서 키울 수 있는 것만' })
    const spoke = recorded()
    await turn([words('네, 그렇게 볼게요.')], [spoke.tool], '수선화 말고 히아신스로, 다 화분용으로', {}, read)
    expect(spoke.calls).toEqual([{ job: 'm2', replace: [{ covers: '히아신스', brief: '히아신스' }] }, { tell: '화분에서 키울 수 있는 것만' }])
    const did = await turn([calling('steer', { say: '바꿀게요.', ask: '', job: '수선화', replace: [{ covers: '히아신스', brief: '히아신스' }], tell: '화분용만' }, '')], stored, '수선화 말고 히아신스로, 다 화분용으로', {}, read)
    expect(did.job.team!.members.map(m => [m.title, m.state])).toEqual([['튤립', 'working'], ['히아신스', 'working'], ['크로커스', 'working']])
    expect(did.job.team!.told).toEqual(['화분용만'])
  })

  it('words sent while the turn runs are read as well', async () => {
    const desk = recorded(), typed = ['튤립은 됐어']
    const reads = [change({}), change({ off: ['튤립'] })]
    const got = await turn([words('튤립은 이번 주가 좋대요.'), words('튤립은 뺄게요.')], [desk.tool], '어디까지 봤어?', { takeSteer: () => typed.splice(0) }, () => reads.shift()!())
    expect(got.reads.map(prompt => /Their (?:new )?messages?[^:]*:\s([^]*?)\noff:/.exec(prompt)![1])).toEqual(['어디까지 봤어?', '- 어디까지 봤어?\n- 튤립은 됐어'])
    expect(desk.calls).toEqual([{ off: 'm1' }])
  })

  it.each<[string, Record<string, unknown>]>([
    ['took one part off', { off: '수선화' }],
    ['added the item', { add: [{ covers: '히아신스' }] }],
    ['told everyone the condition', { tell: '화분에서 키울 수 있는 것만' }],
    ['took one part off and added the item', { job: '수선화', replace: [], add: [{ covers: '히아신스' }] }],
  ])('of three messages sent in a row about the open job none is lost and none is carried out twice when the turn\'s own call only %s', async (_what, own) => {
    const typed = ['수선화는 빼 줘', '전부 화분에서 키울 수 있는 걸로'], none = change({}), all = change({ off: ['수선화'], add: [{ name: '히아신스', covers: '히아신스' }], condition: '화분에서 키울 수 있는 것만' })
    let asked = 0
    const got = await turn([calling('steer', { say: '그렇게 할게요.', ask: '', ...own }, '')], stored, '히아신스도 같이 봐 줘', { takeSteer: () => typed.splice(0) }, () => asked++ ? all() : none())
    expect(got.job.team!.members.map(m => [m.title, m.state])).toEqual([['튤립', 'working'], ['수선화', 'released'], ['크로커스', 'working'], ['히아신스', 'hired']])
    expect(got.job.team!.told).toEqual(['화분에서 키울 수 있는 것만'])
    expect(got.job.team!.members.filter(m => m.state !== 'released' && !m.brief.includes('화분에서'))).toEqual([])
  })

  it.each<[string, object, boolean]>([
    ['one more item of the job', { add: [{ name: '히아신스 담당', covers: '히아신스' }] }, false],
    ['another item in place of one', { swap: [{ part: '수선화', to: '히아신스' }] }, false],
    ['work of another kind', {}, true],
  ])('a hand-off marked as a job of its own joins the open job when their message changes that job: %s', async (_what, said, separate) => {
    const desk = recorded(() => ({ started: [{ part: '히아신스' }] }))
    await turn([calling('assign', { say: '히아신스도 볼게요.', ask: '히아신스', separate: true, parts: [{ covers: '히아신스' }] }, '')], [{ ...desk.tool, name: 'assign' }], '히아신스도 같이 알려 줘', {}, change({ add: [], ...said }))
    expect(desk.calls.map(args => args['separate'])).toEqual([separate])
  })

  it('an aside changes nothing, a reading that fails or names no part changes nothing, and a turn the app started is not read', async () => {
    for (const read of [change({}), change({ off: ['라일락'] }), async () => 'not json', async () => { throw new Error('busy') }]) {
      const desk = recorded()
      const got = await turn([words('천만에요.')], [desk.tool], '고마워', {}, read)
      expect(desk.calls).toEqual([])
      expect(got.done.result!.answer).toBe('천만에요.')
    }
    for (const options of [{ internal: true }, { scheduled: true }]) expect((await turn([words('네.')], [recorded().tool], '이어서 해', options)).reads).toEqual([])
  })

  it('a run of a routine has no tool that keeps routines on its menu, so it does the stored work and cannot set the routine up again; the same tools in a turn the person wrote are all there', async () => {
    const named = (name: string): AgentTool => ({ name, description: name, argsSchema: { type: 'object' }, acts: false, run: async () => 'ok' })
    const menus: string[][] = []
    const seen = (text: string): Round => async job => { menus.push(job.tools.map(tool => tool.name)); return text }
    await turn([seen('화분 세 개에 물을 줬어요.')], [named('schedule'), named('read_file')], '격주 목요일 아침마다 온실 화분 물 준 기록을 정리해줘', { scheduled: true })
    await turn([seen('네, 정리할게요.')], [named('schedule'), named('read_file')], '격주 목요일 아침마다 온실 화분 물 준 기록을 정리해줘')
    expect(menus[0]).toContain('read_file')
    expect(menus[0]).not.toContain('schedule')
    expect(menus[1]).toEqual(expect.arrayContaining(['schedule', 'read_file']))
  })
})

describe('a speaker in a group room asks in its own bubble', () => {
  it('has no tool that asks the person and waits, so the room never stands still behind a question; in its own room the bot keeps it', async () => {
    const jobs: ToolSessionJob[] = []
    const world = await openWorld(await temp(), fake(async job => { jobs.push(job); return '모종은 상추로 할까요, 깻잎으로 할까요?' }))
    const ids = await Promise.all(['누리', '한울'].map(async name => (await createBot(world.paths, { name })).id))
    const made = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom(ids, bots); rooms.push(one); return one })
    if (!made.ok) throw new Error(made.reason)
    const asking = (name: string): AgentTool => ({ name, description: name, argsSchema: { type: 'object' }, acts: false, facts: true, run: async () => '{}' })
    const tools = [asking('ask_person'), asking('search_web')]
    const done = await answer({ ...world, botId: ids[0]!, history: [], room: { id: made.value.id, name: made.value.name, speaker: '누리' } }, '옥상 텃밭에 심을 모종 좀 골라줘', { tools })
    expect(jobs.at(-1)!.tools.map(one => one.name)).toEqual(['search_web'])
    expect(done.result!.answer).toBe('모종은 상추로 할까요, 깻잎으로 할까요?')
    expect(done.result!.asked).toBeFalsy()
    await answer({ ...world, botId: ids[0]!, history: [] }, '옥상 텃밭에 심을 모종 좀 골라줘', { tools })
    expect(jobs.at(-1)!.tools.map(one => one.name)).toEqual(['ask_person', 'search_web'])
  })
})

describe('what a room has been shown stays: live text is always the start of the row stored in its place', () => {
  type Piece = string | { tool: string; args?: Record<string, unknown>; streams?: true }
  const fact = (name: string, out: unknown): AgentTool => ({ name, description: name, argsSchema: { type: 'object' }, acts: false, facts: true, run: async () => JSON.stringify(out) })
  const menu = (steer: unknown): AgentTool[] => [fact('team', { renamed: [{ was: '모란', name: '수련' }] }), fact('steer', steer), fact('assign', { started: [{ who: '수련', part: '분갈이 흙' }] }), { ...fact('search_web', {}), facts: false, run: async () => 'results' }]
  const changed = { told: ['m1'] }, refusedSteer = { changed: false, refused: [{ reason: 'no-part' }] }
  const play = (rounds: Piece[][]): Engine => {
    let round = 0
    return fake(async job => {
      let last = ''
      for (const piece of rounds[round++] ?? []) {
        if (typeof piece === 'string') { for (const chunk of piece.match(/[^]{1,7}/g)!) job.onToken?.(chunk); last = piece; continue }
        job.onReset?.(piece.tool)
        last = ''
        let written = ''
        if (piece.streams) for (const chunk of ['', ...JSON.stringify(piece.args).match(/[^]{1,9}/g)!]) job.onInput?.(written += chunk)
        await job.tools.find(tool => tool.name === piece.tool)!.run(piece.args ?? {}, { task: '' })
      }
      return last
    })
  }
  const room = async (rounds: Piece[][], steer: unknown = changed): Promise<string[]> => {
    const rows: string[] = [], seen: { at: number; text: string }[] = []
    let live = ''
    const done = await answer(await openWorld(await temp(), play(rounds)), '베란다 화분 분갈이 준비 좀 챙겨줘', { tools: menu(steer), onToken: text => { live += text; seen.push({ at: rows.length, text: live.trim() }) }, onFirst: async text => { rows.push(text); live = '' } })
    if (done.result!.answer.trim()) rows.push(done.result!.answer)
    for (const one of seen) expect(rows[one.at]?.startsWith(one.text), `"${one.text}" was shown in row ${one.at} of ${JSON.stringify(rows)}`).toBe(true)
    return rows
  }
  const short = '분갈이 흙부터 챙겨 볼게요.', longer = '분갈이 흙은 배수가 잘 되는 마사토를 섞은 걸로 두 포대 챙기고, 화분은 지금 것보다 한 치수 큰 토분으로 세 개 골라 둘게요. 물받침이랑 깔망도 화분 수만큼 같이 적어 두고, 주말 오전에 옮길 수 있게 신문지도 넉넉히 준비할게요.', long = '분갈이 흙부터 챙겨 볼게요. 화분 크기도 같이 적어 둘게요.', between = '흙은 배수가 잘 되는 걸로 골랐어요. 화분은 한 치수 큰 걸로 볼게요.', final = '흙 두 포대랑 한 치수 큰 화분이면 돼요. 주말에 같이 옮겨요.', parted = '흙은 배수가 잘 되는 걸로 골랐어요.\n\n화분은 한 치수 큰 걸로 볼게요.', foreign = 'The pots come first here, so I will size them before the soil.'

  it('holds for every shape of step, with an opening of one sentence and one that runs past it', async () => {
    expect(await room([[final]])).toEqual([final])
    expect(await room([[short]])).toEqual([short])
    expect(await room([[short, { tool: 'team' }, final]])).toEqual([final])
    expect(await room([[long, { tool: 'team' }, final]])).toEqual([final])
    expect([...longer].length).toBeGreaterThan(120)
    expect(await room([[longer, { tool: 'team' }, final]])).toEqual([longer, final])
    expect(await room([[short, { tool: 'search_web' }, final]])).toEqual([short, final])
    expect(await room([[long, { tool: 'search_web' }, final]])).toEqual([long, final])
    expect(await room([[short, { tool: 'search_web' }, short, { tool: 'search_web' }, final]])).toEqual([short, final])
    expect(await room([[short, { tool: 'search_web' }, between, { tool: 'search_web' }, final]])).toEqual([short, final])
    expect(await room([[short, { tool: 'search_web' }, parted, { tool: 'search_web' }, final]])).toEqual([short, parted.split('\n\n')[0], final])
    expect(await room([[short, { tool: 'team' }, between, { tool: 'assign' }, final]])).toEqual([between])
    expect(await room([[short, { tool: 'team' }, { tool: 'assign' }, final]])).toEqual([short])
    expect(await room([[long, { tool: 'steer' }, final]])).toEqual([long])
  })

  it('after the first bubble a paragraph a tool follows is never shown or kept, and the final text is shown from its first line break on', async () => {
    const shown: string[] = []
    const done = await answer(await openWorld(await temp(), play([[short, { tool: 'search_web' }, between, { tool: 'search_web' }, parted]])), '베란다 화분 분갈이 준비 좀 챙겨줘', { tools: menu(changed), onToken: text => { shown.push(text) }, onFirst: async () => undefined })
    expect(shown.join('')).not.toContain('배수가 잘 되는 걸로 골랐어요. 화분은')
    expect(shown.length).toBeGreaterThan(1)
    expect(shown.join('')).toBe(parted)
    expect(done.result!.answer).toBe(parted)
  })

  it('text that does not read in the room\'s language is not let out while it is written: a tool after it leaves no bubble, and with no tool it is shown once, whole', async () => {
    expect(await room([[foreign, { tool: 'search_web' }, final]])).toEqual([final])
    expect(await room([[foreign, { tool: 'assign' }, final]])).toEqual([final])
    const shown: string[] = []
    await answer(await openWorld(await temp(), play([[foreign]])), '베란다 화분 분갈이 준비 좀 챙겨줘', { tools: menu(changed), onToken: text => { shown.push(text) }, onFirst: async () => undefined })
    expect(shown).toEqual([foreign])
  })

  const say = '수련한테 흙 고르는 일부터 넘길게요.', parts = { parts: [{ who: '수련', covers: '분갈이 흙' }] }

  it('a hand-off call that opens the step carries the first bubble: its say is stored before the tool runs, streamed in or arriving whole, and is the row the turn ends with', async () => {
    for (const streams of [true, undefined]) {
      const rows: string[] = [], before: string[][] = []
      const tools = menu(changed).map(tool => tool.name === 'assign' ? { ...tool, run: async () => { before.push([...rows]); return JSON.stringify({ started: [{ who: '수련', part: '분갈이 흙' }] }) } } : tool)
      const done = await answer(await openWorld(await temp(), play([[{ tool: 'assign', args: { say, ...parts }, ...(streams ? { streams } : {}) }, final]])), '베란다 화분 분갈이 준비 좀 챙겨줘', { tools, onFirst: async text => { rows.push(text) } })
      expect(before).toEqual([[say]])
      expect(rows).toEqual([say])
      expect(done.first).toBe(say)
      expect(done.delegated).toBe(true)
      expect(done.result!.answer).toBe('')
    }
  })

  it('a sentence before the team call is shown as soon as the call being written carries work for someone, and before the call has run; a call that only changes the team shows none', async () => {
    const shownAt = async (args: Record<string, unknown>): Promise<{ rows: string[]; before: string[] }> => {
      const rows: string[] = []
      let before: string[] = []
      const tools = menu(changed).map(tool => tool.name === 'team' ? { ...tool, run: async () => { before = [...rows]; return JSON.stringify({ added: ['수련'] }) } } : tool)
      await answer(await openWorld(await temp(), play([[short, { tool: 'team', args, streams: true }, final]])), '베란다 화분 분갈이 준비 좀 챙겨줘', { tools, onFirst: async text => { rows.push(text) } })
      return { rows, before }
    }
    expect((await shownAt({ add: [{ name: '수련', role: '화분', firstTask: '흙 고르기' }] })).before).toEqual([short])
    expect(await shownAt({ add: [{ name: '수련', role: '화분', firstTask: '' }] })).toEqual({ rows: [], before: [] })
    expect(await shownAt({ rename: [{ name: '모란', to: '"firstTask": "수련"' }] })).toEqual({ rows: [], before: [] })
  })

  it('a team call that starts work carries the first bubble in its say, shown before the call has run, and what the step writes after it is not shown; the say of a call that only changes the team is never a bubble', async () => {
    const opens = '모란한테 물 주는 순서부터 짜게 할게요.'
    const shownAt = async (args: Record<string, unknown>, fact: Record<string, unknown>): Promise<{ rows: string[]; before: string[]; answer: string | undefined }> => {
      const rows: string[] = []
      let before: string[] = []
      const tools = menu(changed).map(tool => tool.name === 'team' ? { ...tool, run: async () => { before = [...rows]; return JSON.stringify(fact) } } : tool)
      const done = await answer(await openWorld(await temp(), play([[{ tool: 'team', args, streams: true }, final]])), '모란 봇 만들어서 화분 물 주는 순서 짜줘', { tools, onFirst: async text => { rows.push(text) } })
      return { rows, before, answer: done.result?.answer }
    }
    expect(await shownAt({ say: opens, add: [{ name: '모란', role: '화분', firstTask: '물 주는 순서' }] }, { started: [{ who: '모란', part: '물 주는 순서' }] })).toEqual({ rows: [opens], before: [opens], answer: '' })
    expect((await shownAt({ say: opens, add: [{ name: '모란', role: '화분' }] }, { added: ['모란'] })).before).toEqual([])
  })

  it('a reply to words sent while a call waits is its own bubble at once, before the call has its result, and the result is told after it', async () => {
    for (const opens of [short, '']) {
      const waiting: string[] = [], rows: string[] = [], wakes = new Set<() => void>()
      let press = (): void => {}, open = false, whileOpen: string[] = []
      const tool: AgentTool = { name: 'delete_file', description: 'Delete a file', argsSchema: { type: 'object' }, acts: false, run: () => { open = true; return new Promise<string>(go => { press = () => { whileOpen = [...rows]; open = false; go('{"deleted":true}') } }) } }
      let round = 0
      const reply = '카드에서 눌러 주시면 바로 치울게요.', ending = '심은 날짜 메모를 치웠어요.'
      const engine = fake(async job => {
        if (round++) { job.onToken?.(ending); return ending }
        if (opens) job.onToken?.(opens)
        job.onReset?.('delete_file')
        setTimeout(() => { waiting.push('응 그래'); for (const go of [...wakes]) go() }, 20)
        await job.tools[0]!.run({}, { task: '' })
        job.onToken?.(reply)
        setTimeout(() => press(), 200)
        return reply
      })
      const done = await answer(await openWorld(await temp(), engine), '심은 날짜 메모 치워줘', {
        tools: [tool], waitingForPerson: () => open, takeSteer: () => waiting.splice(0), onFirst: async text => { rows.push(text) },
        steered: signal => new Promise<void>(go => { const wake = (): void => { wakes.delete(wake); go() }; wakes.add(wake); signal.addEventListener('abort', wake, { once: true }) }),
      })
      expect(whileOpen).toEqual([...opens ? [opens] : [], reply])
      expect(rows).toEqual(whileOpen)
      expect(done.result!.answer).toBe(ending)
    }
  })

  it('a sentence held before a hand-over call gives way to the call\'s own say, and stands when the call has none or one in another script; a say adds no bubble to text that was already shown', async () => {
    const asks = '흙을 어디서 살지 먼저 알려 주실래요?'
    expect(await room([[short, { tool: 'assign', args: { say, ...parts }, streams: true }, final]])).toEqual([say])
    expect(await room([[asks, { tool: 'assign', args: { say, ...parts } }, final]])).toEqual([say])
    expect(await room([[asks, { tool: 'steer', args: { say } }, final]])).toEqual([say])
    expect(await room([[short, { tool: 'assign', args: parts }, final]])).toEqual([short])
    expect(await room([[short, { tool: 'assign', args: { say: 'I will hand the soil over to her right now.', ...parts }, streams: true }, final]])).toEqual([short])
    expect(await room([[short, { tool: 'search_web' }, { tool: 'assign', args: { say, ...parts }, streams: true }, final]])).toEqual([short])
    expect(await room([[long, { tool: 'assign', args: { say, ...parts } }, final]])).toEqual([say])
    expect(await room([[parted, { tool: 'assign', args: { say, ...parts } }, final]])).toEqual([parted.split('\n\n')[0]])
    expect(await room([[{ tool: 'assign', args: { say: 'I will hand the soil over to her right now.', ...parts }, streams: true }, final]])).toEqual([final])
  })

  it('a speaker in a group room whose reply is headed with its own name writes it once more, and the room gets only the words; the same reply in its own room, or a name inside a sentence, stands', async () => {
    const speak = async (replies: string[], grouped = true) => {
      const prompts: string[] = [], shown: string[] = []
      const world = await openWorld(await temp(), fake(async job => { prompts.push(job.prompt); const text = replies.shift()!; job.onToken?.(text); return text }))
      const ids = await Promise.all(['누리', '한울'].map(async name => (await createBot(world.paths, { name })).id))
      const made = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom(ids, bots); rooms.push(one); return one })
      if (!made.ok) throw new Error(made.reason)
      const group: typeof world = { ...world, botId: ids[0]!, room: { id: grouped ? made.value.id : ids[0]!, name: made.value.name, speaker: '누리' } }
      await answer(group, '이번 주에 뭐 심었는지 돌아가며 알려 줘', { tools: [], onToken: text => { shown.push(text) } })
      return { shown: shown.join(''), rounds: prompts.length, note: prompts[1] ?? '' }
    }
    for (const headed of ['누리: 저는 상추를 심었어요.', '**누리**: 저는 상추를 심었어요.', '누리 ： 저는 상추를 심었어요.\n한울: 저는 무를 심었어요.']) {
      const got = await speak([headed, '저는 상추를 심었어요.'])
      expect([got.shown, got.rounds], headed).toEqual(['저는 상추를 심었어요.', 2])
      expect(got.note).toContain('headed with your own name')
    }
    const script = await speak(['돌아가며 말씀드릴게요. 이번 주 밭 소식이에요.\n\n누리: 저는 상추를 심었어요.', '저는 상추를 심었어요.'])
    expect([script.shown, script.rounds]).toEqual(['돌아가며 말씀드릴게요. 이번 주 밭 소식이에요.\n\n저는 상추를 심었어요.', 2])
    expect((await speak(['저는 누리예요, 상추를 심었어요.'])).rounds).toBe(1)
    expect((await speak(['누리: 저는 상추를 심었어요.'], false)).rounds).toBe(1)
  })
  it('in a group room the say of a call that started work is the turn\'s one bubble, whatever is written after it; a call that started nothing leaves the later text, and a say in another script is not shown', async () => {
    const invented = '| 맡은 이 | 고른 흙 |\n|---|---|\n| 한울 | 마사토 |'
    const turn = async (words: string, after: string, tools = menu(changed)) => {
      const world = await openWorld(await temp(), play([[{ tool: 'assign', args: { say: words, ...parts }, streams: true }, after]]))
      const ids = await Promise.all(['누리', '한울'].map(async name => (await createBot(world.paths, { name })).id))
      const made = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom(ids, bots); rooms.push(one); return one })
      if (!made.ok) throw new Error(made.reason)
      const shown: string[] = [], group: typeof world = { ...world, botId: ids[0]!, room: { id: made.value.id, name: made.value.name, speaker: '누리' } }
      const done = await answer(group, '베란다 화분 분갈이 준비 좀 챙겨줘', { tools, onToken: text => { shown.push(text) } })
      expect(done.first).toBeUndefined()
      return { shown: shown.join(''), rows: group.history.filter(row => row.role === 'assistant').map(row => row.text), answer: done.result!.answer }
    }
    expect(await turn(say, invented)).toEqual({ shown: '', rows: [say], answer: say })
    expect(await turn('I will hand the soil over to her right now.', final)).toEqual({ shown: final, rows: [final], answer: final })
    expect((await turn(say, final, menu(changed).map(tool => tool.name === 'assign' ? { ...tool, run: async () => JSON.stringify({ started: [], refused: [{ reason: 'no-brief' }] }) } : tool))).rows).toEqual([final])
  })

  it('text goes out by paragraph, each checked: a paragraph in another language and all after it stay unseen, a tool of any kind stores only what was shown, and with no tool the answer is stored whole', async () => {
    const mixed = `${long}\n\n${foreign}\n\n${between}`
    expect(await room([[mixed, { tool: 'team' }, final]])).toEqual([long, final])
    expect(await room([[mixed, { tool: 'assign' }, final]])).toEqual([long])
    expect(await room([[mixed, { tool: 'search_web' }, final]])).toEqual([long, final])
    expect(await room([[mixed]])).toEqual([mixed])
    const shown: string[] = []
    await answer(await openWorld(await temp(), play([[mixed]])), '베란다 화분 분갈이 준비 좀 챙겨줘', { tools: menu(changed), onToken: text => { shown.push(text) }, onFirst: async () => undefined })
    expect(shown.join('')).toBe(mixed)
    expect(shown.at(-1)).toBe(`${foreign}\n\n${between}`)
    const both = `${long}\n\n${between} ${final}`
    expect(await room([[both, { tool: 'search_web' }, final]])).toEqual([long, final])
  })

  it('a steer that changed the job ends the turn\'s words at its first bubble; a refused one leaves the round after it as the answer', async () => {
    expect(await room([[short, { tool: 'steer' }, final]])).toEqual([short])
    expect(await room([[{ tool: 'steer' }, final]])).toEqual([final])
    expect(await room([[short, { tool: 'steer' }, final], [between]], refusedSteer)).toEqual([short, between])
  })
})

describe.each(['claude', 'codex'] as const)('%s starts work before publishing a reply', id => {
  const shelf: AgentTool = { name: 'read_note', effect: 'read', description: 'read a note', argsSchema: { type: 'object' }, acts: false, run: async () => '지하 2층' }
  const prepare = async (start: string, lead: (job: ToolSessionJob) => Promise<string>) => {
    const engine: Engine = { ...fake(lead), id, run: async function* (job) {
      expect(job.prompt).toContain('온실 재고장')
      yield { type: 'result', text: JSON.stringify({ start, line: 2 }) }
    } }
    const world = await openWorld(await temp(), engine)
    world.history.push({ role: 'user', text: '옛 도면은 보관해 둬' }, { role: 'assistant', text: '온실 재고장을 정리했어요.' })
    return world
  }

  it('never streams or stores a plan on an action step that ends without a call', async () => {
    const promise = '확인하겠습니다.\n\n' + '조금만 기다려 주세요. '.repeat(18)
    const world = await prepare('read_note', async job => { job.onToken?.(promise); return promise })
    const streamed: string[] = []
    const { result } = await answer(world, '거기 비료 위치 찾아 줘', { tools: [shelf], onToken: text => streamed.push(text) })
    expect(result?.answer).toContain('시작하지 못했어요')
    expect(streamed.join('')).toBe(result?.answer)
    expect(world.history.at(-1)?.text).toBe(result?.answer)
    expect(JSON.stringify(world.history)).not.toContain('기다려')
  })

  it('carries the selected record in the current prompt on a reused session and executes once', async () => {
    const run = vi.fn(shelf.run)
    const world = await prepare('read_note', async job => {
      expect(job.prompt).toContain('온실 재고장')
      expect(job.prompt).not.toContain('옛 도면')
      job.onReset?.('read_note')
      await job.tools.find(tool => tool.name === 'read_note')!.run({})
      job.onToken?.('지하 2층이에요.')
      return '지하 2층이에요.'
    })
    const { result } = await answer(world, '거기 비료 위치 찾아 줘', { tools: [{ ...shelf, run }] })
    expect(run).toHaveBeenCalledTimes(1)
    expect(result?.answer).toBe('지하 2층이에요.')
  })

  it.each([true, false])('only an accepted question can pause required work (accepted %s)', async accepted => {
    const question = '어느 지점의 열쇠가 필요하세요?'
    const ask: AgentTool = { name: 'ask_person', description: 'ask', effect: 'act', acts: false, argsSchema: { type: 'object' }, run: async () => accepted ? formatAsk(question, []) : JSON.stringify({ asked: false }) }
    const world = await prepare('read_note', async job => {
      job.onReset?.('ask_person')
      await job.tools.find(tool => tool.name === 'ask_person')!.run({ question })
      job.onToken?.(question)
      return question
    })
    const { result } = await answer(world, '열쇠 위치 확인해 줘', { tools: [shelf, ask] })
    expect(!!result?.asked).toBe(accepted)
    expect(result?.answer).toContain(accepted ? question : '시작하지 못했어요')
  })

  it('can confirm a necessary question first raised during the tool step continuation', async () => {
    const question = '어느 창고의 출입 번호인가요?'
    const run = vi.fn(async () => formatAsk(question, []))
    const ask: AgentTool = { name: 'ask_person', description: 'ask', effect: 'act', acts: false, argsSchema: { type: 'object' }, run }
    let rounds = 0
    const world = await prepare('read_note', async job => {
      if (++rounds === 1) return '기록을 확인할게요.'
      job.onReset?.('ask_person')
      await job.tools.find(tool => tool.name === 'ask_person')!.run({ question, why: 'only they know' })
      return question
    })
    const { result } = await answer(world, '창고 출입 번호 확인해 줘', { tools: [shelf, ask] })
    expect(rounds).toBe(3)
    expect(run).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ asked: true, answer: question })
  })

  it.each([['their own line', 1, true], ['a line of the bot', 2, false], ['no line', 0, false]] as const)('a message that puts right %s reaches the lead with what now holds, and starts no tool', async (_case, corrects, told) => {
    const prompts: string[] = []
    const engine: Engine = { ...fake(async job => { prompts.push(job.prompt); return '네, 목요일 수업으로 볼게요.' }), id, run: async function* () {
      yield { type: 'result', text: JSON.stringify({ start: 'reply', line: 0, corrects, putsRight: corrects ? '매주 목요일에 도예 수업이 있어' : '' }) }
    } }
    const world = await openWorld(await temp(), engine)
    world.history.push({ role: 'user', text: '매주 화요일에 도예 수업이 있어' }, { role: 'assistant', text: '화요일 저녁은 비워 둘게요.' })
    expect((await answer(world, '화요일이 아니라 목요일', { tools: [shelf] })).result?.answer).toBe('네, 목요일 수업으로 볼게요.')
    expect(prompts).toHaveLength(1)
    expect(prompts[0]!.includes(JSON.stringify({ before: '매주 화요일에 도예 수업이 있어', now: '매주 목요일에 도예 수업이 있어' }))).toBe(told)
  })

  it('a corrected fact is told beside the task for as long as the chat can hold the old one', async () => {
    const prompts: string[] = []
    const world = await openWorld(await temp(), fake(async job => { prompts.push(job.prompt); return '금요일이 좋아요.' }))
    await recordFacts(world.paths, PERSON_MEMORY, [{ text: '목요일에 도예 수업이 있음', kind: 'profile', corrects: '화요일에 도예 수업이 있음' }])
    await answer(world, '저녁 약속 언제가 좋을까', { tools: [shelf] })
    expect(prompts[0]).toContain('not "화요일에 도예 수업이 있음" but "목요일에 도예 수업이 있음"')
  })

  it('lets a direct reply stand without a tool', async () => {
    const world = await prepare('reply', async () => '네, 맞아요.')
    expect((await answer(world, '재고장이었지?', { tools: [shelf] })).result?.answer).toBe('네, 맞아요.')
  })
})
