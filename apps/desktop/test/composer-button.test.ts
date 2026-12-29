import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ChatComposer } from '../src/renderer/src/components/ChatComposer.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: {} }))

const shown = (props: { busy: boolean; value: string; canQueue?: boolean }): string[] => {
  const html = renderToStaticMarkup(createElement(ChatComposer, { placeholder: '', maxLength: 4000, testId: 'bots-input', onChange: () => undefined, onSend: () => true, onStop: () => undefined, ...props }))
  return ['bots-input-stop', 'bots-input-send'].filter(id => html.includes(`data-testid="${id}"`))
}

describe('the composer has one button in one place', () => {
  it('reads send while there is something to send and stop while work runs and the input is empty', () => {
    expect(shown({ busy: false, value: '' })).toEqual(['bots-input-send'])
    expect(shown({ busy: false, value: 'tune the cello' })).toEqual(['bots-input-send'])
    expect(shown({ busy: true, canQueue: true, value: '' })).toEqual(['bots-input-stop'])
    expect(shown({ busy: true, canQueue: true, value: '   ' })).toEqual(['bots-input-stop'])
    expect(shown({ busy: true, canQueue: true, value: 'and the viola too' })).toEqual(['bots-input-send'])
  })

  it('keeps stop while work runs in a composer that cannot send during work', () => {
    expect(shown({ busy: true, value: 'and the viola too' })).toEqual(['bots-input-stop'])
  })
})
