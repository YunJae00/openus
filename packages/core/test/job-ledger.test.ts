import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { friendLanded, peerLanded, reopenFriendPart, RETRY_CAP, retryPart, teamFiles } from '../src/company-tools.js'
import { continuationPrompt, listTasks, partName, peerItemId, restartJob, UNNAMED, type DelegatedTask, type TeamMember } from '../src/delegated-tasks.js'
import { askCard, openJobsOf, backToWork, closeJob, fateTag, handedBackYet, jobBoard, landedLine, SAME_ASK, jobFacts, jobOpen, openJobOf, jobParts, jobState, markTold, partCause, partLabel, resultLabel, partFact, partRetry, partView, requestEnd, resultOwed, resultFacts, setAside, toldBy, PART_REASONS } from '../src/job-ledger.js'
import { memberTask, TAKEN_OFF, takeOff, teamNote } from '../src/team-hire-tools.js'
import { handoffBrief } from '../src/company-tools.js'
import type { VaultPaths } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'
import { readCard } from './result-card.js'

const AT = '2026-12-11T01:20:14.000Z'
const NOW = new Date('2026-12-11T01:30:00.000Z')
const part = (id: string, state: TeamMember['state'], more: Partial<TeamMember> = {}): TeamMember => ({ id, parentId: null, depth: 1, role: `mate ${id}`, brief: `ferry times ${id}`, botId: `bot-${id}`, lookup: true, background: true, state, sessionKey: `team-t-${id}`, hiredAt: AT, ...more })
const job = (members: TeamMember[], more: Partial<DelegatedTask> = {}): DelegatedTask => ({ id: 't-1', goal: 'Ferry times to the three islands', botId: 'lead', state: 'waiting', turns: 1, createdAt: AT, updatedAt: AT, approvals: [], log: [], team: { members, ask: 'Ferry times to the three islands, one per mate', hires: members.length, maxHires: 6, maxDepth: 2, big: false }, ...more })
const found = (id: string, more: Partial<TeamMember> = {}): TeamMember => part(id, 'done', { result: 'First boat 07:10', handBack: { items: [{ text: 'First boat 07:10', sources: ['https://ferry.example/a'] }], status: 'done' }, ...more })
const NOBODY = /^ended without a result: .+; nobody is working on it$/

describe('a part has exactly one ending, with a reason when it brought nothing', () => {
  it('reads each stored shape as running, asking, found, nothing or ended with its reason', () => {
    expect(partFact(part('a', 'hired'))).toMatchObject({ as: 'running' })
    expect(partFact(part('a', 'working'))).toMatchObject({ as: 'running' })
    expect(partFact(part('a', 'waiting', { result: 'Which pier?' }))).toMatchObject({ as: 'asking' })
    expect(partFact(found('a'))).toMatchObject({ as: 'found' })
    expect(partFact(part('a', 'done', { result: '', handBack: { items: [], status: 'nothing' } }))).toMatchObject({ as: 'nothing' })
    expect(partFact(part('a', 'done', { result: '', want: 3, handBack: { items: [], status: 'partial' } }))).toMatchObject({ as: 'nothing' })
    expect(partFact(part('a', 'done', { unfinished: true }))).toMatchObject({ as: 'ended', reason: 'no-result' })
    expect(partFact(part('a', 'done', { result: '' }))).toMatchObject({ as: 'ended', reason: 'no-result' })
    expect(partFact(part('a', 'failed', { result: 'Failed: page gone' }))).toMatchObject({ as: 'ended', reason: 'error' })
    expect(partFact(part('a', 'done', { result: 'half', review: { ok: false, note: 'x' } }))).toMatchObject({ as: 'ended', reason: 'error' })
    for (const reason of PART_REASONS) expect(partFact(part('a', 'done', { unfinished: true, ended: reason }))).toMatchObject({ as: 'ended', reason })
  })

  it('a part taken off or released before it finished is no part of the job; one that finished and was released at the job\'s end still is', () => {
    const task = job([part('a', 'released'), part('b', 'released', { unfinished: true, review: { ok: false, note: TAKEN_OFF } }), part('c', 'released', { unfinished: true }), found('d', { state: 'released' }), part('e', 'working', { background: undefined })])
    expect(jobParts(task).map(m => m.id)).toEqual(['c', 'd'])
  })
})

describe('the job\'s state comes from its parts and its record', () => {
  it('is running while a part works, reporting once they ended, and its closed state after', () => {
    expect(jobState(job([part('a', 'working'), found('b')]))).toBe('running')
    expect(jobState(job([part('a', 'done', { unfinished: true }), found('b')]))).toBe('reporting')
    expect(jobState(job([], { state: 'running' }))).toBe('running')
    expect(jobState(job([found('a')], { state: 'done' }))).toBe('delivered')
    expect(jobState(job([found('a')], { state: 'failed' }))).toBe('failed')
    expect(jobState(job([found('a')], { state: 'stopped' }))).toBe('stopped')
  })

  it('a result is owed for every ended part nobody was told about, and for none while a part still works', () => {
    const task = job([part('a', 'working'), found('b')])
    expect(resultOwed(task)).toBe(false)
    task.team!.members[0] = part('a', 'done', { unfinished: true })
    expect(resultOwed(task)).toBe(true)
    markTold(task, ['a'])
    expect(resultOwed(task)).toBe(true)
    markTold(task, toldBy(task))
    expect(resultOwed(task)).toBe(false)
    expect(task.team!.members.map(m => m.told)).toEqual([true, true])
  })

  it('a running part is never marked told, and the next card holds every part and says of none that it was told', () => {
    const task = job([part('a', 'working'), found('b')])
    markTold(task, ['a', 'b'])
    expect(task.team!.members.map(m => m.told)).toEqual([undefined, true])
    Object.assign(task.team!.members[0]!, { state: 'done', unfinished: true })
    expect(readCard(continuationPrompt(task, 'report')).parts).toHaveLength(2)
    expect(continuationPrompt(task, 'report')).not.toMatch(/already in your|told or new/)
    expect(toldBy(task)).toEqual(['a'])
  })

  it('a part asking the person is neither ended nor told: no result is owed for it and it is not marked', () => {
    const task = job([part('a', 'waiting', { result: 'Which pier?' }), found('b', { told: true })])
    expect(resultOwed(task)).toBe(false)
    markTold(task, ['a'])
    expect(toldBy(task)).toEqual([])
    expect(task.team!.members[0]!.told).toBeUndefined()
  })

  it('something was handed back when a part handed back, with items or with the word that it found none; a part that only ended did not hand back', () => {
    expect(handedBackYet(job([part('a', 'working'), part('b', 'done', { unfinished: true })]))).toBe(false)
    expect(handedBackYet(job([part('a', 'working'), part('b', 'failed', { ended: 'error' })]))).toBe(false)
    expect(handedBackYet(job([part('a', 'working'), found('b')]))).toBe(true)
    for (const state of ['done', 'released'] as const) for (const result of [undefined, '']) expect(handedBackYet(job([part('a', 'working'), part('b', state, { result, handBack: { items: [], status: 'nothing' } })]))).toBe(true)
    expect(handedBackYet(job([part('a', 'working'), part('b', 'done', { handBack: { items: [], status: 'done' } })]))).toBe(true)
  })
})

