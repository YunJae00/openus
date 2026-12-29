import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { appendBotTurn, readBotTranscript, replaceBotTurn } from '../src/bots.js'
import { readLastBotTurn } from '../src/bot-transcript.js'
import { initVault, type VaultPaths } from '../src/vault.js'
import { holdNextRead, refused } from '../../../apps/desktop/test/helpers/windows-replace.js'

const wrote = vi.hoisted(() => ({ scratch: () => {} }))

vi.mock('node:fs/promises', async original => {
  const files = (await import('../../../apps/desktop/test/helpers/windows-replace.js')).windowsReplace(await original())
  const writeFile = (async (...args: Parameters<typeof files.writeFile>) => { await files.writeFile(...args); if (String(args[0]).endsWith('.tmp')) wrote.scratch() }) as typeof files.writeFile
  return { ...files, writeFile, default: { ...files, writeFile } }
})
vi.mock('../src/rename-with-retry.js', async original => (await import('../../../apps/desktop/test/helpers/windows-replace.js')).noRetry(await original()))

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
const turns = async () => { for (let at = 0; at < 20; at++) await new Promise(next => setImmediate(next)) }

it.each([
  ['the whole chat', (paths: VaultPaths) => readBotTranscript(paths, 'b1').then(rows => rows.map(row => row.text))],
  ['the chat\'s last row through a file handle', (paths: VaultPaths) => readLastBotTurn(paths, 'b1').then(row => [row?.text])],
])('a stored row is replaced only after an open read of %s has ended, on a file system that refuses to replace a file someone has open', async (_name, read) => {
  const root = await mkdtemp(join(tmpdir(), 'chat-windows-'))
  roots.push(root)
  const paths = await initVault(join(root, 'vault'), { git: false })
  await appendBotTurn(paths, 'b1', { role: 'assistant', text: 'first words', at: '2026-12-30T00:00:00.000Z', key: 'result' })
  refused.length = 0
  const written = new Promise<void>(done => { wrote.scratch = done })
  const release = holdNextRead()
  const reader = read(paths)
  const replaced = replaceBotTurn(paths, 'b1', 'result', { role: 'assistant', text: 'second words', at: '2026-12-30T00:00:00.000Z', key: 'result' }).then(done => done, (error: NodeJS.ErrnoException) => error.code)
  await written
  await turns()
  expect(refused).toEqual([])
  release()
  expect(await reader).toEqual(['first words'])
  expect(await replaced).toBe(true)
  expect(JSON.parse((await readFile(join(paths.cache, 'bot-chats', 'b1.jsonl'), 'utf8')).trim()).text).toBe('second words')
})
