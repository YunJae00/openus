import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { addBotTask, appendBotTurn, botProfile, changeRooms, createBot, deleteMemory, editMemory, initVault, loadBotMemory, memoryBlock, memoryView, newRoom, noteRuns, PERSON_MEMORY, PROFILE_NOTE_ID, readNote, recordFacts, syncPersonNote, undoMemory, writeNote, type VaultPaths } from 'core'
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { learningTools } from '../src/main/learning-wiring.js'

async function vault(): Promise<VaultPaths> {
  await mkdir(resolve('tmp'), { recursive: true })
  return initVault(await mkdtemp(resolve('tmp/bot-profile-')), { git: false })
}
const at = (minute: number) => new Date(Date.UTC(2026, 10, 3, 8, minute)).toISOString()

describe('a bot profile reads what the bot keeps, from the stored data only', () => {
  it('shows its own facts newest first, its routines with paused and last run, and the files it made newest first, without ids or paths', async () => {
    const paths = await vault()
    const potter = await createBot(paths, { name: '도예가' }), glazer = await createBot(paths, { name: '유약공' })
    await recordFacts(paths, potter.id, [{ text: '가마는 목요일마다 굽는다', told: true }], new Date(at(1)))
    await recordFacts(paths, potter.id, [{ text: '흙은 백자토만 쓴다', told: true }, { text: '유약 질문은 이 봇 일이 아니다', kind: 'profile' }], new Date(at(2)))
    await recordFacts(paths, PERSON_MEMORY, ['공방 이름은 소요재다'], new Date(at(3)))
    const firing = await addBotTask(paths, potter.id, { name: '가마 점검', goal: '가마 온도 기록 정리', schedule: { days: [2, 4], hour: 7, minute: 30 } })
    const order = await addBotTask(paths, potter.id, { name: '주문 확인', goal: '새 주문 모으기', schedule: { days: [0, 1, 2, 3, 4, 5, 6], hour: 18, minute: 0 } })
    const bots = JSON.parse(await readFile(join(paths.cache, 'bots.json'), 'utf8')) as { bots: { id: string; tasks?: { id: string; paused?: true }[] }[] }
    bots.bots.find(one => one.id === potter.id)!.tasks!.find(task => task.id === order.id)!.paused = true
    await writeFile(join(paths.cache, 'bots.json'), JSON.stringify(bots))
    await noteRuns(paths, [{ task: firing.id, bot: potter.id, what: '가마 점검', at: at(4), state: 'done' }, { task: firing.id, bot: potter.id, what: '가마 점검', at: at(5), state: 'failed' }, { task: '', bot: '', what: '', at: at(6), state: 'unread' }])
    await appendBotTurn(paths, potter.id, { role: 'assistant', text: '정리했어요.', at: at(10), files: [{ name: '재고.xlsx', href: 'out-1-재고.xlsx' }] })
    await appendBotTurn(paths, potter.id, { role: 'assistant', text: '고쳤어요.', at: at(11), files: [{ name: '재고.xlsx', href: 'out-2-재고.xlsx', replaces: ['out-1-재고.xlsx'] }] })
    const room = newRoom([potter.id, glazer.id], [potter, glazer])
    await changeRooms(paths, rooms => { rooms.push(room) })
    await appendBotTurn(paths, room.id, { role: 'assistant', text: '만들었어요.', at: at(12), by: { id: potter.id, name: '도예가' }, files: [{ name: '견적.docx', href: 'out-3-견적.docx' }] })
    await appendBotTurn(paths, room.id, { role: 'assistant', text: '저도요.', at: at(13), by: { id: glazer.id, name: '유약공' }, files: [{ name: '유약.pdf', href: 'out-4-유약.pdf' }] })

    const profile = (await botProfile(paths, potter.id))!
    expect(profile.facts).toEqual(['흙은 백자토만 쓴다', '가마는 목요일마다 굽는다'])
    expect(profile.routines).toEqual([
      { what: '가마 온도 기록 정리', schedule: { days: [2, 4], hour: 7, minute: 30 }, last: { at: at(5), state: 'failed' } },
      { what: '새 주문 모으기', schedule: { days: [0, 1, 2, 3, 4, 5, 6], hour: 18, minute: 0 }, paused: true },
    ])
    expect(profile.files).toEqual([{ name: '견적.docx', href: 'out-3-견적.docx' }, { name: '재고.xlsx', href: 'out-2-재고.xlsx' }])
    const shown = JSON.stringify(profile)
    for (const hidden of [potter.id, glazer.id, room.id, firing.id, order.id, paths.root, ...(await loadBotMemory(paths, potter.id)).facts.map(fact => fact.id)]) expect(shown).not.toContain(hidden)
    expect(await botProfile(paths, 'nobody')).toBeNull()
  })

  it('a fact dropped by chat leaves the profile, the bot file, the person facts and the next prompt', async () => {
    const paths = await vault()
    const potter = await createBot(paths, { name: '도예가' })
    const keep = learningTools(paths, `bot-${potter.id}`, () => '').find(tool => tool.name === 'keep_in_mind')!
    await keep.run({ kind: 'how', scope: 'this bot', facts: ['유약은 두 번 바른다', '포장은 신문지로 한다'] }, { task: '' })
    await keep.run({ kind: 'profile', facts: ['수요일은 공방을 닫는다'] }, { task: '' })
    expect((await botProfile(paths, potter.id))!.facts).toContain('유약은 두 번 바른다')
    await keep.run({ kind: 'how', replaces: ['유약은 두 번 바른다'] }, { task: '' })
    await keep.run({ kind: 'profile', replaces: ['수요일은 공방을 닫는다'] }, { task: '' })
    expect((await botProfile(paths, potter.id))!.facts).toEqual(['포장은 신문지로 한다'])
    const person = await loadBotMemory(paths, PERSON_MEMORY), own = await loadBotMemory(paths, potter.id)
    expect([...person.facts, ...own.facts].map(fact => fact.text)).toEqual(['포장은 신문지로 한다'])
    const prompt = memoryBlock(person, own, '포장이랑 유약 어떻게 해?')
    expect(prompt).toContain('포장은 신문지로 한다')
    expect(prompt).not.toMatch(/유약은 두 번|수요일은 공방/)
  })

  it('the owner sees what a bot was told and what every bot shares, and an edit, a delete and an undo reach the memory, the next prompt, the About me note and the history', async () => {
    const paths = await vault()
    const baker = await createBot(paths, { name: '제빵사' })
    const keep = learningTools(paths, `bot-${baker.id}`, () => '').find(tool => tool.name === 'keep_in_mind')!
    await keep.run({ kind: 'how', scope: 'this bot', facts: ['반죽은 하룻밤 재운다'] }, { task: '' })
    await keep.run({ kind: 'profile', facts: ['가게는 망원동에 있다'] }, { task: '' })
    expect(await memoryView(paths, 'nobody')).toBeNull()
    const first = (await memoryView(paths, baker.id))!
    expect(first.facts.map(fact => [fact.text, fact.kind, fact.shared]).sort()).toEqual([['가게는 망원동에 있다', 'profile', true], ['반죽은 하룻밤 재운다', 'how', false]])
    expect(first.history.every(entry => entry.by === 'bot' && !entry.before && entry.undoable), 'what the bot kept by itself is in the history too').toBe(true)
    const own = first.facts.find(fact => !fact.shared)!, shared = first.facts.find(fact => fact.shared)!

    expect(await editMemory(paths, baker.id, false, own.id, '   ')).toBe('empty')
    expect(await editMemory(paths, baker.id, true, shared.id, '가게는 연남동에 있다')).toBeUndefined()
    expect(memoryBlock(await loadBotMemory(paths, PERSON_MEMORY), await loadBotMemory(paths, baker.id), '가게 어디야?')).toContain('연남동')
    const note = async () => (await readNote(paths, PROFILE_NOTE_ID)).body
    expect(await note()).toContain('- 가게는 연남동에 있다')
    expect(await note()).not.toContain('망원동')

    await deleteMemory(paths, baker.id, false, own.id)
    const after = (await memoryView(paths, baker.id))!
    expect(after.facts.map(fact => fact.text)).toEqual(['가게는 연남동에 있다'])
    expect(after.history.slice(0, 2).map(entry => [entry.by, entry.before?.text, entry.after?.text, entry.shared, entry.undoable])).toEqual([
      ['owner', '반죽은 하룻밤 재운다', undefined, false, true],
      ['owner', '가게는 망원동에 있다', '가게는 연남동에 있다', true, true],
    ])
    expect(await undoMemory(paths, baker.id, false, after.history[0]!.id)).toBe(true)
    expect(await undoMemory(paths, baker.id, true, after.history[1]!.id)).toBe(true)
    expect(await undoMemory(paths, baker.id, true, after.history[1]!.id), 'a change already undone is not undone twice').toBe(false)
    const back = (await memoryView(paths, baker.id))!
    expect(back.facts.map(fact => [fact.id, fact.text]).sort()).toEqual(first.facts.map(fact => [fact.id, fact.text]).sort())
    expect(await note()).toContain('- 가게는 망원동에 있다')
    expect(await note()).not.toContain('연남동')
    expect(back.history).toHaveLength(6)
    expect(JSON.stringify(back)).not.toContain(paths.root)
  })

  it('a shared line rewritten only in its letter case stays kept through the About me note, and so does its undo', async () => {
    const paths = await vault()
    const potter = await createBot(paths, { name: '도예가' })
    await recordFacts(paths, PERSON_MEMORY, ['uses raku glaze'])
    await syncPersonNote(paths)
    const kept = async () => (await memoryView(paths, potter.id))!
    expect(await editMemory(paths, potter.id, true, (await kept()).facts[0]!.id, 'uses Raku glaze')).toBeUndefined()
    expect((await kept()).facts.map(fact => fact.text)).toEqual(['uses Raku glaze'])
    expect(await undoMemory(paths, potter.id, true, (await kept()).history[0]!.id)).toBe(true)
    expect((await kept()).facts.map(fact => fact.text)).toEqual(['uses raku glaze'])
  })

  it('a line the person adds to or takes out of the About me note is in the history as their own change, and a line a bot corrects as the bot\'s', async () => {
    const paths = await vault()
    const potter = await createBot(paths, { name: '도예가' })
    await recordFacts(paths, PERSON_MEMORY, ['가마는 목요일에 땐다', '택배는 초록색 회사를 쓴다'])
    await syncPersonNote(paths)
    const note = await readNote(paths, PROFILE_NOTE_ID)
    await writeNote(paths, { ...note, body: note.body.replace('- 가마는 목요일에 땐다', '- 전시는 봄에 한다') })
    await syncPersonNote(paths)
    await syncPersonNote(paths, new Date(), ['택배는 초록색 회사를 쓴다'])
    const history = (await memoryView(paths, potter.id))!.history.map(entry => [entry.by, entry.before?.text, entry.after?.text])
    expect(history).toHaveLength(5)
    expect(history).toEqual(expect.arrayContaining([
      ['bot', '택배는 초록색 회사를 쓴다', undefined],
      ['owner', undefined, '전시는 봄에 한다'],
      ['owner', '가마는 목요일에 땐다', undefined],
    ]))
  })
})