describe('a friend\'s part that is still out keeps the job open', () => {
  const away = (more: Partial<TeamMember> = {}): TeamMember => part('f', 'working', { botId: undefined, friend: 'fr-1', role: 'Dalbit', late: true, ...more })

  it('the job is open and running while the friend has not answered, whether the others were told at the due time or the friend is the only part', () => {
    for (const task of [job([found('a', { told: true }), away()]), job([away()]), job([found('a', { told: true }), away({ state: 'hired' })])]) {
      expect(jobOpen(task)).toBe(true)
      expect(jobState(task)).toBe('running')
      expect(resultOwed(task)).toBe(false)
    }
  })

  it('a result is still owed at the due time for the parts that ended, and the job is closed for good only after the friend\'s part was told', () => {
    const task = job([found('a'), away()])
    expect(resultOwed(task)).toBe(true)
    markTold(task, toldBy(task))
    expect(jobParts(task).map(m => m.told)).toEqual([true, undefined])
    expect(jobOpen(task)).toBe(true)
    Object.assign(task.team!.members[1]!, { state: 'done', result: 'Open until nine.' })
    expect(jobOpen(task)).toBe(false)
    expect(jobState(task)).toBe('reporting')
    markTold(task, toldBy(task))
    expect(closeJob(task, 'delivered', 'Done')).toBe('delivered')
  })
})

describe('a part with no teammate behind it is a numbered helper with its label, never the bare internal word', () => {
  const bare = (id: string, state: TeamMember['state'], more: Partial<TeamMember> = {}): TeamMember => part(id, state, { botId: undefined, role: UNNAMED, title: `pier ${id} timetable`, ...more })
  const inner = new RegExp(`\\b${UNNAMED}s?\\b`, 'i'), bareWord = new RegExp(`\\b${UNNAMED}s?\\b(?! \\d)`, 'i')

  it('the name is the part\'s title and nothing clipped from its brief, and its label is its seat among the helpers with the title; a teammate, a friend\'s bot and a teammate the person named with that word keep their names', () => {
    const helpers = job([bare('a', 'working'), part('b', 'working', { title: 'pier b' }), bare('c', 'working', { title: undefined, brief: 'night boats from the east pier\nwith prices' })])
    expect(helpers.team!.members.map(m => partLabel(helpers, m))).toEqual([`${UNNAMED} 1 (pier a timetable)`, 'mate b (pier b)', `${UNNAMED} 2`])
    expect(partName(bare('a', 'working'))).toBe('pier a timetable')
    expect(partName(bare('a', 'working', { title: undefined }))).toBe(UNNAMED)
    expect(partName(bare('a', 'working', { title: undefined, brief: 'night boats from the east pier\nwith prices' }))).toBe(UNNAMED)
    expect(partLabel(job([part('a', 'working', { title: 'pier a' })]), part('a', 'working', { title: 'pier a' }))).toBe('mate a (pier a)')
    expect(partName(part('a', 'working', { title: 'pier a' }))).toBe('mate a')
    expect(partName(part('a', 'working', { botId: undefined, friend: 'fr-1', role: 'Dalbit' }))).toBe('Dalbit')
    expect(partName(part('a', 'working', { role: UNNAMED }))).toBe(UNNAMED)
  })

  it('no fact the lead is shown holds the word without its number, the team note holds it only for a part with no label, and with the app\'s own word for a helper the result card holds none: the result card, the running line, the chat\'s job list, the restart card and the team note, for every ending', () => {
    const endings: TeamMember[][] = [
      [bare('a', 'working'), bare('b', 'hired')],
      [bare('a', 'waiting', { result: 'Which pier?' }), bare('b', 'working', { late: true })],
      [bare('a', 'done', { result: 'First boat 07:10', handBack: { items: [{ text: 'First boat 07:10', sources: ['https://ferry.example/a'] }], status: 'done' } }), bare('b', 'done', { result: '', handBack: { items: [], status: 'nothing' } })],
      ...PART_REASONS.map(reason => [bare('a', 'done', { unfinished: true, ended: reason }), bare('b', 'failed', { result: 'Failed: page gone', ended: reason })]),
      [bare('a', 'done', { unfinished: true, ended: 'timed-out' }), bare('b', 'done', { unfinished: true, ended: 'timed-out', title: undefined })],
    ]
    for (const members of endings) for (const state of ['waiting', 'running', 'done'] as const) {
      const task = job(members, { state })
      const shown = [continuationPrompt(task, 'report'), continuationPrompt(task, 'restart'), continuationPrompt(task, 'limit'), resultFacts(task), jobFacts([task], 'lead', NOW)]
      for (const text of shown) expect(text).not.toMatch(bareWord)
      expect(inner.test(teamNote(task.team))).toBe(members.some(m => !m.title))
      expect(continuationPrompt(task, 'report', '', n => `aide ${n}`)).not.toMatch(inner)
      expect(shown[0]).toContain(resultLabel(task, members[0]!))
    }
  })
})

describe('the one exit', () => {
  it('commits a terminal state only after a keyed close was delivered', () => {
    const told = job([found('a', { told: true })], { close: { key: 't-1:a', covers: ['a'], phase: 'delivered', draft: 'Done', calls: 1 } })
    expect(closeJob(told, 'delivered', 'Done')).toBe('delivered')
    expect(told).toMatchObject({ state: 'done', log: [{ line: 'Done' }] })
    for (const members of [[found('a')], [part('a', 'working'), found('b', { told: true })], [part('a', 'done', { unfinished: true })], [part('a', 'waiting', { result: 'Which pier?' }), found('b', { told: true })]]) {
      const task = job(members, { close: { key: 't-1:a', covers: ['a'], phase: 'delivered', draft: 'Done', calls: 1 } })
      expect(closeJob(task, 'delivered', 'Done')).toBe('failed')
      expect(task.state).toBe('failed')
      expect(task.log.at(-1)!.line).toBe('Done')
    }
    const plain = job([], { state: 'running' })
    expect(closeJob(plain, 'delivered', 'Done')).toBe('delivered')
    expect(plain.state).toBe('waiting')
    const stopped = job([part('a', 'working')])
    expect(closeJob(stopped, 'stopped', 'Stopped by you')).toBe('stopped')
    expect(stopped.state).toBe('stopped')
  })
})

describe('a job passed over by the next message', () => {
  it('keeps its untold parts: the asking part ends as stopped, the question and open cards are dropped, running parts work on, and the job waits for its result', () => {
    const card = { id: 'a-1', words: 'Book the 9 o\'clock boat?', host: 'boats.example', url: 'https://boats.example/book', at: AT }
    const task = job([part('a', 'waiting', { result: 'Which pier?' }), part('b', 'working'), found('c', { told: true })], { question: 'Morning or evening?', approvals: [{ ...card }, { ...card, id: 'a-2', answer: 'approve' }] })
    expect(setAside(task, 'Set aside')).toBe(true)
    expect(task).toMatchObject({ state: 'waiting', awaitingEmployees: true, approvals: [{ answer: 'decline', settled: true }, { answer: 'approve' }] })
    expect(task.question).toBeUndefined()
    expect(task.team!.members.map(partFact)).toMatchObject([{ as: 'ended', reason: 'stopped' }, { as: 'running' }, { as: 'found' }])
    expect(jobState(task)).toBe('running')
    Object.assign(task.team!.members[1]!, { state: 'done', unfinished: true })
    expect(resultOwed(task)).toBe(true)
    expect(toldBy(task)).toEqual(['a', 'b'])
  })

  it('leaves a job with no part, or with every part told, to be replaced', () => {
    for (const task of [job([], { question: 'Morning or evening?' }), job([found('a', { told: true })], { question: 'Morning or evening?' })]) {
      expect(setAside(task, 'Set aside')).toBe(false)
      expect(task.question).toBe('Morning or evening?')
      expect(task.log).toEqual([])
    }
  })
})

