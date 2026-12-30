import { homedir } from 'node:os'
import { basename, sep } from 'node:path'
import type { AgentTool, ApprovalRule } from 'core'

const fromHome = (folder: string, home: string): string => folder.startsWith(home + sep) ? `~${folder.slice(home.length)}` : folder

export function standingApprovalsTool(store: { list(): Promise<ApprovalRule[]>; forget(fingerprint: string): Promise<void>; folders(): Promise<string[]>; closeFolder(folder: string): Promise<boolean> }, home = homedir()): AgentTool {
  return {
    name: 'standing_approvals',
    facts: true,
    description: 'List what the person always allowed (a site\'s posts, an opened folder) or forget one so it asks again. Adds none.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['action'], properties: { action: { type: 'string', enum: ['list', 'forget'] }, site: { type: 'string' }, folder: { type: 'string' } } },
    async run(args) {
      const rules = await store.list(), folders = await store.folders()
      if (args['action'] === 'list') return JSON.stringify({ allowed: rules.map(rule => ({ site: rule.host, since: rule.createdAt.slice(0, 10) })), folders: folders.map(folder => fromHome(folder, home)) })
      if (args['action'] !== 'forget') throw new Error('action is "list" or "forget".')
      const named = typeof args['folder'] === 'string' ? args['folder'].trim().replace(/[\\/]+$/, '') : ''
      if (named) {
        const fits = folders.filter(folder => folder === named || fromHome(folder, home) === named), open = fits.length ? fits : folders.filter(folder => basename(folder) === named)
        if (open.length !== 1) return JSON.stringify({ closed: null, reason: open.length ? 'several-folders-by-that-name' : 'no-such-opened-folder', folders: folders.map(folder => fromHome(folder, home)) })
        return JSON.stringify({ closed: await store.closeFolder(open[0]!) ? fromHome(open[0]!, home) : null, asksAgain: true })
      }
      const site = typeof args['site'] === 'string' ? args['site'].trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '') : ''
      const mine = rules.filter(rule => rule.host.replace(/^www\./, '') === site)
      if (!site || !mine.length) throw new Error('No standing approval for that site; call standing_approvals with action "list" for the sites.')
      for (const rule of mine) await store.forget(rule.fingerprint)
      return JSON.stringify({ forgotten: site, count: mine.length })
    },
  }
}
