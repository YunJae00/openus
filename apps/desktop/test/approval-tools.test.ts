import { expect, it } from 'vitest'
import type { ApprovalRule } from 'core'
import { openedFolders, standingApprovalsTool } from '../src/main/approval-tools.js'

const rule = (fingerprint: string, host: string): ApprovalRule => ({ fingerprint, routineId: 'r1', host, createdAt: '2026-11-01T00:00:00.000Z' }) as ApprovalRule

function store(initial: ApprovalRule[], opened: string[] = []) {
  let rules = [...initial], folders = [...opened]
  return { list: async () => rules, forget: async (fingerprint: string) => { rules = rules.filter(one => one.fingerprint !== fingerprint) }, left: () => rules.map(one => one.fingerprint), folders: async () => folders, closeFolder: async (folder: string) => { const had = folders.includes(folder); folders = folders.filter(one => one !== folder); return had }, open: () => folders }
}

it('lists what the person allowed and takes a site back, every rule for it, without adding anything', async () => {
  const kept = store([rule('a', 'www.example.com'), rule('b', 'example.com'), rule('c', 'other.kr')])
  const tool = standingApprovalsTool(kept)
  expect(JSON.parse(await tool.run({}, {} as never) as string).allowed).toEqual([
    { site: 'www.example.com', since: '2026-11-01' }, { site: 'example.com', since: '2026-11-01' }, { site: 'other.kr', since: '2026-11-01' },
  ])
  expect(JSON.parse(await tool.run({ forgetSite: 'https://Example.com/login' }, {} as never) as string)).toEqual({ forgotten: 'example.com', count: 2 })
  expect(kept.left()).toEqual(['c'])
  expect(JSON.parse(await tool.run({ forgetSite: 'example.com' }, {} as never) as string)).toEqual({ forgotten: null, reason: 'no-standing-approval-for-that-site', allowed: ['other.kr'] })
  expect(Object.keys(tool.argsSchema.properties as object)).toEqual(['forgetSite', 'closeFolder'])
  expect(kept.left()).toEqual(['c'])
})

it('lists the folders the person opened to the bots from the home folder, closes one by its place or its own name so it asks again, and closes none when the name fits two or nothing', async () => {
  const kept = store([rule('a', 'example.com')], ['/home/sol/work/orchard', '/home/sol/old/orchard', '/srv/barn'])
  const tool = standingApprovalsTool(kept, '/home/sol')
  expect(JSON.parse(await tool.run({}, {} as never) as string).folders).toEqual(['~/work/orchard', '~/old/orchard', '/srv/barn'])
  expect(JSON.parse(await tool.run({ closeFolder: 'orchard' }, {} as never) as string)).toMatchObject({ closed: null, reason: 'several-folders-by-that-name' })
  expect(JSON.parse(await tool.run({ closeFolder: 'meadow' }, {} as never) as string)).toMatchObject({ closed: null, reason: 'no-such-opened-folder', folders: ['~/work/orchard', '~/old/orchard', '/srv/barn'] })
  expect(kept.open()).toHaveLength(3)
  expect(JSON.parse(await tool.run({ closeFolder: '~/work/orchard/' }, {} as never) as string)).toEqual({ closed: '~/work/orchard', asksAgain: true })
  expect(JSON.parse(await tool.run({ closeFolder: 'barn' }, {} as never) as string)).toEqual({ closed: '/srv/barn', asksAgain: true })
  expect(kept.open()).toEqual(['/home/sol/old/orchard'])
  expect(kept.left()).toEqual(['a'])
})

it('the fact a bot is told of its opened folders writes each from the home folder and names what works in them and what closes one', () => {
  expect(openedFolders(['/home/sol/work/orchard', '/srv/barn'], '/home/sol')).toBe('These folders are open to you now: ~/work/orchard, /srv/barn. Each is open whatever was closed before: their card opened it. build reads, changes and runs commands in them; standing_approvals closes one when they want it closed.')
})

it('a folder the card of this very message opened is not closed in the same turn: the call comes back as a fact that it is open and what works in it, and a folder opened before is closed as ever', async () => {
  const kept = { ...store([], ['/home/sol/work/orchard', '/home/sol/work/hives']), opened: ['/home/sol/work/orchard'] }
  const tool = standingApprovalsTool(kept, '/home/sol')
  expect(JSON.parse(await tool.run({ closeFolder: 'orchard' }, {} as never) as string)).toEqual({ closed: null, reason: 'they-opened-it-with-this-message', open: '~/work/orchard', worksThere: 'build' })
  expect(kept.open()).toEqual(['/home/sol/work/orchard', '/home/sol/work/hives'])
  expect(JSON.parse(await tool.run({ closeFolder: '~/work/hives' }, {} as never) as string)).toEqual({ closed: '~/work/hives', asksAgain: true })
  expect(kept.open()).toEqual(['/home/sol/work/orchard'])
})
