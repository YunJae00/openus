import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { decodePng } from '../scripts/gen-engram-char-sizes.mjs'
import { rasterize } from '../scripts/svg-raster.mjs'

function png(buffer: Buffer) {
  expect(buffer.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  const width = buffer.readUInt32BE(16)
  const height = buffer.readUInt32BE(20)
  expect(buffer[24]).toBe(8)
  expect(buffer[25]).toBe(6)
  const parts: Buffer[] = []
  for (let offset = 8; offset < buffer.length;) {
    const size = buffer.readUInt32BE(offset)
    if (buffer.toString('ascii', offset + 4, offset + 8) === 'IDAT') parts.push(buffer.subarray(offset + 8, offset + 8 + size))
    offset += 12 + size
  }
  const rows = inflateSync(Buffer.concat(parts))
  expect(rows.length).toBe(height * (width * 4 + 1))
  for (let row = 0; row < height; row++) expect(rows[row * (width * 4 + 1)]).toBe(0)
  const alpha = (x: number, y: number) => rows[y * (width * 4 + 1) + 1 + x * 4 + 3]
  expect(alpha(0, 0)).toBe(0)
  expect(alpha(width - 1, height - 1)).toBe(0)
  expect(alpha(Math.floor(width / 2), Math.floor(height / 2))).toBe(255)
  return { width, height }
}

it('ships transparent rounded-square artwork at every declared desktop size', () => {
  const build = new URL('../build/', import.meta.url)
  expect(png(readFileSync(new URL('icon.png', build)))).toEqual({ width: 512, height: 512 })
  const set = new URL('Engram.xcassets/AppIcon.appiconset/', build)
  const catalog = JSON.parse(readFileSync(new URL('Contents.json', set), 'utf8')) as {
    images: { size: string; scale: string; filename: string }[]
  }
  expect(catalog.images).toHaveLength(10)
  for (const image of catalog.images) {
    const size = Number.parseInt(image.size) * Number.parseInt(image.scale)
    expect(png(readFileSync(new URL(image.filename, set)))).toEqual({ width: size, height: size })
  }
  const ico = readFileSync(new URL('icon.ico', build))
  expect(ico.readUInt16LE(0)).toBe(0)
  expect(ico.readUInt16LE(2)).toBe(1)
  const sizes = [256, 128, 64, 48, 32, 24, 16]
  expect(ico.readUInt16LE(4)).toBe(sizes.length)
  for (const [index, size] of sizes.entries()) {
    const entry = 6 + index * 16
    expect(ico[entry] || 256).toBe(size)
    expect(ico[entry + 1] || 256).toBe(size)
    const offset = ico.readUInt32LE(entry + 12)
    const length = ico.readUInt32LE(entry + 8)
    expect(offset + length).toBeLessThanOrEqual(ico.length)
    expect(png(ico.subarray(offset, offset + length))).toEqual({ width: size, height: size })
  }
})

const ICNS: Record<string, string> = { ic04: '16x16', ic05: '32x32', ic07: '128x128', ic08: '256x256', ic09: '512x512', ic10: '512x512@2x', ic11: '16x16@2x', ic12: '32x32@2x', ic13: '128x128@2x', ic14: '256x256@2x' }
const ICONSET = new URL('../build/Engram.xcassets/AppIcon.appiconset/', import.meta.url)
const iconsetPixels = (name: string) => decodePng(readFileSync(new URL(`icon_${name}.png`, ICONSET)), name)

function icnsEntries() {
  const icns = readFileSync(new URL('../build/icon.icns', import.meta.url))
  expect(icns.toString('ascii', 0, 4)).toBe('icns')
  expect(icns.readUInt32BE(4)).toBe(icns.length)
  const entries: Record<string, Buffer> = {}
  for (let offset = 8; offset < icns.length; offset += icns.readUInt32BE(offset + 4)) entries[icns.toString('ascii', offset, offset + 4)] = icns.subarray(offset + 8, offset + icns.readUInt32BE(offset + 4))
  return entries
}

function unpackArgb(data: Buffer, px: number): Buffer {
  expect(data.toString('ascii', 0, 4)).toBe('ARGB')
  const flat: number[] = []
  for (let at = 4; at < data.length;) {
    const control = data[at++]!
    if (control < 128) { flat.push(...data.subarray(at, at + control + 1)); at += control + 1 } else { flat.push(...Array<number>(control - 125).fill(data[at++]!)) }
  }
  expect(flat.length).toBe(px * px * 4)
  const out = Buffer.alloc(px * px * 4)
  for (let i = 0; i < px * px; i++) for (const [plane, channel] of [3, 0, 1, 2].entries()) out[i * 4 + channel] = flat[plane * px * px + i]!
  return out
}

it('ships a macOS icon file holding every size, 16 through 1024 with their 2x forms, each the catalog artwork', () => {
  const entries = icnsEntries()
  expect(Object.keys(entries).sort()).toEqual(Object.keys(ICNS).sort())
  for (const [type, name] of Object.entries(ICNS)) {
    const want = iconsetPixels(name)
    const got = type === 'ic04' || type === 'ic05' ? unpackArgb(entries[type]!, want.width) : decodePng(entries[type]!, type).data
    expect(got.equals(want.data), `${type} is icon_${name}.png`).toBe(true)
  }
})

it.skipIf(process.platform !== 'darwin')('the macOS icon file opens in iconutil and gives back all ten sizes', () => {
  const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  mkdirSync(tmp, { recursive: true })
  const out = join(mkdtempSync(join(tmp, 'app-icon-icns-')), 'icon.iconset')
  execFileSync('iconutil', ['--convert', 'iconset', '--output', out, fileURLToPath(new URL('../build/icon.icns', import.meta.url))], { stdio: 'pipe' })
  expect(readdirSync(out).sort()).toEqual(Object.values(ICNS).map(name => `icon_${name}.png`).sort())
  for (const name of Object.values(ICNS)) {
    const got = decodePng(readFileSync(join(out, `icon_${name}.png`)), name), want = iconsetPixels(name)
    expect(got.width, name).toBe(want.width)
    for (let i = 0; i < want.data.length; i += 4) {
      if (got.data[i + 3] !== want.data[i + 3]) throw new Error(`${name} alpha differs at ${i / 4}`)
      if (want.data[i + 3] === 255 && !got.data.subarray(i, i + 3).equals(want.data.subarray(i, i + 3))) throw new Error(`${name} colour differs at ${i / 4}`)
    }
  }
})

const iconFiles = (source: string) => source.split('\n').filter(line => /\bicon\s*:|createFromPath\(|setIcon\(|setOverlayIcon\(/i.test(line)).flatMap(line => [...line.matchAll(/['"`]([^'"`]*\.(?:png|ico|icns))['"`]/g)].map(match => basename(match[1]!)))

it('every icon the package config and the main process name is a file that exists, and macOS gets the icon file', () => {
  const desktop = fileURLToPath(new URL('../', import.meta.url))
  const config = readFileSync(join(desktop, 'electron-builder.yml'), 'utf8')
  const named = [...config.matchAll(/^\s+icon:\s*(\S+)$/gm)].map(match => match[1]!)
  expect(config).toMatch(/\nmac:\n(?: {2}.*\n)*? {2}icon: build\/icon\.icns\n/)
  expect(config).toMatch(/\n {2}buildResources: build\n/)
  for (const file of [...named, 'build/icon.ico', 'build/icon.png']) expect(existsSync(join(desktop, file)), file).toBe(true)
  expect(readFileSync(join(desktop, 'build/installer.nsh'), 'utf8')).toMatch(/\n!macro customInstall\n {2}System::Call 'shell32::SHChangeNotify\(i 0x08000000, i 0, p 0, p 0\)'\n!macroend\n/)
  expect(iconFiles("new BrowserWindow({ icon: join(__dirname, '../../build/window.png') })\ntray.setImage(x)\napp.dock.setIcon(`${dir}/dock.icns`)\nnativeImage.createFromPath(\"note.ico\")\nsave('friend-link.png')")).toEqual(['window.png', 'dock.icns', 'note.ico'])
  const main = join(desktop, 'src/main')
  const sources = (readdirSync(main, { recursive: true }) as string[]).filter(file => file.endsWith('.ts'))
  expect(sources.length).toBeGreaterThan(50)
  for (const source of sources) for (const file of iconFiles(readFileSync(join(main, source), 'utf8'))) expect(['', 'tray'].some(dir => existsSync(join(desktop, 'build', dir, file))), `${source} names ${file}`).toBe(true)
})

type Img = { width: number; height: number; data: Buffer }

function icoEntry(size: number): Img {
  const ico = readFileSync(new URL('../build/icon.ico', import.meta.url))
  for (let index = 0; index < ico.readUInt16LE(4); index++) {
    const entry = 6 + index * 16
    if ((ico[entry] || 256) !== size) continue
    const offset = ico.readUInt32LE(entry + 12)
    return decodePng(ico.subarray(offset, offset + ico.readUInt32LE(entry + 8)), `ico ${size}`)
  }
  throw new Error(`icon.ico has no ${size}px entry`)
}

const at = (img: Img, x: number, y: number) => (y * img.width + x) * 4
const near = (img: Img, i: number, hex: string) => [1, 3, 5].every((from, c) => Math.abs(img.data[i + c]! - Number.parseInt(hex.slice(from, from + 2), 16)) <= 24) && img.data[i + 3] === 255
const CHARCOAL = '#161618', WHITE = '#FFFFFF'
const all = (): [string, Img][] => [
  ['icon.png', decodePng(readFileSync(new URL('../build/icon.png', import.meta.url)), 'icon.png')],
  ...[256, 128, 64, 48, 32, 24, 16].map((size): [string, Img] => [`ico ${size}`, icoEntry(size)]),
  ...Object.values(ICNS).map((name): [string, Img] => [name, iconsetPixels(name)]),
]

const bodyOf = (name: string, img: Img) => name.includes('x') ? 2 * Math.round(img.width * 824 / 2048) : img.width

it('is flat at every size: only the charcoal square, the white mark and the blend of the two on an edge, with nothing drawn outside the square', () => {
  for (const [name, img] of all()) {
    const body = bodyOf(name, img), margin = (img.width - body) / 2
    for (let y = 0; y < img.width; y++) for (let x = 0; x < img.width; x++) {
      const [r, g, b, a] = img.data.subarray(at(img, x, y), at(img, x, y) + 4) as unknown as [number, number, number, number]
      const inside = x >= margin && y >= margin && x < margin + body && y < margin + body
      if (!inside ? a !== 0 : a !== 0 && (r !== g || Math.abs(b - (24 + (r - 22) * 231 / 233)) > 1 || r < 22)) throw new Error(`${name} at ${x},${y}: ${r},${g},${b},${a}`)
    }
  }
})

it('draws an open ring with a dot in its gap, clear of each other down to 16 pixels', () => {
  for (const [name, img] of all()) {
    const W = img.width, body = bodyOf(name, img), zoom = body <= 32 ? 1.24 : 1
    const light = (angle: number) => {
      const from = 25.5 * zoom * body / 100, a = angle * Math.PI / 180
      return img.data[at(img, Math.floor(W / 2 + from * Math.cos(a)), Math.floor(W / 2 + from * Math.sin(a)))]!
    }
    expect(near(img, at(img, W >> 1, W >> 1), CHARCOAL), `${name} open middle`).toBe(true)
    expect(light(-45), `${name} dot`).toBeGreaterThan(200)
    for (const angle of [45, 135, 180, 225]) expect(light(angle), `${name} ring at ${angle}`).toBeGreaterThan(110)
    for (const [a, b] of [[-45, -90], [-45, 0]] as const) {
      const between = Array.from({ length: 23 }, (_, step) => light(a + (b - a) * step / 22))
      expect(Math.min(...between), `${name} gap`).toBeLessThan(100)
    }
  }
  const big = all()[0]![1]
  expect(near(big, at(big, 256, 386), WHITE)).toBe(true)
})

it('regenerates exactly the committed icon files', () => {
  const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  mkdirSync(tmp, { recursive: true })
  const out = mkdtempSync(join(tmp, 'app-icon-gen-'))
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/gen-icon.mjs', import.meta.url)), out], { stdio: 'pipe' })
  const set = 'Engram.xcassets/AppIcon.appiconset/'
  const files = ['icon.png', 'icon.icns', 'icon.ico', ...[set, 'tray/'].flatMap(dir => readdirSync(new URL(`../build/${dir}`, import.meta.url)).map(name => `${dir}${name}`))]
  expect(readdirSync(join(out, set)).length + readdirSync(join(out, 'tray')).length).toBe(files.length - 3)
  for (const file of files) expect(readFileSync(join(out, file)).equals(readFileSync(new URL(`../build/${file}`, import.meta.url))), file).toBe(true)
})

it('turns and zooms the mark about the middle and leaves the body where it is', () => {
  const svg = '<svg viewBox="0 0 8 8"><rect id="body" width="8" height="8" fill="#000000"/><rect x="5" y="3" width="2" height="2" fill="#ffffff"/></svg>'
  const lit = (options?: { turn?: number; zoom?: number }) => { const img = rasterize(svg, 8, 1, options) as Img; return [[6, 4], [4, 6], [7, 4]].map(([x, y]) => img.data[at(img, x!, y!)]! > 0) }
  expect(lit()).toEqual([true, false, false])
  expect(lit({ turn: 90 })).toEqual([false, true, false])
  expect(lit({ zoom: 1.3 })).toEqual([true, false, true])
  expect((rasterize(svg, 8, 1, { zoom: 0.5 }) as Img).data[3]).toBe(255)
})

it('rasterizes the supported SVG subset and refuses the rest', () => {
  const svg = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8">${inner}</svg>`
  const body = '<rect id="body" width="8" height="8" rx="0" fill="#000000"/>'
  const grad = '<defs><radialGradient id="g" cx="4" cy="4" r="4" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></radialGradient></defs>'
  const img = rasterize(svg(`${grad}${body}<circle cx="4" cy="4" r="3" fill="url(#g)"/>`), 8, 1) as Img
  expect([img.width, img.height, img.data.length]).toEqual([8, 8, 256])
  const t = Math.sqrt(0.5) / 4
  expect([...img.data.subarray(at(img, 4, 4), at(img, 4, 4) + 4)]).toEqual([Math.round(255 * (1 - t)), 0, Math.round(255 * t), 255])
  expect([...img.data.subarray(0, 4)]).toEqual([0, 0, 0, 255])
  const round = rasterize(svg('<rect id="body" width="8" height="8" rx="4" fill="#102030"/>'), 8, 1) as Img
  expect([...round.data.subarray(0, 4)]).toEqual([0, 0, 0, 0])
  expect([...round.data.subarray(at(round, 4, 4), at(round, 4, 4) + 4)]).toEqual([0x10, 0x20, 0x30, 255])
  const tri = rasterize(svg(`${body}<polygon points="0,0 8,0 0,8" fill="#ffffff"/>`), 8, 1) as Img
  expect([tri.data[at(tri, 1, 1)], tri.data[at(tri, 6, 6)]]).toEqual([255, 0])
  expect(() => rasterize(svg(`${body}<polygon points="0,0 8,0" fill="#ffffff"/>`))).toThrow('bad points on polygon')
  const drop = rasterize(svg(`${body}<path d="M4 0C6 2 8 4 8 6S6 8 4 8 0 8 0 6C0 4 2 2 4 0Z" fill="#ffffff"/>`), 8, 1) as Img
  expect([drop.data[at(drop, 4, 5)], drop.data[at(drop, 0, 0)]]).toEqual([255, 0])
  const tilted = rasterize(svg(`${body}<rect x="3" y="0" width="2" height="8" transform="rotate(90 4 4)" fill="#ffffff"/>`), 8, 1) as Img
  expect([tilted.data[at(tilted, 0, 4)], tilted.data[at(tilted, 4, 0)]]).toEqual([255, 0])
  expect(() => rasterize(svg(`${body}<path d="M0 0" fill="#ffffff"/>`))).toThrow('bad d on path')
  expect(() => rasterize(svg(`${body}<path d="M0 0A1 1 0 0 0 2 2Z" fill="#ffffff"/>`))).toThrow('unsupported path command A')
  expect(() => rasterize(svg(`${body}<rect width="2" height="2" transform="scale(2)" fill="#ffffff"/>`))).toThrow('unsupported transform on rect')
  expect(() => rasterize(svg(`${body}<circle cx="4" cy="4" r="2" fill="#ffffff" filter="url(#f)"/>`))).toThrow('unsupported attribute filter on circle')
  expect(() => rasterize(svg('<circle cx="4" cy="4" r="2" fill="#ffffff"/>'))).toThrow('id="body"')
  expect(() => rasterize(svg(`${body}<circle cx="4" cy="4" r="2" fill="url(#missing)"/>`))).toThrow('unknown gradient missing')
  expect(() => rasterize(svg(`${body}<circle cx="4" cy="x" r="2" fill="#ffffff"/>`))).toThrow('bad cy')
  expect(() => rasterize('<svg viewBox="0 0 8 4"><rect id="body" width="8" height="4" fill="#000000"/></svg>')).toThrow('viewBox')
})
