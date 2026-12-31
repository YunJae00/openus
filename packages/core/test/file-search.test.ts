import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { findLocalFiles, FOUND_MAX, ROOT_SCAN } from '../src/file-search.js'
import { tmpVaultRoot } from './helpers.js'

it('searches redirected roots by name without entering private or linked folders', async () => {
  const root = await tmpVaultRoot('file-search')
  const docs = join(root, 'Redirected Documents'), privateDir = join(docs, 'private')
  const outside = join(root, 'outside')
  await mkdir(privateDir, { recursive: true }); await mkdir(outside)
  await writeFile(join(docs, '팀 예산.xlsx'), 'not read')
  await writeFile(join(docs, '.팀 예산.md'), 'hidden')
  await writeFile(join(privateDir, '팀 예산.xlsx'), 'private')
  await writeFile(join(outside, '팀 예산.xlsx'), 'outside')
  await symlink(outside, join(docs, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  const result = await findLocalFiles([docs, docs], privateDir, '팀 예산')
  expect(result.matches.map(file => file.name)).toEqual(['팀 예산.xlsx'])
  expect(result.limited).toBe(false)
  expect(await findLocalFiles([privateDir], privateDir, '예산')).toEqual({ matches: [], limited: false })
  await expect(findLocalFiles([docs], join(root, 'missing-private'), '예산')).rejects.toThrow()
})

it('a folder with more entries than one scan takes does not keep the folders after it from being searched, so a name that lies in two of them is found twice', async () => {
  const root = await tmpVaultRoot('file-search-crowded')
  const privateDir = join(root, 'private'), crowded = join(root, 'crowded'), papers = join(root, 'papers'), fetched = join(root, 'fetched')
  await Promise.all([privateDir, crowded, papers, fetched].map(dir => mkdir(dir)))
  for (let at = 0; at <= ROOT_SCAN; at += 500) await Promise.all(Array.from({ length: 500 }, (_, i) => writeFile(join(crowded, `scrap-${at + i}.tmp`), '')))
  await writeFile(join(papers, '관리비-고지서.pdf'), 'a'); await writeFile(join(fetched, '관리비-고지서.pdf'), 'a')
  const found = await findLocalFiles([papers, crowded, fetched], privateDir, '관리비-고지서.pdf')
  expect(found.matches.map(file => file.folder).sort()).toEqual([fetched, papers].sort())
  expect(found.limited).toBe(true)
})

it('reports bounded results and supports cancellation instead of claiming an exhaustive miss', async () => {
  const root = await tmpVaultRoot('file-search-bounds')
  const privateDir = join(root, 'private'); await mkdir(privateDir)
  await Promise.all(Array.from({ length: 45 }, (_, i) => writeFile(join(root, `budget-${i}.txt`), 'x')))
  const whole = await findLocalFiles([root], privateDir, 'budget')
  expect(whole.matches).toHaveLength(45)
  expect(whole.limited).toBe(false)
  await Promise.all(Array.from({ length: FOUND_MAX - 40 }, (_, i) => writeFile(join(root, `budget-more-${i}.txt`), 'x')))
  const result = await findLocalFiles([root], privateDir, 'budget')
  expect(result.matches).toHaveLength(FOUND_MAX)
  expect(result.limited).toBe(true)
  const stopped = new AbortController(); stopped.abort()
  await expect(findLocalFiles([root], privateDir, 'budget', stopped.signal)).rejects.toThrow()
  const missing = await findLocalFiles([join(root, 'missing')], privateDir, 'budget')
  expect(missing).toEqual({ matches: [], limited: true })
})

it('finds every file under a folder whose name holds the query words, whatever its kind', async () => {
  const root = await tmpVaultRoot('file-search-folder')
  const privateDir = join(root, 'private'), trip = join(root, '가을 캠핑', '사진')
  await mkdir(privateDir); await mkdir(trip, { recursive: true })
  await writeFile(join(root, '가을 캠핑', '준비물.txt'), 'x')
  await writeFile(join(trip, '호숫가.jpg'), 'x')
  await writeFile(join(trip, '지도.svg'), 'x')
  await writeFile(join(root, '봄 소풍.txt'), 'x')
  const names = async (query: string) => (await findLocalFiles([root], privateDir, query)).matches.map(file => file.name).sort()
  expect(await names('가을 캠핑')).toEqual(['준비물.txt', '지도.svg', '호숫가.jpg'])
  expect(await names('캠핑 사진')).toEqual(['지도.svg', '호숫가.jpg'])
  expect(await names('캠핑 지도')).toEqual(['지도.svg'])
  expect(await names('소풍')).toEqual(['봄 소풍.txt'])
})
