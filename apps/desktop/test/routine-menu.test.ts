import { expect, it } from 'vitest'
import type { AgentTool } from 'core'
import { routineMenu } from '../src/main/tool-kit.js'

const tool = (name: string): AgentTool & { seen: boolean[] } => {
  const one = { name, effect: 'read' as const, description: name, argsSchema: {}, seen: [] as boolean[], run: async (_args: Record<string, unknown>, context: { unattended?: true }) => { one.seen.push(context.unattended === true); return 'rows' } }
  return one
}

it('a routine reads pages as nobody is there to pass a sign-in, a page it works step by step included, and every other tool of its turn is left as it was', async () => {
  const search = tool('search_web'), open = tool('open_page'), many = tool('read_pages'), shown = tool('read_open_page'), worked = tool('use_web'), mail = tool('send_mail'), keep = tool('schedule')
  const menu = routineMenu([search, open, many, shown, worked, mail, keep])
  for (const one of menu) await one.run({}, { task: 'the tide table for the east pier' })
  expect([search, open, many, shown, worked].map(one => one.seen)).toEqual([[true], [true], [true], [true], [true]])
  expect([mail, keep].map(one => one.seen)).toEqual([[false], [false]])
  expect([menu[5], menu[6]]).toEqual([mail, keep])
})