describe('the facts handed to the result step', () => {
  it('an ended part carries its reason and that nobody works on it, and the last line says nothing is running and nothing more will arrive', () => {
    const task = job([part('a', 'done', { unfinished: true, ended: 'timed-out' }), part('b', 'failed', { result: 'Failed: page gone', ended: 'error' }), found('c')])
    const card = readCard(continuationPrompt(task, 'report'))
    expect(card.parts.map(one => [one.who, one.state])).toEqual([['mate a', 'ended:timed-out'], ['mate b', 'ended:error'], ['mate c', 'done']])
    expect(card.fact).toBe('No part is running; nothing more will arrive. Promise no later result; a part that ended without a result gets a row saying so plainly. Of the 3 parts: handed something back 1 (mate c), ended without a result 2 (mate a; mate b). A sentence about all of them keeps to these counts.')
    expect(card.fact).toBe(resultFacts(task))
    const states = continuationPrompt(task, 'report').split('\n').filter(line => line.startsWith('- ')).map(line => line.slice(line.indexOf(' [') + 2, line.lastIndexOf(']')))
    expect(states[0]).toMatch(NOBODY)
    expect(states[1]).toMatch(NOBODY)
    expect(states[2]).toBe('done')
  })

  it('a part at work is named in the last line as still running, and only then is a later result promised', () => {
    const task = job([part('a', 'working', { title: 'Ulleung' }), found('b')])
    const card = readCard(continuationPrompt(task, 'report'))
    expect(card.parts.map(one => one.state)).toEqual(['working', 'done'])
    expect(card.fact).toBe('Still running: mate a (Ulleung). Each gets its row and one plain sentence that it is coming; this same message is written again, whole, when they end. Of the 2 parts: handed something back 1 (mate b), at work 1 (mate a (Ulleung)). A sentence about all of them keeps to these counts.')
    expect(continuationPrompt(task, 'report')).not.toContain('nothing more will arrive')
    expect(continuationPrompt(job([part('a', 'done', { unfinished: true })]), 'report')).not.toMatch(/Still running|is coming/)
  })

  it('a part waiting on the person is never counted as running, and with nothing at work no result is promised', () => {
    const task = job([part('a', 'waiting', { title: 'Ulleung', result: 'Which date?' }), found('b')])
    const fact = resultFacts(task)
    expect(fact).not.toMatch(/Still running|is coming|is posted/)
    expect(fact).toMatch(/^No part is running; nothing more will arrive by itself\./)
    expect(fact).toContain("Not running, waiting on the person's answer: mate a (Ulleung).")
    expect(readCard(continuationPrompt(task, 'report')).fact).toBe(fact)
  })

  it('the result step is given how many parts ended which way, each with its names, when they did not all end alike, and no such line when every part has something', () => {
    const none = part('b', 'done', { handBack: { items: [], status: 'nothing' } }), cut = part('c', 'done', { unfinished: true, ended: 'timed-out' }), halted = part('d', 'released', { ended: 'stopped', result: 'Half a list' })
    const fact = resultFacts(job([found('a'), none, cut, halted]))
    expect(fact).toContain('Of the 4 parts: handed something back 1 (mate a), found nothing 1 (mate b), ended without a result 1 (mate c), stopped 1 (mate d). A sentence about all of them keeps to these counts.')
    expect(resultFacts(job([found('a'), found('b'), found('c')]))).not.toContain('Of the 3 parts')
    expect(resultFacts(job([found('a')]))).not.toContain('Of the')
    expect(continuationPrompt(job([found('a'), none, cut, halted]), 'report')).toContain(fact)
  })

  it('a part that was stopped never reads as ended or finished, and one that handed part of the ask back never reads as stopped', () => {
    const halted = part('a', 'released', { ended: 'stopped', result: 'Half a list' }), some = found('b', { handBack: { items: [{ text: 'First boat 07:10', sources: ['https://ferry.example/a'] }], status: 'partial' } })
    expect(fateTag(halted)).toBe('stopped before it finished, with nothing handed back; nobody is working on it')
    expect(fateTag(halted)).not.toMatch(/ended|done/)
    expect(fateTag(some)).toBe('handed back part of what was asked; nobody is working on it')
    expect(fateTag(some)).not.toMatch(/ended|stopped/)
    expect(jobFacts([job([halted, some], { state: 'done' })], 'lead', new Date(AT))).toContain('mate a [stopped before it finished, with nothing handed back; nobody is working on it]')
  })

  it('a part the person had taken off is named to the result step as off, with no row and no word; one that another part was started for in the same change is not', () => {
    const gone = part('b', 'working', { title: 'Jeju', result: 'Half a list' }), swapped = part('c', 'working', { title: 'Geoje' }), LATER = '2026-11-16T02:00:00.000Z', SWAP = '2026-11-16T03:00:00.000Z'
    const task = job([found('a', { title: 'Ulleung' }), gone, swapped, found('d', { title: 'Tongyeong', hiredAt: SWAP })])
    expect(resultFacts(task)).not.toContain('Taken off')
    takeOff([gone], LATER)
    takeOff([swapped], SWAP)
    const fact = resultFacts(task)
    expect(fact).toContain("Taken off at the person's word: mate b (Jeju). It has no row, and the message says nothing of it.")
    expect(fact).not.toContain('Half a list')
    expect(continuationPrompt(task, 'report')).not.toContain('Geoje')
    expect(readCard(continuationPrompt(task, 'report')).fact).toBe(fact)
  })

  it('with one part at work and one waiting on the person, only the one at work is promised', () => {
    const fact = resultFacts(job([part('a', 'working', { title: 'Ulleung' }), part('b', 'waiting', { title: 'Jeju', result: 'Which hotel?' }), found('c')]))
    expect(fact).toMatch(/^Still running: mate a \(Ulleung\)\./)
    expect(fact.slice(0, fact.indexOf('Not running'))).not.toContain('Jeju')
    expect(fact).toContain("waiting on the person's answer: mate b (Jeju).")
  })

  it('the result step is told, counted by code, what is short of the asked total, that the parts all ended alike, and which parts its message already holds', () => {
    const two = [{ text: 'First boat 07:10', sources: ['https://ferry.example/a'] }, { text: 'Last boat 18:40', sources: ['https://ferry.example/b'] }]
    const short = job([found('a', { want: 3, handBack: { items: two, status: 'partial' } }), found('b', { want: 2, handBack: { items: two, status: 'done' } }), part('c', 'working', { want: 2 })])
    expect(resultFacts(short)).toContain('Items asked for in all: 7; short of that so far: 1.')
    expect(resultFacts(short)).not.toContain('ended the same way')
    const whole = job([found('a', { want: 3, handBack: { items: two, status: 'partial' } }), found('b', { want: 2, handBack: { items: two, status: 'done' } })])
    expect(resultFacts(whole)).toContain('Items asked for in all: 5; short of that: 1.')
    const failed = job([part('a', 'done', { ended: 'timed-out', want: 2 }), part('b', 'done', { ended: 'timed-out', want: 2 }), part('c', 'done', { ended: 'timed-out', want: 2 })])
    expect(resultFacts(failed)).toContain('Every part ended the same way: it ran out of time: mate a; mate b; mate c. Your whole message is one sentence that says so; nothing follows it, no row and no table.')
    expect(resultFacts(failed)).toContain('Items asked for in all: 6; short of that: 6.')
    expect(resultFacts(job([part('a', 'done', { ended: 'timed-out' }), part('b', 'done', { ended: 'error' })]))).not.toContain('ended the same way')
    expect(resultFacts(job([part('a', 'done', { ended: 'timed-out' })]))).not.toContain('ended the same way')
    const again = job([found('a', { told: true }), found('b')])
    expect(resultFacts(again)).toContain('They read this message alone, as the first result they get: write it whole, every part, with no word about an earlier one.')
    expect(readCard(continuationPrompt(again, 'report')).parts.map(one => one.state)).toEqual(['done', 'done'])
    expect(resultFacts(job([found('a'), found('b')]))).not.toContain('They read this message alone')
    for (const task of [again, failed, whole]) expect(resultFacts(task)).not.toMatch(/button|on the screen/)
  })

  it('no fact text holds Hangul, and the instruction promises a later result nowhere by itself', () => {
    const prompt = continuationPrompt(job([part('a', 'done', { unfinished: true })], { goal: 'Ferry times' }), 'report')
    expect(prompt.replace(/Ferry times[^\n]*/g, '')).not.toMatch(/[가-힣]/)
    expect(prompt.split('\n')[0]).not.toMatch(/coming|running/)
  })
})

