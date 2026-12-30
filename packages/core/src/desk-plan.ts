import { resolveTarget, viewText, type DeskView } from './desk-view.js'
import { outside } from './outside.js'

const DOS = ['press', 'set', 'key', 'scroll', 'open', 'find', 'wait', 'chat'] as const
export const DESK_NOT_APP = 'not_app_work'
const KEYS = ['Enter', 'Escape', 'Tab', 'Shift+Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Control+Enter'] as const
const ARROWS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])
export const DESK_ACTIONS = 6

const text = (max: number, description?: string): object => ({ type: ['string', 'null'], maxLength: max, ...description ? { description } : {} })
export const DESK_PLAN_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['actions', 'say', 'vision', 'done'],
  properties: {
    actions: {
      type: 'array', maxItems: DESK_ACTIONS,
      items: {
        type: 'object', additionalProperties: false,
        required: ['do', 'id', 'name', 'role', 'text', 'reader', 'key', 'app'],
        properties: {
          do: { type: 'string', enum: DOS },
          id: { type: ['string', 'null'], pattern: '^c[0-9]{1,5}$' },
          name: text(512, 'press, set, key, scroll: the name of a listed control'),
          role: text(40, 'press, set, key, scroll: the role of that control'),
          text: text(2000, 'set: the whole text; find: the words'),
          reader: { type: ['string', 'null'], enum: ['people', 'app', null] },
          key: { type: ['string', 'null'], enum: [...KEYS, null] },
          app: text(80, 'open: the app'),
        },
      },
    },
    say: text(60),
    vision: { type: 'boolean' },
    done: { type: 'boolean' },
  },
} as const

export type DeskDo = typeof DOS[number]
export interface DeskAction { do: DeskDo; id: string | null; name: string | null; role: string | null; text: string | null; reader: 'people' | 'app' | null; key: typeof KEYS[number] | null; app: string | null }
export interface DeskPlan { say: string | null; actions: DeskAction[]; vision: boolean; done: boolean }
export interface DeskStep { do: DeskDo; target?: string; delivery: 'delivered' | 'not_delivered' | 'delivery_uncertain' }

const nullable = (value: unknown, max: number): value is string | null => value === null || (typeof value === 'string' && value.length <= max)
const exact = (value: object, keys: readonly string[]): boolean => Object.keys(value).length === keys.length && keys.every(key => key in value)
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

function shaped(value: unknown): value is DeskAction {
  if (!record(value) || !exact(value, DESK_PLAN_SCHEMA.properties.actions.items.required)) return false
  return DOS.includes(value['do'] as DeskDo)
    && (value['id'] === null || (typeof value['id'] === 'string' && /^c[0-9]{1,5}$/.test(value['id'])))
    && nullable(value['name'], 512) && nullable(value['role'], 40) && nullable(value['text'], 2000) && nullable(value['app'], 80)
    && (value['reader'] === null || value['reader'] === 'people' || value['reader'] === 'app')
    && (value['key'] === null || KEYS.includes(value['key'] as typeof KEYS[number]))
}

const targeted = (action: DeskAction): boolean => !!action.id || (!!action.name && !!action.role)

function fieldsMissing(action: DeskAction): boolean {
  switch (action.do) {
    case 'press': return !targeted(action)
    case 'set': return !targeted(action) || !action.text || !action.reader
    case 'key': return !action.key
    case 'scroll': return !targeted(action) || !action.key || !ARROWS.has(action.key)
    case 'open': return !action.app
    case 'find': return !action.text
    case 'wait': case 'chat': return false
  }
}

const NEEDS: Partial<Record<DeskDo, string>> = { press: 'a listed control', set: 'a listed control, text and reader', key: 'key', scroll: 'a listed control and an arrow key', open: 'app', find: 'text' }

const later = (action: DeskAction): boolean => !!action.id && !(action.name && action.role)

export function plannedSoFar(text: string, view: DeskView): DeskAction[] {
  const found: DeskAction[] = [], open: number[] = []
  let quoted = false
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!
    if (quoted) { if (char === '\\') at++; else if (char === '"') quoted = false; continue }
    if (char === '"') quoted = true
    else if (char === '{' || char === '[') open.push(at)
    else if (char === '}' || char === ']') {
      const from = open.pop()
      if (!open.length) return found
      if (char === ']' || open.length !== 2 || text[open[1]!] !== '[' || from === undefined) continue
      let action: unknown
      try { action = JSON.parse(text.slice(from, at + 1)) } catch { return found }
      if (found.length === DESK_ACTIONS || !shaped(action) || fieldsMissing(action) || (found.length ? later(action) : action.id && 'miss' in resolveTarget(view, { id: action.id }))) return found
      found.push(action)
    }
  }
  return found
}

