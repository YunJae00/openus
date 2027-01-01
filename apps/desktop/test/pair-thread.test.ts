import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, roomJobs: async () => ({ jobs: [] }), botTranscript: async () => [] } }))
import { BotMessages } from '../src/renderer/src/components/BotMessages.js'
import { PairThread } from '../src/renderer/src/components/PairThread.js'
import { pairMarks, pairRows, pairsOf, sentMarks } from '../src/renderer/src/lib/pairThread.js'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'
import type { BotDto, RoomJobsDto } from '../src/shared/types.js'

const kiln = { id: 'b-kiln', name: 'Kiln' }, glaze = { id: 'b-glaze', name: 'Glaze' }
const ask = (by: typeof kiln, text: string, at: string, part: string): BotMessage => ({ role: 'user', text, at, by, job: 'j4', part, key: `brief:j4:${part}` })
const mine: BotMessage = { role: 'user', text: 'Which shelf is free?', at: '2026-12-20T09:00:05.000Z' }
const here = [ask(kiln, 'Count the bowls on shelf two', '2026-12-20T09:00:00.000Z', 'p1'), ask(kiln, 'Weigh the red clay', '2026-12-20T09:00:01.000Z', 'p2'), mine, ask(glaze, 'List the cracked cups', '2026-12-20T09:00:09.000Z', 'p3')]
const jobs: RoomJobsDto = { jobs: [{ id: 'j4', parts: [
  { id: 'p1', brief: 'Count the bowls on shelf two', receiver: { id: 'b-wheel', name: 'Wheel' }, state: 'done', result: 'Shelf two holds fourteen bowls.' },
  { id: 'p2', brief: 'Weigh the red clay', receiver: { id: 'b-wheel', name: 'Wheel' }, state: 'running' },
  { id: 'p3', brief: 'List the cracked cups', receiver: { id: 'b-wheel', name: 'Wheel' }, state: 'running' },
] }] }
const bots = [{ id: 'b-wheel', name: 'Wheel' }, { id: 'b-kiln', name: 'Kiln' }] as BotDto[]
const words = (html: string): string => html.replace(/<[^>]+>/g, ' ')

it('one marker stands for a run of requests from one bot and counts each request and each answer handed back, and a message of the person ends the run', () => {
  const marks = pairMarks(here, one => one.part === 'p1')
  expect(marks).toEqual([{ other: 'b-kiln', name: 'Kiln', count: 3 }, null, undefined, { other: 'b-glaze', name: 'Glaze', count: 1 }])
})

it('the thread of two bots holds what each asked the other, from both rooms in the order sent, and nothing a third bot asked', () => {
  const there = [ask({ id: 'b-wheel', name: 'Wheel' }, 'Is the kiln cool yet?', '2026-12-20T09:00:00.500Z', 'p9'), ask(glaze, 'Pass me the tongs', '2026-12-20T08:00:00.000Z', 'p8')]
  expect(pairRows('b-wheel', 'b-kiln', here, there).map(row => [row.room, row.message.text])).toEqual([['b-wheel', 'Count the bowls on shelf two'], ['b-kiln', 'Is the kiln cool yet?'], ['b-wheel', 'Weigh the red clay']])
})

it('the bots a room has a thread with are those that asked it and those it handed work to, each once', () => {
  const sent: BotMessage = { role: 'assistant', text: '', sent: { job: 'j5', parts: ['p1'], to: { id: 'b-slip', name: 'Slip' }, state: 'running' } }
  expect(pairsOf([...here, sent, { role: 'assistant', text: '', sent: { job: 'j5', parts: ['p2'], helpers: 1, state: 'running' } }])).toEqual(['b-kiln', 'b-glaze', 'b-slip'])
})

it('the receiving room shows the marker alone: neither the request nor the answer is written into the chat with the person', () => {
  const html = renderToStaticMarkup(createElement(BotMessages, { scope: 'b-wheel', messages: here, bots, busy: false, jobs }))
  expect(html.match(/data-testid="pair-marker"/g)).toHaveLength(2)
  expect(html).toContain('aria-label="Messages (3): Kiln"')
  expect(words(html)).toContain('Which shelf is free?')
  expect(words(html)).not.toMatch(/bowls|red clay|cracked cups|fourteen/)
})

it('the thread of two bots is read only: both names in its head, each message under its sender\'s name, a read-only mark and no field to type in', () => {
  const html = renderToStaticMarkup(createElement(PairThread, { room: 'b-wheel', other: 'b-kiln', bots, messages: here, jobs, lang: 'en', mode: 'docked', onClose: () => undefined }))
  expect(/data-testid="pair-title">([^<]*)</.exec(html)?.[1]).toBe('Wheel, Kiln')
  expect(html.match(/data-testid="request-line"/g)).toHaveLength(2)
  expect(words(html)).toMatch(/Kiln\s+Count the bowls on shelf two\s+Wheel\s+Shelf two holds fourteen bowls\./)
  expect(words(html)).not.toContain('cracked cups')
  expect(/data-testid="pair-readonly">.*?<\/svg>([^<]*)</.exec(html)?.[1]).toBe('Read only')
  expect(html).not.toMatch(/<(input|textarea|select)\b|contenteditable/)
})

const handed = (job: string, part: string, to?: { id: string; name: string }): BotMessage => ({ role: 'assistant', text: '', key: `sent:${job}:${part}`, sent: { job, parts: [part], state: 'running', ...(to ? { to } : { helpers: 1 }) } })
const slip = { id: 'b-slip', name: 'Slip' }

it('the asking room marks each bot it handed work to once per run of hand-overs, counting each request and each answer back, and a helper with no room of its own gets no marker', () => {
  const rows = [mine, handed('j6', 'p1', slip), handed('j6', 'p2', glaze), handed('j6', 'p3'), handed('j6', 'p4', slip), mine, handed('j7', 'p1', slip)]
  expect(sentMarks(rows, (job, part) => job === 'j6' && part === 'p4')).toEqual([undefined, [{ other: 'b-slip', name: 'Slip', count: 3 }, { other: 'b-glaze', name: 'Glaze', count: 1 }], undefined, undefined, undefined, undefined, [{ other: 'b-slip', name: 'Slip', count: 1 }]])
})

it('the asking room shows one marker per bot where the work was handed out, with nothing of the brief or the answer, and a job of helpers alone shows none', () => {
  const work: RoomJobsDto = { jobs: [{ id: 'j6', parts: [{ id: 'p1', brief: 'Sieve the ash glaze', receiver: slip, state: 'done', result: 'Sieved twice through the fine mesh.' }, { id: 'p2', brief: 'Sweep the drying rack', receiver: glaze, state: 'running' }] }] }
  const html = renderToStaticMarkup(createElement(BotMessages, { scope: 'b-wheel', messages: [mine, handed('j6', 'p1', slip), handed('j6', 'p2', glaze)], bots, busy: false, jobs: work }))
  expect(html.match(/data-testid="pair-marks"/g)).toHaveLength(1)
  expect(html).toContain('aria-label="Messages (2): Slip"')
  expect(html).toContain('aria-label="Messages (1): Glaze"')
  expect(words(html)).not.toMatch(/ash glaze|drying rack|fine mesh/)
  expect(renderToStaticMarkup(createElement(BotMessages, { scope: 'b-wheel', messages: [mine, handed('j8', 'p1')], bots, busy: false, jobs: { jobs: [] } }))).not.toContain('pair-mark')
})
