import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { expectedFiles, releaseProblems } from './release-assets-check.mjs'

const V = '1.2.3'
const MAC = [`Openus-${V}-arm64.dmg`, `Openus-${V}-x64.dmg`, `Openus-${V}-arm64.zip`, `Openus-${V}-x64.zip`]
const EXE = `Openus-Setup-${V}.exe`
const sha = text => createHash('sha512').update(text).digest('base64')
const feed = names => [`version: ${V}`, 'files:', ...names.flatMap(name => [`  - url: ${name}`, `    sha512: ${sha(name)}`, `    size: ${name.length}`]), `path: ${names[0]}`, `sha512: ${sha(names[0])}`, "releaseDate: '2026-01-01T00:00:00.000Z'", ''].join('\n')

function release(change = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'release-assets-'))
  const files = new Map([...MAC, EXE].flatMap(name => [[name, name], [`${name}.blockmap`, 'map']]))
  files.set('latest.yml', feed([EXE]))
  files.set('latest-mac.yml', feed(MAC))
  change(files)
  for (const [name, text] of files) writeFileSync(join(dir, name), text)
  return dir
}

async function problems(change, built) {
  const dir = release(change)
  try {
    return await releaseProblems(dir, V, built)
  } finally {
    rmSync(dir, { recursive: true })
  }
}

test('the expected files are what the builder config builds: both Mac chips as dmg and zip, the Windows installer, a blockmap of each, and both update files', () => {
  assert.deepEqual(expectedFiles(V).sort(), [...[...MAC, EXE].flatMap(name => [name, `${name}.blockmap`]), 'latest.yml', 'latest-mac.yml'].sort())
})

test('a complete release passes, also against the built files it was uploaded from', async () => {
  assert.deepEqual(await problems(), [])
  const built = release()
  assert.deepEqual(await problems(undefined, built), [])
  rmSync(built, { recursive: true })
})

test('a missing Mac update file fails', async () => {
  assert.deepEqual(await problems(files => files.delete('latest-mac.yml')), ['latest-mac.yml: missing', ...MAC.map(name => `${name}: named in no update file`)])
})

test('a missing Intel build fails', async () => {
  assert.deepEqual(await problems(files => files.delete(`Openus-${V}-x64.dmg`)), [`Openus-${V}-x64.dmg: missing`])
  assert.deepEqual(await problems(files => files.delete(`Openus-${V}-x64.zip.blockmap`)), [`Openus-${V}-x64.zip.blockmap: missing`])
})

test('a cut-off installer fails on its size', async () => {
  assert.deepEqual(await problems(files => files.set(EXE, EXE.slice(0, 5))), [`${EXE}: 5 bytes, latest.yml says ${EXE.length}`, `${EXE}: sha512 differs from latest.yml`])
})

test('a file of the right size with other bytes fails on its hash', async () => {
  assert.deepEqual(await problems(files => files.set(EXE, EXE.toUpperCase())), [`${EXE}: sha512 differs from latest.yml`])
})

test('an update file of another version, or one that names nothing, fails', async () => {
  assert.deepEqual(await problems(files => files.set('latest.yml', feed([EXE]).replace(V, '1.2.2'))), ['latest.yml: is not for version 1.2.3'])
  assert.deepEqual(await problems(files => files.set('latest.yml', `version: ${V}\n`)), ['latest.yml: names no file', `${EXE}: named in no update file`])
})

test('an uploaded file that is not the built one fails, also one no update file names', async () => {
  const built = release()
  assert.deepEqual(await problems(files => files.set(`${EXE}.blockmap`, 'pam'), built), [`${EXE}.blockmap: differs from the built file`])
  assert.deepEqual(await problems(files => files.set(`${EXE}.blockmap`, 'm'), built), [`${EXE}.blockmap: differs from the built file`])
  rmSync(built, { recursive: true })
})

test('the release workflow publishes only a draft that passed this check', () => {
  const workflow = readFileSync(join(import.meta.dirname, '..', '.github/workflows/release.yml'), 'utf8')
  const steps = ['release-assets-check.mjs artifacts', 'gh release create', '--draft', 'gh release upload', 'gh release download', 'release-assets-check.mjs published', '--draft=false'].map(step => workflow.indexOf(step))
  assert.ok(steps.every(at => at > 0))
  assert.deepEqual(steps, steps.toSorted((a, b) => a - b))
  assert.ok(!workflow.includes('softprops/action-gh-release'))
  assert.ok(!workflow.includes('continue-on-error'))
})
