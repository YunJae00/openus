import { expect, it, vi } from 'vitest'
import { listTasks, openItems, pillTurnOf, readBotTranscript, updateTask, type TeamMember } from 'core'
import { done, setup } from './task-runner-fixture.js'
import { fakeClockEach } from './helpers/fake-clock.js'
import { botHistory } from '../src/main/quick-bot.js'
import { taskArrival } from '../src/main/arrivals.js'
import { roomDecision } from '../src/shared/task-waits.js'

fakeClockEach()

type World = Awaited<ReturnType<typeof setup>>
const BOT = 'bot-1', CHANNEL = `bot-${BOT}`
const said = (message: string, pill?: string) => ({ engineId: '', botId: BOT, channel: CHANNEL, message, history: [], ...(pill ? { pill: { id: pill } } : {}) })
const gate = () => { let open = (): void => undefined; const wait = new Promise<void>(resolve => { open = resolve }); return { open, wait } }
const rows = async (world: World, chat = false) => (await readBotTranscript(world.paths, BOT, undefined, chat)).map(turn => [turn.role, turn.text, turn.pill])
const member = (): TeamMember => ({ id: 'm1', parentId: null, depth: 1, role: '다온', brief: '주말 기차표 시간', botId: 'daon', lookup: true, background: true, state: 'working', sessionKey: 'team-x-m1', hiredAt: new Date().toISOString() }) as TeamMember

it('a pill exchange is stored with its mark and stays out of the chat; the next turn, in the pill or typed in the chat, is given the exchange, and a chat turn is the chat\'s', async () => {
  const world = await setup(async request => done(`답: ${request.message}`))
  const during: (string | undefined)[] = []
  const first = await world.runner.accept(said('냉장고에 남은 반찬 뭐였지', 'sit-a'), 'user')
  during.push(pillTurnOf(BOT))
  await first.done
  expect(during).toEqual(['sit-a'])
  expect(pillTurnOf(BOT)).toBeUndefined()
  expect(await rows(world)).toEqual([['user', '냉장고에 남은 반찬 뭐였지', 'sit-a'], ['assistant', '답: 냉장고에 남은 반찬 뭐였지', 'sit-a']])
  expect(await rows(world, true)).toEqual([])
  expect((await botHistory(world.paths, BOT)).map(turn => turn.text)).toEqual(['냉장고에 남은 반찬 뭐였지', '답: 냉장고에 남은 반찬 뭐였지'])
  await (await world.runner.accept(said('그중에 매운 건', 'sit-a'), 'user')).done
  await world.chat('그걸로 저녁 차리면 뭐가 더 필요해')
  expect(await rows(world, true)).toEqual([['user', '그걸로 저녁 차리면 뭐가 더 필요해', undefined], ['assistant', '답: 그걸로 저녁 차리면 뭐가 더 필요해', undefined]])
  expect((await rows(world)).map(row => row[2])).toEqual(['sit-a', 'sit-a', 'sit-a', 'sit-a', undefined, undefined])
  expect(world.events.filter(event => event.type === 'chat:done')).toHaveLength(3)
})

it('a pill message that waits behind a chat turn keeps its mark in the inbox and runs as a pill turn; the list of waiting messages of the room leaves it to the pill', async () => {
  const hold = gate()
  const world = await setup(async (request, turn) => { if (turn === 1) await hold.wait; return done(`답: ${request.message}`) })
  const running = world.chat('이번 주 장 볼 목록 만들어 줘')
  await vi.waitFor(() => expect(world.sent).toHaveLength(1))
  const waiting = await world.runner.accept(said('내일 비 오나', 'sit-b'), 'user')
  expect(waiting.queued).toBe(true)
  expect((await openItems(world.paths, BOT)).map(item => [item.state, item.request?.pill?.id])).toEqual([['claimed', undefined], ['queued', 'sit-b']])
  expect(await rows(world, true)).toEqual([['user', '이번 주 장 볼 목록 만들어 줘', undefined]])
  hold.open()
  await running
  await waiting.done
  expect(world.sent[1]!.request.pill).toEqual({ id: 'sit-b' })
  expect(await rows(world)).toEqual([['user', '이번 주 장 볼 목록 만들어 줘', undefined], ['assistant', '답: 이번 주 장 볼 목록 만들어 줘', undefined], ['user', '내일 비 오나', 'sit-b'], ['assistant', '답: 내일 비 오나', 'sit-b']])
})

