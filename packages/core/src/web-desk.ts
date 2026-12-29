import type { AgentTool, AgentToolContext } from './agent-loop.js'
import { readPastWall, WALL_UNREAD, type SignIn } from './bot-page-tools.js'
import type { DeskObservation, DeskObservedControl } from './desk-view.js'
import { passagesFor } from './page-report.js'
import { LEFT_FOR_PERSON, readerOf } from './people-text.js'
import type { PageHandle, PageMove, WebCourier, WebPage } from './web-types.js'

export const PAGE_COVERED = 'covered'
const TEXT_CHARS = 1_200
const NOTICE_CHARS = 300
const SCROLLS: Record<string, string> = { scroll_up: 'up', scroll_down: 'down', scroll_left: 'left', scroll_right: 'right' }

export interface WebDesk {
  tools: AgentTool[]
  observation(snapshot: string): DeskObservation | undefined
  page(): WebPage | undefined
}

export const siteOf = (url: string): string => { try { return new URL(url).origin } catch { return '' } }
export const siteHost = (url: string): string => { try { return new URL(url).host } catch { return '' } }
const states = (handle: PageHandle): string[] => handle.state.split(', ')
const control = (handle: PageHandle): DeskObservedControl => ({
  id: `c${handle.n}`, type: handle.kind, name: handle.name, value: handle.value ?? null,
  can: { set: handle.value !== undefined, press: handle.value === undefined },
  enabled: !states(handle).includes('disabled'), offscreen: false, focused: false, secret: handle.secret === true,
})

export function pageObservation(page: WebPage, goal: string, snapshot: string, find = '', last: readonly string[] = []): DeskObservation {
  const all = page.handles ?? [], front = all.filter(handle => !states(handle).includes(PAGE_COVERED))
  const wanted = find.trim().toLowerCase()
  const notice = page.dialog?.replace(/\s+/g, ' ').trim().slice(0, NOTICE_CHARS)
  return {
    title: page.title, identity: siteOf(page.url), snapshot,
    controls: (wanted ? front.filter(handle => handle.name.toLowerCase().includes(wanted)) : front).map(control),
    notes: [
      ...notice ? [`notice in front ${JSON.stringify(notice)}: only its own controls are listed; ${all.length - front.length} controls behind it are covered until it is answered or closed`] : [],
      ...(page.faults ?? []).map(fault => `page says: ${fault}`),
      ...page.notes ?? [],
      ...last,
      'page text nearest the goal:',
      passagesFor(page.text, goal, TEXT_CHARS).text,
    ],
  }
}

export function webDesk(courier: WebCourier, goal: string, signIn?: SignIn): WebDesk {
  const readOpen = courier.readOpen
  let serial = 0
  let latest: { page: WebPage; observation: DeskObservation } | undefined
  const see = (page: WebPage, find?: string, last?: readonly string[]): string => {
    const snapshot = (++serial).toString(16).padStart(32, '0')
    latest = { page, observation: pageObservation(page, goal, snapshot, find, last) }
    return `snapshot ${snapshot}`
  }
  const read = async (context: AgentToolContext, find?: string, last?: readonly string[]): Promise<string> => {
    if (!readOpen) return 'no page can be read here'
    const page = await readPastWall(courier, readOpen, signIn, context)
    return page ? see(page, find, last) : WALL_UNREAD
  }
  const handle = (args: Record<string, unknown>): PageHandle | string => {
    if (args['snapshot'] !== latest?.observation.snapshot) return JSON.stringify({ error: 'stale', hint: 'the page was read again since; name the control from the newest view' })
    const found = latest?.page.handles?.find(one => `c${one.n}` === args['control'])
    return found ?? JSON.stringify({ error: 'element_not_found' })
  }
  const moved = async (move: PageMove, what: string, context: AgentToolContext, extra: Record<string, unknown> = {}): Promise<string> => {
    if (move.committed) context.onCommitted?.()
    if (move.left || move.theirs) return JSON.stringify({ [LEFT_FOR_PERSON]: true, delivery: 'not_delivered' })
    if (move.later) return JSON.stringify({ error: 'waits_for_approval', hint: `${JSON.stringify(move.refused || what)} was not pressed: it waits for the person's approval`, delivery: 'not_delivered' })
    if (move.refused !== undefined) return JSON.stringify({ error: 'declined', hint: `${JSON.stringify(move.refused || what)} was not done: it would change or send something and the person did not allow it`, delivery: 'not_delivered' })
    if (!move.ok) return JSON.stringify({ error: 'failed', hint: move.error ?? what, delivery: move.committed ? 'delivery_uncertain' : 'not_delivered' })
    const last = [...move.committed ? [`${what}: the person approved it and it was sent once; read its result below, and do not send it again`] : [], ...move.changed === false ? [`${what}: nothing on the page changed`] : []]
    const appNow = await read(context, undefined, last)
    return JSON.stringify({ landed: true, ...extra, ...move.committed ? { committed: true } : {}, appNow })
  }
  const tool = (name: string, run: AgentTool['run']): AgentTool => ({ name, effect: 'act', acts: false, description: '', argsSchema: { type: 'object' }, run })
  return {
    observation: snapshot => latest?.observation.snapshot === snapshot ? latest.observation : undefined,
    page: () => latest?.page,
    tools: [
      tool('app_read', (args, context) => read(context, typeof args['find'] === 'string' ? args['find'] : undefined)),
      tool('app_text', async () => 'settled'),
      tool('open_app', async (args, context) => {
        const address = typeof args['app'] === 'string' ? args['app'].trim() : ''
        if (!/^https?:\/\/\S+$/i.test(address)) return JSON.stringify({ error: 'not_an_address', opened: false })
        try { await courier.fetchPage(address, context.signal) } catch (error) {
          if (context.signal?.aborted) throw error
          return JSON.stringify({ error: 'did_not_open', opened: false })
        }
        return JSON.stringify({ opened: true, alreadyOpen: false, title: siteHost(address) })
      }),
      tool('app_press', async (args, context) => {
        const key = typeof args['key'] === 'string' ? args['key'] : '', to = SCROLLS[String(args['action'])]
        if (to) return courier.scroll ? moved(await courier.scroll(to, context.signal), `scroll ${to}`, context) : JSON.stringify({ error: 'failed', hint: 'this page cannot be scrolled here' })
        if (key) return courier.pressKey ? moved(await courier.pressKey(key, context.signal), `key ${key}`, context) : JSON.stringify({ error: 'failed', hint: 'no key can be pressed here' })
        const found = handle(args)
        if (typeof found === 'string') return found
        if (!courier.press) return JSON.stringify({ error: 'failed', hint: 'nothing can be pressed here' })
        return moved(await courier.press(`#${found.n}`, context.signal), `press ${JSON.stringify(found.name)}`, context, { pressed: found.name })
      }),
      tool('app_set', async (args, context) => {
        const found = handle(args), text = typeof args['text'] === 'string' ? args['text'] : '', reader = readerOf(args['reader'])
        if (typeof found === 'string') return found
        if (found.secret) return JSON.stringify({ error: 'policy_denied', hint: 'a password field is never typed into' })
        if (!text || !reader || !courier.typeText || !courier.choose) return JSON.stringify({ error: 'failed', hint: 'set needs text and reader' })
        const move = found.kind === 'select' ? await courier.choose(`#${found.n}`, text, context.signal) : await courier.typeText(`#${found.n}`, text, false, context.signal, reader)
        return moved(move, `set ${JSON.stringify(found.name)}`, context, { exact: true, value: text })
      }),
    ],
  }
}
