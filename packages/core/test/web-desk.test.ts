import { expect, it } from 'vitest'
import { navigationTools } from '../src/bot-navigation-tools.js'
import { pageTools } from '../src/bot-page-tools.js'
import type { BotToolDeps } from '../src/bot-tools.js'
import { compactView, viewText } from '../src/desk-view.js'
import { LEFT_FOR_PERSON } from '../src/people-text.js'
import { LEAD_ALWAYS, LOOKUP_TOOLS, USE_WEB } from '../src/team-hire-tools.js'
import { pageObservation, webDesk } from '../src/web-desk.js'
import type { PageMove, WebCourier, WebPage } from '../src/web-types.js'

const PAGE: WebPage = {
  url: 'https://desk.example/orders?week=3', title: 'Orders', text: 'Orders of the week\nCrate 14 waits at dock B',
  dialog: 'Cookies help us. Fine',
  handles: [
    { n: 1, kind: 'link', name: 'Receipts', state: 'covered' },
    { n: 2, kind: 'button', name: 'Fine', state: '' },
    { n: 3, kind: 'input:text', name: 'Note', state: 'covered', value: '' },
    { n: 4, kind: 'input:password', name: 'Pass', state: '', value: '[protected]', secret: true },
    { n: 5, kind: 'cell', name: 'Crate 14 / Dock', state: 'covered' },
  ],
}
const context = { task: '', steps: [], read: '' } as never

function desk(moves: Partial<Record<'press' | 'typeText', PageMove>> = {}, page = PAGE) {
  const calls: string[] = []
  const courier: WebCourier = {
    fetchPage: async () => page, readOpen: async () => page,
    press: async target => { calls.push(`press ${target}`); return moves.press ?? { ok: true, changed: true } },
    typeText: async (target, text) => { calls.push(`type ${target} ${text}`); return moves.typeText ?? { ok: true } },
    choose: async (target, option) => { calls.push(`choose ${target} ${option}`); return { ok: true } },
  }
  const made = webDesk(courier, 'where is crate 14')
  const call = async (name: string, args: Record<string, unknown>) => JSON.parse(await made.tools.find(tool => tool.name === name)!.run(args, context)) as Record<string, unknown>
  const read = async () => /snapshot ([a-f0-9]{32})/.exec(await made.tools.find(tool => tool.name === 'app_read')!.run({ app: 'x' }, context))![1]!
  return { made, call, read, calls }
}

it('lists a notice in front alone, with the count of what it covers, and the page text nearest the goal', () => {
  const view = viewText(compactView(pageObservation(PAGE, 'where is crate 14', '0'.repeat(32)), 'desk', []))
  expect(view).toContain('c2 button "Fine" [p]')
  expect(view).not.toContain('Receipts')
  expect(view).not.toContain('Crate 14 / Dock')
  expect(view).toContain('notice in front "Cookies help us. Fine": only its own controls are listed; 3 controls behind it are covered')
  expect(view).toContain('Crate 14 waits at dock B')
  expect(pageObservation(PAGE, '', '0'.repeat(32)).identity).toBe('https://desk.example')
})

it('lists a grid cell as a pressable control once nothing covers it, and find narrows the list by name', () => {
  const open = { ...PAGE, dialog: undefined, handles: PAGE.handles!.map(one => ({ ...one, state: '' })) }
  expect(viewText(compactView(pageObservation(open, '', '0'.repeat(32)), 'desk', []))).toContain('c5 cell "Crate 14 / Dock" [p]')
  expect(pageObservation(open, '', '0'.repeat(32), 'crate').controls.map(one => one.id)).toEqual(['c5'])
})

it('presses by the handle of the newest reading only, and never types into a secret field', async () => {
  const { call, read, calls } = desk()
  const first = await read(), second = await read()
  expect(await call('app_press', { snapshot: first, control: 'c2' })).toMatchObject({ error: 'stale' })
  expect(await call('app_set', { snapshot: second, control: 'c4', text: 'hunter2', reader: 'app' })).toMatchObject({ error: 'policy_denied' })
  expect(calls).toEqual([])
  expect(await call('app_press', { snapshot: second, control: 'c2' })).toMatchObject({ landed: true, pressed: 'Fine' })
  expect(calls).toEqual(['press #2'])
})

