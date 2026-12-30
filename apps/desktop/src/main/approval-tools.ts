import { homedir } from 'node:os'
import { basename, sep } from 'node:path'
import type { AgentTool, ApprovalRule } from 'core'

const fromHome = (folder: string, home: string): string => folder.startsWith(home + sep) ? `~${folder.slice(home.length)}` : folder

export function standingApprovalsTool(store: { list(): Promise<ApprovalRule[]>; forget(fingerprint: string): Promise<void>; folders(): Promise<string[]>; closeFolder(folder: string): Promise<boolean> }, home = homedir()): AgentTool {
  return {
    name: 'standing_approvals',
    facts: true,
    description: 'What the person always allowed: site posts, folders opened to you. Each stays allowed until this takes it back.',
    argsSchema: { type: 'object', additionalProperties: false, properties: { forgetSite: { type: 'string' }, closeFolder: { type: 'string' } } },
    async run(args) {
      const rules = await store.list(), folders = await store.folders()
      const named = typeof args['closeFolder'] === 'string' ? args['closeFolder'].trim().replace(/[\\/]+$/, '') : ''
      if (named) {
        const fits = folders.filter(folder => folder === named || fromHome(folder, home) === named), open = fits.length ? fits : folders.filter(folder => basename(folder) === named)
        if (open.length !== 1) return JSON.stringify({ closed: null, reason: open.length ? 'several-folders-by-that-name' : 'no-such-opened-folder', folders: folders.map(folder => fromHome(folder, home)) })
        return JSON.stringify({ closed: await store.closeFolder(open[0]!) ? fromHome(open[0]!, home) : null, asksAgain: true })
      }
      if (typeof args['forgetSite'] !== 'string') return JSON.stringify({ allowed: rules.map(rule => ({ site: rule.host, since: rule.createdAt.slice(0, 10) })), folders: folders.map(folder => fromHome(folder, home)) })
      const site = args['forgetSite'].trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')
      const mine = rules.filter(rule => rule.host.replace(/^www\./, '') === site)
      if (!mine.length) return JSON.stringify({ forgotten: null, reason: 'no-standing-approval-for-that-site', allowed: rules.map(rule => rule.host) })
      for (const rule of mine) await store.forget(rule.fingerprint)
      return JSON.stringify({ forgotten: site, count: mine.length })
    },
  }
}
