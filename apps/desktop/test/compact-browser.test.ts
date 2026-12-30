import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CHAT_LEAST, compactBrowser, narrowRoom } from '../src/renderer/src/lib/useCompactBrowser.js'

describe('browser layout', () => {
  it('keeps a full-width chat until both panes have enough space', () => {
    expect(compactBrowser(680, 730)).toBe(true)
    expect(compactBrowser(979, 800)).toBe(true)
    expect(compactBrowser(1200, 559)).toBe(true)
    expect(compactBrowser(980, 560)).toBe(false)
    expect(compactBrowser(1100, 900)).toBe(false)
  })

  it('the chat makes room for the panel beside it and is covered only when it could not keep its least width', () => {
    const css = readFileSync(new URL('../src/renderer/src/room.css', import.meta.url), 'utf8')
    expect(css).toContain(`.bots-main { --chat-least: ${CHAT_LEAST}px;`)
    expect(css).toContain(".work-panel[data-mode='docked'] { flex: none; width: min(var(--panel-width), 100% - var(--chat-least)); }")
    expect(CHAT_LEAST).toBeGreaterThanOrEqual(360)
    expect(narrowRoom(942, 300)).toBe(false)
    expect(narrowRoom(CHAT_LEAST + 300, 300)).toBe(false)
    expect(narrowRoom(CHAT_LEAST + 299, 300)).toBe(true)
    expect(narrowRoom(600, 300)).toBe(true)
  })
})
