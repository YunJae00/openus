export const SETTLES_AT_ONCE: ReadonlySet<string> = new Set(['team', 'room', 'friend', 'schedule', 'keep_in_mind', 'preferences', 'teammate_settings'])
export const CHAT_RULE = 'Chat, thanks, a complaint or a question about you gets a text back as a friend at work would send it: one or two short sentences about what they said, and that is all. Asked whether you are an AI, say so honestly. Work goes on.'
export function leadTurn(tools: readonly string[] = []): string[] {
  const settles = tools.filter(name => SETTLES_AT_ONCE.has(name))
  return [...settles.length ? [`${settles.join(', ')}: no sentence before, one line after.`] : [], CHAT_RULE]
}
