import { expect, test, chromium, type Browser, type Page } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deskSkills, webDesk, WEB_PLAN_PREFIX, type AgentToolContext, type DeskAction, type VaultPaths, type WebCourier, type WebPage } from 'core'
import { deskLoop, type DeskResult } from '../src/main/desk-loop.js'
import { chooseOption, pressKey, pressOn, scrollPage, typeText, type Ask } from '../src/main/page-actions.js'
import { notesOf, pageData, watchPage } from '../src/main/page-data.js'
import { handlesOf, readFrames } from '../src/main/page-reader.js'

let server: Server
let site: string
let browser: Browser
let page: Page
let cache: string
let saved: string[] = []
let archived = 0

const NAV = '<nav><a href="/entries">Entries</a> <a href="/report">New report</a></nav>'
const HOME = `<!doctype html><html><head><title>Shift log</title></head><body>${NAV}<h1>Shift log</h1><p>Pick a section above.</p>
<div style="position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:50"></div>
<div role="dialog" aria-label="Notice" style="position:fixed;left:25%;top:25%;width:50%;height:200px;background:#fff;z-index:60"><p>Maintenance is planned for Sunday night.</p><button onclick="this.closest('[role=dialog]').previousElementSibling.remove();this.closest('[role=dialog]').remove()">Got it</button></div>
</body></html>`
const ENTRIES = `<!doctype html><html><head><title>Entries</title><style>td{padding:6px 110px}</style></head><body>${NAV}<h1>Entries</h1>
<table><thead><tr><th>Shift</th><th>Task</th><th>Hours</th></tr></thead><tbody id="rows"></tbody></table>
<p id="detail"></p><p id="asked"></p><p id="opened"></p>
<section><h2>North</h2><button onclick="document.getElementById('opened').textContent='north'">Details</button></section>
<section><h2>South</h2><button onclick="document.getElementById('opened').textContent='south'">Details</button></section>
<button onclick="if (confirm('Archive every entry?')) fetch('/api/archive', { method: 'POST' })">Tidy up</button>
<script>
  window.board = { loaded: 0, entries: [] }
  fetch('/api/entries').then(r => r.json()).then(list => {
    window.board = { loaded: list.length, entries: list }
    for (const one of list) {
      const row = document.createElement('tr')
      row.innerHTML = '<td>' + one.shift + '</td><td><button aria-label="Unpin" style="display:block;margin:0 auto">*</button></td><td>' + one.hours + '</td>'
      row.addEventListener('click', () => { document.getElementById('detail').textContent = 'Detail of ' + one.shift + ': ' + one.remark })
      row.querySelector('button').addEventListener('click', event => { event.stopPropagation(); document.getElementById('asked').textContent = 'Unpin ' + one.shift + '?' })
      document.getElementById('rows').appendChild(row)
    }
  })
</script></body></html>`
const REPORT = `<!doctype html><html><head><title>New report</title></head><body>${NAV}<h1>New report</h1>
<form method="post" action="/report">
  <div id="s1"><label>Title <input name="title"></label><label>Remark <textarea name="remark"></textarea></label><label>Kind <select name="kind"><option>Daily</option><option>Weekly</option></select></label></div>
  <div id="s2" hidden><p>Check the title and the remark.</p></div>
  <div id="s3" hidden><p>Ready to file.</p><button type="submit">Submit report</button></div>
  <button type="button" id="next" onclick="const at = document.getElementById('s2').hidden ? 's2' : 's3'; document.getElementById(at).hidden = false; if (at === 's3') this.hidden = true">Next</button>
</form></body></html>`

const read = async (): Promise<WebPage> => {
  const reading = await readFrames(page)
  return { url: page.url(), title: await page.title(), text: reading.text, controls: reading.lines, handles: handlesOf(reading), ...(reading.dialog ? { dialog: reading.dialog } : {}), ...notesOf(page) }
}
const courier = (ask: Ask): WebCourier => ({
  fetchPage: async url => { await page.goto(url); return read() },
  readOpen: read,
  press: target => pressOn(page, target, undefined, ask),
  typeText: (target, text, enter, signal, reader) => typeText(page, target, text, enter, signal, reader),
  choose: (target, option) => chooseOption(page, target, option, undefined, ask),
  pressKey: key => pressKey(page, key, undefined, ask),
  scroll: to => scrollPage(page, to),
  data: find => pageData(page, find),
})

