import { expect, test } from 'vitest'
import { createBot, loadBots, readBotTranscript } from '../src/bots.js'
import { isGroupRoom } from '../src/group-shape.js'
import { changeRooms, generatedName, newRoom, readRooms, roomNote, roomRefusal, roomTurns, sinceSpoke, roomView, speakers, spoke, latest, stillToAnswer, type GroupRoom } from '../src/group-rooms.js'
import { MEMBER_BLOCKED } from '../src/team-hire-tools.js'
import { roomTool } from '../src/team-tools.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const room = (members: string[], lastActive?: string[]): GroupRoom => ({ id: 'group-a', name: '', members, createdAt: '2026-12-15T00:00:00.000Z', ...(lastActive ? { lastActive } : {}) })

test('who speaks: the named bots in the order named, every member for everyone, every member for a message that names nobody, the most recently active first; the fallback is the one most recently active, else the first member', () => {
  const four = room(['a', 'b', 'c', 'd'])
  expect(speakers(four, ['c', 'a'], false)).toEqual(['c', 'a'])
  expect(speakers(four, ['d', 'c', 'b', 'a'], false)).toEqual(['d', 'c', 'b', 'a'])
  expect(speakers(four, [], true)).toEqual(['a', 'b', 'c', 'd'])
  expect(speakers(four, ['x'], true)).toEqual(['a', 'b', 'c', 'd', 'x'])
  expect(speakers(four, [], false)).toEqual(['a', 'b', 'c', 'd'])
  expect(speakers(room(['a', 'b', 'c'], ['c', 'b']), [], false)).toEqual(['c', 'b', 'a'])
  expect(speakers(room(['a', 'b', 'c'], ['gone', 'b']), [], false)).toEqual(['b', 'a', 'c'])
  expect(speakers(room(['a', 'b', 'c'], ['c', 'b']), [], true)).toEqual(['a', 'b', 'c'])
  expect(latest(four)).toBe('a')
  expect(latest(room(['a', 'b', 'c'], ['c', 'b']))).toBe('c')
  expect(latest(room(['a', 'b'], ['gone', 'b']))).toBe('b')
  expect(latest(room(['a', 'b'], ['gone']))).toBe('a')
  expect(latest(room(['a', 'b', 'c'], ['c']), 'b')).toBe('b')
  expect(latest(room(['a', 'b', 'c'], ['c']), 'gone')).toBe('c')
})

test('a group room holds two to six of the person\'s own bots, none twice', () => {
  const mine = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  expect(roomRefusal({ members: ['a'] }, mine)).toBe('too-few')
  expect(roomRefusal({ members: mine }, mine)).toBe('too-many')
  expect(roomRefusal({ members: ['a', 'a'] }, mine)).toBe('twice')
  expect(roomRefusal({ members: ['a', 'friend-x'] }, mine)).toBe('not-mine')
  expect(roomRefusal({ members: ['a', 'b'] }, mine)).toBeUndefined()
  expect(roomRefusal({ members: mine.slice(0, 6) }, mine)).toBeUndefined()
})

async function world() {
  const paths = await initVault(await tmpVaultRoot('group-rooms'), { git: false })
  for (const name of ['나래', '보미', '수아', '여름']) await createBot(paths, { name })
  const bots = await loadBots(paths), ids = Object.fromEntries(bots.map(bot => [bot.name, bot.id]))
  return { paths, ids }
}

test('the store refuses a change that breaks a room and keeps the file as it was; its name follows the members until it is named', async () => {
  const { paths, ids } = await world()
  const made = await changeRooms(paths, (rooms, bots) => { const one = newRoom([ids['나래']!, ids['보미']!], bots); rooms.push(one); return one })
  expect(made.ok && isGroupRoom(made.value.id)).toBe(true)
  const id = made.ok ? made.value.id : ''
  expect((await readRooms(paths))[0]).toMatchObject({ name: '나래, 보미', members: [ids['나래'], ids['보미']] })
  expect(await changeRooms(paths, rooms => { rooms[0]!.members.pop() })).toMatchObject({ ok: false, reason: 'too-few', room: id })
  expect(await changeRooms(paths, rooms => { rooms[0]!.members.push('friend-abc') })).toMatchObject({ ok: false, reason: 'not-mine' })
  expect((await readRooms(paths))[0]!.members).toEqual([ids['나래'], ids['보미']])
  await changeRooms(paths, rooms => { rooms[0]!.members.push(ids['수아']!) })
  expect((await readRooms(paths))[0]!.name).toBe('나래, 보미, 수아')
  await spoke(paths, id, ids['보미']!)
  await spoke(paths, id, ids['수아']!)
  await spoke(paths, id, ids['보미']!)
  expect((await readRooms(paths))[0]!.lastActive).toEqual([ids['보미'], ids['수아']])
  expect(generatedName([ids['수아']!, ids['여름']!], await loadBots(paths))).toBe('수아, 여름')
})

