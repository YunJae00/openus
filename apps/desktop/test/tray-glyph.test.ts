import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodePng } from '../scripts/gen-engram-char-sizes.mjs'

type Img = { width: number; height: number; data: Buffer }
const menus = vi.hoisted(() => [] as { label?: string; accelerator?: string; click?: () => void }[][])
const shown = vi.hoisted(() => [] as string[])
const motion = vi.hoisted(() => ({ prefersReducedMotion: false }))
vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd() },
  Menu: { buildFromTemplate: (items: (typeof menus)[number]) => { menus.push(items) } },
  Tray: class { constructor(image: string) { shown.push(image) } setImage = (image: string) => { shown.push(image) }; setToolTip = vi.fn(); setContextMenu = vi.fn(); on = vi.fn() },
  nativeImage: { createFromPath: (path: string) => path.split(/[\\/]/).slice(-3).join('/') },
  systemPreferences: { getAnimationSettings: () => motion },
}))
import { createTray, TRAY_FRAME_MS, TRAY_FRAMES } from '../src/main/tray.js'
import { ko } from '../src/renderer/src/i18n-ko.js'

const TRAY = new URL('../build/tray/', import.meta.url)
const make = (onVoice = vi.fn()) => createTray({ onOpen: vi.fn(), onVoice, onQuit: vi.fn(), onInstallUpdate: vi.fn() }, (key, vars) => `${ko[key]}${vars ? ` ${vars['version']}` : ''}`)
const frames = Array.from({ length: TRAY_FRAMES }, (_, frame) => frame)

describe('tray files', () => {
  it('ships a pure black template picture for every frame at 18 and 36 pixels, uncut at the edge, each frame its own', () => {
    for (const [suffix, size] of [['Template.png', 18], ['Template@2x.png', 36]] as const) {
      const seen = new Set<string>()
      for (const frame of frames) {
        const { width, height, data } = decodePng(readFileSync(new URL(`tray-${frame}${suffix}`, TRAY)), `${frame}${suffix}`) as Img
        expect([width, height]).toEqual([size, size])
        let solid = 0
        for (let i = 0; i < data.length; i += 4) {
          expect([data[i], data[i + 1], data[i + 2]]).toEqual([0, 0, 0])
          if (data[i + 3]! > 200) solid++
          const x = i / 4 % size, y = Math.floor(i / 4 / size)
          if (x === 0 || y === 0 || x === size - 1 || y === size - 1) expect(data[i + 3], `${frame}${suffix} edge ${x},${y}`).toBeLessThanOrEqual(size === 36 ? 0 : 64)
        }
        expect(solid / size / size).toBeGreaterThan(0.12)
        expect(data[((size >> 1) * size + (size >> 1)) * 4 + 3], 'open middle').toBe(0)
        seen.add(data.toString('base64'))
      }
      expect(seen.size).toBe(TRAY_FRAMES)
    }
  })

  it('ships an icon file for every Windows frame with each scale, white on an opaque dark square', () => {
    for (const frame of frames) {
      const ico = readFileSync(new URL(`tray-${frame}.ico`, TRAY))
      expect([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)]).toEqual([0, 1, 6])
      const sizes = Array.from({ length: 6 }, (_, index) => {
        const entry = 6 + index * 16, offset = ico.readUInt32LE(entry + 12)
        const { width, height, data } = decodePng(ico.subarray(offset, offset + ico.readUInt32LE(entry + 8)), `ico ${frame}`) as Img
        expect([width, height]).toEqual([ico[entry], ico[entry + 1]])
        const middle = ((height >> 1) * width + (width >> 1)) * 4
        expect([...data.subarray(middle, middle + 4)]).toEqual([0x16, 0x16, 0x18, 255])
        expect(data.filter((value, i) => i % 4 === 0 && value > 240).length).toBeGreaterThan(width)
        return width
      })
      expect(sizes).toEqual([48, 40, 32, 24, 20, 16])
    }
    expect(decodePng(readFileSync(new URL('tray.png', TRAY)), 'tray.png')).toMatchObject({ width: 32, height: 32 })
  })

  it('is packed beside the app, where the packaged tray reads it', () => {
    expect(readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8')).toMatch(/\nextraResources:\n {2}- from: build\/tray\n {4}to: tray\n/)
  })
})

describe('tray motion', () => {
  const platform = process.platform
  const on = (value: string) => Object.defineProperty(process, 'platform', { value })
  beforeEach(() => { vi.useFakeTimers(); shown.length = 0; motion.prefersReducedMotion = false; on('darwin') })
  afterEach(() => { on(platform); vi.useRealTimers() })

  it.each([['darwin', 'Template.png'], ['win32', '.ico']])('on %s cycles every frame while work runs, and idle puts the still frame back with no timer left', (system, end) => {
    on(system)
    const tray = make()
    const name = (frame: number) => `build/tray/tray-${frame}${end}`
    expect(shown).toEqual([name(0)])
    expect(vi.getTimerCount()).toBe(0)
    tray.setWorking(true)
    tray.setWorking(true)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(TRAY_FRAME_MS * (TRAY_FRAMES + 1))
    expect(shown).toEqual([...frames, 0, 1].map(name))
    tray.setWorking(false)
    expect(shown.at(-1)).toBe(name(0))
    expect(vi.getTimerCount()).toBe(0)
    const count = shown.length
    tray.setWorking(false)
    vi.advanceTimersByTime(TRAY_FRAME_MS * 5)
    expect(shown).toHaveLength(count)
  })

  it('stops for good when the app quits, also when work is reported after that', () => {
    const tray = make()
    tray.setWorking(true)
    tray.close()
    expect(vi.getTimerCount()).toBe(0)
    tray.setWorking(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stays still under reduced motion, and on Linux, which has one picture', () => {
    motion.prefersReducedMotion = true
    make().setWorking(true)
    expect(vi.getTimerCount()).toBe(0)
    motion.prefersReducedMotion = false
    on('linux')
    make().setWorking(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(shown.at(-1)).toBe('build/tray/tray.png')
  })
})

it('the voice item is the first item of the tray menu, also when an update is waiting, with the label it was given and the global shortcut', () => {
  const onVoice = vi.fn()
  const tray = make(onVoice)
  tray.setUpdateReady('9.9.9')
  for (const menu of menus.slice(-2)) expect(menu[0]).toMatchObject({ label: '말로 시키기', accelerator: 'CommandOrControl+Shift+Space' })
  expect(menus.at(-1)!.map(item => item.label).filter(Boolean).every(label => /[가-힣]/.test(label!))).toBe(true)
  menus.at(-1)![0]!.click!()
  expect(onVoice).toHaveBeenCalledOnce()
})
