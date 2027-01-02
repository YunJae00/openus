import { collectResult, contextExcerpt, extractJson, MODEL_TIER, outside, type Engine, type EngineCwd } from 'core'
import { currentModelCallContext, withModelCallContext } from './model-call-metrics.js'
import { inCallerSlot } from './worker-pool.js'

type Line = { role: 'user' | 'assistant'; text: string; by?: string }

export async function requestWork(engine: Engine, workdir: EngineCwd, channel: string, tools: readonly string[], history: readonly Line[], message: string, signal?: AbortSignal): Promise<string | undefined> {
  const names = tools.filter(name => name !== 'ask_person')
  if (!names.length) return
  const recent = history.slice(-8).map(({ role, text, by }, i) => ({ line: i + 1, speaker: by ?? role, text: contextExcerpt(text, 500) }))
  const prompt = [
    'Decide what the newest message requests. Choose the tool that starts the requested work, or reply for conversation, work done entirely in the reply, or a question only the person can settle before any work is possible.',
    'Resolve references to the latest relevant request or result. A request for evidence needs research when evidence is absent. Use reasonable assumptions for reversible work. A follow-up can ask for new work even after a stop.',
    'Choose assign to give work to bots including new ones, build for making or editing files and running commands. No tool is run by this decision. Earlier lines are context only. Give the line referred to, or 0.',
    'Tools: ' + names.join(', '),
    JSON.stringify({ recent, message }),
  ].join('\n')
  const jsonSchema = { type: 'object', additionalProperties: false, required: ['start', 'line'], properties: { start: { type: 'string', enum: ['reply', ...names] }, line: { type: 'integer' } } }
  const timeout = AbortSignal.timeout(6_000)
  const raw = await withModelCallContext(currentModelCallContext() ?? { channel, purpose: 'task' }, () => inCallerSlot(() => collectResult(engine, { prompt, workdir, tier: MODEL_TIER.lead, jsonSchema, signal: signal ? AbortSignal.any([signal, timeout]) : timeout })))
  const decision = extractJson(raw) as { start?: string; line?: number } | null
  if (!decision?.start || !names.includes(decision.start)) return
  const reference = recent[(decision.line ?? 0) - 1]
  const blocked = tools.includes('ask_person') ? ' Ask with ask_person only when indispensable information is missing.' : ''
  return [
    reference && outside(JSON.stringify(reference), 'earlier conversation referenced by the person'),
    `Start the requested work with a tool now (suggested: ${decision.start}). Choose reasonable defaults for reversible steps.${blocked}`,
  ].filter(Boolean).join('\n')
}
