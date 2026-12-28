import { contextExcerpt } from './context-excerpt.js'

const GOAL_CHARS = 300
const MESSAGE_CHARS = 600
const KINDS = ['work', 'talk', 'question'] as const
export const OWN_QUESTION_SCHEMA = { type: 'object', additionalProperties: false, required: ['wants', 'kind'], properties: { wants: { type: 'string' }, kind: { type: 'string', enum: [...KINDS] } } }

export function ownQuestionPrompt(goal: string, message: string): string {
  return [
    'A person asked for a job and it is under way. Judge their new message.',
    `The job: ${JSON.stringify(contextExcerpt(goal, GOAL_CHARS))}`,
    `Their message: ${JSON.stringify(contextExcerpt(message, MESSAGE_CHARS))}`,
    'wants: what it asks for, in a few words. kind, the first that fits:',
    'work: it hands out work, or adds to, changes, limits or stops work, also when it is put as a question or asks something beside that.',
    'talk: thanks, a greeting, a remark or a complaint.',
    'question: all it wants is to be told something that has nothing to do with the job.',
  ].join('\n')
}

export const isOwnQuestion = (raw: unknown): boolean => typeof raw === 'object' && raw !== null && (raw as { kind?: unknown }).kind === 'question'