describe('the lead\'s own context lists this chat\'s jobs from the ledger', () => {
  it('a running job is listed with each part\'s state; with none running that is said as a fact beside the last ended jobs and how each part ended', () => {
    const live = job([part('a', 'working'), part('b', 'done', { unfinished: true, ended: 'timed-out' })])
    expect(jobFacts([live], 'lead', NOW)).toBe([
      'Work handed out in this chat, from live state:',
      '- "Ferry times to the three islands, one per mate" [still running]: mate a [still working]; mate b [ended without a result: it ran out of time; nobody is working on it]',
    ].join('\n'))
    const ended = job([found('a', { state: 'released' }), part('b', 'released', { unfinished: true })], { state: 'done' })
    expect(jobFacts([ended], 'lead', NOW)).toBe([
      'Work handed out in this chat, from live state:',
      '- "Ferry times to the three islands, one per mate" [finished, its result is already in this chat; nobody is working on it]: mate a [done]; mate b [ended without a result: it finished empty-handed; nobody is working on it]',
    ].join('\n'))
  })

  it('a part at work shows the step it is on from live state, and a part that ended shows none', () => {
    const live = job([part('a', 'working'), part('b', 'done', { unfinished: true, ended: 'timed-out' })])
    const doing = (task: string, id: string): string | undefined => `${task}/${id}` === `${live.id}/a` || id === 'b' ? 'read_page: harbor.example/ferry' : undefined
    expect(jobFacts([live], 'lead', NOW, doing).split('\n')[1]).toBe('- "Ferry times to the three islands, one per mate" [still running]: mate a [still working, now on "read_page: harbor.example/ferry"]; mate b [ended without a result: it ran out of time; nobody is working on it]')
  })

  it('another chat\'s jobs, jobs without parts and jobs that ended over a day ago are left out, and at most three ended ones are listed', () => {
    const none = ''
    const own = found('a', { own: true, title: 'Run the tide script in /srv/har…' })
    expect(jobFacts([job([own])], 'lead', NOW, undefined, 'lead')).toContain('your own work [')
    expect(jobFacts([job([own])], 'lead', NOW, undefined, 'lead')).not.toContain('/srv/har')
    expect(jobFacts([], 'lead', NOW)).toBe(none)
    expect(jobFacts([job([found('a')], { botId: 'other' }), job([], { state: 'done' })], 'lead', NOW)).toBe(none)
    expect(jobFacts([job([found('a')], { state: 'done', updatedAt: '2026-12-09T01:00:00.000Z' })], 'lead', NOW)).toBe(none)
    const many = Array.from({ length: 5 }, (_, i) => job([found('a')], { id: `t-${i}`, state: 'done', updatedAt: `2026-12-11T01:2${i}:00.000Z` }))
    expect(jobFacts(many, 'lead', NOW).split('\n').filter(line => line.startsWith('- '))).toHaveLength(3)
  })

  it('the result names each row for the table: by name alone when every share is the same, with the part when they differ, the asked bot\'s own share under its own name; the bot reading its open work sees its own share as its own', () => {
    const own = (title: string): TeamMember => found('a', { botId: undefined, role: UNNAMED, self: 'Sol', title }), mate = (title: string): TeamMember => found('b', { role: 'Dam', title }), helper = found('c', { botId: undefined, role: UNNAMED, title: 'east pier' })
    const rows = (members: TeamMember[]): string => continuationPrompt(job(members), 'report').split('\n')[1]!
    expect(rows([own('one walk'), mate('one walk')])).toBe('Rows, each one\'s first cell as written here: Sol; Dam.')
    expect(rows([own('north pier'), mate('west pier'), helper])).toBe('Rows, each one\'s first cell as written here: Sol (north pier); Dam (west pier); east pier.')
    const spare = (id: string, title: string): TeamMember => found(id, { botId: undefined, role: UNNAMED, title })
    expect(rows([spare('c', 'tide table'), spare('d', 'ferry times')]), 'a helper the person never named is told by what it covers').toBe('Rows, each one\'s first cell as written here: tide table; ferry times.')
    expect(rows([spare('c', 'tide table'), spare('d', 'tide table')]), 'helpers given the same thing keep their numbers').toBe('Rows, each one\'s first cell as written here: helper 1 (tide table); helper 2 (tide table).')
    expect(rows([{ ...mate('Dam and its fish market, prices, how to get there'), botId: 'b1' }, own('north pier')]), 'a name the label already says stands alone, not with the brief behind it').toBe('Rows, each one\'s first cell as written here: Dam; Sol (north pier).')
    expect(rows([{ ...mate('ferry prices for the northern islands'), brief: 'ferry prices for the northern islands and a plan by day' }, own('north pier')]), 'a label cut from a longer task heads no row').toBe('Rows, each one\'s first cell as written here: Dam; Sol (north pier).')
    expect(rows([{ ...mate('ferry prices'), brief: 'ferry prices for the northern islands and a plan by day, with the source of each' }, own('north pier')]), 'a whole label stays, whatever its brief goes on to say').toBe('Rows, each one\'s first cell as written here: Dam (ferry prices); Sol (north pier).')
    expect(rows([{ ...mate('find the ferry prices and write a plan by day'), made: true as const }, own('north pier')]), 'a bot made for a part of a job is named for its subject, so its row is its name and not the order it was given').toMatch(/here: Dam; /)
    expect(rows([mate('west pier')])).toMatch(/^The app wrote this/)
    const live = [job([{ ...own('one walk'), state: 'working' }, { ...mate('one walk'), state: 'working' }])]
    expect(jobFacts(live, 'lead', NOW, undefined, 'lead')).toMatch(/\]: you \(one walk\) \[.+; Dam \(one walk\)/)
    expect(jobFacts(live, 'lead', NOW, undefined, 'bot-b')).toMatch(/\]: Sol \(one walk\) \[.+; you \(one walk\)/)
  })
})

