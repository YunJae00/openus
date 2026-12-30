import type { ListRows } from 'core'

export interface BadgeHost { setCount(total: number): void; flash(): void; focused(): boolean }

export const unreadTotal = (list: ListRows): number => list.people.reduce((sum, section) => sum + section.rows.reduce((count, row) => count + row.unread, 0), 0)

export function unreadBadge(host: BadgeHost): (list: ListRows) => void {
  let shown = 0
  return list => {
    const total = unreadTotal(list)
    if (total === shown) return
    host.setCount(total)
    if (total > shown && !host.focused()) host.flash()
    shown = total
  }
}

let show: (list: ListRows) => void = () => undefined
export const setBadgeHost = (host: BadgeHost): void => { show = unreadBadge(host) }
export const showUnread = (list: ListRows): ListRows => { show(list); return list }

export const badgeSize = (scale: number): number => Math.round(16 * scale)

type Line = readonly (readonly [number, number])[]
const arc = (cx: number, cy: number, rx: number, ry: number, from: number, to: number): Line => Array.from({ length: 17 }, (_, step) => { const angle = (from + (to - from) * step / 16) * Math.PI / 180; return [cx + rx * Math.cos(angle), cy + ry * Math.sin(angle)] as const })
const SIX: readonly Line[] = [arc(3, 6.8, 2.9, 3.1, 0, 360), arc(5, 6.8, 4.9, 6.8, 180, 255)]
const GLYPHS: Readonly<Record<string, readonly Line[]>> = {
  1: [[[1.4, 2.2], [3.4, 0], [3.4, 10]]],
  2: [[...arc(3, 3, 3, 3, 190, 400), [0, 10], [6, 10]]],
  3: [arc(3, 2.5, 2.8, 2.5, 200, 450), arc(3, 7.5, 3, 2.5, 270, 520)],
  4: [[[4.5, 10], [4.5, 0], [0, 7], [6, 7]]],
  5: [[[5.5, 0], [1, 0], [0.54, 4.54], ...arc(2.8, 6.8, 3.2, 3.2, 225, 500)]],
  6: SIX,
  7: [[[0, 0], [6, 0], [2.2, 10]]],
  8: [arc(3, 2.5, 2.4, 2.4, 0, 360), arc(3, 7.4, 2.9, 2.6, 0, 360)],
  9: SIX.map(line => line.map(([x, y]) => [6 - x, 10 - y] as const)),
  '+': [[[0.5, 5], [5.5, 5]], [[3, 2.5], [3, 7.5]]],
}
const RED = [35, 17, 232]
const unit = (value: number): number => Math.min(1, Math.max(0, value))

export const badgeLabel = (total: number): string => total > 9 ? '9+' : String(total)

export function badgeBitmap(label: string, size: number): Buffer {
  const pixels = Buffer.alloc(size * size * 4), half = size / 2, wide = label.length > 1
  const step = size * (wide ? 0.042 : 0.056), pen = size * (wide ? 0.05 : 0.065)
  const left = half - (label.length * 4 - 1) * step, top = half - 5 * step
  const strokes = [...label].flatMap((char, at) => (GLYPHS[char] ?? []).flatMap(line => line.slice(1).map((to, from) => [left + (at * 8 + line[from]![0]) * step, top + line[from]![1] * step, left + (at * 8 + to[0]) * step, top + to[1] * step] as const)))
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const px = x + 0.5, py = y + 0.5, disc = unit(half - Math.hypot(px - half, py - half))
    if (disc === 0) continue
    const away = Math.min(...strokes.map(([ax, ay, bx, by]) => { const dx = bx - ax, dy = by - ay, along = unit(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)); return Math.hypot(px - ax - along * dx, py - ay - along * dy) }))
    const ink = unit(pen - away + 0.5)
    pixels.set([...RED.map(shade => Math.round((shade + (255 - shade) * ink) * disc)), Math.round(255 * disc)], (y * size + x) * 4)
  }
  return pixels
}

export interface OverlayWindow<Image> { setOverlayIcon(image: Image | null, description: string): void }

export function taskbarBadge<Image>(win: OverlayWindow<Image> | null | undefined, total: number, size: number, image: (pixels: Buffer) => Image, describe: (count: string) => string): void {
  if (total > 0) win?.setOverlayIcon(image(badgeBitmap(badgeLabel(total), size)), describe(String(total)))
  else win?.setOverlayIcon(null, '')
}
