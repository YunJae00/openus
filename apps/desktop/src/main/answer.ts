import { place, type Place } from '../shared/place.js'
import { mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { addressed, afterTask, contextExcerpt, renameWithRetry, priorOutputLines, KEEPS_FACT, listsHandedOver, SETTLES_AT_ONCE, WEB_READS, mentionRoster, mentions, peerRoster, readFriends, backgroundOpen, collectResult, endsWords, ENDS_WORDS, extractJson, jobChangeCalls, jobChangePrompt, jobChangeSchema, needsTool, workAskPrompt, WORK_ASK_SCHEMA, MODEL_TIER, openJobOf, readJobChange, SAYS, handOverFirst, isGroupRoom, readRooms, jobFacts, keptItem, pauseKept, rewriteKept, preferences, calendarLine, timetableLine, BUILD_TOOL, createBot, engineCwd, GREETING, historyFor, initVault, isUntitledBotName, listTasks, loadBotMemory, loadBots, memoryBlock, PERSON_MEMORY, readBotTranscript, readRuns, removeBotTask, runBot, readConnectors, RUNNING_JOB_TOOLS, teamContext, type AgentLoopResult, type AgentTool, type Bot, type ConnectorClient, type DelegatedTask, type Engine, type JobChange, type NativeTools, type Persona, type PreferenceHost, type PromptContext, type VaultPaths, type WebCourier, withMadeLinks } from 'core'
import type { Desk } from './friends.js'
import { approvalsStore } from './approvals.js'
import type { DeskPort } from './desktop-agent.js'
import { botNativeTools, commandSandbox, standingStore } from './native-tools.js'
import { openedFolders } from './approval-tools.js'
import type { OfficePort } from './office-live.js'
import type { Ask } from './page-actions.js'
import { taskOutputs, taskRoot } from './file-work.js'
import { fetchPlainPage } from './plain-page.js'
import { chatMenu, fullMenu, reachable } from './tool-kit.js'
import { latinOpening, readsIn, readsKorean, strayIn } from '../shared/reads-korean.js'
import { spokenIn } from './task-closing.js'
import { keepTask, peekFiles, WATCHABLE, type Peek } from './watch-files.js'
import type { MakeJob, teamRunner } from './team-runner.js'
import { partStep } from './turn-state.js'
import { flog } from './flog.js'
import { inCallerSlot } from './worker-pool.js'
import { currentModelCallContext, withModelCallContext } from './model-call-metrics.js'

type LoopOptions = NonNullable<Parameters<typeof runBot>[2]>

function selfOf(bot: Bot): NonNullable<PromptContext['self']> {
  const name = isUntitledBotName(bot.name.trim()) ? '' : bot.name.trim(), role = bot.primary ? '' : bot.label?.trim(), brief = bot.purpose.trim()
  return { ...(name ? { name } : {}), ...(name && role ? { role } : {}), ...(brief && brief !== name && brief !== role ? { brief } : {}) }
}

type Speaker = { id: string; name: string }
export interface Machine { desk: DeskPort; office: OfficePort; home: string[]; ask: Ask; onCommand(line: string): void; connectors: { client: ConnectorClient; allowed(address: string): string | undefined }; friends: Desk }
export interface World {
  added?: string[]
  paths: VaultPaths
  botId: string
  engine: Engine
  courier?: WebCourier
  history: (Omit<NonNullable<LoopOptions['history']>[number], 'by'> & { progress?: boolean; error?: string; result?: boolean; by?: Speaker; mentions?: string[] })[]
  team?: ReturnType<typeof teamRunner>
  room?: Speaker & { speaker: string }
  clock?(): Date
  machine?: Machine
  friends?: Pick<Desk, 'list'>
}

export const peekIn = (paths: VaultPaths): Peek => async watch => watch.tool === 'files' ? peekFiles(paths, watch.args['folder']) : null

export const placeOfWorld = (world: Pick<World, 'botId' | 'room'>): Place => place(world.room?.id ?? world.botId, world.botId)

export interface AnswerTrace {
  message: string
  first?: { text: string; ms: number }
  steps: { line: string; ms: number }[]
  final: { text: string; ms: number }
  end: 'done' | 'stop'
  error?: string
}

export interface AnswerOptions extends Omit<LoopOptions, 'signal' | 'takeSteer' | 'onToken' | 'onReset' | 'onStep' | 'context' | 'skills' | 'session'> {
  signal?: AbortSignal
  internal?: boolean
  waits?: boolean
  result?: boolean
  scheduled?: boolean
  pass?: boolean
  takeSteer?(): string[]
  tools?: AgentTool[]
  context?(): PromptContext
  skills?(): Promise<NonNullable<LoopOptions['skills']>>
  onToken?(text: string): void
  onReset?(tool?: string): void
  onStep?(line: string): void
  onFirst?(text: string): Promise<void>
  teammate?: Persona
  language?: string
}

export interface Answered { trace: AnswerTrace; result?: AgentLoopResult; failure?: unknown; first?: string; delegated?: true; passed?: true }

const OPENING_CHARS = 120
const REWRITES = 2
const READING_MS = 6_000
const UNSTARTED = '. No tool has been called for their message yet, so nothing is started, made or looked up for it: when it asks for work, do or start that now with the tools before you write'
const ASKED_FOR = 'Text their message asked for in another language is not to be put into the room\'s language: write that same text again, each of its lines after "> ", and it is shown as a quote, under one short sentence of yours in the room\'s language. Anything else'
const SEEN_CHARS = 120
const PAST_LINE = /\n\s*\S/
const PARAGRAPH_END = /\n[ \t]*\n\s*/
const pastOpening = (text: string): boolean => text.length > OPENING_CHARS || PAST_LINE.test(text)
const theirs = (name: string): string => JSON.stringify({ refused: { reason: 'opens-with-a-teammate', teammate: name, work: `nothing was read: their message opens with ${name}'s name, and work it asks of ${name} is handed over with assign. Only when it asks it of you, call this again` } })
const LIST_SEARCH = 'search_web'
const PARTS_OUT = JSON.stringify({ refused: { reason: 'parts-out', work: 'the parts of this job are with the teammates and helpers now; their one result comes here by itself' } })
const PASS_TOOL = { name: 'pass', description: 'Another member here is plainly the one this message is for: end your turn, and nothing of yours is shown.', argsSchema: { type: 'object', properties: {} } }

export function whenReady<T>(work: Promise<T>): () => T | undefined {
  let value: T | undefined
  void work.then(done => { value = done }, () => undefined)
  return () => value
}

const plainCourier: WebCourier = { fetchPage: (url, signal) => fetchPlainPage(url, signal, fetch) }

export async function openWorld(dir: string, engine: Engine, courier: WebCourier = plainCourier): Promise<World> {
  const paths = await initVault(join(dir, 'vault'), { git: false })
  const bot = await createBot(paths, { name: 'Openus' })
  return { paths, botId: bot.id, engine, courier, history: [] }
}

const quietPreferences: PreferenceHost = {
  autoStart: async () => {}, learning: async () => {}, rescanWork: async () => {}, apps: async () => [], setApp: async () => {}, reviewRules: async () => [], setReviewRule: async () => {}, audit: async () => [], exportLogs: async () => '',
  backup: { available: () => false, connected: async () => false, connect: async () => ({ ok: false }), disconnect: async () => {}, now: async () => {}, auto: async () => {} },
  theme: async () => {},
}

const engineCommands = (engine: Engine): boolean => engine.id === 'claude' || engine.id === 'codex'

export async function commandsFor(world: World, channel: string, message: string): Promise<NativeTools | undefined> {
  const machine = world.machine
  if (!machine || !engineCommands(world.engine)) return undefined
  return botNativeTools({ paths: world.paths, channel, home: machine.home, commands: commandSandbox(world.engine.id), mode: 'auto', named: message, said: message, ask: machine.ask, onStep: line => machine.onCommand(line), audit: () => {} })
}

const OWN_PART_ROWS = 8
export async function makePart(world: World, message: string, job: MakeJob, tools: AgentTool[], native?: NativeTools, heard: readonly string[] = []): Promise<AgentLoopResult> {
  const own: World = { ...world, history: world.history.slice(-OWN_PART_ROWS) }
  delete own.team
  const ran = await answer(own, message, { internal: true, role: 'build', language: spokenIn(world.history, message), tools, ...(native ? { native } : {}), signal: job.signal, tokenBudget: job.tokenBudget, onStart: job.onStart, onToken: job.onToken, onProgress: job.onProgress, onStep: job.onStep, onUsage: job.onUsage, onObservation: job.onObservation, waitingForPerson: job.waitingForPerson, takeSteer: job.takeSteer, steered: job.steered, context: () => ({ ...(job.beside ? { build: { what: job.what } } : {}), ...(heard.length ? { turn: afterTask(heard) } : {}), outputs: priorOutputLines(job.resumed?.made ?? []) }) })
  if (!ran.result) throw ran.failure
  return ran.result
}

function menuFor(world: World, channel: string, message: string, signal: AbortSignal | undefined, own?: NativeTools, heard: readonly string[] = []): AgentTool[] {
  const { paths, botId, machine } = world
  const lead = placeOfWorld(world).channel
  const workFolder = own?.cwd ?? join(taskRoot(paths), lead)
  return fullMenu({
    paths,
    channel,
    courier: world.courier ?? plainCourier,
    retrieve: async () => [],
    log: () => {},
    bot: {
      schedule: {
        list: async () => (await loadBots(paths)).flatMap(bot => (bot.tasks ?? []).map(task => ({ ...task, owner: bot.name }))),
        runs: () => readRuns(paths),
        add: input => keepTask(paths, botId, input, peekIn(paths), world.clock?.()),
        watchable: WATCHABLE,
        ...(world.clock ? { now: world.clock } : {}),
        remove: async id => { const owner = (await loadBots(paths)).find(bot => bot.tasks?.some(task => task.id === id && keptItem(task))); if (owner) await removeBotTask(paths, owner.id, id); return !!owner },
        change: async (id, to, off) => to !== 'run' && pauseKept(paths, id, to === 'pause', world.clock?.() ?? new Date(), off),
        rewrite: (id, to) => rewriteKept(paths, id, to, world.clock?.() ?? new Date()),
      },
      changed: created => { if (created?.length) world.added = [...world.added ?? [], ...created] },
      said: () => message,
      here: () => world.room?.id ?? botId,
      rooms: () => {},
    },
    files: { readable: [], workFolder, consent: machine ? { ask: machine.ask } : {}, host: { app: { getPath: () => paths.workspace }, assertDesktopTurnNotStopped: () => signal?.throwIfAborted(), trash: async path => { await mkdir(join(paths.cache, 'trash'), { recursive: true }); await renameWithRetry(path, join(paths.cache, 'trash', `${Date.now()}-${basename(path)}`)) } } },
    ...(machine ? { office: { outputs: taskOutputs(paths, async () => workFolder, new Set(), lead), assertActive: () => signal?.throwIfAborted() } } : {}),
    host: { activity: async () => null, notifications: async () => [], approvals: standingStore(approvalsStore(paths.cache), paths, channel, own?.opened), preferences: preferences(quietPreferences), confirm: async () => false, changed: () => {} },
    ...(world.team ? { team: { runner: world.team, kit: { engine: world.engine, workdir: engineCwd(paths), guided: false, said: () => message, toolsFor: async lane => menuFor(world, lane, message, signal), make: job => makePart(world, job.resumed?.prompt ?? message, job, menuFor(world, job.lane, message, job.signal, own), own, job.resumed ? [] : heard) }, changed: () => {} } } : {}),
    pages: { engine: world.engine, step: () => {}, language: spokenIn(world.history, message) },
    ...(machine ? { apps: { desk: machine.desk, office: machine.office, ask: machine.ask, engine: world.engine, step: () => {}, language: spokenIn(world.history, message) }, connectors: { ...machine.connectors, named: () => message }, friends: { desk: machine.friends, named: () => message, card: what => machine.ask(what) } } : {}),
  })
}

export function worldTools(world: World, message: string, signal?: AbortSignal, native?: NativeTools, heard: readonly string[] = []): AgentTool[] {
  return menuFor(world, placeOfWorld(world).channel, message, signal, native, heard)
}

const UNASKED_CHANGE = JSON.stringify({ changed: false, reason: 'The person has said nothing new in this step, so the job runs on as it stands.' })
const firstApart = (trace: AnswerTrace): string | undefined => trace.first && !trace.final.text.trim().startsWith(trace.first.text.trim()) ? trace.first.text : undefined
const replyRow = (trace: AnswerTrace, result?: boolean, by?: Speaker, options?: string[]): World['history'][number] => ({ role: 'assistant', text: trace.final.text, ...(trace.error ? { error: trace.error } : {}), ...(result ? { result } : {}), ...(by ? { by } : {}), ...(options?.length ? { options } : {}) })

export async function answer(world: World, message: string, options: AnswerOptions = {}): Promise<Answered> {
  const { paths, botId, room } = world
  const { lane, channel } = placeOfWorld(world)
  const engine = world.team?.leadEngine(channel, world.engine) ?? world.engine
  const { signal, internal, waits, scheduled, pass, result: resultRow, takeSteer, steered, tools, context, onToken, onReset, onStep, onFirst, skills, native: offered, teammate, language = spokenIn(world.history, options.internal ? '' : message), ...loop } = options
  const by = room ? { id: botId, name: room.speaker } : undefined
  const history = historyFor(world.history.filter(one => !one.progress && !one.error), botId, room)
  const asked = { role: 'user' as const, text: message }
  if (!internal) world.history.push(asked)
  const started = performance.now()
  const ms = () => Math.round(performance.now() - started)
  const trace: AnswerTrace = { message, steps: [], final: { text: '', ms: 0 }, end: 'done' }
  const shortlist = whenReady(skills ? skills() : Promise.resolve(undefined))
  let firstRow: World['history'][number] | undefined
  let streamed = '', said = '', out = false, sent = 0, flowing = false, stuck = false, storing = false, seenAt: number | undefined, firstDone = false, result: AgentLoopResult | undefined, failure: unknown
  let first: string | undefined, handedSay: string | undefined, unread = false, firstKept: Promise<void> = Promise.resolve(), delegations = 0, nothingToAdd = false
  let opening: { text: string; quiet: boolean } | undefined
  let opened = false, replying = false
  const openWith = (): void => {
    const { text } = opening!
    opening = undefined
    opened = true
    seenAt ??= ms()
    if (onFirst) { first = text; storing = true; firstKept = onFirst(text).finally(() => { storing = false }) }
    else if (!out) onToken?.(text)
  }
  const heard: string[] = []
  const headed = (text: string): boolean => !!room && isGroupRoom(room.id) && !resultRow && text.split('\n').some(line => { const words = line.replace(/^[\s*_]+/, ''); return words.startsWith(room.speaker) && /^[\s*_]*[:：]/.test(words.slice(room.speaker.length)) })
  let memory: string | undefined, teamNames = ''
  const given = (): string => [message, ...history.filter(row => row.role === 'user').map(row => row.text), ...heard, memory ?? '', teamNames].join('\n')
  let returned = history.filter(row => row.role === 'assistant').map(row => row.text).join('\n')
  const reads = (text: string): boolean => !headed(text) && readsIn(text, language, given(), returned)
  const amiss = (text: string): string => { const stray = readsKorean(text) ? strayIn(text, given(), returned) : undefined; return stray ? `has ${JSON.stringify(stray)} in it, which is not ${language}` : `is not written in ${language}` }
  const foreignOpening = (text: string): string | undefined => { const opener = language === 'Korean' ? latinOpening(text) : '', under = text.slice(opener.length); return opener.trim() && under.trim() && reads(under) ? opener.trim() : undefined }
  const letOut = (text: string): void => { seenAt ??= ms(); onToken?.(text) }
  const flow = (): void => {
    while (!stuck) {
      const rest = streamed.slice(sent), end = PARAGRAPH_END.exec(rest)
      if (flowing) {
        const upto = end ? end.index + end[0].length : rest.length - (/\n\s*$/.exec(rest)?.[0].length ?? 0)
        if (upto) { out = true; letOut(rest.slice(0, upto)); sent += upto }
        if (!end) return
        flowing = false
      } else {
        const paragraph = end ? rest.slice(0, end.index) : rest
        if (!end && !pastOpening(paragraph.trim())) return
        if (reads(paragraph)) flowing = true
        else if (end) stuck = true
        else return
      }
    }
  }
  const workStarts = (): void => { if (opening?.quiet && !unheard) { opening.quiet = false; openWith() } }
  const inGroup = !!room && isGroupRoom(room.id), unheard = !!internal || !!teammate || !!resultRow || inGroup
  const sayOf = (words: unknown): string | undefined => { const text = typeof words === 'string' ? words.trim() : ''; return text && reads(text) ? text : undefined }
  const sayFirst = (words: unknown): void => {
    const text = sayOf(words)
    if (unheard || !text || opened && !replying || out || opening && !opening.quiet) return
    if (!opened) {
      if (!firstRow) world.history.push(firstRow = { role: 'assistant', text: '', progress: true, ...(by ? { by } : {}) })
      trace.first = { text, ms: ms() }
      firstDone = true
      unread = false
    }
    replying = false
    opening = { text, quiet: false }
    openWith()
  }
  const groupSay = (): string | undefined => heard.length ? undefined : handedSay
  let answered = false
  const handedOff = (): boolean => first !== undefined && (answered || (!heard.length || !replying) && delegations > 0)
  const handing: Promise<void>[] = []
  let before = false, pledged = false, calledSince = false, leftOver = false, unstarted = false
  const partsOut = async (): Promise<boolean> => { await Promise.all(handing); return delegations > 0 && !heard.length }
  const withOthers = (tool: AgentTool): boolean => !teammate && WEB_READS.has(tool.name)
  let opener: string | undefined
  const saidTo = (tool: AgentTool): string | undefined => { const name = withOthers(tool) && !heard.length ? opener : undefined; if (name) opener = undefined; return name && theirs(name) }
  const kept = (tool: AgentTool): AgentTool => ({ ...tool, run: async (args, ctx) => {
    calledSince = true
    if (SAYS.has(tool.name)) { sayFirst(args['say']); workStarts() }
    await firstKept
    if (withOthers(tool) && await partsOut()) return PARTS_OUT
    const back = saidTo(tool)
    if (back) return back
    const read = args['separate'] === true ? (await changes.at(-1))?.change : undefined
    const joins = args['separate'] !== true || !!read && !!(read.off.length || read.swap.length || read.add.length)
    const fact = tool.run(joins && args['separate'] === true ? { ...args, separate: false } : args, ctx)
    void fact.then(text => { returned += `\n${text}` }, () => undefined)
    const hands = ENDS_WORDS.has(tool.name) || tool.name === 'team'
    if (hands || tool.name === LIST_SEARCH) handing.push(fact.then(said => { if (!endsWords(tool.name, said)) { unstarted ||= hands; return } delegations++; secondJob ||= !joins; if (inGroup && !internal) handedSay ??= sayOf(args['say']); workStarts() }, () => undefined))
    return fact
  }, ...(tool.runRich ? { runRich: async (args, ctx) => { await firstKept; if (withOthers(tool) && await partsOut()) return { text: PARTS_OUT }; const back = saidTo(tool); if (back) return { text: back }; const rich = tool.runRich!(args, ctx); if (tool.name === LIST_SEARCH) handing.push(rich.then(({ text }) => { if (!endsWords(tool.name, text)) return; delegations++; workStarts() }, () => undefined)); const { text } = await rich; returned += `\n${text}`; return rich } } : {}) })
  type Reading = { first: DelegatedTask; last: DelegatedTask; change: JobChange }
  const heardOn: { said: readonly string[]; job: Promise<DelegatedTask | undefined> }[] = [], changes: Promise<Reading | undefined>[] = []
  let secondJob = false, steerNow: AgentTool | undefined
  const takenOff = new Set<string>()
  let namedThen: ReturnType<typeof loadBots> | undefined
  const readChange = (said: readonly string[]): void => {
    if (internal && !heard.length || scheduled || resultRow || teammate) return
    const before = world.history.filter(row => row.role === 'assistant' && !row.progress).at(-1)?.text
    heardOn.push({ said, job: listTasks(paths).then(tasks => openJobOf(tasks, room?.id ?? botId)) })
    namedThen ??= loadBots(paths).catch(() => [])
    const sofar = [...heardOn], turn = changes.length + 1
    changes.push((async () => {
      const jobs = await Promise.all(sofar.map(one => one.job)), last = jobs.at(-1)
      if (!last) return undefined
      const messages = sofar.filter((_, at) => jobs[at]?.id === last.id).flatMap(one => one.said), first = jobs.find(job => job?.id === last.id)!
      const read = await withModelCallContext(currentModelCallContext() ?? { channel, purpose: 'task' }, () => inCallerSlot(() => collectResult(engine, { prompt: jobChangePrompt(last, { messages, language, ...(before ? { before } : {}) }), tier: MODEL_TIER.lead, jsonSchema: jobChangeSchema(last), workdir: engineCwd(paths), ...(signal ? { signal } : {}) })))
      const reading = { first, last, change: readJobChange(extractJson(read), last) }
      const now = reading.change.off.length && changes.length === turn && steerNow && !pass && !signal?.aborted ? (await listTasks(paths)).find(job => job.id === last.id) : undefined
      for (const args of now ? jobChangeCalls({ off: reading.change.off, swap: [], add: [], condition: '' }, { ...reading, now, apart: false }) : []) { takenOff.add(String(args['off'])); onStep?.(`steer: ${Object.values(args)[0]}`); await steerNow!.run(args, { task: message, ...(signal ? { signal } : {}) }) }
      return reading
    })().catch(error => { if (!signal?.aborted) flog('job-change', error); return undefined }))
  }
  const steer = takeSteer && !resultRow && ((): string[] => { const words = takeSteer(); heard.push(...words); if (words.length) { replying = true; before = !!streamed.trim(); pledged ||= opened; calledSince = false; readChange(words) } return words })
  let native = resultRow ? undefined : offered ?? (room || teammate ? undefined : await commandsFor(world, channel, message)), everyTool = resultRow ? [] : (await reachable(paths, tools ?? worldTools(world, message, signal, native, heard))).filter(tool => !scheduled || tool.name !== 'schedule')
  const handOver = handOverFirst(!teammate)
  let rewrites = 0, rewriting = false, rewrote = false, head = '', goesOn = false
  let judged = false
  const asksForTool = async (): Promise<boolean> => {
    const before = world.history.filter(row => row.role === 'assistant' && !row.progress).at(-1)?.text
    try { return needsTool(extractJson(await withModelCallContext(currentModelCallContext() ?? { channel, purpose: 'task' }, () => inCallerSlot(() => collectResult(engine, { prompt: workAskPrompt(message, before), tier: MODEL_TIER.lead, jsonSchema: WORK_ASK_SCHEMA, workdir: engineCwd(paths), signal: AbortSignal.any([AbortSignal.timeout(READING_MS), ...(signal ? [signal] : [])]) }))))) }
    catch (error) { if (!signal?.aborted) flog('work-ask', error); return false }
  }
  const owed = async (): Promise<string | undefined> => {
    const text = streamed.slice(sent).trim()
    rewriting = !handOver.owes() && !teammate && (!loop.role || loop.role === 'lead') && !handedOff() && !groupSay() && rewrites < REWRITES && !!text && !reads(text)
    if (rewriting) {
      rewrites++
      rewrote = true
      goesOn = out
      flog('reply-rewritten', `${amiss(text)}: ${text.slice(0, 400)}`)
      if (headed(text)) return JSON.stringify({ unfinished: { reason: `your reply is headed with your own name, as in a script, so the person ${goesOn ? 'saw only what came before that' : 'never saw it'}. The room shows your name over your message and the other members send theirs. ${goesOn ? 'Go on from there' : `Write the reply to their message ${JSON.stringify(contextExcerpt(message, 600))} itself`} in ${language}, for yourself alone and with no name before your words, and no word about this note` } })
      if (goesOn) return JSON.stringify({ unfinished: { reason: `the person saw your reply only up to ${JSON.stringify(streamed.slice(0, sent).trim().slice(-SEEN_CHARS))}: what came after it ${amiss(streamed.slice(sent))}, the language of this room. ${ASKED_FOR} goes on from there in ${language}. Write only what comes after what they saw, with no word about this note` } })
      const opener = foreignOpening(text)
      if (opener) return JSON.stringify({ unfinished: { reason: `your reply opens with text that is not in ${language}, the language of this room: ${JSON.stringify(opener.slice(0, 200))}. So the person saw none of the reply. What you wrote after that opening is in ${language} and stands: write it again as it was, all of it and word for word, beginning with its own first words. The opening is left out, as a quote too, unless their message ${JSON.stringify(contextExcerpt(message, 300))} asked for text in another language and the opening is that text: then it is the answer and is written before the rest, each of its lines after "> ". Nothing else is written, and no word about this note or an earlier reply; it is the only reply they see` } })
      return JSON.stringify({ unfinished: { reason: `your reply ${amiss(text)}, the language of this room, so the person never saw it. ${ASKED_FOR} of the reply to their message ${JSON.stringify(contextExcerpt(message, 600))} is written in ${language}. Write that reply itself, with no word about this note or an earlier reply; it is the only reply they see${calledSince ? '' : UNSTARTED}` } })
    }
    if (teammate) return loop.owed?.()
    const fact = handOver.owed()
    if (fact || leftOver || unheard || calledSince || delegations) return fact
    if (!pledged) {
      if (judged || heard.length || scheduled || pass || !everyTool.length) return undefined
      judged = true
      if ((await Promise.all(changes)).some(Boolean) || !await asksForTool() || calledSince || signal?.aborted) return undefined
      leftOver = true
      return JSON.stringify({ unfinished: { message: contextExcerpt(message, 600), reason: 'their message asks for something that takes a tool, and you called none for it, so nothing is looked up, made, set up or handed over for it. When your reply says you will do it, do or start it now with the tools. When your reply asks them what only they can tell, says plainly why it cannot be done, or already gives what they asked for, write nothing; your reply stands' } })
    }
    leftOver = true
    return JSON.stringify({ unfinished: { message: contextExcerpt(message, 600), reason: 'you told them what you would do for this message, then answered words that came in, and called nothing for this message since, so nothing is started or made for it. When it asks for work, do or start it now with the tools. When what you wrote already answers it in full, write nothing; your answer stands' } })
  }
  const reset = (tool?: string, cut?: true): boolean => {
    const seen = out || !cut
    if (goesOn && tool === undefined) { streamed = head = streamed.slice(0, sent); goesOn = false; rewrote = false; flowing = false; stuck = false; return true }
    head = ''
    goesOn = false
    const text = out ? streamed.slice(0, sent).trim() : cut ? '' : streamed.trim()
    const ours = reads(text), again = tool === undefined && (handOver.voided() || rewrote || !!cut && !text)
    if (text && !said && !ours && !out) unread = true
    if (cut && !opened && text && trace.first) trace.first.text = text.split('\n')[0]!
    if (out || text && ours && (!opened || replying) && !again) { opening = { text, quiet: false }; replying &&= out && before }
    const settles = !out && tool !== undefined && (SETTLES_AT_ONCE.has(tool) || SAYS.has(tool) && !unheard)
    if (opening && settles) opening.quiet = true
    if (opening && !settles && (out || tool !== undefined || !text)) openWith()
    if (out && tool === KEEPS_FACT) { answered = true; if (trace.first) trace.first.text = text }
    said = text || said; streamed = ''; out = false; sent = 0; flowing = false; stuck = false; before = false; if (trace.first) firstDone = !again || first !== undefined; rewrote = false; onReset?.(tool)
    return seen
  }
  const step = (role: NonNullable<LoopOptions['role']>, notes: PromptContext, menu: AgentTool[], commands?: NativeTools, stop?: AbortSignal): Promise<AgentLoopResult> => {
    const ended = stop && signal ? AbortSignal.any([signal, stop]) : stop ?? signal
    const picked = shortlist()
    return runBot({ engine, workdir: engineCwd(paths), tools: (unheard || scheduled ? menu : listsHandedOver(menu, () => unstarted, () => message)).map(handOver).map(kept) }, message, {
      guided: false,
      history,
      ...loop,
      session: lane,
      ...(teammate ? { persona: teammate } : memory ? { memory } : {}),
      ...(picked ? { skills: picked } : {}),
      role,
      ...(role === 'build' ? { session: `${lane}:build` } : {}),
      ...(commands ? { native: commands } : {}),
      ...(ended ? { signal: ended } : {}),
      ...(steer ? { takeSteer: steer, ...(steered ? { steered } : {}) } : {}),
      owed,
      unhanded: wrote => { if (leftOver && !rewriting) { leftOver = false; pledged = false; return !wrote || !calledSince || delegations > 0 } if (!rewriting) return false; rewrote = wrote; return !wrote },
      context: notes,
      onStep: line => { trace.steps.push({ line, ms: ms() }); onStep?.(line) },
      onToken: text => {
        streamed += text
        const shown = streamed.trim()
        if (shown && !firstDone) {
          if (!trace.first) world.history.push(firstRow = { role: 'assistant', text: '', progress: true, ...(by ? { by } : {}) })
          trace.first = { text: shown.split('\n')[0]!, ms: trace.first?.ms ?? ms() }
          firstDone = shown.includes('\n')
        }
        if (handedOff() || groupSay()) return
        if (out || (opened ? PAST_LINE.test(shown) : pastOpening(shown)) && !storing && !(opening && !opening.quiet) && !handOver.owes()) flow()
      },
      onSay: words => { if (words) sayFirst(words); else workStarts() },
      onReset: reset,
    })
  }
  try {
    memory = [memoryBlock(await loadBotMemory(paths, PERSON_MEMORY), await loadBotMemory(paths, botId), message), loop.memory].filter(Boolean).join('\n\n') || undefined
    const jobs = await listTasks(paths), changesJob = everyTool.find(tool => tool.name === 'steer')
    steerNow = changesJob
    readChange([message])
    if (waits && !resultRow && jobs.some(job => job.botId === botId && job.state === 'running' && backgroundOpen(job))) { everyTool = everyTool.filter(tool => RUNNING_JOB_TOOLS.includes(tool.name)).map(tool => ({ ...tool, run: (args, ctx) => heard.length ? tool.run(args, ctx) : Promise.resolve(UNASKED_CHANGE) })); native = undefined }
    const bots = await loadBots(paths)
    teamNames = bots.map(bot => bot.name).join('\n')
    const named = room || internal ? [] : mentions(message, mentionRoster(bots, botId)).map(id => bots.find(bot => bot.id === id)!.name.trim())
    const opens = room || internal ? undefined : bots.find(bot => bot.id === addressed(message, mentionRoster(bots, botId)))?.name.trim(), called = opens && !named.includes(opens) ? `Their message opens with the name of your teammate ${opens}. Where it speaks to ${opens}, the work it asks for is ${opens}'s, handed over with assign.` : ''
    opener = called ? opens : undefined
    const peers = internal || !everyTool.some(tool => tool.name === 'ask_peer') ? [] : mentions(message, peerRoster((await readFriends(paths)).friends, bots))
    const members = room && isGroupRoom(room.id) ? (await readRooms(paths)).find(one => one.id === room.id)?.members ?? [] : undefined
    if (members) everyTool = everyTool.filter(tool => tool.name !== 'ask_person')
    const roster = [await teamContext(paths, botId, jobs, true, members), named.length ? `Named with @ in this message: ${named.join(', ')}.` : '', called, peers.length ? `Friends' bots named with @ in this message, to ask with ask_peer: ${peers.join(', ')}.` : ''].filter(Boolean).join('\n')
    const handedOut = internal ? '' : jobFacts(jobs, room?.id ?? botId, new Date(), (task, part) => partStep(`${task}/${part}`), botId)
    const me = bots.find(bot => bot.id === botId)
    const services = everyTool.some(tool => tool.name === 'use_connector') ? (await readConnectors(paths)).map(one => one.name) : []
    if (!services.length && !/https?:\/\//i.test(message)) everyTool = everyTool.filter(tool => tool.name !== 'use_connector')
    const desk = world.friends ?? world.machine?.friends
    const friends = desk && everyTool.some(tool => tool.name === 'ask_peer') ? friendsLine((await desk.list())['friends'] as FriendLine[]) : ''
    const timetable = everyTool.some(tool => tool.name === 'schedule') ? timetableLine(bots.flatMap(bot => (bot.tasks ?? []).map(task => bot.id === botId ? task : { ...task, owner: bot.name })), world.clock?.() ?? new Date()) : ''
    const notes: PromptContext = { ...context?.(), ...(me ? { self: selfOf(me) } : {}), roster: [roster, handedOut, timetable].filter(Boolean).join('\n\n'), ...(services.length ? { services } : {}), ...(friends ? { friends } : {}), calendar: calendarLine(), language }
    const chat = chatMenu(everyTool)
    const handed = new AbortController()
    const passing: AgentTool = { ...PASS_TOOL, effect: 'act', facts: true, run: async () => { nothingToAdd = true; handed.abort(); return 'Passed.' } }
    const making = chat.length < everyTool.length || native ? chat.filter(tool => tool.name === BUILD_TOOL.name) : []
    const lead = [...chat.filter(tool => tool.name !== BUILD_TOOL.name), ...making, ...pass ? [passing] : []]
    try {
      if (loop.role && loop.role !== 'lead') result = await step(loop.role, teammate ? { language } : notes, everyTool, native)
      else result = await step('lead', native?.writeRoots ? { ...notes, folders: openedFolders(native.writeRoots) } : notes, lead, undefined, handed.signal)
    } catch (cause) {
      if (!nothingToAdd || signal?.aborted) throw cause
      streamed = ''
      firstDone = true
      result = { answer: '', steps: [], fellBack: false }
    }
    if (opening && !opening.quiet && streamed.trim()) { opening = undefined; delete trace.first }
    else if (opening && !opening.quiet) openWith()
    await firstKept
    if (groupSay()) delete trace.first
    else if (streamed.slice(sent).trim() && !handedOff()) letOut(streamed.slice(sent))
    await Promise.all(handing)
    if (changesJob && !nothingToAdd) for (const reading of new Map((await Promise.all(changes)).flatMap(one => one ? [[one.last.id, one] as const] : [])).values()) {
      const now = (await listTasks(paths)).find(job => job.id === reading.last.id), names = new Map((await loadBots(paths)).map(bot => [bot.id, bot.name]))
      const renamed = (await namedThen ?? []).filter(bot => names.get(bot.id) !== bot.name).map(bot => bot.id)
      for (const args of now && !signal?.aborted ? jobChangeCalls(reading.change, { ...reading, now, apart: secondJob, renamed }).filter(args => !takenOff.has(String(args['off']))) : []) { onStep?.(`steer: ${Object.values(args)[0]}`); await changesJob.run(args, { task: message, ...(signal ? { signal } : {}) }) }
    }
    const draft = handedOff() ? '' : groupSay() ?? (result.answer.trim() ? `${head}${result.answer}` : streamed.trim())
    result = { ...result, answer: scheduled && !draft ? '' : withMadeLinks(draft, result.steps.map(one => one.observation), message) }
    trace.final = { text: result.answer, ms: ms() }
  } catch (cause) {
    failure = cause
    trace.final = { text: streamed, ms: ms() }
    if (!signal?.aborted) trace.error = cause instanceof Error ? cause.message : String(cause)
  }
  if (!trace.first && trace.final.text.trim()) trace.first = { text: trace.final.text.trim().split('\n')[0]!, ms: trace.final.ms }
  else if (trace.first) trace.first.ms = seenAt ?? trace.final.ms
  if (signal?.aborted) trace.end = 'stop'
  if (scheduled && !trace.error && !trace.final.text.trim() && !result?.files?.length) {
    world.history.splice(0, world.history.length, ...world.history.filter(row => row !== asked && row !== firstRow))
    return { trace, ...(result ? { result } : { failure }) }
  }
  const apart = unread || opening ? undefined : firstApart(trace)
  if (firstRow && apart) firstRow.text = apart
  const choices = result?.asked ? result.options : undefined
  if (firstRow && !apart) world.history.splice(world.history.indexOf(firstRow), 1, replyRow(trace, resultRow, by, choices))
  else world.history.push(replyRow(trace, resultRow, by, choices))
  return { trace, ...(result ? { result } : { failure }), ...(first !== undefined ? { first } : {}), ...(handedOff() ? { delegated: true as const } : {}), ...(nothingToAdd ? { passed: true as const } : {}) }
}

type FriendLine = { name: string; owner: string; connected: boolean }
export const friendsLine = (friends: readonly FriendLine[]): string => friends.length ? `Friends' bots, asked with ask_peer: ${friends.map(one => `${one.name} (${one.owner}'s bot, ${one.connected ? 'reachable now' : 'away'})`).join(', ')}.` : ''

const greeting = new Set<string>()

export async function greet(world: Pick<World, 'paths' | 'engine' | 'courier'>, botId: string, keep: (row: World['history'][number]) => Promise<void>, person?: string): Promise<void> {
  if (greeting.has(botId)) return
  greeting.add(botId)
  try {
    const bot = (await loadBots(world.paths)).find(one => one.id === botId)
    if (!bot || (await readBotTranscript(world.paths, botId, 1)).length) return
    const own: World = { paths: world.paths, botId, engine: world.engine, ...(world.courier ? { courier: world.courier } : {}), history: [] }
    const { trace } = await answer(own, person ? `${GREETING} Their name is ${JSON.stringify(person)}.` : GREETING, { internal: true, tools: [] })
    const row = own.history.at(-1)
    if (!trace.error && row?.role === 'assistant' && row.text.trim() && !(await readBotTranscript(world.paths, botId, 1)).length) await keep(row)
  } finally { greeting.delete(botId) }
}