describe('tasks stored before the ledger still load and read as their closest state', () => {
  const stored = async (name: string): Promise<DelegatedTask[]> => {
    const root = await tmpVaultRoot('engram-ledger'), paths = { cache: join(root, '.engram') } as unknown as VaultPaths
    await mkdir(paths.cache, { recursive: true })
    await copyFile(fileURLToPath(new URL(`fixtures/${name}`, import.meta.url)), join(paths.cache, 'tasks.json'))
    return listTasks(paths)
  }

  it('the job whose parts ended without a result reads as delivered, with both parts ended and nobody working', async () => {
    const tasks = await stored('tasks-eo63-aside.json')
    expect(tasks.map(jobState)).toEqual(['delivered', 'delivered'])
    const [handed] = tasks
    expect(jobParts(handed!).map(m => [m.told, m.ended, partFact(m)])).toMatchObject([[undefined, undefined, { as: 'ended', reason: 'no-result' }], [undefined, undefined, { as: 'ended', reason: 'no-result' }]])
    const facts = jobFacts(tasks, handed!.botId, new Date(Date.parse(handed!.updatedAt) + 150_000))
    expect(facts).not.toMatch(/still (running|working)/)
    expect(facts.match(/ended without a result: it finished empty-handed; nobody is working on it/g)).toHaveLength(2)
  })

  it('the job that was told at the due and again at the end reads as delivered, its parts that handed back no item read as nothing found, and no part is claimed told from the older flags', async () => {
    const tasks = await stored('tasks-eo63-a2a.json')
    expect(tasks.map(jobState)).toEqual(['delivered', 'delivered'])
    expect(jobParts(tasks[0]!).map(m => partFact(m).as)).toMatchObject(['nothing', 'nothing'])
    expect([tasks[0]!.team!.lateTold, tasks[0]!.team!.lateDone, jobParts(tasks[0]!).some(m => m.told)]).toEqual([undefined, undefined, false])
  })

  it('such a job found open at launch owes its closing result when its teammates\' requests are gone, with those parts said as lost, and is left alone while the requests still wait', async () => {
    const [handed] = await stored('tasks-eo63-aside.json')
    const open: DelegatedTask = { ...handed!, state: 'running', team: { ...handed!.team!, members: handed!.team!.members.map(m => { const open: TeamMember = { ...m, state: 'hired' }; delete open.unfinished; delete open.finishedAt; return open }) }, record: { done: [], resumes: 2 } }
    const kept = structuredClone(open), at = new Date(Date.parse(handed!.updatedAt) + 60_000)
    expect(restartJob(kept, at)).toBe('leave')
    expect([kept.state, jobState(kept), kept.record?.resumes]).toEqual(['waiting', 'running', 2])
    expect(jobParts(kept).map(m => [m.state, m.sessionKey, m.peer?.inbox])).toEqual(jobParts(kept).map(m => ['hired', '', `peer:${kept.id}:${m.id}`]))
    expect(restartJob(open, at, [open], () => 'end')).toBe('report')
    expect(jobState(open)).toBe('reporting')
    expect(resultOwed(open)).toBe(true)
    expect(jobParts(open).map(partFact)).toMatchObject([{ as: 'ended', reason: 'error' }, { as: 'ended', reason: 'error' }])
    expect(jobParts(open).map(m => m.result)).toEqual(['Failed: the request was lost when the app restarted.', 'Failed: the request was lost when the app restarted.'])
  })

  it('a request lost at the restart still brings home every file saved for it, over each run of it and each of its parts, but none of a part that was taken off', async () => {
    const [handed] = await stored('tasks-eo63-aside.json')
    const card = (name: string): { name: string; href: string } => ({ name, href: `id-${name}` })
    const open: DelegatedTask = { ...handed!, state: 'running', team: { ...handed!.team!, members: handed!.team!.members.map(m => { const open: TeamMember = { ...m, state: 'hired' }; delete open.unfinished; delete open.finishedAt; return open }) } }
    const [first, second] = jobParts(open), from = (part: string): NonNullable<DelegatedTask['from']> => ({ botId: open.botId, job: open.id, part, hop: 1, root: open.id, path: [open.botId] })
    const once = job([part('m1', 'released', { cards: [card('tide.csv')] }), part('m2', 'released', { cards: [card('dropped.csv')], review: { ok: false, note: TAKEN_OFF } })], { id: 'once', state: 'stopped', from: from(first!.id), saved: [card('pier.png'), card('tide.csv')] })
    const again = job([part('m1', 'working', { cards: [card('ferry.txt')] })], { id: 'again', state: 'waiting', from: from(first!.id) })
    restartJob(open, new Date(Date.parse(handed!.updatedAt) + 60_000), [open, once, again], () => 'end')
    expect([first, second].map(m => m!.cards!.map(one => one.name))).toEqual([['tide.csv', 'pier.png', 'ferry.txt'], []])
    expect(teamFiles(open).map(one => one.name)).toEqual(['tide.csv', 'pier.png', 'ferry.txt'])
  })
})

describe('a part put back to work', () => {
  const ENDED_PARTS: Record<string, Partial<TeamMember>> = {
    'told it found something': { state: 'done', result: 'Ferry leaves at 9', sources: ['https://ferry.example/times'], handBack: { items: [{ text: 'Ferry leaves at 9', sources: ['https://ferry.example/times'] }], status: 'done' }, finishedAt: AT, told: true },
    'told it had no answer': { state: 'failed', ended: 'no-result', result: 'Failed: no answer', finishedAt: AT, told: true },
    'told it ran out of time': { state: 'done', unfinished: true, ended: 'timed-out', finishedAt: AT, told: true },
    'told it was turned down': { state: 'done', result: 'Ferry leaves at 9', review: { ok: false, note: 'wrong pier' }, cards: [{ name: 'times.md', href: 'file://times.md' }], finishedAt: AT, told: true },
  }
  for (const [name, ending] of Object.entries(ENDED_PARTS)) it(`${name}: it reads as running with no mark of its old ending, and what it brings next is owed the result again, whole`, () => {
    const m = part('a', 'working', ending)
    const task = job([m, found('b', { told: true })])
    expect(resultOwed(task)).toBe(false)
    backToWork(task, m, 'working')
    expect(m).toEqual(part('a', 'working'))
    expect(partFact(m)).toMatchObject({ as: 'running' })
    Object.assign(m, { state: 'done', result: 'Ferry leaves at 10', finishedAt: AT })
    expect(resultOwed(task)).toBe(true)
    expect(toldBy(task)).toEqual(['a'])
    expect(readCard(continuationPrompt(task, 'report')).parts).toHaveLength(2)
  })
})

describe('a job whose part goes back to work is open again', () => {
  const friendAsk = (more: Partial<TeamMember> = {}): TeamMember => part('f', 'failed', { friend: 'pal-1', ended: 'no-result', result: 'Failed: no answer', finishedAt: AT, told: true, ...more })
  const WAYS: Record<string, { members: () => TeamMember[]; put: (task: DelegatedTask) => void }> = {
    'a friend ask sent again': { members: () => [found('a', { told: true }), friendAsk()], put: task => reopenFriendPart(task, 'f') },
    'a part sent back to look again': { members: () => [found('a', { told: true }), found('b', { told: true })], put: task => backToWork(task, task.team!.members[1]!, 'hired') },
  }
  for (const [way, { members, put }] of Object.entries(WAYS)) for (const ended of ['done', 'failed', 'stopped'] as const) it(`${way} in a job that had ${ended}: ${ended === 'stopped' ? 'late work is ignored' : 'the result is owed again, whole, with only the renewed part new'}`, () => {
    const task = job(members(), { state: ended, finishedAt: AT })
    put(task)
    const back = task.team!.members[1]!
    if (ended === 'stopped') {
      expect(task.state).toBe('stopped')
      expect(jobState(task)).toBe('stopped')
      expect(resultOwed(task)).toBe(false)
      return
    }
    expect([task.state, task.awaitingEmployees, task.finishedAt]).toEqual(['waiting', true, undefined])
    expect([jobState(task), jobOpen(task), partFact(back)]).toMatchObject(['running', true, { as: 'running' }])
    expect(jobFacts([task], 'lead', new Date(AT))).not.toContain('nobody is working')
    Object.assign(back, { state: 'done', result: 'Last boat 18:40', finishedAt: AT })
    expect(resultOwed(task)).toBe(true)
    expect(toldBy(task)).toEqual([back.id])
    expect(task.team!.members.map(m => m.told)).toEqual([true, undefined])
  })

  it('a part put back to work in a job still open leaves the job as it was', () => {
    const task = job([found('a', { told: true }), found('b', { told: true })], { state: 'running' })
    backToWork(task, task.team!.members[1]!, 'hired')
    expect([task.state, task.awaitingEmployees]).toEqual(['running', undefined])
  })

  it('a friend ask sent again after its job was delivered owes the result again with only itself new once its answer lands', () => {
    const task = job([found('a'), friendAsk({ told: undefined })], { state: 'done', finishedAt: AT })
    reopenFriendPart(task, 'f')
    expect(friendLanded(task, 'f', { answer: 'Open till nine' }, AT)).toBe('late')
    expect(toldBy(task)).toEqual(['f'])
    expect(task.team!.members.map(m => m.told)).toEqual([true, undefined])
  })
})