it('gives a declined change back as a fact, a change left to the person as theirs, and says an approved one was sent once', async () => {
  const declined = desk({ press: { ok: false, refused: 'Pay now' } })
  expect(await declined.call('app_press', { snapshot: await declined.read(), control: 'c2' })).toMatchObject({ error: 'declined', delivery: 'not_delivered' })
  const theirs = desk({ press: { ok: false, refused: 'Pay now', theirs: true } })
  expect(await theirs.call('app_press', { snapshot: await theirs.read(), control: 'c2' })).toMatchObject({ [LEFT_FOR_PERSON]: true })
  const sent = desk({ press: { ok: true, changed: true, committed: true } })
  const result = await sent.call('app_press', { snapshot: await sent.read(), control: 'c2' })
  expect(result).toMatchObject({ landed: true, committed: true })
  expect(sent.made.observation(/snapshot ([a-f0-9]{32})/.exec(String(result['appNow']))![1]!)!.notes!.join('\n')).toContain('it was sent once; read its result below, and do not send it again')
})

it('opens only a full address', async () => {
  const { call } = desk()
  expect(await call('open_app', { app: 'Orders' })).toMatchObject({ error: 'not_an_address', opened: false })
  expect(await call('open_app', { app: 'https://desk.example/orders' })).toMatchObject({ opened: true })
})

const every: WebCourier = { fetchPage: async () => PAGE, readOpen: async () => PAGE, press: async () => ({ ok: true }), typeText: async () => ({ ok: true }), choose: async () => ({ ok: true }), scroll: async () => ({ ok: true }), hover: async () => ({ ok: true }), pressKey: async () => ({ ok: true }), pressPoint: async () => ({ ok: true }), reveal: async () => ({ ok: true }), look: async () => null, data: async find => find === 'dock' ? 'table 1 (2 records, 1 hold the words):\n[1] { Dock: "B" }' : '' }

it('keeps the move-by-move page tools off every chat menu, gives whoever reads pages the web loop, and reads the page data with the words looked for', async () => {
  const tools = pageTools({}, every)
  expect(tools.filter(tool => tool.effect === 'act' && !tool.buildOnly).map(tool => tool.name)).toEqual([])
  expect(tools.filter(tool => !tool.buildOnly).map(tool => tool.name).sort()).toEqual(['look', 'reveal', 'scroll'])
  expect(LOOKUP_TOOLS.has(USE_WEB)).toBe(true)
  expect(LOOKUP_TOOLS.has('reveal')).toBe(false)
  expect(LEAD_ALWAYS.has(USE_WEB)).toBe(true)
  const read = navigationTools({ courier: every, guided: false } as unknown as BotToolDeps).find(tool => tool.name === 'read_open_page')!
  expect(await read.run({ find: 'dock' }, context)).toContain('Data the page holds with "dock", read without a press:\ntable 1 (2 records, 1 hold the words):\n[1] { Dock: "B" }')
  expect(await read.run({ find: 'berth' }, context)).not.toContain('Data the page holds')
  expect(await read.run({}, context)).not.toContain('Data the page holds')
})

