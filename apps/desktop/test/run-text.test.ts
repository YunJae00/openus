import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

const children: (EventEmitter & { stdout: EventEmitter; stderr: EventEmitter })[] = []
vi.mock('../src/main/process-client.js', () => ({
  ProcessClient: class extends EventEmitter {
    stdin = { end: () => undefined }
    stdout = new EventEmitter()
    stderr = new EventEmitter()
    kill = () => undefined
    constructor() { super(); children.push(this) }
  },
}))

const { runText } = await import('../src/main/run-text.js')

describe('a command\'s printed text', () => {
  it('is kept whole when the caller asks for more than the usual tail', async () => {
    const page = JSON.stringify({ models: Array.from({ length: 40 }, (_, at) => ({ slug: `lantern-${at}`, note: 'x'.repeat(9000) })) })
    const whole = runText('lantern', ['list'], 5_000, {}, undefined, 4 * 1024 * 1024)
    for (let at = 0; at < page.length; at += 50_000) children[0]!.stdout.emit('data', Buffer.from(page.slice(at, at + 50_000)))
    children[0]!.emit('close', 0)
    expect((await whole).out).toBe(page)
    const tail = runText('lantern', ['list'], 5_000, {})
    children[1]!.stdout.emit('data', Buffer.from(page))
    children[1]!.emit('close', 0)
    expect((await tail).out).toBe(page.slice(-65536))
  })
})
