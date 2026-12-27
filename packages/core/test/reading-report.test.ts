import { describe, expect, it, vi } from 'vitest'
import { navigationTools } from '../src/bot-navigation-tools.js'
import { pageReport, passagesFor, READING_CAP } from '../src/page-report.js'

const menu = Array.from({ length: 260 }, (_, n) => ['Home', 'Magazine', 'Members', 'Partners', 'Contact'][n % 5]! + ' area').join('\n')
const filler = Array.from({ length: 90 }, (_, n) => `The harbour office writes about its people and its long history here, story ${n + 1}.`).join('\n')
const fares = 'Night ferry cabin fares\nInside cabin 84,000 won per person, outside cabin 112,000 won.\nThe last night ferry leaves pier 4 at 22:40.'
const url = 'https://ferry.example/guide'
const long = { url, title: 'Harbour guide', text: `${menu}\n${filler}\n${fares}\n${menu}`, links: [{ text: 'Company history', url: 'https://ferry.example/history' }, { text: 'Night ferry cabin booking', url: 'https://ferry.example/cabins' }], controls: ['#1 [button] Subscribe'] }

describe('what a reader with one part sees of a page', () => {
  it('is the passages nearest to the part, wherever they stand on a long page, in the page\'s order and within the cap', () => {
    expect(pageReport(long)).not.toContain('84,000')
    const { text, whole } = passagesFor(long.text, 'what does a night ferry cabin cost', READING_CAP)
    expect(whole).toBe(false)
    expect(text.length).toBeLessThanOrEqual(READING_CAP)
    expect(text).toContain('Inside cabin 84,000 won per person')
    expect(text.indexOf('story 3.')).toBeLessThan(text.indexOf('84,000'))
    expect(text).not.toContain('Magazine area\nMembers area\nPartners area')
  })
  it('works from the page\'s own words in any language, and splits a page that is one long line', () => {
    const korean = `${'회사 소개 '.repeat(1500)}\n${'우리 항구는 오래된 이야기를 가지고 있고 많은 사람이 찾아옵니다. '.repeat(200)}\n주차 요금은 하루 12,000원이고 30분까지는 무료입니다.`
    expect(passagesFor(korean, '항구 주차 요금을 알아봐 줘', 1_000).text).toContain('하루 12,000원')
  })
  it('is the whole page when it fits, with no line lost', () => {
    expect(passagesFor('One\n\n  Two   words \nOne', 'words', 100)).toEqual({ text: 'One\nTwo words\nOne', whole: true })
  })

  const tools = (fetchPage: ReturnType<typeof vi.fn>) => navigationTools({ courier: { fetchPage } } as never)
  const open = (fetchPage: ReturnType<typeof vi.fn>) => tools(fetchPage).find(tool => tool.name === 'open_page')!
  it('is asked of the browser as words only, says that more can be read, and part and find still read the full text', async () => {
    const fetchPage = vi.fn(async () => long), tool = open(fetchPage), context = { task: '', reading: 'what does a night ferry cabin cost' }
    const near = await tool.run({ url }, context)
    expect(fetchPage).toHaveBeenCalledWith(url, undefined, true)
    expect(near).toMatch(/^page "Harbour guide" at https:\/\/ferry\.example\/guide \(the passages nearest to your part/)
    expect(near).toContain('112,000 won')
    expect(near).not.toContain('Subscribe')
    expect(near.indexOf('Night ferry cabin booking')).toBeLessThan(near.indexOf('Company history'))
    expect(await tool.run({ url, part: 2 }, context)).toContain('part 2 of')
    expect(await tool.run({ url, find: '112,000' }, context)).toContain('"112,000" is in part')
  })
  it('leaves a turn that may press on the page its controls and its parts', async () => {
    const fetchPage = vi.fn(async () => long), out = await open(fetchPage).run({ url }, { task: 'cabin cost' })
    expect(fetchPage).toHaveBeenCalledWith(url, undefined, false)
    expect(out).toContain('#1 [button] Subscribe')
    expect(out).toContain('part 1 of')
  })
  it('loads one address once when two calls ask for it together, and again by itself when the first fails', async () => {
    let settle!: { ok(page: typeof long): void; no(error: Error): void }
    const fetchPage = vi.fn(() => new Promise<typeof long>((ok, no) => { settle = { ok, no } })), tool = open(fetchPage), context = { task: '', reading: 'cabin' }
    const both = [tool.run({ url }, context), tool.run({ url }, context)]
    settle.ok(long)
    const [one, two] = await Promise.all(both)
    expect(two).toBe(one)
    expect(fetchPage).toHaveBeenCalledTimes(1)
    const other = 'https://ferry.example/other', first = tool.run({ url: other }, context).catch(String), second = tool.run({ url: other }, context)
    settle.no(new Error('stopped'))
    expect(await first).toContain('stopped')
    settle.ok({ ...long, url: other })
    expect(await second).toContain('112,000 won')
    expect(fetchPage).toHaveBeenCalledTimes(3)
  })
})