type Plan = { say: string | null; vision: boolean; done: boolean; actions: DeskAction[] }
const act = (fields: Partial<DeskAction>): DeskAction => ({ do: 'press', id: null, name: null, role: null, text: null, reader: null, key: null, app: null, ...fields })
const plan = (actions: DeskAction[], rest: Partial<Plan> = {}): Plan => ({ say: null, vision: false, done: false, actions, ...rest })
const never = (): Promise<void> => new Promise(() => undefined)

async function run(goal: string, start: string, plans: Plan[], ask: Ask, prompts: string[] = []): Promise<DeskResult> {
  const desk = webDesk(courier(ask), goal)
  const context = {} as AgentToolContext
  await desk.tools.find(tool => tool.name === 'open_app')!.run({ app: site + start }, context)
  return deskLoop({
    goal, app: site + start, tools: desk.tools, context, prefix: WEB_PLAN_PREFIX,
    plan: async prompt => { prompts.push(prompt); const next = plans.shift(); if (!next) throw new Error('the planner was asked for a plan it does not have'); return next },
    observation: desk.observation, windows: async () => [], said: never, sound: never, step: () => undefined,
    skills: deskSkills({ cache } as VaultPaths),
  })
}

const FILE = 'Read the remark of the night shift and file it as a weekly report'
const filing = (): Plan[] => [
  plan([act({ name: 'Got it', role: 'button' })]),
  plan([act({ name: 'Entries', role: 'link' })]),
  plan([act({ name: 'Night / Task', role: 'cell' })]),
  plan([act({ name: 'New report', role: 'link' })]),
  plan([act({ do: 'set', name: 'Title', role: 'input:text', text: 'Night shift', reader: 'people' }), act({ do: 'set', name: 'Remark', role: 'textarea', text: 'valve 3 replaced', reader: 'people' }), act({ do: 'set', name: 'Kind', role: 'select', text: 'Weekly', reader: 'app' }), act({ name: 'Next', role: 'button' })]),
  plan([act({ name: 'Next', role: 'button' })]),
  plan([act({ name: 'Submit report', role: 'button' })]),
  plan([], { done: true }),
]

test.beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/report') {
      let body = ''
      req.on('data', chunk => { body += String(chunk) })
      req.on('end', () => { saved.push(body); res.setHeader('content-type', 'text/html'); res.end(`<html><head><title>Saved</title></head><body>${NAV}<p>Saved report ${saved.length}.</p></body></html>`) })
      return
    }
    if (req.method === 'POST') { archived++; res.end('{}'); return }
    if (req.url === '/api/entries') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify([{ shift: 'Day', hours: 8, remark: 'filters cleaned' }, { shift: 'Night', hours: 7, remark: 'valve 3 replaced' }])); return }
    res.setHeader('content-type', 'text/html')
    res.end(req.url === '/entries' ? ENTRIES : req.url === '/report' ? REPORT : HOME)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no site')
  site = `http://127.0.0.1:${address.port}`
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-background-mode'] })
  cache = await mkdtemp(join(tmpdir(), 'web-loop-'))
})

test.beforeEach(async () => {
  page = await browser.newPage({ viewport: { width: 1000, height: 700 } })
  watchPage(page)
  saved = []
  archived = 0
})

test.afterEach(async () => { await page.close() })

test.afterAll(async () => {
  await browser.close()
  await new Promise(resolve => server.close(resolve))
  await rm(cache, { recursive: true, force: true })
})

test('a notice in front is shown alone with its own control and what it covers is reported as covered', async () => {
  const prompts: string[] = []
  const result = await run('Open the entries', '/', [plan([act({ name: 'Got it', role: 'button' })]), plan([act({ name: 'Entries', role: 'link' })]), plan([], { done: true })], async () => 'cancel', prompts)
  expect(prompts[0]).toContain('notice in front "Maintenance is planned for Sunday night. Got it"')
  expect(prompts[0]).toContain('2 controls behind it are covered')
  expect(prompts[0]).toContain('button "Got it" [p]')
  expect(prompts[0]).not.toContain('link "Entries"')
  expect(prompts[1]).toContain('link "Entries" [p]')
  expect(prompts[1]).not.toContain('notice in front "')
  expect(result.status).toBe('done')
  expect(page.url()).toBe(`${site}/entries`)
})