test('the room tool makes, changes, archives and brings back a room by chat, writes the event lines, and refuses what would break it', async () => {
  const { paths, ids } = await world()
  let here = ids['나래']!
  const changed: string[] = []
  const tool = roomTool(paths, () => here, room => { changed.push(room) })
  const run = async (args: Record<string, unknown>) => JSON.parse(await tool.run(args, { task: '' })) as Record<string, unknown>
  expect(MEMBER_BLOCKED.test('room')).toBe(true)
  expect(await run({ create: ['나래', '보미', '수아'] })).toEqual({ changed: true, created: { name: '나래, 보미, 수아', members: ['나래', '보미', '수아'] } })
  const id = (await readRooms(paths))[0]!.id
  expect(changed).toEqual([id])
  expect(await run({ restore: '나래, 보미, 수아' }), 'nothing is archived').toMatchObject({ changed: false, refused: [{ reason: 'No such room.' }], rooms: [] })
  here = id
  expect(await run({ add: ['여름'], remove: ['보미'], rename: '주말 장보기' })).toEqual({ changed: true, room: { name: '주말 장보기', members: ['나래', '수아', '여름'] } })
  expect(await run({ remove: ['나래', '수아'] })).toMatchObject({ changed: false, refused: [{ reason: 'too-few' }] })
  expect(await run({ add: ['없는봇'] })).toMatchObject({ changed: false, refused: [{ who: '없는봇' }] })
  expect((await readBotTranscript(paths, id)).map(turn => turn.event)).toEqual([{ kind: 'joined', who: { id: ids['여름'], name: '여름' } }, { kind: 'left', who: { id: ids['보미'], name: '보미' } }, { kind: 'renamed', name: '주말 장보기' }])
  expect(await run({ removeRoom: true })).toMatchObject({ changed: true, removed: true })
  expect(await run({})).toEqual({ rooms: [] })
  expect(await roomView(paths, id)).toBeUndefined()
  expect(await run({ restore: '주말 장보기' })).toMatchObject({ changed: true, restored: true })
  expect((await run({})).rooms).toEqual([{ name: '주말 장보기', members: ['나래', '수아', '여름'] }])
  expect((await readBotTranscript(paths, id)).length).toBe(3)
})

test('a group room is removed, brought back and changed from a chat with one bot: by its name, or as the only room there is, and with several rooms an unnamed one is refused with their names', async () => {
  const { paths, ids } = await world()
  const tool = roomTool(paths, () => ids['나래']!, () => undefined)
  const run = async (args: Record<string, unknown>) => JSON.parse(await tool.run(args, { task: '' })) as Record<string, unknown>
  await run({ create: ['나래', '보미'], rename: '텃밭 모임' })
  expect(await run({ add: ['수아'] }), 'the only room').toEqual({ changed: true, room: { name: '텃밭 모임', members: ['나래', '보미', '수아'] } })
  expect(await run({ removeRoom: '화분 당번 방' }), 'a name that fits no room, with one room').toMatchObject({ changed: true, removed: true, room: { name: '텃밭 모임' } })
  expect(await run({})).toEqual({ rooms: [] })
  expect(await run({ restore: '그 방' })).toMatchObject({ changed: true, restored: true, room: { name: '텃밭 모임' } })
  await run({ create: ['보미', '여름'], rename: '빨래 순번' })
  expect(await run({ removeRoom: true })).toEqual({ changed: false, refused: [{ who: '', reason: 'No one room by that name. removeRoom and restore take a name from rooms; any other change is made in the room itself.' }], rooms: ['텃밭 모임', '빨래 순번'] })
  expect(await run({ removeRoom: '옥상 모임' })).toMatchObject({ changed: false, rooms: ['텃밭 모임', '빨래 순번'] })
  expect((await run({})).rooms).toHaveLength(2)
  expect(await run({ removeRoom: ' 빨래 순번 ' })).toMatchObject({ changed: true, removed: true, room: { name: '빨래 순번' } })
  expect(await run({ removeRoom: 'true' }), 'the one room left').toMatchObject({ changed: true, removed: true, room: { name: '텃밭 모임' } })
  expect(await run({ restore: '없는 방' })).toMatchObject({ changed: false, rooms: ['텃밭 모임', '빨래 순번'] })
  expect(await run({ restore: '빨래 순번' })).toMatchObject({ changed: true, restored: true })
  expect((await run({})).rooms).toEqual([{ name: '빨래 순번', members: ['보미', '여름'] }])
})

