import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const CONFIG = join(import.meta.dirname, '..', 'apps/desktop/electron-builder.yml')
const FEEDS = ['latest.yml', 'latest-mac.yml']

export function expectedFiles(version, config = readFileSync(CONFIG, 'utf8')) {
  const product = /^productName: (.+)$/m.exec(config)[1].trim()
  const mac = config.slice(config.indexOf('\nmac:'))
  const packages = [...mac.matchAll(/- target: (\w+)\r?\n\s+arch: \[(.+)\]/g)].flatMap(([, ext, archs]) => archs.split(',').map(arch => `${product}-${version}-${arch.trim()}.${ext}`))
  packages.push(`${product}-Setup-${version}.exe`)
  return [...packages.flatMap(name => [name, `${name}.blockmap`]), ...FEEDS]
}

function feedEntries(text) {
  const entries = []
  for (const line of text.split('\n')) {
    const [, key, value] = /^\s*(?:- )?(url|path|sha512|size): (.+?)\s*$/.exec(line) ?? []
    if (key === 'url' || key === 'path') entries.push({ name: value })
    else if (key && entries.length) entries.at(-1)[key] = value
  }
  return entries
}

export async function releaseProblems(dir, version, built) {
  const present = new Set(readdirSync(dir))
  const expected = expectedFiles(version)
  const problems = new Set(expected.filter(name => !present.has(name)).map(name => `${name}: missing`))
  const hashes = new Map()
  const sha512 = path => {
    if (!hashes.has(path)) {
      const hash = createHash('sha512')
      hashes.set(path, pipeline(createReadStream(path), hash).then(() => hash.digest('base64')))
    }
    return hashes.get(path)
  }
  const named = new Set()
  for (const feed of FEEDS.filter(name => present.has(name))) {
    const text = readFileSync(join(dir, feed), 'utf8')
    if (!new RegExp(`^version: ${version.replaceAll('.', '\\.')}\\s*$`, 'm').test(text)) problems.add(`${feed}: is not for version ${version}`)
    const entries = feedEntries(text)
    if (entries.length === 0) problems.add(`${feed}: names no file`)
    for (const { name, size, sha512: want } of entries) {
      named.add(name)
      if (!present.has(name)) {
        problems.add(`${name}: missing`)
        continue
      }
      const bytes = statSync(join(dir, name)).size
      if (size !== undefined && bytes !== Number(size)) problems.add(`${name}: ${bytes} bytes, ${feed} says ${size}`)
      else if (want === undefined) problems.add(`${name}: ${feed} gives no sha512`)
      else if (await sha512(join(dir, name)) !== want) problems.add(`${name}: sha512 differs from ${feed}`)
    }
  }
  for (const name of expected) {
    if (!/\.(blockmap|yml)$/.test(name) && !named.has(name)) problems.add(`${name}: named in no update file`)
    if (built === undefined || !present.has(name)) continue
    const same = statSync(join(dir, name)).size === statSync(join(built, name)).size && await sha512(join(dir, name)) === await sha512(join(built, name))
    if (!same) problems.add(`${name}: differs from the built file`)
  }
  return [...problems]
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dir, version, built] = process.argv.slice(2)
  if (!dir || !version) {
    console.error('usage: release-assets-check.mjs <dir> <version> [built-dir]')
    process.exit(2)
  }
  const problems = await releaseProblems(dir, version, built)
  for (const problem of problems) console.error(problem)
  if (problems.length) process.exit(1)
  console.log(`release-assets-check: all ${expectedFiles(version).length} files of ${version} in ${dir} are whole`)
}
