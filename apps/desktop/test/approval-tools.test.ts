import { expect, it } from 'vitest'
import type { ApprovalRule } from 'core'
import { standingApprovalsTool } from '../src/main/approval-tools.js'

const rule = (fingerprint: string, host: string): ApprovalRule => ({ fingerprint, routineId: 'r1', host, createdAt: '2026-11-01T00:00:00.000Z' }) as ApprovalRule

function store(initial: ApprovalRule[], opened: string[] = []) {
  let rules = [...initial], folders = [...opened]
  return { list: async () => rules, forget: async (fingerprint: string) => { rules = rules.filter(one => one.fingerprint !== fingerprint) }, left: () => rules.map(one => one.fingerprint), folders: async () => folders, closeFolder: async (folder: string) => { const had = folders.includes(folder); folders = folders.filter(one => one !== folder); return had }, open: () => folders }
}

it('lists what the person allowed and takes a site back, every rule for it, without adding anything', async () => {
  const kept = store([rule('a', 'www.example.com'), rule('b', 'example.com'), rule('c', 'other.kr')])
  const tool = standingApprovalsTool(kept)
  expect(JSON.parse(await tool.run({ action: 'list' }, {} as never) as string).allowed).toEqual([
    { site: 'www.example.com', since: '2026-11-01' }, { site: 'example.com', since: '2026-11-01' }, { site: 'other.kr', since: '2026-11-01' },
  ])
  expect(JSON.parse(await tool.run({ action: 'forget', site: 'https://Example.com/login' }, {} as never) as string)).toEqual({ forgotten: 'example.com', count: 2 })
  expect(kept.left()).toEqual(['c'])
  await expect(tool.run({ action: 'forget', site: 'example.com' }, {} as never)).rejects.toThrow(/No standing approval/)
  await expect(tool.run({ action: 'add', site: 'evil.com' }, {} as never)).rejects.toThrow(/"list" or "forget"/)
  expect(kept.left()).toEqual(['c'])
})

it('lists the folders the person opened to the bots from the home folder, closes one by its place or its own name so it asks again, and closes none when the name fits two or nothing', async () => {
  const kept = store([rule('a', 'example.com')], ['/home/sol/work/orchard', '/home/sol/old/orchard', '/srv/barn'])
  const tool = standingApprovalsTool(kept, '/home/sol')
  expect(JSON.parse(await tool.run({ action: 'list' }, {} as never) as string).folders).toEqual(['~/work/orchard', '~/old/orchard', '/srv/barn'])
  expect(JSON.parse(await tool.run({ action: 'forget', folder: 'orchard' }, {} as never) as string)).toMatchObject({ closed: null, reason: 'several-folders-by-that-name' })
  expect(JSON.parse(await tool.run({ action: 'forget', folder: 'meadow' }, {} as never) as string)).toMatchObject({ closed: null, reason: 'no-such-opened-folder', folders: ['~/work/orchard', '~/old/orchard', '/srv/barn'] })
  expect(kept.open()).toHaveLength(3)
  expect(JSON.parse(await tool.run({ action: 'forget', folder: '~/work/orchard/' }, {} as never) as string)).toEqual({ closed: '~/work/orchard', asksAgain: true })
  expect(JSON.parse(await tool.run({ action: 'forget', folder: 'barn' }, {} as never) as string)).toEqual({ closed: '/srv/barn', asksAgain: true })
  expect(kept.open()).toEqual(['/home/sol/old/orchard'])
  expect(kept.left()).toEqual(['a'])
})