describe('every state says plainly whether anyone is still on it', () => {
  const parts = [
    part('a', 'working'),
    part('b', 'waiting', { result: 'Which pier?' }),
    found('c'),
    found('d', { state: 'released', handBack: { items: [{ text: 'Last boat 18:40', sources: ['https://ferry.example/d'] }], status: 'partial' } }),
    part('e', 'done', { handBack: { items: [], status: 'nothing' } }),
    part('f', 'released', { unfinished: true }),
    part('g', 'failed', { ended: 'stopped' }),
  ]

  it('each part is still working, waiting on the person, done, or ended with part of the ask, nothing or no result and nobody on it, the same in the lead\'s job lines and the result card', () => {
    expect(parts.map(fateTag)).toEqual([
      'still working',
      'waiting on the person',
      'done',
      'handed back part of what was asked; nobody is working on it',
      'found nothing; nobody is working on it',
      'ended without a result: it finished empty-handed; nobody is working on it',
      'stopped before it finished, with nothing handed back; nobody is working on it',
    ])
    const task = job(parts, { state: 'done' }), facts = jobFacts([task], 'lead', NOW), card = continuationPrompt(task, 'report')
    for (const m of parts.slice(1)) {
      expect(facts).toContain(`${partLabel(task, m)} [${fateTag(m)}]`)
      expect(card).toContain(`- ${partLabel(task, m)} [${fateTag(m)}]`)
    }
    expect(`${facts}\n${card}`).not.toMatch(/\[(?:working|asking|partial|nothing|found|delivered|released)[\],]/)
  })

  it('a job that is over says nobody is on it whatever way it ended, and only a job with a part at work says it is running', () => {
    const over = { done: 'finished, its result is already in this chat', failed: 'ended without its result', stopped: 'stopped' } as const
    for (const [state, words] of Object.entries(over)) {
      const line = jobFacts([job([found('a', { state: 'released' })], { state: state as DelegatedTask['state'] })], 'lead', NOW).split('\n').at(-1)!
      expect(line).toContain(`[${words}; nobody is working on it]: mate a [done]`)
    }
    expect(jobFacts([job([part('a', 'working')])], 'lead', NOW)).toContain('[still running]: mate a [still working]')
    expect(jobFacts([job([found('a')])], 'lead', NOW)).toContain('[every part has ended; its one result is being written]')
  })
})

describe('a room has one open job, looked up by the room and not by the bot', () => {
  it('a group speaker is told the room\'s job, whichever member handed it out, and never its own jobs from another room', () => {
    const inGroup = job([part('a', 'working')], { id: 't-group', botId: 'owner', room: 'group-1' })
    const elsewhere = job([part('b', 'working', { role: 'mate elsewhere' })], { id: 't-own', botId: 'speaker' })
    const seen = jobFacts([inGroup, elsewhere], 'group-1', NOW)
    expect(seen).toContain('mate a [still working]')
    expect(seen).not.toContain('mate elsewhere')
    expect(jobFacts([inGroup, elsewhere], 'speaker', NOW)).toContain('mate elsewhere [still working]')
    expect(jobFacts([inGroup, elsewhere], 'speaker', NOW)).not.toContain('mate a ')
  })

  it('the open job of a room is the one whose result still owes a part: not a turn without parts, an ended job, a job fully told, or work done for another bot', () => {
    const open = job([part('a', 'working')], { id: 't-open' })
    const turnOnly = job([], { id: 't-turn', state: 'running' })
    const told = job([found('a', { told: true })], { id: 't-told' })
    const ended = job([part('a', 'working')], { id: 't-ended', state: 'stopped' })
    const forPeer = job([part('a', 'working')], { id: 't-peer', from: { botId: 'x', job: 'j', part: 'p', hop: 1, root: 'j', path: ['x'] } })
    const other = job([part('a', 'working')], { id: 't-other', room: 'group-1' })
    expect(openJobOf([turnOnly, told, ended, forPeer, other, open], 'lead')?.id).toBe('t-open')
    expect(openJobOf([turnOnly, told, ended, forPeer, other], 'lead')).toBeUndefined()
    expect(openJobOf([open, other], 'group-1')?.id).toBe('t-other')
    expect(openJobOf([job([found('a', { told: true }), part('b', 'working')], { id: 't-half' })], 'lead')?.id).toBe('t-half')
  })

  it('a room\'s open jobs are listed newest first, and the open job is the newest of them', () => {
    const older = job([part('a', 'working')], { id: 't-older', createdAt: '2026-12-20T09:00:00.000Z' }), newer = job([part('a', 'working')], { id: 't-newer', createdAt: '2026-12-20T09:05:00.000Z' })
    expect(openJobsOf([older, newer], 'lead').map(one => one.id)).toEqual(['t-newer', 't-older'])
    expect(openJobOf([older, newer], 'lead')?.id).toBe('t-newer')
  })

  it('a line told to every part is on the ask card once, and the result step gets the lines counted by code, each to be answered or said not to have been checked', () => {
    const quiet = job([found('a')])
    expect(resultFacts(quiet)).not.toContain('Conditions')
    const one = job([found('a'), part('b', 'working')])
    one.team!.told = ['only boats that take bicycles']
    expect(askCard(one.team)).toBe('Ferry times to the three islands, one per mate\nonly boats that take bicycles')
    expect(resultFacts(one)).toContain('Conditions the person added while the job ran: 1: "only boats that take bicycles". The result answers each one from what was found, or says plainly that it could not be checked.')
    const shown = continuationPrompt(one, 'report'), card = shown.slice(shown.indexOf('Ask card:'))
    expect(card.split('only boats that take bicycles')).toHaveLength(2)
    expect(shown.slice(0, shown.indexOf('Ask card:'))).toContain('Conditions the person added while the job ran: 1: "only boats that take bicycles".')
    const two = job([found('a')])
    two.team!.told = ['only boats that take bicycles', 'back before dark']
    two.team!.ask = 'Ferry times to the three islands, back before dark'
    expect(resultFacts(two)).toContain('Conditions the person added while the job ran: 2: "only boats that take bicycles"; "back before dark".')
    expect(askCard(two.team)).toBe('Ferry times to the three islands, back before dark\nonly boats that take bicycles')
    expect(jobBoard(two)).toContain('Ask card: Ferry times to the three islands, back before dark\nonly boats that take bicycles')
  })
})