it('a pill message still open when the app starts again is moved into the chat before anything runs, so its answer is drawn there', async () => {
  const hold = gate()
  const before = await setup(async (_request, turn) => { if (turn === 1) await hold.wait; return done('끝') })
  void before.chat('사진 폴더 정리 계획 세워 줘')
  await vi.waitFor(() => expect(before.sent).toHaveLength(1))
  await before.runner.accept(said('택배 언제 온다고 했지', 'sit-c'), 'user')
  expect((await rows(before)).at(-1)).toEqual(['user', '택배 언제 온다고 했지', 'sit-c'])
  const after = await setup(async request => done(`답: ${request.message}`), undefined, before.paths)
  await vi.waitFor(async () => expect((await rows(after, true)).map(row => row[1])).toContain('택배 언제 온다고 했지'))
  expect((await rows(after)).every(row => row[2] === undefined)).toBe(true)
  expect((await openItems(after.paths, BOT)).some(item => item.request?.pill)).toBe(false)
})

it('a pill turn that leaves a job with a part at work moves its exchange into the chat at the turn\'s end; one that answers and ends does not', async () => {
  const world: World = await setup(async (request, turn) => {
    if (turn === 1) { await updateTask(world.paths, (await listTasks(world.paths)).at(-1)!.id, t => { t.team = { members: [member()], hires: 1, maxHires: 8, maxDepth: 3, big: false } }); return done('다온에게 알아보라고 했어요.') }
    return done(`답: ${request.message}`)
  })
  await (await world.runner.accept(said('주말 부산 가는 기차 시간 알아봐 줘', 'sit-d'), 'user')).done
  expect(await rows(world, true)).toEqual([['user', '주말 부산 가는 기차 시간 알아봐 줘', undefined], ['assistant', '다온에게 알아보라고 했어요.', undefined]])
  expect((await listTasks(world.paths)).at(-1)!.pill).toBeUndefined()
  await (await world.runner.accept(said('고마워', 'sit-d2'), 'user')).done
  expect((await listTasks(world.paths)).at(-1)!.pill).toBe('sit-d2')
  expect((await rows(world, true))).toHaveLength(2)
})

it('a card that waits on the pill is not the room\'s decision and raises no notice; the same card of a chat turn is both', async () => {
  const card = { id: 'a1', words: '청구서-3월.pdf', url: 'engram://delete-file/', host: '', at: '2026-12-20T09:00:00.000Z' }
  const job = (pill?: string) => ({ id: 't1', goal: '3월 청구서 지워 줘', botId: BOT, state: 'waiting' as const, turns: 1, createdAt: card.at, updatedAt: card.at, approvals: [card], log: [], ...(pill ? { pill } : {}) })
  const room = { id: BOT, busy: false }
  expect(roomDecision(room, [], [job()], 0)).toMatchObject({ kind: 'approval', actionable: true })
  expect(roomDecision(room, [], [job('sit-f')], 0)).toBeUndefined()
  expect(taskArrival(job())).toMatchObject({ room: BOT, waits: true })
  expect(taskArrival(job('sit-f'))).toBeUndefined()
})

it('an exact stop word typed into the pill where nothing runs is handed to the stop path with the pill\'s mark', async () => {
  const world = await setup(async () => done('했어요'))
  await world.runner.accept(said('멈춰', 'sit-e'), 'user')
  expect(world.stops).toEqual([[CHANNEL, '멈춰', 'sit-e']])
  expect(world.sent).toEqual([])
})
