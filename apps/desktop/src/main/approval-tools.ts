import { homedir } from 'node:os'
import { basename } from 'node:path'
import { BUILD_TOOL, type AgentTool, type ApprovalRule } from 'core'

const NAME = 'standing_approvals'
const fromHome = (folder: string, home: string): string => folder.startsWith(home) && /^[\\/]/.test(folder.slice(home.length)) ? `~${folder.slice(home.length)}` : folder

export const openedFolders = (folders: readonly string[], home = homedir()): string => `These folders are open to you now: ${folders.map(folder => fromHome(folder, home)).join(', ')}. Each is open whatever was closed before: their card opened it. ${BUILD_TOOL.name} reads, changes and runs commands in them; ${NAME} closes one when they want it closed.`

export function standingApprovalsTool(store: { list(): Promise<ApprovalRule[]>; forget(fingerprint: string): Promise<void>; folders(): Promise<string[]>; opened?: readonly string[]; closeFolder(folder: string): Promise<boolean> }, home = homedir()): AgentTool {
  return {
    name: NAME,
    facts: true,
    description: 'What the person always allowed: site posts, folders opened to you. Each stays allowed until this takes it back.',
    argsSchema: { type: 'object', additionalProperties: false, properties: { forgetSite: { type: 'string' }, closeFolder: { type: 'string' } } },
    async run(args) {
      const rules = await store.list(), folders = await store.folders()
      const named = typeof args['closeFolder'] === 'string' ? args['closeFolder'].trim().replace(/[\\/]+$/, '') : ''
      if (named) {
        const fits = folders.filter(folder => folder === named || fromHome(folder, home) === named), open = fits.length ? fits : folders.filter(folder => basename(folder) === named)
        if (open.length !== 1) return JSON.stringify({ closed: null, reason: open.length ? 'several-folders-by-that-name' : 'no-such-opened-folder', folders: folders.map(folder => fromHome(folder, home)) })
        if (store.opened?.includes(open[0]!)) return JSON.stringify({ closed: null, reason: 'they-opened-it-with-this-message', open: fromHome(open[0]!, home), worksThere: BUILD_TOOL.name })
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
