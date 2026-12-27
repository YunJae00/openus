import type { ChatTurnDto } from '../../../shared/types.js'

const isAnswer = (turn: ChatTurnDto): boolean => turn.role === 'assistant' && !turn.progress
const closesTurn = (turn: ChatTurnDto): boolean => isAnswer(turn) && !/^(first|card|sent):|:result$/.test(turn.key ?? '')
const turnOf = (turn: ChatTurnDto): unknown => turn.key?.slice(0, turn.key.lastIndexOf(':')) ?? turn
const isProgress = (turn: ChatTurnDto): boolean => turn.role === 'assistant' && !!turn.progress

export function askOrder<T extends ChatTurnDto>(list: T[], late?: T[]): T[] {
  const out: T[] = [], held: T[][] = []
  const said = (turn: T): boolean => turn.role === 'user' && !!turn.aside
  const ownTurn = (at: number): boolean => {
    const closed = new Set<unknown>()
    let answered = false, after = 0, i = at + 1
    for (; i < list.length && !(list[i]!.role === 'user' && !list[i]!.aside); i++) {
      answered ||= isAnswer(list[i]!)
      if (closesTurn(list[i]!)) closed.add(turnOf(list[i]!)); else if (said(list[i]!)) after++
    }
    return after < closed.size - 1 || !!late && i === list.length && !answered
  }
  for (const [at, turn] of list.entries()) {
    if (said(turn) && ownTurn(at)) { held.push([turn]); continue }
    if (turn.role === 'assistant' && turn.aside && held.length && at > 0 && held.at(-1)!.at(-1) === list[at - 1]) { held.at(-1)!.push(turn); continue }
    if (turn.role === 'user' && !turn.aside) out.push(...held.splice(0).flat())
    let to = out.length
    if (isProgress(turn) && !turn.aside && turn.at) while (to > 0 && out[to - 1]!.aside && (out[to - 1]!.at ?? '') > turn.at) to--
    if (to < out.length) { out.splice(to, 0, turn); continue }
    out.push(turn)
    if (closesTurn(turn) && held.length) out.push(...held.shift()!)
  }
  if (!late) return [...out, ...held.flat()]
  late.push(...held.flat())
  return out
}