describe('the job board a part works from', () => {
  const harbor = found('a', { title: 'harbor timetable', handBack: { items: [{ text: 'First boat 07:10 from the east pier, every forty minutes until the last one at dusk', sources: ['https://ferry.example/a', 'tide notes'] }, { text: 'Winter sailings stop on Mondays', sources: ['https://ferry.example/a'] }], status: 'done' } })
  const fares = part('b', 'working', { title: 'fares' }), helper = part('c', 'hired', { role: UNNAMED, botId: undefined as never, title: 'cabins' })
  delete (helper as Partial<TeamMember>).botId
  const board = job([harbor, fares, helper])

  it('lists the ask card and every other part with who has it, its label, its state and what it handed back, and never the reader\'s own part', () => {
    expect(jobBoard(board, 'b')).toBe([
      'The job board, from live state:',
      'Ask card: Ferry times to the three islands, one per mate',
      'The other parts, each theirs to cover:',
      '- mate a (harbor timetable) [done]: First boat 07:10 from the east pier, every forty minutes unt… | Winter sailings stop on Mondays | sources: [ferry.example](https://ferry.example/a), tide notes',
      '- helper 1 (cabins) [still working]',
    ].join('\n'))
    expect(jobBoard(board, 'a')).not.toContain('harbor timetable')
    expect(jobBoard(board, 'a')).toContain('- mate b (fares) [still working]')
  })

  it('a part that starts after a mate with the same label has handed back reads on the board that the mate\'s pick is taken, and a part with another label does not', () => {
    const picked = found('a', { title: 'one snack each', handBack: { items: [{ text: 'Honey cookies', sources: ['https://snack.example/a'] }], status: 'done' } })
    const late = part('b', 'hired', { title: ' One Snack Each' }), other = part('c', 'hired', { title: 'drinks' }), empty = part('d', 'working', { title: 'one snack each' })
    const shared = job([picked, late, other, empty])
    expect(jobBoard(shared, 'b').split('\n').slice(3)).toEqual([`- mate a (one snack each) [done]: Honey cookies | sources: [snack.example](https://snack.example/a) ${SAME_ASK}`, '- mate c (drinks) [still working]', '- mate d (one snack each) [still working]'])
    expect(jobBoard(shared, 'c')).not.toContain(SAME_ASK)
    expect(jobBoard(shared)).not.toContain(SAME_ASK)
  })

  it('a speaker reads that its own share at work has no pick or result yet, and of another\'s share at work nothing more', () => {
    const room = job([part('a', 'working', { title: 'one snack each' }), part('b', 'working', { title: 'one snack each' })], { room: 'g-1' })
    expect(jobFacts([room], 'g-1', NOW, undefined, 'bot-a').split('\n')[1]).toContain('you (one snack each) [still working, it has no pick or result yet]; mate b (one snack each) [still working]')
    expect(jobFacts([room], 'g-1', NOW).split('\n')[1]).not.toContain('no pick')
  })

  it('carries no id, session key or path of any part', () => {
    const text = [jobBoard(board), landedLine(board, harbor, fares), jobFacts([board], 'lead', NOW)].join('\n')
    for (const m of board.team!.members) { expect(text).not.toContain(m.sessionKey); if (m.botId) expect(text).not.toContain(m.botId) }
    expect(text).not.toContain(board.id)
    expect(text).not.toMatch(/(?:^|[\s"(])(?:\/|~\/|[A-Za-z]:\\)[\w.-]+\//m)
  })

  it('a landed part is one line: who, the label, the first words of its items and their sources', () => {
    expect(landedLine(board, harbor, fares)).toBe('Landed on the job board: mate a (harbor timetable): First boat 07:10 from the east pier, every forty minutes unt… | Winter sailings stop on Mondays | sources: [ferry.example](https://ferry.example/a), tide notes')
    expect(landedLine(board, harbor, fares).split('\n')).toHaveLength(1)
    expect(landedLine(board, harbor, { ...fares, title: ` ${harbor.title!.toUpperCase()}` })).toBe(`${landedLine(board, harbor, fares)}\n${SAME_ASK}`)
    expect(landedLine(board, { ...harbor, title: '' }, { ...fares, title: '' })).not.toContain(SAME_ASK)
  })

  it('a mate asked for the same list reads every item the landed part handed back, on its line and on its board; any other part reads the first four', () => {
    const shops = ['Alder Books', 'Birch Records', 'Cedar Prints', 'Dune Toys', 'Elm Bikes', 'Fern Tea'].map(name => ({ text: `${name}: open on Sundays`, sources: [] }))
    const first = part('a', 'done', { title: 'six shops open on Sunday', handBack: { items: shops, status: 'done' } }), mate = part('b', 'working', { title: 'six shops open on Sunday' }), other = part('c', 'working', { title: 'parking near the market' })
    const listed = job([first, mate, other])
    expect(landedLine(listed, first, mate).split('\n')[0]).toBe(`Landed on the job board: mate a (six shops open on Sunday): ${shops.map(item => item.text).join(' | ')}`)
    expect(landedLine(listed, first, other)).toBe(`Landed on the job board: mate a (six shops open on Sunday): ${shops.slice(0, 4).map(item => item.text).join(' | ')}`)
    expect(jobBoard(listed, 'b')).toContain('Fern Tea')
    expect(jobBoard(listed, 'c')).not.toContain('Elm Bikes')
  })

  it('two parts whose labels differ only in a number were asked for the same: the mate reads the whole list and the word not to hand the same pick back, and a label with other words does not', () => {
    const cafes = ['Ash', 'Bay', 'Cove', 'Dell', 'Eave'].map(name => ({ text: `${name} Cafe: open late`, sources: [] }))
    const first = part('a', 'done', { title: 'late cafes 1-5 (bot 1)', handBack: { items: cafes, status: 'done' } }), mate = part('b', 'working', { title: 'late cafes 6-10 (bot 2)' }), other = part('c', 'working', { title: 'late bakeries 6-10 (bot 2)' })
    const listed = job([first, mate, other])
    expect(landedLine(listed, first, mate)).toContain(SAME_ASK)
    expect(landedLine(listed, first, mate)).toContain('Eave Cafe')
    expect(landedLine(listed, first, other)).not.toContain(SAME_ASK)
    expect(jobBoard(listed, 'b')).toContain(SAME_ASK)
    expect(jobBoard(listed, 'c')).not.toContain(SAME_ASK)
  })

  it('a page title with a bar in it stays one link inside one cell of the result table', () => {
    const page = 'https://garden.example/moss', other = 'https://moss.example/care'
    const line = continuationPrompt(job([found('a', { handBack: { status: 'done', items: [{ text: '이끼는 그늘에서 자라요', sources: [page, other], titles: { [page]: '이끼 키우기 | 물 주기 [초보]', [other]: '이끼|돌보기' } }] } })]), 'report')
    expect(line).toContain(`[1:[이끼 키우기 물 주기 초보](${page}), 2:[이끼 돌보기](${other})]`)
  })

  it('a source is a link the first time each part cites it and its number after that inside the part, so a part that cites a page another part cited first still holds its link', () => {
    const page = 'https://bakery.example/hours', menu = 'https://bakery.example/menu'
    const items = (texts: [string, string[]][]) => ({ handBack: { status: 'done' as const, items: texts.map(([text, sources]) => ({ text, sources })) } })
    const line = continuationPrompt(job([found('a', items([['빵집은 아침 7시에 열어요', [page]], ['소금빵은 9시에 나와요', [menu, page]]])), found('b', items([['월요일은 쉬어요', [page]]]))]), 'report')
    expect(line).toContain(`빵집은 아침 7시에 열어요[1:[bakery.example](${page})]\n소금빵은 9시에 나와요[2:[bakery.example](${menu}), 1]`)
    expect(line).toContain(`월요일은 쉬어요[1:[bakery.example](${page})]`)
  })

  it('parts that share one brief are each told the label that sets them apart, and a part whose brief says it all is told it once', () => {
    const shared = '봄 학기 개강 전에 시작하는 주 2회 저녁 강좌와 수강료를 알아봐 줘.'
    const asked = ['도예', '목공', '제과'].map(title => memberTask(part(title, 'hired', { title: `${title} 강좌`, brief: shared }), '세 가지 강좌 비교', undefined, NOW))
    asked.forEach((task, at) => expect(task).toContain(`Your part:\n${['도예', '목공', '제과'][at]} 강좌\n${shared}`))
    expect(new Set(asked).size).toBe(3)
    for (const title of ['목공 강좌', '목공 강좌 수강료 알아보기']) expect(memberTask(part('a', 'hired', { title, brief: '목공 강좌 수강료 알려줘' }), '강좌', undefined, NOW)).toContain('Your part:\n목공 강좌 수강료 알려줘\n')
  })

  it('a part\'s task holds the board after the whole ask, and a handed-over part holds the giver\'s result and the board', () => {
    const task = memberTask(fares, board.goal, undefined, NOW, {}, jobBoard(board, 'b'))
    expect(task.indexOf('The job board')).toBeGreaterThan(task.indexOf('The whole ask:'))
    expect(task).toContain('- mate a (harbor timetable) [done]')
    const next = part('d', 'hired', { brief: handoffBrief('cabin prices for those boats', 'mate a', 'First boat 07:10', 'harbor timetable'), givenBy: { task: board.id, part: 'a' } })
    const handed = memberTask(next, board.goal, undefined, NOW, {}, jobBoard(job([harbor, fares, next]), 'd'))
    expect(handed).toContain('First boat 07:10')
    expect(handed).toContain('- mate b (fares) [still working]')
    expect(handed).not.toContain('- mate d')
  })

  it('the lead and a group speaker see the same labels and findings under a job still open', () => {
    expect(jobFacts([board], 'lead', NOW).split('\n').slice(2)).toEqual(['  mate a (harbor timetable): First boat 07:10 from the east pier, every forty minutes unt… | Winter sailings stop on Mondays | sources: [ferry.example](https://ferry.example/a), tide notes', '  mate b (fares)', '  helper 1 (cabins)'])
  })
})

describe('why a part ended, and sending it again', () => {
  const peer = (id: string, more: Partial<TeamMember> = {}): TeamMember => part(id, 'working', { sessionKey: '', peer: { inbox: peerItemId('t-1', id) }, ...more })

  it('a reply with a reason code puts the code and the failing line on the part and in the lead\'s card, and a reply of nothing is found-nothing, never a failure', () => {
    const task = job([peer('a'), peer('b'), peer('c')])
    expect(peerLanded(task, 'a', { state: 'failed', cause: 'page-tool', line: 'the  browser\ncould not start' }, AT)).toBe('joined')
    expect(peerLanded(task, 'b', { state: 'nothing' }, AT)).toBe('joined')
    expect(peerLanded(task, 'c', { state: 'failed' }, AT)).toBe('joined')
    const [a, b, c] = task.team!.members as [TeamMember, TeamMember, TeamMember]
    expect(a).toMatchObject({ state: 'failed', ended: 'error', cause: 'page-tool', failing: 'the browser could not start' })
    expect([partCause(a), partCause(b), partCause(c)]).toEqual(['page-tool', undefined, 'other'])
    expect([partFact(b).as, partView(b), b.state]).toEqual(['nothing', 'partial', 'done'])
    expect(fateTag(a)).toBe('ended without a result: web pages could not be opened; nobody is working on it')
    expect(fateTag(c)).toBe('ended without a result: it hit an error; nobody is working on it')
    const card = continuationPrompt(task, 'report')
    expect(card).toContain('mate a [ended without a result: web pages could not be opened; nobody is working on it]')
    expect(card).toContain('What failed: the browser could not start')
    expect(card).toContain('mate b [found nothing; nobody is working on it]')
    expect(card).not.toContain('ended the same way')
  })

  it('parts that all ended for one reason code give the lead that as one fact, whatever way each ended', () => {
    const down = (id: string, more: Partial<TeamMember> = {}): TeamMember => part(id, 'failed', { ended: 'error', cause: 'page-tool', ...more })
    expect(resultFacts(job([down('a'), down('b'), down('c', { ended: 'no-result' }), down('d')]))).toContain('Every part ended the same way: web pages could not be opened: mate a; mate b; mate c; mate d. Your whole message is one sentence that says so; nothing follows it, no row and no table.')
    expect(resultFacts(job([down('a'), down('b', { cause: 'usage-limit' })]))).not.toContain('ended the same way')
    expect(resultFacts(job([down('a', { cause: 'sign-in' }), down('b', { cause: 'sign-in' })]))).toContain('ended the same way: the AI is signed out: mate a; mate b.')
  })

  it('a failed part goes back to work under a new request id once; the earlier reply coming home late changes nothing, and a second time is refused', () => {
    const task = job([peer('a'), found('b', { told: true })], { state: 'done' })
    peerLanded(task, 'a', { state: 'failed', cause: 'offline', line: 'no route' }, AT)
    expect(partRetry(task, task.team!.members[0]!)).toBe(true)
    expect(retryPart(task, 'b')).toEqual({ refused: 'not-failed' })
    expect(retryPart(task, 'a')).toEqual({ attempt: 1 })
    const again = task.team!.members[0]!
    expect(again).toMatchObject({ state: 'hired', peer: { inbox: peerItemId('t-1', 'a', 1) }, attempts: [{ by: 'mate a', ended: 'error' }] })
    expect([again.cause, again.failing, again.ended, again.result]).toEqual([undefined, undefined, undefined, undefined])
    expect(peerItemId('t-1', 'a', 1)).not.toBe(peerItemId('t-1', 'a'))
    expect([task.state, task.awaitingEmployees, jobOpen(task)]).toEqual(['waiting', true, true])
    const open = structuredClone(task)
    expect(peerLanded(task, 'a', { state: 'done', answer: 'Second boat 09:40' }, AT)).toBeUndefined()
    expect(task).toEqual(open)
    expect(peerLanded(task, 'a', { state: 'failed', attempt: 1 }, AT)).toBe('joined')
    expect(partRetry(task, task.team!.members[0]!)).toBe(false)
    expect(retryPart(task, 'a')).toEqual({ refused: RETRY_CAP })
    expect(retryPart(job([part('a', 'failed', { sessionKey: '', peer: { inbox: 'x' }, ended: 'error' })], { state: 'stopped' }), 'a')).toEqual({ refused: 'job-stopped' })
  })

  it('a request the teammate gave up on answers failed or nothing from its stored record, never stopped; only a request that was stopped answers stopped', () => {
    const ended = (more: Partial<DelegatedTask>): DelegatedTask => job([], { state: 'stopped', from: { botId: 'lead', job: 't-0', part: 'm1', hop: 1, root: 't-0', path: ['lead'] }, ...more })
    expect(requestEnd(ended({ gaveUp: { as: 'failed', cause: 'page-tool', line: 'no browser' } }))).toEqual({ state: 'failed', cause: 'page-tool', line: 'no browser' })
    expect(requestEnd(ended({ gaveUp: { as: 'nothing' } }))).toEqual({ state: 'nothing' })
    expect(requestEnd(ended({}))).toEqual({ state: 'stopped' })
    expect(requestEnd(ended({ state: 'failed', close: { key: 'k', covers: [], phase: 'delivered', calls: 1, fixedKind: 'usage' } }))).toEqual({ state: 'failed', cause: 'usage-limit' })
    expect(requestEnd(ended({ state: 'done' }))).toEqual({ state: 'done' })
    expect(requestEnd(ended({ state: 'waiting' }))).toBeUndefined()
  })
})
