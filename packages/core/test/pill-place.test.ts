import { afterEach, expect, it } from 'vitest'
import { appendBotTurn, onBotTurn, pillTurn, pillTurnOf, readBotTranscript, replaceBotTurn, keptTurn, type BotTurn } from '../src/bots.js'
import { readBotTranscriptPage, readLastBotTurn } from '../src/bot-transcript.js'
import { enqueue, openItems, pillToChat } from '../src/bot-inbox.js'
import { countsUnread, listRows } from '../src/list-rows.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const at = (n: number): string => `2026-12-20T09:00:${String(n).padStart(2, '0')}.000Z`
const texts = (rows: BotTurn[]): string[] => rows.map(row => row.text)
const listed = (turns: BotTurn[]) => listRows({ bots: [{ id: 'lead', name: 'lead', createdAt: '2026-01-01', primary: true, turns }], friends: [], circle: [], working: [], seen: {}, since: '2026-12-01T00:00:00.000Z' }).people[0]!.rows[0]!

afterEach(() => { pillTurn('lead') })

async function exchange() {
  const paths = await initVault(await tmpVaultRoot('pill-place'), { git: false })
  await appendBotTurn(paths, 'lead', { role: 'user', text: '점심 뭐 먹을까', at: at(1) })
  await appendBotTurn(paths, 'lead', { role: 'assistant', text: '어제는 국수였으니 오늘은 밥이 어때요.', at: at(2) })
  await appendBotTurn(paths, 'lead', { role: 'user', text: '창고 열쇠 어디 뒀다고 했지', at: at(3), pill: 'sit-1' })
  pillTurn('lead', 'sit-1')
  await appendBotTurn(paths, 'lead', { role: 'assistant', text: '현관 서랍 둘째 칸이에요.', at: at(4) })
  await appendBotTurn(paths, 'lead', { role: 'assistant', text: '', at: at(5), key: 'card:t1:a1', card: { task: 't1', id: 'a1', words: '영수증.pdf 삭제', url: '', host: '' } })
  pillTurn('lead')
  return paths
}

it('rows of a pill turn are stored with the pill\'s mark: the bot reads them, the chat, its pages, the list row and the unread count do not, and a row written after the turn is the chat\'s', async () => {
  const paths = await exchange()
  await appendBotTurn(paths, 'lead', { role: 'assistant', text: '참, 밥집은 골목 안쪽이 조용해요.', at: at(6) })
  const all = await readBotTranscript(paths, 'lead')
  expect(all.map(row => row.pill)).toEqual([undefined, undefined, 'sit-1', 'sit-1', 'sit-1', undefined])
  expect(texts(await readBotTranscript(paths, 'lead', undefined, true))).toEqual(['점심 뭐 먹을까', '어제는 국수였으니 오늘은 밥이 어때요.', '참, 밥집은 골목 안쪽이 조용해요.'])
  expect(texts(await readBotTranscript(paths, 'lead', 2, true))).toEqual(['어제는 국수였으니 오늘은 밥이 어때요.', '참, 밥집은 골목 안쪽이 조용해요.'])
  expect(texts(await readBotTranscriptPage(paths, 'lead', 1, 5))).toEqual(['점심 뭐 먹을까', '어제는 국수였으니 오늘은 밥이 어때요.'])
  const row = listed(all)
  expect([row.line, row.unread, row.mine]).toEqual(['참, 밥집은 골목 안쪽이 조용해요.', 2, false])
  expect(all.filter(countsUnread).map(one => one.text)).not.toContain('현관 서랍 둘째 칸이에요.')
})

it('with nothing but a pill exchange after the last chat row, the list row keeps the chat\'s last line and counts nothing new', async () => {
  const paths = await exchange()
  const all = await readBotTranscript(paths, 'lead')
  const before = listed(all.slice(0, 2)), now = listed(all)
  expect((await readLastBotTurn(paths, 'lead'))?.text).toBe('어제는 국수였으니 오늘은 밥이 어때요.')
  expect([now.line, now.unread, now.at]).toEqual([before.line, before.unread, before.at])
})

it('a card raised on the pill keeps the mark when it is declined or allowed, and a notice is never raised for a marked row', async () => {
  const paths = await exchange()
  const heard: BotTurn[] = []
  onBotTurn((_bot, turn) => { if (turn && countsUnread(turn)) heard.push(turn) })
  pillTurn('lead', 'sit-1')
  await appendBotTurn(paths, 'lead', { role: 'assistant', text: '지우지 않았어요.', at: at(7) })
  pillTurn('lead')
  for (const fate of ['declined', 'approved'] as const) {
    const kept = (await keptTurn(paths, 'lead', 'card:t1:a1'))!
    await replaceBotTurn(paths, 'lead', 'card:t1:a1', { ...kept, card: { ...kept.card!, fate } })
    const card = (await readBotTranscript(paths, 'lead')).find(row => row.key === 'card:t1:a1')!
    expect([card.pill, card.card?.fate]).toEqual(['sit-1', fate])
  }
  expect(heard).toEqual([])
  expect((await readBotTranscript(paths, 'lead', undefined, true)).some(row => row.card)).toBe(false)
})

it('moving an exchange into the chat takes the mark off its rows and off its waiting message, leaves another exchange alone and ends the running pill turn\'s mark', async () => {
  const paths = await exchange()
  await appendBotTurn(paths, 'lead', { role: 'user', text: '우산은 챙겼나', at: at(8), pill: 'sit-2' })
  const waiting = await enqueue(paths, { botId: 'lead', kind: 'user', text: '그 영수증 지워 줘', request: { pill: { id: 'sit-1' } } })
  await enqueue(paths, { botId: 'lead', kind: 'user', text: '우산은 챙겼나', request: { pill: { id: 'sit-2', opens: true } } })
  expect(waiting.ok && (await openItems(paths, 'lead')).map(item => item.request?.pill?.id)).toEqual(['sit-1', 'sit-2'])
  pillTurn('lead', 'sit-1')
  const changed: string[] = []
  onBotTurn((bot, turn) => { if (!turn) changed.push(bot) })
  await pillToChat(paths, 'lead', 'sit-1')
  expect(pillTurnOf('lead')).toBeUndefined()
  expect(changed).toEqual(['lead'])
  expect((await openItems(paths, 'lead')).map(item => item.request?.pill)).toEqual([undefined, { id: 'sit-2', opens: true }])
  const shown = await readBotTranscript(paths, 'lead', undefined, true)
  expect(texts(shown)).toEqual(['점심 뭐 먹을까', '어제는 국수였으니 오늘은 밥이 어때요.', '창고 열쇠 어디 뒀다고 했지', '현관 서랍 둘째 칸이에요.', ''])
  expect(shown.every(row => row.pill === undefined)).toBe(true)
  expect(texts(await readBotTranscript(paths, 'lead'))).toHaveLength(6)
  pillTurn('lead', 'sit-2')
  await pillToChat(paths, 'lead', 'sit-9')
  expect(pillTurnOf('lead')).toBe('sit-2')
})
