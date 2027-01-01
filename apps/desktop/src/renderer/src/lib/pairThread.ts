import type { BotMessage } from './botThreads.js'

export interface PairMark { other: string; name: string; count: number }
export interface PairRow { room: string; message: BotMessage }

const asked = (message: BotMessage): boolean => message.role === 'user' && !!message.by

export function pairMarks(messages: readonly BotMessage[], answered: (message: BotMessage) => boolean): (PairMark | null | undefined)[] {
  let open: PairMark | undefined
  return messages.map(message => {
    if (!asked(message)) { open = undefined; return undefined }
    const said = answered(message) ? 2 : 1
    if (open?.other === message.by!.id) { open.count += said; return null }
    open = { other: message.by!.id, name: message.by!.name, count: said }
    return open
  })
}

export function pairRows(room: string, other: string, here: readonly BotMessage[], there: readonly BotMessage[]): PairRow[] {
  const from = (messages: readonly BotMessage[], sender: string, at: string): PairRow[] => messages.filter(message => asked(message) && message.by!.id === sender).map(message => ({ room: at, message }))
  return [...from(here, other, room), ...from(there, room, other)].sort((a, b) => (a.message.at ?? '').localeCompare(b.message.at ?? ''))
}

export function pairsOf(messages: readonly BotMessage[]): string[] {
  return [...new Set(messages.flatMap(message => asked(message) ? [message.by!.id] : message.sent?.to ? [message.sent.to.id] : []))]
}
