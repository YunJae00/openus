import { createElement, type KeyboardEvent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { enterSends, keyIsComposing, useComposingGuard } from '../src/renderer/src/lib/composing.js'

const key = (over: Partial<{ key: string; shiftKey: boolean; repeat: boolean; isComposing: boolean; keyCode: number }> = {}) => ({
  key: over.key ?? 'Enter', shiftKey: over.shiftKey ?? false, repeat: over.repeat ?? false,
  nativeEvent: { isComposing: over.isComposing === true, key: over.key ?? 'Enter', keyCode: over.keyCode ?? 13 },
})

it('Enter sends a line, and composition, a held syllable, or a repeated press does not', () => {
  expect(enterSends(key())).toBe(true)
  expect(enterSends(key({ shiftKey: true }))).toBe(false)
  expect(enterSends(key({ repeat: true }))).toBe(false)
  expect(enterSends(key({ key: 'a' }))).toBe(false)
  expect(keyIsComposing({ isComposing: true })).toBe(true)
  expect(keyIsComposing({ key: 'Process' })).toBe(true)
  expect(keyIsComposing({ keyCode: 229 })).toBe(true)
  expect(keyIsComposing({ key: 'Enter', keyCode: 13 })).toBe(false)
  expect(enterSends(key({ isComposing: true }))).toBe(false)
  expect(enterSends(key({ keyCode: 229, key: 'Enter' }))).toBe(false)
  expect(enterSends(key({ key: 'Process', keyCode: 229 }))).toBe(false)
})

it('the Enter an input method passes on right after it commits a syllable is taken at once, and the Enter it used up to commit is not', () => {
  let guard!: ReturnType<typeof useComposingGuard>
  renderToStaticMarkup(createElement(() => { guard = useComposingGuard(); return null }))
  const press = (native: { isComposing?: boolean; key?: string; keyCode?: number }) => guard.blocks({ nativeEvent: native } as unknown as KeyboardEvent)
  guard.onCompositionStart()
  expect(press({ key: 'Enter', keyCode: 13 })).toBe(true)
  expect(press({ key: 'Process', keyCode: 229, isComposing: true })).toBe(true)
  guard.onCompositionEnd()
  expect(press({ key: 'Enter', keyCode: 13 })).toBe(false)
  expect(press({ key: 'Enter', keyCode: 229 })).toBe(true)
})
