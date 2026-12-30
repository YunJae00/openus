import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { STOP_WORDS, stopAsked, stopLineIn } from '../src/main/locale/stop-words.js'

it('stopAsked is the stop-word gate', () => {
  for (const word of ['멈춰', '멈춰!', ' 그만해 ', '중지해줘', '취소', 'stop', 'Stop.', 'cancel', '멈춰 있는 창 닫아줘', '그만큼만 정리해', '주가 조사 말고 환율로 해', 'stop words 목록 알려줘', '아 대구도 추가해', '취소 수수료 알려줘']) expect(stopAsked(word), word).toBe(STOP_WORDS.test(word))
})

it('a word that calls something off is no stop word: it reaches the bot, which knows what was meant', () => {
  for (const word of ['취소', '취소해', '취소해 줘', 'cancel', 'Cancel it', '예약 취소', '그 알림 없애줘']) expect(stopAsked(word), word).toBe(false)
  for (const word of ['멈춰', '그만', '중지', '중단해줘', '스톱', 'stop it', 'abort']) expect(stopAsked(word), word).toBe(true)
})

it('the stop line is Korean when anything said in the room is Korean, and English otherwise', () => {
  expect(stopLineIn(['abort', '모과 수확 시기 알아봐 줘'])).toBe('멈췄어요.')
  expect(stopLineIn(['중단해줘', 'Find the quince harvest dates'])).toBe('멈췄어요.')
  expect(stopLineIn(['stop it', '', 'Find the quince harvest dates'])).toBe('Stopped.')
  expect(stopLineIn(['abort'])).toBe('Stopped.')
  expect(stopLineIn([])).toBe('Stopped.')
})

it('no setting can reach the stop line: the catalog file imports nothing', () => {
  const source = readFileSync(new URL('../src/main/locale/stop-words.ts', import.meta.url), 'utf8')
  expect(source.split('\n').filter(line => line.startsWith('import'))).toEqual([])
})
