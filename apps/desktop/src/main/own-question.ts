import { collectResult, engineCwd, extractJson, isOwnQuestion, listTasks, MODEL_TIER, openJobOf, ownQuestionPrompt, OWN_QUESTION_SCHEMA, type Engine, type VaultPaths } from 'core'
import { botChannel } from '../shared/place.js'
import { flog } from './flog.js'
import { withModelCallContext } from './model-call-metrics.js'
import { inCallerSlot } from './worker-pool.js'

const READING_MS = 6_000

export const ownQuestionReader = (paths: VaultPaths, chosen: () => Promise<Engine | undefined | null>) => async (botId: string, message: string): Promise<boolean> => {
  try {
    const job = openJobOf(await listTasks(paths), botId), engine = job && await chosen()
    if (!job || !engine) return false
    return isOwnQuestion(extractJson(await withModelCallContext({ channel: botChannel(botId), purpose: 'task' }, () => inCallerSlot(() => collectResult(engine, { prompt: ownQuestionPrompt(job.goal, message), tier: MODEL_TIER.lead, jsonSchema: OWN_QUESTION_SCHEMA, workdir: engineCwd(paths), signal: AbortSignal.timeout(READING_MS) })))))
  } catch (error) { flog('own-question', error); return false }
}
