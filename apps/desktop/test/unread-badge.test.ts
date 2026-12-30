import { expect, it, vi } from 'vitest'
import type { ListRows } from 'core'
import { badgeBitmap, badgeLabel, badgeSize, taskbarBadge, unreadBadge, unreadTotal } from '../src/main/unread-badge.js'

const list = (...unread: number[][]): ListRows => ({ people: unread.map(section => ({ rows: section.map((count, at) => ({ room: `r${at}`, kind: 'bot' as const, name: 'n', line: '', lang: 'ko' as const, mine: false, unread: count, working: false })) })), chats: [] })

it('the badge is the sum of every row\'s unread count across my bots and every friend\'s section', () => {
  expect(unreadTotal(list([0, 2], [5], [0]))).toBe(7)
  expect(unreadTotal(list())).toBe(0)
})

it('the count is set when it changes, and the window flashes only when it grows while the window is not in front', () => {
  const host = { setCount: vi.fn(), flash: vi.fn(), focused: vi.fn(() => false) }
  const show = unreadBadge(host)
  show(list([0]))
  expect(host.setCount).not.toHaveBeenCalled()
  show(list([2]))
  expect(host.setCount).toHaveBeenLastCalledWith(2)
  expect(host.flash).toHaveBeenCalledTimes(1)
  show(list([2]))
  expect(host.setCount).toHaveBeenCalledTimes(1)
  show(list([1]))
  expect(host.setCount).toHaveBeenLastCalledWith(1)
  expect(host.flash).toHaveBeenCalledTimes(1)
  host.focused.mockReturnValue(true)
  show(list([4]))
  expect(host.setCount).toHaveBeenLastCalledWith(4)
  expect(host.flash).toHaveBeenCalledTimes(1)
  show(list([0]))
  expect(host.setCount).toHaveBeenLastCalledWith(0)
})

it('the Windows taskbar gets the count as a small image drawn at the size the screen shows it, with its words, 9+ above nine, and nothing at zero', () => {
  const win = { setOverlayIcon: vi.fn() }
  const image = (pixels: Buffer) => ({ bytes: pixels.length })
  const describe = (count: string) => `unread ${count}`
  expect([1, 1.25, 1.5, 2].map(badgeSize)).toEqual([16, 20, 24, 32])
  taskbarBadge(win, 3, 16, image, describe)
  expect(win.setOverlayIcon).toHaveBeenLastCalledWith({ bytes: 16 * 16 * 4 }, 'unread 3')
  taskbarBadge(win, 14, 24, image, describe)
  expect(win.setOverlayIcon).toHaveBeenLastCalledWith({ bytes: 24 * 24 * 4 }, 'unread 14')
  taskbarBadge(win, 0, 16, image, describe)
  expect(win.setOverlayIcon).toHaveBeenLastCalledWith(null, '')
  expect(() => taskbarBadge(undefined, 2, 16, image, describe)).not.toThrow()
  expect([1, 9, 10, 250].map(badgeLabel)).toEqual(['1', '9', '9+', '9+'])
})

it('the drawn count is white digits centred on a round red badge with smooth edges and clear corners, at every size the taskbar asks for, and each count draws differently', () => {
  for (const size of [16, 20, 24, 32]) {
    const drawn = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '9+'].map(label => badgeBitmap(label, size))
    const pixel = (pixels: Buffer, x: number, y: number) => [...pixels.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)]
    for (const pixels of drawn) {
      expect(pixels.length).toBe(size * size * 4)
      for (const [x, y] of [[0, 0], [size - 1, 0], [0, size - 1], [size - 1, size - 1]] as const) expect(pixel(pixels, x, y)).toEqual([0, 0, 0, 0])
      let ink = 0, soft = 0, left = size, right = 0, top = size, bottom = 0
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const [blue, green, red, alpha] = pixel(pixels, x, y) as [number, number, number, number]
        expect(Math.max(blue, green, red)).toBeLessThanOrEqual(alpha)
        if (alpha > 0 && alpha < 255) soft++
        if (alpha === 255 && green > 128) { ink++; left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = Math.max(bottom, y + 1) }
      }
      expect(soft, 'the rim is blended').toBeGreaterThan(size)
      expect(ink, 'the digits are bold').toBeGreaterThan(size * size * 0.05)
      expect(ink, 'the red stays the ground').toBeLessThan(size * size * 0.4)
      expect(Math.abs((left + right) / 2 - size / 2), 'centred across').toBeLessThanOrEqual(size * 0.07)
      expect(Math.abs((top + bottom) / 2 - size / 2), 'centred down').toBeLessThanOrEqual(size * 0.07)
    }
    expect(pixel(drawn[0]!, 2, size / 2)).toEqual([35, 17, 232, 255])
    expect(new Set(drawn.map(pixels => pixels.toString('base64'))).size).toBe(drawn.length)
  }
})
