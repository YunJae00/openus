import { expect, test, type ElectronApplication } from '@playwright/test'
import { loadBotMemory, PERSON_MEMORY, recordFacts } from 'core'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, settleAnimations, windowPng } from './navigation.js'
import { NO_ERROR, peerWorld, say } from './peer-world.js'

const SHOTS = join(fileURLToPath(new URL('../../../tmp/', import.meta.url)), 'shots/memory')
const TOLD = '반죽은 하룻밤 재운다', SHARED = '가게는 망원동에 있다', FIXED = '반죽은 이틀 밤 재운다'
let app: ElectronApplication | undefined
test.afterAll(async () => { await closeTestApp(app) })

test('the memory tab of a bot\'s panel lists what it remembers, a line is rewritten and deleted there, the history shows each change with who made it, and an undo brings a deleted line back', async () => {
  const world = await peerWorld('e2e-bot-memory', ['제빵사'], {
    제빵사: [[{ tool: 'keep_in_mind', args: { kind: 'how', scope: 'this bot', facts: [TOLD] } }, { say: '하룻밤 재울게요.' }]],
  })
  const baker = world.bots['제빵사']!
  await recordFacts(world.paths, PERSON_MEMORY, [{ text: SHARED, kind: 'profile' }])
  app = await world.launch()
  const room = await say(app, baker, '반죽은 하룻밤 재우는 걸로 해 줘')
  await expect(room.getByText('하룻밤 재울게요.')).toBeVisible({ timeout: 45_000 })
  await room.getByTestId('room-head').locator('.room-chip').click()
  const panel = room.getByTestId('profile-sheet')
  await panel.getByTestId('panel-tab-memory').click()
  const memory = panel.getByTestId('memory')
  const lines = () => memory.getByTestId('memory-fact').locator('.memory-text').evaluateAll(rows => rows.map(row => (row as HTMLElement).innerText.replace(/\s+/g, ' ').trim()))
  const shot = async (name: string) => { await settleAnimations(panel); await mkdir(SHOTS, { recursive: true }); await writeFile(join(SHOTS, `memory-${name}.png`), await windowPng(app!, panel.page())) }
  await expect.poll(lines).toEqual([TOLD, `${SHARED} 모든 봇`])
  await expect(memory.getByTestId('memory-how').locator('h3')).toHaveText('일하는 방식')
  await expect(memory.getByTestId('memory-profile').locator('h3')).toHaveText('나와 주변 사람')
  await shot('1-list')

  await memory.getByTestId('memory-how').getByTestId('memory-edit').click()
  await expect(memory.getByTestId('memory-field')).toBeFocused()
  await memory.getByTestId('memory-field').fill('   ')
  await memory.getByTestId('memory-save').click()
  await expect(memory.getByTestId('memory-refused')).toHaveText('기억할 내용을 적어 주세요.')
  await memory.getByTestId('memory-field').fill(FIXED)
  await shot('2-edit')
  await memory.getByTestId('memory-field').press('Enter')
  await expect.poll(lines).toEqual([FIXED, `${SHARED} 모든 봇`])
  await memory.getByTestId('memory-profile').getByTestId('memory-delete').click()
  await expect.poll(lines).toEqual([FIXED])
  expect((await loadBotMemory(world.paths, PERSON_MEMORY)).facts).toEqual([])

  await memory.getByTestId('memory-part-history').click()
  const entries = () => memory.getByTestId('memory-entry').locator('.memory-text').evaluateAll(rows => rows.map(row => (row as HTMLElement).innerText.replace(/\s+/g, ' ').trim().replace(/^.*? · /, '')))
  await expect.poll(entries).toEqual([`나 · 삭제 ${SHARED}`, `나 · 수정 ${TOLD} ${FIXED}`, `제빵사 · 추가 ${TOLD}`, `봇 · 추가 ${SHARED}`])
  await expect(memory.getByTestId('memory-undo')).toHaveCount(2)
  await shot('3-history')

  await memory.getByTestId('memory-entry').first().getByTestId('memory-undo').click()
  await expect.poll(entries).toHaveLength(5)
  await memory.getByTestId('memory-part-facts').click()
  await expect.poll(lines).toEqual([FIXED, `${SHARED} 모든 봇`])
  expect((await loadBotMemory(world.paths, PERSON_MEMORY)).facts.map(fact => fact.text)).toEqual([SHARED])
  expect((await loadBotMemory(world.paths, baker.id)).facts.map(fact => fact.text)).toEqual([FIXED])
  await shot('4-after-undo')
  await expect(room.locator(NO_ERROR)).toHaveCount(0)
})
