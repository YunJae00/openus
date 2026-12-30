import type { AgentLoopResult } from 'core'

export function canLearnTurn(result: Pick<AgentLoopResult, 'asked' | 'stopped' | 'pending' | 'incomplete'>): boolean {
  return !(result.asked || result.stopped || result.pending || result.incomplete)
}

export function goesOn(result: Pick<AgentLoopResult, 'answer' | 'stopped' | 'incomplete' | 'faulted'>): boolean {
  return !!result.stopped || !!result.incomplete && !(result.faulted && result.answer.trim())
}
