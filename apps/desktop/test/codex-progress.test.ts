import { expect, it, vi } from 'vitest'
import type { ToolSessionJob } from 'core'
vi.mock('electron', () => ({ app: { getPath: () => 'C:/home' } }))
import { runCodexNative, type CodexRpcFactory } from '../src/main/codex-native.js'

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