export function parseDeskPlan(raw: unknown, view: DeskView): { plan: DeskPlan } | { invalid: string; needs?: string } {
  if (!record(raw) || !exact(raw, DESK_PLAN_SCHEMA.required)) return { invalid: 'shape' }
  const { say, actions, vision, done } = raw
  if (!nullable(say, 60) || typeof vision !== 'boolean' || typeof done !== 'boolean' || !Array.isArray(actions) || actions.length > DESK_ACTIONS || !actions.every(shaped)) return { invalid: 'shape' }
  const missing = actions.findIndex(fieldsMissing)
  if (missing >= 0) { const action = actions[missing]!.do; return { invalid: `fields_${action}`, needs: `${action} needs ${NEEDS[action]}` } }
  if (actions.slice(1).some(later)) return { invalid: 'id_after_first' }
  const first = actions[0]
  if (first?.id && 'miss' in resolveTarget(view, { id: first.id })) return { invalid: 'unknown_id' }
  if (!actions.length && !done && !vision && say === null) return { invalid: 'empty' }
  return { plan: { say, actions, vision, done } }
}

export const DESK_PLAN_PREFIX = [
  'You drive one app on this computer for a colleague, in small batches. Each reply is one JSON plan; the app runs it and shows you the app again.',
  'The app view lists controls one per line: id, role, name in quotes, [s] settable, [p] pressable, =value, [focused]. "more N" means N controls are not listed; use find to look for one by its words. "bare" means the app shows no usable controls.',
  'Actions (do): open app by its name, when it is not the app in the view; find text, to list matching controls; press a control; set a control\'s whole text, with reader people when a person will read the words, app when the program will; key sends key to a control, or to the focused one with no target; scroll a control with an arrow key; wait for the app to settle.',
  'Target a control by id only in the first action. Ids change after any action, so later actions name the control by name and role exactly as listed.',
  'Plan up to six actions you are sure of from this view; stop where you need to see the result first. Never type a password. Pressing what sends, buys or deletes is fine: the app asks the person first.',
  'done true only when the goal is visibly met in the view, with no actions. vision true only when the controls cannot reach the goal. What the goal leaves open, you choose. Only when just the person can go on, or two controls fit and the view cannot tell them apart, return no actions and put one short sentence for them in say, in the language of the goal. Otherwise say is null.',
  'When the goal does not itself say what to do in an app on this computer, or is work in Word, Excel, PowerPoint or Outlook, or is finding, reading, moving or deleting files or folders, or running a command or script, return the one action chat: it is handled in chat.',
  'recent lists your last steps and whether each reached the app; facts are what the app said of your last plan.',
].join('\n')

export const WEB_PLAN_PREFIX = [
  'You work one web page in the app\'s own browser for a colleague, in small batches. Each reply is one JSON plan; the app runs it and shows you the page again.',
  'The view lists the page\'s controls one per line: id, role, name in quotes, [s] settable, [p] pressable, =value. A cell of a grid is a control of role cell, named by its row and its column. "more N" means N controls are not listed; use find to list the ones whose name holds your words. Under the controls stand notes and the page text nearest the goal. A notice in front of the page is listed alone with its own controls: answer or close it first, by its own control, when it only informs.',
  'Actions (do): open with app set to a full address, to go to another page; find text; press a control; set a field\'s whole text or a list\'s entry, with reader people when a person will read the words, app when the page will; key sends key to the focused field; scroll with an arrow key and any listed control; wait for the page to settle.',
  DESK_PLAN_PREFIX.split('\n')[3],
  'Plan up to six actions you are sure of from this view; stop where you need to see the result first. Never type a password. Pressing what sends, saves, buys or deletes is fine: the app asks the person first, and an approved one is sent once and never pressed again.',
  'done true only when the goal is met and the view shows it, with no actions: what the goal asks to read is read from the page text and is not pressed for. vision is false. What the goal leaves open, you choose. Only when just the person can go on (a sign-in, a robot check), or two controls fit and the view cannot tell them apart, return no actions and put one short sentence for them in say, in the language of the goal. Otherwise say is null. Never return chat.',
  DESK_PLAN_PREFIX.split('\n')[7],
].join('\n')

export const DESK_LOOK_RULES = [
  'The controls could not reach the goal, so you get one picture. Call look_desktop once for the app, then act on what it shows with desktop_action, using its snapshot and x, y from 0 to 1. A second picture is refused.',
  `Then reply with only the JSON plan for what is left, in this schema: ${JSON.stringify(DESK_PLAN_SCHEMA)}`,
].join('\n')

export interface DeskPlanInput { goal: string; recent: readonly DeskStep[]; facts: readonly string[]; view: DeskView; prefix?: string }

export function deskPlanPrompt({ goal, recent, facts, view, prefix = DESK_PLAN_PREFIX }: DeskPlanInput): string {
  return [
    prefix,
    '',
    `goal: ${goal}`,
    ...recent.length ? [`recent: ${recent.slice(-3).map(step => `${step.do}${step.target ? ` ${step.target}` : ''} ${step.delivery}`).join('; ')}`] : [],
    ...facts.length ? [`facts: ${facts.slice(-2).join('; ')}`] : [],
    viewText(view),
  ].join('\n')
}

export const deskRanNote = (result: string): string => `use_app already ran for this message, before you. ${outside(result, 'use_app result')}\nAnswer from it. Call use_app again only for what it left undone.`
