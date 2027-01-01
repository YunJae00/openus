import { expect, it } from 'vitest'
import { t, tIn } from '../src/renderer/src/i18n.js'
import { threadT } from '../src/renderer/src/lib/threadLang.js'
import { stepLabel } from '../src/renderer/src/lib/pendingStatus.js'

const ko = threadT('ko')
const koParticles = (key: Parameters<typeof t>[0], vars?: Record<string, string | number>) => tIn('ko', key, vars)

it('drops empty parentheses when a step has no string argument', () => {
  expect(stepLabel(t, 'press_point: ')).toBe('Pressing the point it can see')
  expect(stepLabel(ko, 'press_point: ')).toBe('화면에서 보이는 곳을 누르는 중')
  expect(stepLabel(koParticles, 'press_point: ')).toBe('화면에서 보이는 곳을 누르는 중')
  expect(stepLabel(t, 'scroll: ')).toBe('Scrolling the page')
})

it('leaves out the raw argument of a pointer press or a scroll, and keeps the words searched for', () => {
  expect(stepLabel(t, 'press_point: 412,388')).toBe('Pressing the point it can see')
  expect(stepLabel(ko, 'press_point: 412,388')).toBe('화면에서 보이는 곳을 누르는 중')
  expect(stepLabel(t, 'scroll: down 640')).toBe('Scrolling the page')
  expect(stepLabel(t, 'search_web: lunch')).toBe('Searching the web for “lunch”')
})

it('never leaves empty parentheses for any step tool', () => {
  const tools = ['find_procedure', 'search_memory', 'read_note', 'search_web', 'open_page', 'read_open_page', 'propose_note', 'ask_person', 'run_procedure', 'press', 'type_text', 'choose', 'scroll', 'hover', 'press_key', 'press_point', 'reveal', 'look', 'aside', 'resume']
  for (const tool of tools) for (const tr of [t, ko, koParticles]) expect(stepLabel(tr, `${tool}: `)).not.toMatch(/\(\s*\)/)
})

it('a Korean room names the words searched for only when they read in its language', () => {
  expect(stepLabel(ko, 'search_web: 군산 근대 거리 걷기 좋은 계절')).toBe('“군산 근대 거리 걷기 좋은 계절” 검색하는 중')
  expect(stepLabel(ko, 'search_web: Gunsan old town walking season guide official')).toBe('검색하는 중')
  expect(stepLabel(ko, 'search_web: Gunsan 근대 거리 walking season guide official tips')).toBe('검색하는 중')
  expect(stepLabel(ko, 'search_web: LG gram 무게')).toBe('“LG gram 무게” 검색하는 중')
  expect(stepLabel(ko, 'search_web: 거제 유람선 시간표 boat tour prices 비교')).toBe('검색하는 중')
  expect(stepLabel(ko, 'search_web: 거제 유람선 요금 cheapest')).toBe('검색하는 중')
  expect(stepLabel(threadT('en'), 'search_web: 거제 유람선 시간표 요금 비교')).toBe('Searching the web')
  expect(stepLabel(ko, 'search_web: 통영 Ferry 시간표 Tongyeong 섬 배편')).toBe('“통영 Ferry 시간표 Tongyeong 섬 배편” 검색하는 중')
  expect(stepLabel(t, 'search_web: Gunsan old town walking season guide official')).toBe('Searching the web for “Gunsan old town walking season guide official”')
})