test('a speaker reads the room before the message, and the replies already given to it, by name', async () => {
  const { paths, ids } = await world()
  const turns = [
    { role: 'user' as const, text: '어제 장 본 거 정리했어', at: '1', turn: 't0' },
    { role: 'assistant' as const, text: '정리 고마워요.', at: '2', by: { id: ids['나래']!, name: '나래' }, turn: 't0' },
    { role: 'assistant' as const, text: '', at: '3', event: { kind: 'renamed' as const, name: '장보기' } },
    { role: 'user' as const, text: '@나래 @보미 이번 주 뭐 사?', at: '4', turn: 't1' },
    { role: 'assistant' as const, text: '두부랑 파요.', at: '5', by: { id: ids['나래']!, name: '나래' }, turn: 't1' },
  ]
  const seen = roomTurns(turns, 't1')
  expect(seen.history.map(turn => turn.text)).toEqual(['어제 장 본 거 정리했어', '정리 고마워요.'])
  expect(seen.said).toEqual([{ name: '나래', text: '두부랑 파요.' }])
  const made = await changeRooms(paths, (rooms, bots) => { const one = newRoom([ids['나래']!, ids['보미']!], bots); rooms.push(one); return one })
  const view = (await roomView(paths, made.ok ? made.value.id : ''))!
  const note = roomNote(view, ids['보미']!, seen.said)
  expect(note).toContain('group room; its members are you, 나래, so each of you means them: what is asked of each, every one of you does whole, whatever your roles. Work asked of each: you hand each of them their share, with yours, in one call that copies that word. A pick asked of each: give yours alone and end your message with @나래, so each gives theirs. Anything else you answer alone; the person who writes there is no member and does none of the work.')
  expect(note).toContain('나래 said "두부랑 파요."')
  expect(note.split('\n').some(line => /^\S+: /.test(line)), 'no line is laid out as a chat log a bot would copy its own name from').toBe(false)
  const later = [...turns, { role: 'user' as const, text: '@나래 장바구니 세 줄로 적어 줘', at: '6', turn: 't2' }, { role: 'assistant' as const, text: '두부 두 모, 대파 한 단, 달걀 한 판이에요.', at: '7', by: { id: ids['나래']!, name: '나래' }, turn: 't2' }, { role: 'user' as const, text: '@보미 방금 그 장바구니에서 뺄 거 골라 줘', at: '8', turn: 't3' }]
  const since = sinceSpoke(roomTurns(later, 't3').history, ids['나래']!)
  expect(since, 'nothing came after its own last message').toEqual([])
  const missed = sinceSpoke(roomTurns([...later.slice(0, 5), { role: 'assistant' as const, text: '저는 귤이요.', at: '5.5', by: { id: ids['보미']!, name: '보미' }, turn: 't1' }, ...later.slice(5)], 't3').history, ids['보미']!)
  expect(missed, 'a session that goes on is told what the person and the others wrote after its own last message').toEqual([{ text: '@나래 장바구니 세 줄로 적어 줘' }, { name: '나래', text: '두부 두 모, 대파 한 단, 달걀 한 판이에요.' }])
  expect(sinceSpoke(roomTurns(later, 't3').history, ids['보미']!), 'a member that has not spoken yet starts a session, which reads the whole room').toEqual([])
  const caught = roomNote(view, ids['보미']!, [], true, [], missed).split('\n')
  expect(caught.slice(1, 4)).toEqual(['Said in the room since your last message there, oldest first:', 'The person said "@나래 장바구니 세 줄로 적어 줘"', '나래 said "두부 두 모, 대파 한 단, 달걀 한 판이에요."'])
  expect(caught.some(line => /^\S+: /.test(line))).toBe(false)
  expect(note).toContain("answer the person's message itself, as yourself, in a short chat message. What you could offer to look up or do for the message, you do now with the tools, and you say")
  expect(note).toContain("Write @ and a member's name only when the person asked for that member's answer")
  expect(note).not.toContain('Nobody was named')
  expect(note).not.toMatch(/\bpass\b/)
  expect(note).not.toMatch(/[가-힣]{2,} 님/)
})

test('the owner of the room\'s open job is tried first for a message that names nobody, ahead of the most recently active member; a named member, everyone and an owner who left are unchanged', () => {
  const three = room(['a', 'b', 'c'], ['c', 'b'])
  expect(speakers(three, [], false, undefined, 'a')).toEqual(['a', 'c', 'b'])
  expect(speakers(three, [], false, undefined, 'b')).toEqual(['b', 'c', 'a'])
  expect(speakers(three, [], false, undefined, 'gone')).toEqual(['c', 'b', 'a'])
  expect(speakers(three, ['c'], false, undefined, 'a')).toEqual(['c'])
  expect(speakers(three, [], true, undefined, 'b')).toEqual(['a', 'b', 'c'])
})

