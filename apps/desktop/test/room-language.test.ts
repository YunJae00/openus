import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentTool, Engine, ToolSessionJob } from 'core'
import { answer, makePart, openWorld } from '../src/main/answer.js'
import { askedIn, spokenIn } from '../src/main/task-closing.js'
import { lookAsHelper } from '../src/main/helper-lanes.js'
import { appMenu } from '../src/main/app-menu.js'
import { readsIn } from '../src/shared/reads-korean.js'
import { Fault, faultKey, faultText } from '../src/shared/fault.js'
import { en } from '../src/renderer/src/i18n.js'
import { ko } from '../src/renderer/src/i18n-ko.js'
import { appendBotTurn } from '../../../packages/core/src/bots.js'
import { contextText, SESSION_BASE, roomLine } from '../../../packages/core/src/prompt.js'
import { roomLanguage } from '../../../packages/core/src/room-language.js'
import { continuationPrompt, type DelegatedTask } from '../../../packages/core/src/delegated-tasks.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const scratch: string[] = []
const temp = async () => { const dir = await mkdtemp(join(tmpdir(), 'room-language-')); scratch.push(dir); return dir }
afterEach(async () => { await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

const source = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')
const fake = (lead: (job: ToolSessionJob) => Promise<string>): Engine => ({
  id: 'mock',
  desktopToolIsolation: true,
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (job: ToolSessionJob) => ({ answer: await lead(job) }),
}) as unknown as Engine
const KOREAN = roomLine('Korean'), ENGLISH = roomLine('English')

describe('the room\'s language is one fact, read from the person\'s own messages by script', () => {
  it('a room is Korean when the person wrote Korean, whatever the bot\'s last rows were', () => {
    const rows = [{ role: 'user', text: '창고 선반 치수 좀 재 줘' }, ...Array.from({ length: 6 }, (_, at) => ({ role: 'assistant', text: `| shelf | width |\n| A${at} | [spec](https://example.com/shelf/${at}) |` }))]
    expect(spokenIn(rows)).toBe('Korean')
    expect(spokenIn(rows, '3')).toBe('Korean')
  })

  it('a person who types English gets an English room, and one short English token does not turn a Korean room', () => {
    expect(spokenIn([{ role: 'user', text: 'Measure the storeroom shelves' }, { role: 'assistant', text: '선반은 90cm예요.' }], 'and the door?')).toBe('English')
    expect(spokenIn([{ role: 'user', text: '선반 치수 재 줘' }, { role: 'user', text: '문 폭도 알려줘' }], 'ok')).toBe('Korean')
    expect(roomLanguage(['선반 재 줘', 'now the door', 'and the window'])).toBe('Korean')
    expect(roomLanguage(['선반 재 줘', 'now the door', 'and the window', 'then the floor'])).toBe('English')
    expect(roomLanguage(['7', '?'])).toBe('')
  })

  it('the one context function writes the fact, and only when a language is known', () => {
    expect(contextText({ calendar: 'cal', language: 'Korean' })).toBe(`cal\n${KOREAN}`)
    expect(contextText({ calendar: 'cal', language: '' })).toBe('cal')
    expect(KOREAN).toBe('They write in Korean: write every sentence, role and brief in 해요체 Korean.')
    expect(ENGLISH).toBe('They write in English: write every sentence, role and brief in English.')
    expect(KOREAN).not.toMatch(/\blanguage\b/)
    expect(SESSION_BASE).not.toMatch(/language|tool call|sentence/)
  })
})

describe('every kind of session is told the room\'s language', () => {
  it('the lead, a group speaker, a result step and a continuation', async () => {
    const seen: ToolSessionJob[] = []
    const engine = fake(async job => { seen.push(job); return '네.' })
    const said = [{ role: 'user' as const, text: '창고 선반 치수 좀 재 줘' }, { role: 'assistant' as const, text: '| A | [spec](https://example.com/a) |' }]
    await answer({ ...await openWorld(await temp(), engine), history: [...said] }, '문 폭도', { tools: [] })
    await answer({ ...await openWorld(await temp(), engine), history: [...said], room: { id: 'room-1', name: '창고', speaker: '보람' } }, '문 폭도', { tools: [] })
    const task = { id: 't1', goal: '선반 치수', botId: 'b1', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [] } as unknown as DelegatedTask
    await answer({ ...await openWorld(await temp(), engine), history: [...said] }, continuationPrompt(task, 'report'), { tools: [], internal: true, result: true })
    await answer({ ...await openWorld(await temp(), engine), history: [...said] }, continuationPrompt(task, 'restart'), { tools: [], internal: true, waits: true })
    await answer({ ...await openWorld(await temp(), engine), history: [{ role: 'user' as const, text: 'Measure the shelves' }] }, 'and the door', { tools: [] })
    expect(seen.map(job => job.prompt.includes(KOREAN))).toEqual([true, true, true, true, false])
    expect(seen[4]!.prompt).toContain(ENGLISH)
    expect(seen.some(job => job.system.includes(KOREAN))).toBe(false)
  })

  it('a teammate on a request gets the asking room\'s language, not its own room\'s', async () => {
    const seen: ToolSessionJob[] = []
    const engine = fake(async job => { seen.push(job); return '' })
    const world = { ...await openWorld(await temp(), engine), history: [{ role: 'user' as const, text: 'Keep notes in English please' }] }
    await answer(world, 'Your part:\n선반 치수 찾기', { internal: true, role: 'teammate', teammate: { who: 'You are 솔.', rule: 'Hand back.' }, language: 'Korean', tools: [] })
    expect(seen[0]!.prompt).toBe(`${KOREAN}\nTask: Your part:\n선반 치수 찾기`)
  })

  it('the asking room\'s language comes from what the person wrote there, and from the ask when the room holds nothing of theirs', async () => {
    const world = await openWorld(await temp(), fake(async () => ''))
    await appendBotTurn(world.paths, world.botId, { role: 'user', text: '창고 선반 치수 좀 재 줘', at: '2026-12-25T01:00:00.000Z' })
    await appendBotTurn(world.paths, world.botId, { role: 'assistant', text: 'Shelf A is 90 cm wide and 40 cm deep.', at: '2026-12-25T01:00:05.000Z' })
    expect(await askedIn(world.paths, { botId: world.botId, goal: 'IKEA BILLY' })).toBe('Korean')
    expect(await askedIn(world.paths, { botId: 'nobody', goal: 'Measure the shelves' })).toBe('English')
  })

  it('an unnamed helper and the build step', async () => {
    const seen: ToolSessionJob[] = []
    const engine = fake(async job => { seen.push(job); return '90cm' })
    await lookAsHelper({ channel: 'bot:x', engine, workdir: await temp(), guided: false, toolsFor: async () => [], onStep: () => {} }, '창고 선반 표준 폭', 0)
    const world = { ...await openWorld(await temp(), engine), history: [{ role: 'user' as const, text: '선반 배치도 만들어 줘' }] }
    await makePart(world, 'shelves.xlsx', { what: 'shelf plan', lane: 'bot:x', signal: new AbortController().signal } as unknown as Parameters<typeof makePart>[2], [])
    expect(seen.map(job => job.prompt.includes(KOREAN))).toEqual([true, true])
    expect(source('main/team-runner.ts')).toContain('persona: memberPersona(me), context: { language }')
    expect(source('main/ipc.ts').split('language: turn.peer!.language').length).toBe(2)
  })
})

describe('a first sentence is stored as the first bubble only when it reads in the room\'s language', () => {
  const twoSteps = (first: string): Engine => fake(async job => {
    job.onToken?.(first)
    job.onReset?.('read_note')
    await job.tools[0]!.run({}, { task: '' })
    return '선반은 90cm예요.'
  })
  const shelf: AgentTool = { name: 'read_note', description: 'reads the shelf note', argsSchema: { type: 'object' }, acts: false, run: async () => '90cm' }
  const run = async (first: string, message: string) => {
    const kept: string[] = [], shown: string[] = []
    const world = await openWorld(await temp(), twoSteps(first))
    const ran = await answer(world, message, { tools: [shelf], onFirst: async text => { kept.push(text) }, onToken: text => { shown.push(text) } })
    return { kept, shown, ran, rows: world.history.filter(row => row.role === 'assistant').map(row => row.text) }
  }

  it('an English sentence in a Korean room is not stored and is never let out, like any later sentence before a tool call', async () => {
    const { kept, shown, ran, rows } = await run('Let me check the storeroom shelf note first.', '창고 선반 폭 알려줘')
    expect(kept).toEqual([])
    expect(shown).toEqual([])
    expect(ran.first).toBeUndefined()
    expect(rows).toEqual(['선반은 90cm예요.'])
  })

  it('a Korean sentence in a Korean room is stored as today, an English one in an English room too, and a Korean one there is not', async () => {
    expect((await run('선반 메모부터 볼게요.', '창고 선반 폭 알려줘')).kept).toEqual(['선반 메모부터 볼게요.'])
    expect((await run('Checking the shelf note.', 'How wide is the storeroom shelf?')).kept).toEqual(['Checking the shelf note.'])
    expect((await run('선반 메모부터 먼저 한번 볼게요.', 'How wide is the storeroom shelf?')).kept).toEqual([])
  })

  it('names, code and addresses in another script do not fail the check', () => {
    expect(readsIn('NVDA 시세를 `get_quote`로 볼게요.', 'Korean')).toBe(true)
    expect(readsIn('Asking 지민 and 서연 now.', 'English')).toBe(true)
    expect(readsIn('I will look at the note.', 'Korean')).toBe(false)
    expect(readsIn('> The ferry leaves at nine every morning.\n\n선착장 안내판에 붙일 문장이에요.', 'Korean')).toBe(true)
    expect(readsIn('이렇게 쓰면 돼요.\n\n> The ferry leaves at nine every morning.', 'Korean')).toBe(true)
    for (const mixed of ["She'll pass the 장부 to 도현 later.", '창고열쇠.md를 찾았어요. Moving it over now.']) expect(readsIn(mixed, 'Korean'), mixed).toBe(false)
    for (const named of ['Visual Studio Code에서 열었어요.', 'npm run build로 확인했어요.', '요즘은 machine learning 쪽 글이 많아요.', '메일 끝에는 "see you next week"라고 쓰면 돼요.', 'iPhone pro max 가격이에요.', 'Bank of Korea 자료예요.', 'Notion, Slack 순으로 볼게요.', 'Notion은 메모 앱이에요.', 'YouTube 영상으로 봤어요.', 'PDF 파일로 드릴게요.', '표는 Excel 파일로 드릴게요.', '「The quiet harbour」도 좋아요.', '[How to pack](https://example.com/a)를 봤어요.']) expect(readsIn(named, 'Korean'), named).toBe(true)
    for (const titled of ['Visual studio code로 열면 돼요.', '이번 주는 Game of thrones 이야기예요.', 'Lord of the Rings는 2001년 영화예요.', '예약은 Grand Hyatt Seoul Hotel 쪽이 나아요.', 'Lord of the Rings예요.', '세 편이에요.\n\n- The Lord of the Rings\n- Once Upon a Time in America\n- One Flew Over the Cuckoo\'s Nest', '비교했어요.\n\n| 제품 | 값 |\n|---|---|\n| Sony WH one thousand XM six | 45만 원 |']) expect(readsIn(titled, 'Korean'), titled).toBe(true)
    for (const leaked of ['I checked the 재고 and it is all fine.', '메모를 찾았어요. I will move it to the archive now.', '메모를 찾았어요.\n\nHere is what I found so far', "I'll hand the 행사 일정 정리 to 지민, who does the 조사.", '좋아요, 창고부터 볼게요.\n\nLet 도현 to look over 장부 쪽은 내일 같이 보면 좋겠어요.', '선반은 90cm예요. 문은 still to be measured 상태라 내일 다시 재 볼게요.']) expect(readsIn(leaked, 'Korean'), leaked).toBe(false)
    for (const opened of ['Ok, 도현이 맡을게요.', 'Sure, 창고부터 볼게요.', 'Checking 창고 재고부터 볼게요.', '찾았어요. Well, 생각보다 많네요.', 'Excel 파일로 만들게요.']) expect(readsIn(opened, 'Korean'), opened).toBe(false)
    expect(readsIn('Excel 파일로 만들게요.', 'Korean', '재고표 excel로 뽑아 줘'), 'a name the person used').toBe(true)
    expect(readsIn("We'll look at 2월 둘째 주 통영 배편 for two.", 'Korean'), 'a sentence that opens with a contraction and two small words of another language').toBe(false)
    expect(readsIn('Figma dev mode 쪽을 볼게요.', 'Korean'), 'a name with two small words after it').toBe(true)
    expect(readsIn('가장 싼 곳은 velomart 41,000원이에요.', 'Korean'), 'a word of the bot\'s own').toBe(false)
    expect(readsIn('가장 싼 곳은 velomart 41,000원이에요.', 'Korean', '', 'seller: Velomart | 41,000원'), 'a name a tool of the turn returned').toBe(true)
    expect(readsIn('Sure, 가장 싼 곳부터 볼게요.', 'Korean', '', 'Sure thing, free shipping'), 'an opening word of the bot\'s own stays one, whatever a page holds').toBe(false)
    expect(readsIn('Mira 님께 맡길게요.', 'Korean', 'Mira\nJun'), 'a name the context holds').toBe(true)
    for (const stray of ['밤공기가 차서 this 저녁엔 어묵탕이 좋아요.', '창고 정리는 내일 하면 돼요. okay', '도현 쪽은 (maybe) 다음 주예요.']) expect(readsIn(stray, 'Korean'), stray).toBe(false)
    for (const headed of ['비교했어요.\n\n| 항목 | 내용 |\n|---|---|\n| 물때 | 만조 (6시) |\n\nNext tide (오후 6시)에 나가면 돼요.', '정리했어요.\n\nMain points: 물때와 바람이에요.', 'Quick summary\n만조는 여섯 시예요.']) expect(readsIn(headed, 'Korean'), headed).toBe(false)
    expect(readsIn('Quick summary\n만조는 여섯 시예요.', 'Korean', '제목은 Quick summary로 해 줘'), 'words the person used').toBe(true)
    for (const other of ['항구는 等대 옆 防波堤예요.', '| 곳 | 볼거리 |\n|---|---|\n| 속초 | 바다 展望대 |', '오늘은 ひと적이 드물어요.']) expect(readsIn(other, 'Korean'), other).toBe(false)
    for (const kept of ['「防波堤」는 방파제라는 뜻이에요.', '[東京 안내](https://example.com/a)를 봤어요.', '방파제(防波堤)예요.', '大선배예요.']) expect(readsIn(kept, 'Korean'), kept).toBe(true)
    expect(readsIn('방파제는 防波堤라고 써요.', 'Korean', '防波堤 이거 무슨 뜻이야?'), 'characters the person used').toBe(true)
    expect(readsIn('drafts 폴더에 옮겼어요.', 'Korean', 'Drafts 폴더로 옮겨 줘'), 'a word the person used').toBe(true)
    for (const kept of ['drafts로 옮겼어요.', 'report.docx 파일이에요.', '10 km 정도예요.', '`main` 가지예요.', '「harbour」 편이에요.']) expect(readsIn(kept, 'Korean'), kept).toBe(true)
    expect(readsIn('Je regarde la note tout de suite.', '')).toBe(true)
  })
})

describe('app text comes from the catalog', () => {
  const keys = (text: string) => [...text.matchAll(/say\('([^']+)'/g)].map(match => match[1]!)

  it('every tray and menu label is a catalog key with a Korean and an English line', () => {
    for (const file of ['main/tray.ts', 'main/app-menu.ts']) {
      const text = source(file)
      expect(text, file).not.toMatch(/label: ['`"]|setToolTip\(['`"]/)
      for (const key of keys(text)) { expect(en, key).toHaveProperty([key]); expect(ko, key).toHaveProperty([key]) }
    }
    expect(source('main/index.ts')).not.toMatch(/label: ['`"]/)
    const labels: string[] = []
    const walk = (items: ReturnType<typeof appMenu>): void => { for (const item of items) { if (item.type !== 'separator') labels.push(item.label ?? ''); if (Array.isArray(item.submenu)) walk(item.submenu) } }
    walk(appMenu(key => (ko as Record<string, string>)[key]!, false))
    expect(labels.length).toBeGreaterThan(20)
    for (const label of labels) expect(label === 'Openus' || /[가-힣]/.test(label), label).toBe(true)
  })

  it('a packaged app has no reload and no developer tools in its menu; a dev run keeps them', () => {
    const roles = (packaged: boolean): string[] => { const found: string[] = []; const walk = (items: ReturnType<typeof appMenu>): void => { for (const item of items) { if (item.role) found.push(item.role); if (Array.isArray(item.submenu)) walk(item.submenu) } }; walk(appMenu(key => key, packaged)); return found }
    const tools = ['reload', 'forceReload', 'toggleDevTools']
    expect(roles(false)).toEqual(expect.arrayContaining(tools))
    expect(roles(true).filter(role => tools.includes(role))).toEqual([])
    expect(roles(false).filter(role => !tools.includes(role))).toEqual(roles(true))
    const view = appMenu(key => key, true).find(one => one.label === 'menu.view')!.submenu as ReturnType<typeof appMenu>
    expect(view[0]!.type).not.toBe('separator')
    expect(source('main/index.ts')).toContain('appMenu(key => tIn(menuLang, key), app.isPackaged)')
  })

  it('every error the main process throws for the sign-in, install and connection screens carries a catalog key', () => {
    for (const file of ['main/claude-runtime.ts', 'main/engine-signin.ts', 'main/setup-connection.ts']) expect(source(file), file).not.toMatch(/new Error\(|message: ['`]|publish\(login, '[a-z]+', ['`]/)
    expect(source('main/engine-claude.ts')).not.toMatch(/ok: false, message: ['`]/)
    expect(source('main/brain-connections.ts').match(/new Error\(/g)).toHaveLength(2)
    const coded = ['main/claude-runtime.ts', 'main/engine-signin.ts', 'main/engine-claude.ts', 'main/brain-connections.ts', 'main/setup-connection.ts'].flatMap(file => [...source(file).matchAll(/(?:new Fault|faultText)\('([^']+)'/g)].map(match => match[1]!))
    expect(coded.length).toBeGreaterThan(12)
    for (const key of coded) { expect(en, key).toHaveProperty([key]); expect((ko as Record<string, string>)[key], key).toMatch(/[가-힣]/) }
    for (const code of [...source('main/brain-connections.ts').matchAll(/new ConnectionError\('([^']+)'/g)].map(match => match[1]!)) expect((ko as Record<string, string>)[`connection.${code}`], code).toMatch(/[가-힣]/)
  })

  it('a coded error keeps its key across the wire and an uncoded one has none', () => {
    const wired = `Error invoking remote method 'claude:install': Error: ${new Fault('fault.claudeVerify', 'Claude package verification failed.').message}`
    expect(faultKey(wired)).toBe('fault.claudeVerify')
    expect(faultKey(faultText('onboard.signInUnfinished'))).toBe('onboard.signInUnfinished')
    expect(faultKey('Error invoking remote method \'settings:set\': Error: EACCES: permission denied')).toBeUndefined()
  })

  it('the renderer shows a main-process error only through the one catalog function', () => {
    const shown = /(?:setError|showToast|fail)\([^\n]*\b(?:cause|error|err)\b[^\n]*\.message/
    for (const file of ['components/InstallClaude.tsx', 'views/Onboarding.tsx', 'components/EngineSettings.tsx', 'components/AccountProfiles.tsx', 'components/ResetSettings.tsx', 'components/WebPane.tsx', 'views/VoicePill.tsx', 'views/SettingsView.tsx', 'state.tsx', 'lib/connectionStatus.ts']) {
      const text = source(`renderer/src/${file}`)
      expect(text, file).not.toMatch(shown)
      expect(text, file).toContain('apiErrorText')
    }
    expect(source('renderer/src/lib/errorText.ts')).toContain('return t(otherwise)')
  })
})
