import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { awaitsReply, parseAsk, formatAsk } from '../src/ask.js'
import { botTools, choosesFirst } from '../src/bot-tools.js'
import { createBot, readBotTranscript } from '../src/bots.js'
import { teamTool } from '../src/team-tools.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

async function crew(names: string[]) {
  const paths = await initVault(await tmpVaultRoot('ask-who'), { git: false })
  await createBot(paths, { name: '본부' })
  if (names.length) await teamTool(paths, () => {}).run({ add: names.map(name => ({ name, role: '배송 기사' })) }, { task: '' })
  const ask = botTools({ paths, retrieve: async () => [] }).find(tool => tool.name === 'ask_person')!
  const led = choosesFirst(ask), schema = led.argsSchema as { required: string[]; properties: { why: { enum: string[] } } }
  return { paths, whys: { required: schema.required, enum: schema.properties.why.enum }, ask: (args: Record<string, unknown>) => ask.run(args, { task: '' }), lead: (args: Record<string, unknown>, before: string[] = [], earlier: string[] = []) => led.run(args, { task: '', steps: [...before.map(tool => ({ tool, args: tool === 'ask_person' ? { question: args['question'] } : {}, observation: '' })), ...earlier.map(question => ({ tool: 'ask_person', args: { question }, observation: '' }))] }) }
}