test('the room note gives a speaker its identity only: who is there and that it answers as itself; it names no tool', async () => {
  const paths = await initVault(await tmpVaultRoot('room-note-identity'), { git: false })
  const a = await createBot(paths, { name: '솔' }), b = await createBot(paths, { name: '담' })
  const made = await changeRooms(paths, (rooms, bots) => { const one = newRoom([a.id, b.id], bots); rooms.push(one); return one })
  const group = roomNote((await roomView(paths, made.ok ? made.value.id : ''))!, a.id, [])
  const guest = roomNote((await roomView(paths, b.id))!, a.id, [])
  for (const note of [group, guest]) expect(note).not.toMatch(/assign|steer|ask_/)
  expect(group).toContain('What you could offer to look up or do for the message, you do now with the tools, and you say you will do work only when a tool call of this turn starts it.')
  expect(guest).toContain('answer this message as yourself, for your own part.')
  const open = 'Only when the person\'s message asks what all of you could do together: your whole reply is one thing you picked yourself'
  expect(group.split('\n').at(-1)).toContain(open)
  expect(roomNote((await roomView(paths, made.ok ? made.value.id : ''))!, a.id, [{ name: '담', text: '산책이요.' }]).split('\n').at(-1), 'the rule stays last, after what was said').toContain(open)
  expect(group).toMatch(/call no tool for it, ask nothing/)
  expect(group.split('\n').at(-1), 'any other message is answered alone, and the line holds no heading a reply could copy').toMatch(/Any other message gets its answer alone, with nothing proposed to do after it\.$/)
  expect(group).not.toMatch(/for everyone/)
  expect(group.split('\n').at(-1), 'the note names no kind of message a reply could repeat').not.toMatch(/chat|search/)
  expect(guest).not.toContain(open)
})

test('the room note says the room\'s name only when the person gave one, names no job of the speaker, and tells a speaker which members still answer the same message', async () => {
  const paths = await initVault(await tmpVaultRoot('room-note-facts'), { git: false }), ids: Record<string, string> = {}
  for (const name of ['보람', '세찬', '이든']) ids[name] = (await createBot(paths, { name })).id
  const made = await changeRooms(paths, (rooms, bots) => { const one = newRoom([ids['보람']!, ids['세찬']!, ids['이든']!], bots); rooms.push(one); return one })
  const id = made.ok ? made.value.id : ''
  const generated = (await roomView(paths, id))!
  const note = roomNote(generated, ids['보람']!, [])
  expect(note).toContain('You are speaking in the group room; its members are you, 세찬, 이든, so each of you means them: what is asked of each, every one of you does whole, whatever your roles. Work asked of each: you hand each of them their share, with yours, in one call that copies that word. A pick asked of each: give yours alone and end your message with @세찬 @이든, so each gives theirs. Anything else you answer alone; the person who writes there is no member and does none of the work.')
  expect(note).not.toContain('"')
  expect(note).not.toMatch(/your own job|for the room|addressed/)
  const queued = [{ botId: ids['세찬']!, room: id, kind: 'user' as const, state: 'queued' as const }, { botId: ids['이든']!, room: id, kind: 'user' as const, state: 'claimed' as const }, { botId: ids['보람']!, room: id, kind: 'user' as const, state: 'queued' as const }, { botId: ids['이든']!, room: 'elsewhere', kind: 'user' as const, state: 'queued' as const }, { botId: ids['이든']!, room: id, kind: 'bot' as const, state: 'queued' as const }]
  expect(stillToAnswer(queued, id, ids['보람']!)).toEqual([ids['세찬']])
  expect(roomNote(generated, ids['보람']!, [], true, [ids['세찬']!])).toContain('The person asks you this, and asked 세찬 too. 세찬 answers after you, so no part of it is handed to them.')
  expect(roomNote(generated, ids['보람']!, [], true, [ids['세찬']!])).not.toContain('copies that word')
  const last = roomNote(generated, ids['이든']!, [{ name: '보람', text: '봄이요.' }, { name: '세찬', text: '가을이요.' }], true)
  expect(last).toContain('The person asks you this, and asked 보람, 세찬 too.')
  expect(last).not.toContain('after you')
  for (const asked of [last, roomNote(generated, ids['보람']!, [], true, [ids['세찬']!, ids['이든']!])]) expect(asked, 'a message to each is answered by one, so nothing in the note reads as a list of names to fill in').not.toMatch(/each of you|as 보람|as 이든/)
  expect(roomNote(generated, ids['세찬']!, [], true)).toContain('so each of you means them, and the person who writes there is no member and does none of the work.')
  expect(roomNote(generated, ids['세찬']!, [], true)).toContain('The person asks you this; an @ in it is that address, not a request to ask anyone.')
  await changeRooms(paths, rooms => { Object.assign(rooms.find(one => one.id === id)!, { name: '주말 등산', named: true }) })
  expect(roomNote((await roomView(paths, id))!, ids['보람']!, [])).toContain('the group room "주말 등산";')
})
