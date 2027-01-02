import { contextExcerpt } from './context-excerpt.js'

const MESSAGE_CHARS = 600
const BEFORE_CHARS = 300
const NEEDS = ['tool', 'words'] as const
export const WORK_ASK_SCHEMA = { type: 'object', additionalProperties: false, required: ['wants', 'needs'], properties: { wants: { type: 'string' }, needs: { type: 'string', enum: [...NEEDS] } } }

export function workAskPrompt(message: string, before?: string): string {
  return [
    'A person sent their assistant a message in a chat. Judge the message alone; the assistant\'s reply is not given.',
    ...(before ? [`Last said to them: ${JSON.stringify(contextExcerpt(before, BEFORE_CHARS))}`] : []),
    `Their message: ${JSON.stringify(contextExcerpt(message, MESSAGE_CHARS))}`,
    'wants: what it asks for, in a few words. needs, the first that fits:',
    'tool: doing it takes an act and not only words: looking up what changes or cannot be known without looking (a price, news, a page, what a place offers), reading, making or changing a file or document, making a teammate or handing work to one, setting something up for later, working in an app or on a site, sending something.',
    'words: it is answered in words alone: chat, thanks, a complaint, a thing told to the assistant, an opinion or a pick, text to write in the chat, a question answered from what is commonly known or from the conversation.',
  ].join('\n')
}

export const needsTool = (raw: unknown): boolean => typeof raw === 'object' && raw !== null && (raw as { needs?: unknown }).needs === 'tool'