describe('ask_person who', () => {
  it('fills the options with the team\'s names in roster order, whatever options the model sent', async () => {
    const { ask } = await crew(['한결', '새솔', '보람'])
    expect(parseAsk(await ask({ question: '누구한테 맡길까요?', who: true, options: ['아무나', '없는사람'] }))).toEqual({ question: '누구한테 맡길까요?', options: ['한결', '새솔', '보람'] })
  })

  it('in the lead\'s chat a question it calls a choice or one before an act with its own card is given back, once, whatever answers it names; what it says only they know is given back once too and shown when asked again', async () => {
    const { ask, lead, whys } = await crew(['한결', '새솔'])
    const choice = { question: '표로 정리할까요, 글로 정리할까요?', options: ['표', '글'] }
    const back = await lead({ ...choice, why: 'a choice' }, ['search_web'])
    expect(JSON.parse(back)).toMatchObject({ asked: false, started: false })
    expect(back).not.toMatch(/\p{Script=Hangul}/u)
    expect(parseAsk(await lead({ ...choice, why: 'a choice' }, ['ask_person']))).toEqual(choice)
    const floor = { question: '몇 층에 사세요?', options: ['1층', '2층'] }, open = await lead({ ...floor, why: 'only they know' })
    expect(JSON.parse(open)).toMatchObject({ asked: false, started: false })
    expect(open).toContain('yours to choose')
    expect(parseAsk(await lead({ ...floor, why: 'only they know' }, ['ask_person']))).toEqual(floor)
    const act = { question: '낡은 이름표 파일을 버릴까요?', options: ['버리기', '두기'], why: 'before a delete, send or buy' }, card = await lead(act)
    expect(JSON.parse(card)).toMatchObject({ asked: false, started: false })
    expect(card).toContain('its own card')
    expect(parseAsk(await lead(act, ['ask_person']))).toEqual({ question: act.question, options: act.options })
    expect(parseAsk(await lead({ question: '누구한테 맡길까요?', who: true, why: 'a choice' }))?.options).toHaveLength(2)
    expect(parseAsk(await ask(choice))).toEqual(choice)
    expect(whys).toEqual({ required: ['question', 'why'], enum: ['only they know', 'before a delete, send or buy', 'a choice'] })
  })

  it('another question after the first one of a turn is given back as the first was, the same question asked again is shown however it is spaced, and a third question is shown', async () => {
    const { lead } = await crew(['한결', '새솔'])
    const label = { question: '상자 이름표는 품목으로 붙일까요, 날짜로 붙일까요?', options: ['품목', '날짜'], why: 'a choice' }
    expect(JSON.parse(await lead(label, [], ['배송은 몇 시까지 받을 수 있어요?']))).toMatchObject({ asked: false, started: false })
    expect(parseAsk(await lead(label, [], ['상자  이름표는 품목으로 붙일까요,  날짜로 붙일까요?']))).toEqual({ question: label.question, options: label.options })
    expect(parseAsk(await lead(label, [], ['배송은 몇 시까지 받을 수 있어요?', '창고 열쇠는 누가 갖고 있어요?']))).toEqual({ question: label.question, options: label.options })
  })

  it('asks nothing with fewer than two teammates, and asks with no options past six', async () => {
    const one = await crew(['한결'])
    const refused = await one.ask({ question: '누구한테 맡길까요?', who: true })
    expect(parseAsk(refused)).toBeNull()
    expect(refused).not.toMatch(/\p{Script=Hangul}/u)
    const seven = await crew(['가온', '나래', '다솜', '라온', '마루', '바다', '사랑'])
    expect(parseAsk(await seven.ask({ question: '누구한테 맡길까요?', who: true }))).toEqual({ question: '누구한테 맡길까요?', options: [] })
  })

  it('a room waits for a reply when its last row is the bot\'s and asks: answers to press, or a question mark at its end', () => {
    const bot = (text: string, options?: string[]) => ({ role: 'assistant' as const, text, ...(options ? { options } : {}) })
    for (const row of [bot('창문을 닫아 둘까요?'), bot('Shall I water them？ '), bot('하나 골라 주세요.', ['상추', '깻잎'])]) expect(awaitsReply(row), row.text).toBe(true)
    for (const row of [undefined, bot('창문을 닫았어요.'), bot('왜냐고요? 비가 와서요.'), { role: 'user' as const, text: '창문 닫았어?' }]) expect(awaitsReply(row), row?.text).toBe(false)
  })

  it('keeps the model\'s own options in an English room as written', () => {
    expect(parseAsk(formatAsk('Morning or evening delivery?', ['Morning', 'Evening']))).toEqual({ question: 'Morning or evening delivery?', options: ['Morning', 'Evening'] })
  })

  it('a stored question with a bad options value still reads, without it', async () => {
    const { paths } = await crew([])
    const room = await createBot(paths, { name: '꽃집' })
    await mkdir(join(paths.cache, 'bot-chats'), { recursive: true })
    await writeFile(join(paths.cache, 'bot-chats', `${room.id}.jsonl`), `${JSON.stringify({ role: 'assistant', text: '언제 보낼까요?', at: 'a', options: 'x' })}\n${JSON.stringify({ role: 'assistant', text: '언제 보낼까요?', at: 'b', options: ['오전', '오후'] })}\n`)
    expect(await readBotTranscript(paths, room.id)).toEqual([{ id: 'r0', role: 'assistant', text: '언제 보낼까요?', at: 'a' }, { id: 'r1', role: 'assistant', text: '언제 보낼까요?', at: 'b', options: ['오전', '오후'] }])
  })
  it('a question after a file tool of the turn found several files of one name is shown at once, whatever reason the model gives for asking', async () => {
    const { paths } = await crew([])
    const led = choosesFirst(botTools({ paths, retrieve: async () => [] }).find(tool => tool.name === 'ask_person')!)
    const which = { question: '주차증.pdf가 두 군데 있어요. 어느 쪽을 버릴까요?', options: ['문서', '바탕화면'], why: 'before a delete, send or buy' }
    const found = { tool: 'delete_file', args: { name: '주차증.pdf' }, observation: JSON.stringify({ deleted: false, reason: 'several-match', matches: ['~/Documents/주차증.pdf', '~/Desktop/주차증.pdf'] }) }
    expect(parseAsk(await led.run(which, { task: '', steps: [found] }))).toEqual({ question: which.question, options: which.options })
    expect(JSON.parse(await led.run(which, { task: '', steps: [{ ...found, observation: JSON.stringify({ deleted: false, reason: 'no-match', matches: [] }) }] }) as string)).toMatchObject({ asked: false })
  })
})
