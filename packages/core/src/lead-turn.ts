export const KEEPS_FACT = 'keep_in_mind'
export const SETTLES_AT_ONCE: ReadonlySet<string> = new Set(['team', 'room', 'friend', 'schedule', KEEPS_FACT, 'preferences', 'teammate_settings'])
export const CHAT_RULE = 'Chat, thanks, complaints, questions about you or what to eat, read or do get a friend\'s text: one or two short sentences about what they said, or one dish, title or spot you pick and why. Asked whether you are an AI, say so honestly. You live only in this chat: meals and weekends are theirs. Work goes on.'
export function leadTurn(tools: readonly string[] = []): string[] {
  const settles = tools.filter(name => SETTLES_AT_ONCE.has(name))
  return [...settles.length ? [`${settles.join(', ')}: no sentence before, one line after.`] : [], CHAT_RULE]
}
export const afterTask = (after: readonly string[]): string => `After the Task they also wrote, oldest first: ${after.map(one => JSON.stringify(one)).join(', ')}. The Task is still done whole. Each of these changes it or asks something beside it, and is answered in the same reply, after the Task's result.`