it('names no site, product or screen in a page tool: every example target is a plain word of any page', () => {
  const plain = new Set(['Next', 'Year', '2025', '#12', 'Menu', 'Search'])
  const examples = pageTools({}, every).flatMap(tool => [...tool.description.matchAll(/"(?:target|option)": "([^"]+)"/g)].map(match => match[1]!))
  expect(examples.length).toBeGreaterThan(0)
  expect(examples.filter(example => !plain.has(example))).toEqual([])
})

it('tries a results page a second time and then another search page before it says the search did not run', async () => {
  const asked: string[] = []
  const results = { title: 'results', text: `${'harbour crane schedule '.repeat(30)}`, links: [{ text: 'Harbour crane schedule for May', url: 'https://port.example/cranes' }] }
  const search = (fetchPage: (url: string) => Promise<unknown>) => navigationTools({ courier: { fetchPage }, guided: false } as unknown as BotToolDeps)
    .find(tool => tool.name === 'search_web')!.run({ query: 'harbour crane schedule' }, { task: 'harbour crane schedule', steps: [], read: '' } as never)
  const said = await search(async url => { asked.push(new URL(url).host); if (asked.length < 3) throw new Error('net::ERR_TIMED_OUT'); return { url, ...results } })
  expect(asked).toEqual(['www.bing.com', 'www.bing.com', 'search.naver.com'])
  expect(said).toContain('https://port.example/cranes')
  asked.length = 0
  const failed = await search(async url => { asked.push(new URL(url).host); throw new Error('net::ERR_TIMED_OUT') })
  expect(asked).toHaveLength(3)
  expect(failed).toContain('did not run')
})

it('a results page that only repeats the words searched for holds nothing: its own lines with the search in them are not read as a result', async () => {
  const asked: string[] = []
  const query = '통영 욕지도 배편 2인 왕복 요금 3월 둘째 주'
  const empty = { title: query, text: `${query} 검색 결과\n'${query.slice(0, 16)}...'에 대한 검색결과가 없습니다.\n${'검색어를 줄이거나 다른 말로 찾아 보세요.\n'.repeat(20)}`, links: [{ text: '검색 도움말 보기', url: 'https://help.search.example/guide' }, { text: '개인정보처리방침', url: 'https://policy.search.example/privacy' }] }
  const good = { title: 'results', text: `${'욕지도 배편 왕복 요금 안내 '.repeat(30)}`, links: [{ text: '욕지도 배편 요금표', url: 'https://ferry.example/yokji' }] }
  const tool = navigationTools({ courier: { fetchPage: async (url: string) => { asked.push(new URL(url).host); return { url, ...(asked.length === 1 ? empty : good) } } }, guided: false } as unknown as BotToolDeps).find(one => one.name === 'search_web')!
  const said = await tool.run({ query }, { task: query, steps: [], read: '' } as never)
  expect(asked).toHaveLength(2)
  expect(new Set(asked).size).toBe(2)
  expect(said).toContain('https://ferry.example/yokji')
  expect(said).not.toContain('help.search.example')
})

it('takes a search whose results page holds nothing of the words to the other search page, starts the next search there, and says nothing came back only when neither holds them', async () => {
  const asked: string[] = []
  const junk = { title: 'results', text: `${'weather greeting recipe '.repeat(30)}`, links: [{ text: 'A recipe for a greeting card', url: 'https://cards.example/recipe' }] }
  const good = { title: 'results', text: `${'lighthouse keeper roster '.repeat(30)}`, links: [{ text: 'Lighthouse keeper roster for June', url: 'https://coast.example/roster' }] }
  const tool = (fetchPage: (url: string) => Promise<unknown>) => navigationTools({ courier: { fetchPage }, guided: false } as unknown as BotToolDeps).find(one => one.name === 'search_web')!
  const context = { task: 'lighthouse keeper roster', steps: [], read: '' } as never
  const moved = tool(async url => { asked.push(new URL(url).host); return { url, ...(new URL(url).host === 'www.bing.com' ? junk : good) } })
  expect(await moved.run({ query: 'lighthouse keeper roster' }, context)).toContain('https://coast.example/roster')
  expect(asked).toEqual(['www.bing.com', 'search.naver.com'])
  asked.length = 0
  expect(await moved.run({ query: 'lighthouse keeper roster June' }, context)).toContain('https://coast.example/roster')
  expect(asked).toEqual(['search.naver.com'])
  asked.length = 0
  const neither = tool(async url => { asked.push(new URL(url).host); return { url, ...junk } })
  expect(await neither.run({ query: 'lighthouse keeper roster' }, context)).toContain('nothing that came back has anything to do with "lighthouse keeper roster"')
  expect(asked).toEqual(['www.bing.com', 'search.naver.com'])
})
