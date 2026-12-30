import { expect, it, vi } from 'vitest'
import type { ToolSessionJob } from 'core'
vi.mock('electron', () => ({ app: { getPath: () => 'C:/home' } }))
import { CALL_SILENT_MS, runCodexNative, type CodexRpcFactory } from '../src/main/codex-native.js'

it('separates commentary from a final message even without an intervening tool', async () => {
  const events: string[] = []
  const rpc: CodexRpcFactory = (_options, notify) => ({
    initialize: async () => {}, shutdown: async () => {},
    send: async method => {
      if (method === 'thread/start') return { thread: { id: 'progress' } }
      if (method === 'turn/start') {
        setTimeout(() => {
          const emit = (method: string, data: Record<string, unknown>) => notify(method, { threadId: 'progress', turnId: 'turn', ...data })
          emit('item/started', { item: { id: 'one', type: 'agentMessage' } })
          emit('item/agentMessage/delta', { delta: 'Two records checked.' })
          emit('item/completed', { item: { id: 'one', type: 'agentMessage', text: 'Two records checked.' } })
          emit('item/started', { item: { id: 'two', type: 'agentMessage' } })
          emit('item/agentMessage/delta', { delta: 'The result is partial.' })
          emit('item/completed', { item: { id: 'two', type: 'agentMessage', text: 'The result is partial.' } })
          emit('turn/completed', { turn: { status: 'completed' } })
        }, 0)
        return { turn: { id: 'turn' } }
      }
      return {}
    },
  })
  const result = await runCodexNative({ workdir: 'C:/vault' as ToolSessionJob['workdir'], system: '', prompt: 'Read', tools: [], maxCalls: 5,
    native: { cwd: 'C:/work/progress', readRoots: [], decide: async () => ({ behavior: 'allow' }) },
    onToken: text => events.push(text), onReset: () => events.push('reset'),
  }, { rpc, env: {}, config: [], instructions: '', serve: () => {} })
  expect(events).toEqual(['Two records checked.', 'reset', 'The result is partial.'])
  expect(result.answer).toBe('The result is partial.')
})

it('a command of the runtime that runs for a long time with nothing written keeps giving signs of life until it ends, and none after the turn', async () => {
  vi.useFakeTimers()
  let beats = 0, done: (() => void) | undefined
  const rpc: CodexRpcFactory = (_options, notify) => ({
    initialize: async () => {}, shutdown: async () => {},
    send: async method => {
      if (method === 'thread/start') return { thread: { id: 'slow' } }
      if (method === 'turn/start') {
        const emit = (method: string, data: Record<string, unknown>) => notify(method, { threadId: 'slow', turnId: 'turn', ...data })
        setTimeout(() => emit('item/started', { item: { id: 'run', type: 'commandExecution', command: 'make report' } }), 0)
        done = () => { emit('item/completed', { item: { id: 'run', type: 'commandExecution', command: 'make report', status: 'completed', exitCode: 0 } }); emit('item/started', { item: { id: 'say', type: 'agentMessage' } }); emit('item/agentMessage/delta', { delta: 'Built.' }); emit('item/completed', { item: { id: 'say', type: 'agentMessage', text: 'Built.' } }); emit('turn/completed', { turn: { status: 'completed' } }) }
        return { turn: { id: 'turn' } }
      }
      return {}
    },
  })
  const ran = runCodexNative({ workdir: 'C:/vault' as ToolSessionJob['workdir'], system: '', prompt: 'Build', tools: [], maxCalls: 5,
    native: { cwd: 'C:/work/slow', readRoots: [], decide: async () => ({ behavior: 'allow' }) },
    onProgress: () => { beats++ },
  }, { rpc, env: {}, config: [], instructions: '', serve: () => {} })
  await vi.advanceTimersByTimeAsync(1)
  const started = beats
  await vi.advanceTimersByTimeAsync(41_000)
  expect(beats - started, 'no gap of the silence window while the command runs').toBeGreaterThanOrEqual(8)
  done!()
  expect((await ran).answer).toBe('Built.')
  const ended = beats
  await vi.advanceTimersByTimeAsync(30_000)
  expect(beats).toBe(ended)
  vi.useRealTimers()
})

it('a model call that writes a long tool call with nothing sent meanwhile is not taken for a stall: signs of life go on and the turn is interrupted only after the silent limit', async () => {
  vi.useFakeTimers()
  let beats = 0, emit: (method: string, data: Record<string, unknown>) => void = () => {}
  const sent: string[] = []
  const rpc: CodexRpcFactory = (_options, notify) => ({
    initialize: async () => {}, shutdown: async () => {},
    send: async method => {
      sent.push(method)
      if (method === 'thread/start') return { thread: { id: 'quiet' } }
      if (method === 'turn/start') {
        const id = `turn-${sent.filter(one => one === 'turn/start').length}`
        emit = (method, data) => notify(method, { threadId: 'quiet', turnId: id, ...data })
        if (id !== 'turn-1') setTimeout(() => { emit('item/started', { item: { id: 'end', type: 'agentMessage' } }); emit('item/agentMessage/delta', { delta: 'Drawn.' }); emit('item/completed', { item: { id: 'end', type: 'agentMessage', text: 'Drawn.' } }); emit('turn/completed', { turn: { status: 'completed' } }) }, 0)
        return { turn: { id } }
      }
      if (method === 'turn/interrupt') setTimeout(() => emit('turn/completed', { turn: { status: 'interrupted' } }), 0)
      return {}
    },
  })
  const ran = runCodexNative({ workdir: 'C:/vault' as ToolSessionJob['workdir'], system: '', prompt: 'Draw the chart sheet', tools: [], maxCalls: 5,
    native: { cwd: 'C:/work/quiet', readRoots: [], decide: async () => ({ behavior: 'allow' }) },
    onProgress: () => { beats++ },
  }, { rpc, env: {}, config: [], instructions: '', serve: () => {} })
  await vi.advanceTimersByTimeAsync(1)
  const started = beats
  await vi.advanceTimersByTimeAsync(61_000)
  expect(beats - started, 'no gap of a silence window while the call is written').toBeGreaterThanOrEqual(12)
  expect(sent).not.toContain('turn/interrupt')
  emit('item/started', { item: { id: 'say', type: 'agentMessage' } })
  await vi.advanceTimersByTimeAsync(CALL_SILENT_MS - 1_000)
  expect(sent).not.toContain('turn/interrupt')
  await vi.advanceTimersByTimeAsync(6_000)
  expect(sent).toContain('turn/interrupt')
  await vi.advanceTimersByTimeAsync(1_000)
  expect((await ran).answer).toBe('Drawn.')
  vi.useRealTimers()
})
