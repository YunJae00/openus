import { BUILD_TOOL, collectResult, sayFirst, DESK_LOOK_RULES, DESK_NOT_APP, DESK_PLAN_SCHEMA, extractJson, MODEL_TIER, PAGE_TEXT_CAP, siteHost, USE_WEB, webDesk, WEB_PLAN_PREFIX, type AgentTool, type SignIn, type WebCourier, type DeskObservation, type DeskSkills, type Engine, type EngineCwd, type ToolSessionCall } from 'core'
import { DESK_LOOK_CALLS, deskLoop, type DeskLoopInputs, type DeskResult } from './desk-loop.js'
import { currentModelCallContext, withModelCallContext } from './model-call-metrics.js'

export const USE_APP = 'use_app'
export type DeskPlanner = (prompt: string, signal: AbortSignal, heard?: (soFar: string) => void) => Promise<string>
export const vendorPlan = (engine: Engine, workdir: EngineCwd): DeskPlanner => (prompt, signal, heard) => collectResult(engine, { prompt, tier: MODEL_TIER.hands, jsonSchema: DESK_PLAN_SCHEMA, workdir, signal }, heard)
export const startedNothing = (result: string): boolean => { try { const said = JSON.parse(result) as Partial<DeskResult>; return said.status === 'blocked' && !said.steps?.length } catch { return true } }
const NOT_APP_WAY = `nothing was done: this is not work inside an app window; ${BUILD_TOOL.name} runs a command or a script and makes or changes a file, and the file tools find, read, move and delete files`
const HELPER_MISSING = JSON.stringify({ status: 'blocked', reason: 'helper_missing', delivery: 'not_delivered' })

export interface UseAppInputs {
  channel: string
  tools: readonly AgentTool[]
  engine: Engine
  available(): boolean
  plan: DeskPlanner
  workdir: EngineCwd
  observation(snapshot: string): DeskObservation | undefined
  unseen(): { seen(): void; end(worked: boolean): void }
  windows: DeskLoopInputs['windows']
  blocked<T>(error: unknown, context: { task?: string; signal?: AbortSignal }, again: () => Promise<T>): Promise<T>
  readable?(): Promise<boolean>
  said(signal: AbortSignal): Promise<void>
  sound(signal: AbortSignal): Promise<void>
  heardOut(signal: AbortSignal): Promise<void>
  step(line: string): void
  skills: DeskSkills
  ended(result: DeskResult): void
  language?: string
}

export function useAppTool(inputs: UseAppInputs): AgentTool {
  return sayFirst({
    name: USE_APP, acts: false, effect: 'act',
    description: 'Do a task in a non-Office app. Returns what it did and what is left.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['goal'], properties: { app: { type: 'string' }, goal: { type: 'string', maxLength: 600 } } },
    async run(args, context) {
      context.signal?.throwIfAborted()
      const goal = typeof args['goal'] === 'string' ? args['goal'].trim() : ''
      const app = typeof args['app'] === 'string' && args['app'].trim() ? args['app'].trim().slice(0, 80) : undefined
      if (!goal || goal.length > 600 || Object.keys(args).some(key => key !== 'goal' && key !== 'app')) return 'use_app takes goal and an optional app name.'
      if (!inputs.available()) return HELPER_MISSING
      const quiet = inputs.unseen()
      let worked = false
      const result = await withModelCallContext(currentModelCallContext() ?? { channel: inputs.channel, purpose: 'task' }, () => deskLoop({
        goal, ...app ? { app } : {}, tools: inputs.tools, context,
        plan: async (prompt, signal, heard) => extractJson(await inputs.plan(prompt, signal, heard)),
        ...inputs.engine.vision && inputs.engine.runTools ? { look: async (prompt: string, calls: ToolSessionCall[], signal: AbortSignal) => {
          const session = await inputs.engine.runTools!({ system: DESK_LOOK_RULES, prompt, tools: calls, maxCalls: DESK_LOOK_CALLS, tier: MODEL_TIER.build, workdir: inputs.workdir, signal })
          if (session.error) throw new Error(session.error)
          return extractJson(session.answer)
        } } : {},
        observation: inputs.observation, windows: async () => { const listed = await inputs.windows().catch((error: unknown) => { if (context.entry) throw error; return inputs.blocked(error, context, inputs.windows) }); return !inputs.readable || await inputs.readable() ? listed : listed.map(one => ({ name: one.name })) }, said: inputs.said, sound: inputs.sound, step: (kind, app) => { worked = true; quiet.seen(); inputs.step(`desk_${kind}: ${app}`) }, skills: inputs.skills,
      })).finally(() => quiet.end(worked))
      inputs.ended(result)
      if (result.status === 'interrupted') await inputs.heardOut(context.signal ?? new AbortController().signal)
      return JSON.stringify({ ...result, ...result.reason === DESK_NOT_APP ? { way: NOT_APP_WAY } : {}, ...inputs.language ? { personWritesIn: inputs.language } : {} })
    },
  })
}

export interface UseWebInputs {
  channel: string
  courier: WebCourier
  plan: DeskPlanner
  signIn?: SignIn
  said(signal: AbortSignal): Promise<void>
  sound(signal: AbortSignal): Promise<void>
  step(line: string): void
  skills: DeskSkills
  language?: string
}

const WEB_DATA_CHARS = 2_000

export function useWebTool(inputs: UseWebInputs): AgentTool {
  return sayFirst({
    name: USE_WEB, acts: false, effect: 'act',
    description: 'Work a web page step by step: open, press, fill in. Returns what was done and read.',
    argsSchema: { type: 'object', required: ['goal'], properties: { goal: { type: 'string' } } },
    async run(args, context) {
      context.signal?.throwIfAborted()
      const goal = typeof args['goal'] === 'string' ? args['goal'].trim() : ''
      const url = /https?:\/\/[^\s"'<>]+/i.exec(goal)?.[0]
      if (!goal) return 'use_web takes goal: what to do, with the full address when the page is not open yet.'
      const desk = webDesk(inputs.courier, goal, inputs.signIn)
      const result = await withModelCallContext(currentModelCallContext() ?? { channel: inputs.channel, purpose: 'task' }, async () => {
        if (url) await desk.tools.find(tool => tool.name === 'open_app')!.run({ app: url }, context)
        return deskLoop({
          goal: goal.slice(0, 600), app: url ?? 'the open page', tools: desk.tools, context, prefix: WEB_PLAN_PREFIX,
          plan: async (prompt, signal, heard) => extractJson(await inputs.plan(prompt, signal, heard)),
          observation: desk.observation, windows: async () => [], said: inputs.said, sound: inputs.sound,
          step: kind => inputs.step(`desk_${kind}: ${siteHost(desk.page()?.url ?? url ?? '') || 'web'}`), skills: inputs.skills,
        })
      })
      const page = desk.page()
      const data = page && inputs.courier.data ? await inputs.courier.data(goal, context.signal).catch(() => '') : ''
      return JSON.stringify({ ...result, ...page ? { page: { address: page.url, title: page.title, text: page.text.slice(0, PAGE_TEXT_CAP) } } : {}, ...data ? { data: data.slice(0, WEB_DATA_CHARS) } : {}, ...inputs.language ? { personWritesIn: inputs.language } : {} })
    },
  })
}
