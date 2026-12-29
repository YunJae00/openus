import { expect, it } from 'vitest'
import { passagesFor, readingReport } from '../src/page-report.js'
import { rankLinks } from '../src/search-template.js'
import { memberTask } from '../src/team-hire-tools.js'
import { checkedSearch } from '../src/teammate-search.js'
import type { AgentTool } from '../src/agent-loop.js'

const filler = (n: number): string => `수목원 온실 ${n}관은 열대 식물과 선인장을 계절마다 바꿔 심고 해설사가 하루 두 번 돌며 설명해 주는 곳이라 아이와 함께 천천히 둘러보기에 좋다는 안내가 길게 적혀 있고 온실 안은 늘 따뜻해서 겨울에도 겉옷을 벗고 다닐 만하다고 한다. `.repeat(2)
const FEE = '수목원 온실 입장료는 어른 9,000원이고 주차는 세 시간까지 무료이며 매표소는 오후 다섯 시에 닫는다는 안내가 맨 아래 표에 따로 적혀 있어서 온실 안내문을 끝까지 내려 읽어야 보인다고 한다.'
const page = [...Array.from({ length: 8 }, (_, n) => filler(n + 1)), FEE, ...Array.from({ length: 4 }, (_, n) => filler(n + 9))].join('\n')

it('the passages a part is given from a long page weigh the words of the whole ask as well as the label of the part, so what the person asked about is not cut away', () => {
  const own = passagesFor(page, '수목원 온실', 700)
  expect(own.whole).toBe(false)
  expect(own.text).not.toContain('9,000원')
  const asked = passagesFor(page, '수목원 온실', 700, '수목원 세 곳의 입장료와 주차를 알려 주세요')
  expect(asked.text).toContain('9,000원')
  expect(readingReport({ title: '온실', text: page }, '수목원 온실', '입장료 주차')).toContain('9,000원')
  expect(readingReport({ title: '온실', text: page }, '수목원 온실')).toContain('9,000원')
})

it('a word of the part itself still counts for more than a word of the ask, in passages and in the pages opened for a search', () => {
  const links = [
    { text: '도자기 가마 체험 예약 안내', url: 'https://clay.example/kiln' },
    { text: '요트 계류장 이용 요금', url: 'https://sea.example/berth' },
    { text: '요트 클럽 소개', url: 'https://sea.example/club' },
  ]
  expect(rankLinks(links, '요트 계류장', 2).map(one => one.url)).toEqual(['https://sea.example/berth', 'https://sea.example/club'])
  expect(rankLinks(links, '요트 계류장', 2, undefined, '도자기 가마 체험 예약 요금').map(one => one.url)).toEqual(['https://sea.example/berth', 'https://sea.example/club'])
  expect(rankLinks(links, '요트', 1, undefined, '계류장 요금').map(one => one.url)).toEqual(['https://sea.example/berth'])
  expect(rankLinks(links, '요트', 1, undefined, '클럽').map(one => one.url)).toEqual(['https://sea.example/club'])
  expect(rankLinks(links, '요트', 1).map(one => one.url)).toEqual(['https://sea.example/berth'])
})

it('the pages a search opens for a part are chosen with the words of the ask behind the words of the part', async () => {
  const rows = ['- 온실 소개 안내 모음 — https://garden.example/about — 온실 소개', '- 온실 관람 안내 모음 — https://garden.example/visit — 온실 안내', '- 온실 주차 — https://garden.example/fee — 요금 안내']
  const search: AgentTool = { name: 'search_web', effect: 'read', description: '', argsSchema: {}, acts: false, run: async () => ['results for "온실" at https://search.example/?q=x:', ...rows].join('\n') }
  const opened = async (wider?: string): Promise<string[]> => {
    const urls: string[] = []
    await checkedSearch(search, { ask: () => '온실', due: () => Date.now() + 60_000, ...(wider ? { wider: () => wider } : {}), pages: { read: async url => { urls.push(url); return '' }, got: () => undefined } }).run({ query: '온실' }, { task: '' })
    return urls
  }
  expect(await opened()).not.toContain('https://garden.example/fee')
  expect(await opened('온실 세 곳 입장료와 주차 알려 줘')).toContain('https://garden.example/fee')
})

it('a part is given the whole ask up to 1,200 characters, so a condition written late in a long message still reaches it', () => {
  const ask = `${'온실 세 곳을 견줘 줘. '.repeat(40)}그리고 유모차를 끌고 들어갈 수 있는지도 꼭 봐 줘.`
  expect(ask.length).toBeGreaterThan(400)
  expect(ask.length).toBeLessThan(1_200)
  expect(memberTask({ brief: '남쪽 온실', title: '남쪽 온실' }, ask)).toContain('유모차를 끌고 들어갈 수 있는지도')
})
