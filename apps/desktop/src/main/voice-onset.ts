import { roomOfChannel } from '../shared/place.js'
import { followUpSaid } from './midstream-followup.js'

function roomSignal() {
  const waiting = new Map<string, Set<() => void>>()
  return {
    tell(room: string): void {
      for (const [channel, wakes] of [...waiting]) if (!channel.includes('~') && roomOfChannel(channel) === room) for (const wake of [...wakes]) wake()
    },
    wait(channel: string, signal: AbortSignal): Promise<void> {
      return new Promise(resolve => {
        const mine = waiting.get(channel) ?? new Set<() => void>()
        const wake = (): void => { mine.delete(wake); if (!mine.size) waiting.delete(channel); if (!signal.aborted) resolve() }
        waiting.set(channel, mine.add(wake))
        signal.addEventListener('abort', wake, { once: true })
      })
    },
  }
}

const sound = roomSignal(), words = roomSignal()

export const voiceOnset = sound.tell
export const personSounded = sound.wait
export const personSpoke = (channel: string, signal: AbortSignal): Promise<void> => Promise.race([followUpSaid(channel, signal), words.wait(channel, signal)])

export const WORDS_MS = 5000
const talks = new Map<string, { over: Promise<void>; end(): void; quiet: ReturnType<typeof setTimeout> }>()

export function voiceEnded(room: string): void {
  const talk = talks.get(room)
  if (!talk) return
  clearTimeout(talk.quiet)
  talks.delete(room)
  talk.end()
}

export function voiceWords(room: string): void {
  const quiet = setTimeout(() => voiceEnded(room), WORDS_MS), talk = talks.get(room)
  if (talk) { clearTimeout(talk.quiet); talk.quiet = quiet }
  else {
    let end = (): void => undefined
    talks.set(room, { over: new Promise<void>(resolve => { end = resolve }), end: () => end(), quiet })
  }
  words.tell(room)
}

export async function personDone(channel: string, signal: AbortSignal): Promise<void> {
  const talk = channel.includes('~') ? undefined : talks.get(roomOfChannel(channel) ?? '')
  if (!talk || signal.aborted) return
  await Promise.race([talk.over, followUpSaid(channel, signal), new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))])
}