test('a long task goes through notice, grid, form and three steps in the one loop, and the submit asks the person once', async () => {
  const asked: string[] = [], prompts: string[] = []
  const result = await run(FILE, '/', filing(), async what => { asked.push(what.words); return 'approve' }, prompts)
  expect(result.status).toBe('done')
  expect(result.steps.map(step => `${step.do} ${step.target} ${step.delivery}`)).toEqual(['press Got it delivered', 'press Entries delivered', 'press Night / Task delivered', 'press New report delivered', 'set Title delivered', 'set Remark delivered', 'set Kind delivered', 'press Next delivered', 'press Next delivered', 'press Submit report delivered'])
  expect(prompts[3]).toContain('Detail of Night: valve 3 replaced')
  expect(prompts[3]).not.toContain('Unpin Night?')
  expect(asked).toEqual(['Submit report'])
  expect(saved).toEqual(['title=Night+shift&remark=valve+3+replaced&kind=Weekly'])
  expect(prompts[7]).toContain('the person approved it and it was sent once')
  expect(prompts[7]).toContain('Saved report 1.')
  expect(result.tiers.t1).toBe(8)
})

test('a press on a grid cell lands on the cell and not on the icon inside it', async () => {
  await page.goto(`${site}/entries`)
  const reading = await readFrames(page)
  const cell = reading.lines.find(line => line.includes('[cell] Day / Task'))
  expect(cell).toBeTruthy()
  expect((await pressOn(page, /^#\d+/.exec(cell!)![0])).ok).toBe(true)
  await expect(page.locator('#detail')).toHaveText('Detail of Day: filters cleaned')
  await expect(page.locator('#asked')).toHaveText('')
})

test('a name two controls share is given back as ambiguous and neither is pressed', async () => {
  const prompts: string[] = []
  const result = await run('Open the details of the south section', '/entries', [plan([act({ name: 'Details', role: 'button' })]), plan([], { say: 'Which Details do you mean?' })], async () => 'cancel', prompts)
  expect(prompts[1]).toContain('target_ambiguous: 2 controls named "Details"')
  expect(result).toMatchObject({ status: 'needs_person', steps: [], question: 'Which Details do you mean?' })
  await expect(page.locator('#opened')).toHaveText('')
  expect((await pressOn(page, 'Details')).error).toContain('more than one place')
})

test('what the page loaded and keeps is read without a press', async () => {
  await page.goto(`${site}/entries`)
  await expect(page.locator('#rows tr')).toHaveCount(2)
  expect(await page.locator('body').innerText()).not.toContain('valve 3 replaced')
  const data = await pageData(page, 'night')
  expect(data).toContain('loaded by GET /api/entries')
  expect(data).toContain('[1] { shift: "Night", hours: 7, remark: "valve 3 replaced" }')
  expect(data).toContain('page state board')
  expect(data).toContain('table 1')
  expect(data).toContain('Shift: "Night"')
  await expect(page.locator('#detail')).toHaveText('')
})

test('a submit the person declines is not sent and ends the run with them', async () => {
  const result = await run(FILE, '/', filing(), async () => 'cancel')
  expect(result.status).toBe('needs_person')
  expect(result.steps.at(-1)).toEqual({ do: 'press', target: 'Submit report', delivery: 'not_delivered' })
  expect(saved).toEqual([])
})

test('a confirm box of the browser is answered no, nothing is confirmed, and the planner is told', async () => {
  const prompts: string[] = []
  const result = await run('Tidy the entries', '/entries', [plan([act({ name: 'Tidy up', role: 'button' })]), plan([], { say: 'Shall I archive every entry?' })], async () => 'approve', prompts)
  expect(prompts[1]).toContain('the page asked "Archive every entry?" in a confirm box of the browser; it was answered no')
  expect(result.status).toBe('needs_person')
  expect(archived).toBe(0)
})

test('steps that worked twice run again without a plan, and the submit still asks each time', async () => {
  const asked: string[] = []
  const ask: Ask = async what => { asked.push(what.words); return 'approve' }
  const goal = `${FILE} again`
  expect((await run(goal, '/', filing(), ask)).status).toBe('done')
  expect((await run(goal, '/', filing(), ask)).status).toBe('done')
  const third = await run(goal, '/', [], ask)
  expect(third.status).toBe('done')
  expect(third.tiers.t1).toBe(0)
  expect(third.steps).toHaveLength(10)
  expect(asked).toEqual(['Submit report', 'Submit report', 'Submit report'])
  expect(saved).toHaveLength(3)
  await page.goto(`${site}/entries`)
  const changed = await run(goal, '/report', [plan([], { say: 'The page is not where the stored steps start.' })], ask)
  expect(changed.status).toBe('needs_person')
  expect(saved).toHaveLength(3)
})
