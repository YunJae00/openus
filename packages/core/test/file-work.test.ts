import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileWorkTools, resolveArtifact, saveArtifact } from '../src/file-work.js'
import { findLocalFiles } from '../src/file-search.js'
import { workbookTool } from '../src/file-workbook.js'
import { fakeClockEach } from '../../../apps/desktop/test/helpers/fake-clock.js'

fakeClockEach()

let root: string
beforeEach(async () => { await mkdir('tmp', { recursive: true }); root = await mkdtemp(resolve('tmp/file-work-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })
const context = { task: 'Create a revised copy, preserving the source.' }
function tools(approveRead = async () => true) {
  const all = fileWorkTools({ directory: join(root, 'outputs'), approveRead })
  return async (name: string, args: Record<string, unknown>, signal?: AbortSignal) => JSON.parse(await all.find((tool) => tool.name === name)!.run(args, { ...context, signal }))
}

it('hands in a file a script built in the task folder, and nothing from elsewhere', async () => {
  const work = join(root, 'work')
  await mkdir(work)
  await writeFile(join(work, 'summary.csv'), 'id,total\nA,1\n')
  await writeFile(join(root, 'elsewhere.csv'), 'id\nB\n')
  const all = fileWorkTools({ directory: join(root, 'outputs'), approveRead: async () => false, handInRoots: [work] })
  const call = async (args: Record<string, unknown>) => JSON.parse(await all.find((tool) => tool.name === 'file_create_copy')!.run(args, context))
  const output = await call({ name: 'summary.csv', fromPath: join(work, 'summary.csv') })
  expect(output.completeReadback).toBe(true)
  expect(output.content).toBe('id,total\nA,1\n')
  expect(await readFile(output.path, 'utf8')).toBe('id,total\nA,1\n')
  await expect(call({ name: 'other.csv', fromPath: join(root, 'elsewhere.csv') })).rejects.toThrow('task folder')
  await expect(call({ name: 'summary.csv', fromPath: join(work, 'summary.csv'), content: 'x' })).rejects.toThrow('name and fromPath only')
  const XLSX = await import('xlsx')
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['a', 1]]), 'First')
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['b', 2]]), 'Second')
  await writeFile(join(work, 'book.xlsx'), XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }))
  const handed = await call({ name: 'book.xlsx', fromPath: join(work, 'book.xlsx') })
  expect(handed.sheets).toEqual([{ sheet: 'First' }, { sheet: 'Second' }])
  expect(handed.completeReadback).toBe(true)
})

it('reports measured words, characters and lines for a saved text file', async () => {
  const output = await tools()('file_create_copy', { name: 'email.txt', content: 'UNSENT\nTo: the team\n\nThree  more\twords here.\n' })
  expect(output).toMatchObject({ words: 8, characters: 45, lines: 4 })
  expect((await tools()('file_create_copy', { name: 'empty.txt', content: '' })).words).toBe(0)
})

it('counts lines the way a person reads them, whether or not the last one ends with a newline', async () => {
  const lines = async (content: string) => (await tools()('file_create_copy', { name: 'pantry.txt', content })).lines
  expect(await lines('flour\nrice\nbeans\n')).toBe(3)
  expect(await lines('flour\nrice\nbeans')).toBe(3)
  expect(await lines('flour\r\nrice\r\n\r\nbeans\r\n')).toBe(4)
  expect(await lines('\n')).toBe(1)
  expect(await lines('')).toBe(0)
})

it('reads an approved revision, creates and verifies a copy, and never changes the source', async () => {
  const path = join(root, 'data.json')
  await writeFile(path, '{"amount":10,"keep":"unchanged"}')
  let approvals = 0
  const call = tools(async () => { approvals++; return true })
  const source = await call('file_read', { path })
  const output = await call('file_create_copy', { name: 'revised.json', sourcePath: path, expectedSha256: source.sha256, content: '{"amount":20,"keep":"unchanged"}' })
  expect(JSON.parse(await readFile(path, 'utf8')).amount).toBe(10)
  expect(JSON.parse(output.content)).toEqual({ amount: 20, keep: 'unchanged' })
  expect(output.originalUnchanged).toBe(true)
  expect(await resolveArtifact(join(root, 'outputs'), output.artifact)).toBe(output.path)
  expect(approvals).toBe(1)
})

it('refuses changed sources and malformed output without writing anything', async () => {
  const path = join(root, 'source.txt')
  await writeFile(path, 'before')
  const call = tools()
  const source = await call('file_read', { path })
  await writeFile(path, 'changed by user')
  await expect(call('file_create_copy', { name: 'copy.txt', sourcePath: path, expectedSha256: source.sha256, content: 'replacement' })).rejects.toThrow('revision')
  for (const name of ['../outside.txt', 'C:\\outside.txt', 'CON.txt', 'x.txt:secret', 'script.cmd']) {
    await expect(call('file_create_copy', { name, content: 'blocked' })).rejects.toThrow()
  }
  await expect(call('file_create_copy', { name: 'bad.json', content: '{invalid}' })).rejects.toThrow()
  expect(await readdir(root)).toEqual(['source.txt'])
})

it('does not repeat denied approval, and cancellation prevents output', async () => {
  const path = join(root, 'source.txt')
  await writeFile(path, 'private content')
  let approvals = 0
  const call = tools(async () => { approvals++; return false })
  await expect(call('file_read', { path })).rejects.toThrow('declined')
  await expect(call('file_read', { path })).rejects.toThrow('declined')
  expect(approvals).toBe(1)
  await expect(call('file_create_copy', { name: 'copy.txt', content: 'x' }, AbortSignal.abort())).rejects.toThrow()
  expect(await readdir(root)).toEqual(['source.txt'])
})

it('does not even resolve an unapproved source, including metadata-only revision attempts', async () => {
  const call = tools(async () => false)
  const path = join(root, 'not-present.txt')
  await expect(call('file_read', { path })).rejects.toThrow('declined')
  await expect(call('file_create_copy', { name: 'copy.txt', sourcePath: path, expectedSha256: '0'.repeat(64), content: 'x' })).rejects.toThrow('declined')
  expect(await readdir(root)).toHaveLength(0)
})

it('paginates complete UTF-8 content and returns the same artifact for duplicate writes', async () => {
  const call = tools()
  const content = '한글,quoted\n'.repeat(3000)
  const result = await call('file_create_copy', { name: 'table.csv', content })
  expect(result.truncated).toBe(true)
  const tail = await call('file_read', { path: result.path, offset: result.nextOffset })
  expect(result.content + tail.content).toBe(content)
  const repeat = await call('file_create_copy', { name: 'table.csv', content })
  expect(repeat.artifact).toBe(result.artifact)
  expect(await readdir(join(root, 'outputs'))).toHaveLength(1)
})

it('rejects binary, oversized and path-escaping reads or artifact links', async () => {
  const call = tools()
  const path = join(root, 'data.txt')
  await writeFile(path, Buffer.from([0xff, 0xfe, 0]))
  await expect(call('file_read', { path })).rejects.toThrow()
  await writeFile(path, 'x'.repeat(20_000_001))
  await expect(call('file_read', { path })).rejects.toThrow('20 MB')
  await expect(resolveArtifact(join(root, 'outputs'), '../secret.txt')).rejects.toThrow()
})

it.skipIf(process.platform === 'win32')('does not reveal a generated-name symlink outside the output folder', async () => {
  const out = join(root, 'outputs')
  await mkdir(out)
  const target = join(root, 'secret.txt')
  await writeFile(target, 'keep private')
  const id = '12345678-1234-1234-1234-123456789012-note.txt'
  await symlink(target, join(out, id))
  await expect(resolveArtifact(out, id)).rejects.toThrow('outside')
  const call = tools()
  const approved = join(root, 'approved.txt')
  await writeFile(approved, 'approved content')
  await call('file_read', { path: approved })
  await rm(approved)
  await symlink(target, approved)
  await expect(call('file_read', { path: approved })).rejects.toThrow('target changed')
})

it('creates a bulk workbook with literal strings and formulas whose values are computed from the cells', async () => {
  const tool = workbookTool(join(root, 'outputs'))
  const result = JSON.parse(await tool.run({ name: 'summary.xlsx', sheet: 'Summary', rows: [['Item', 'Count', 'Rate', 'Amount'], ['Alpha', 8, 1200, { formula: 'B2*C2' }], ['=literal', 3, 2500, { formula: 'B3*C3' }]] }, context))
  expect(result.rows[1]).toEqual(['Alpha', 8, 1200, { formula: 'B2*C2', calculatedValue: 9600 }])
  expect(result.rows[2][0]).toBe('=literal')
  expect(result.formulaCount).toBe(2)
  expect(result.verification).toContain('NOT verified')
  expect(await resolveArtifact(join(root, 'outputs'), result.artifact)).toBe(result.path)
})

it('stores the value of every formula in the file, so a reader that does not recalculate sees the numbers', async () => {
  const tool = workbookTool(join(root, 'outputs'))
  const rows = [['Shelf', 'Crates', 'Weight'], ['North', 14, 2.5], ['South', 9, 4], ['East', 0, 7.25],
    ['All', { formula: 'SUM(B2:B4)' }, { formula: 'ROUND(AVERAGE(C2:C4),1)' }],
    ['Check', { formula: 'IF(B5>20,B5-MIN(B2:B4),0)' }, { formula: "Shelves!B5*-2+10%" }],
    ['Broken', { formula: 'B2/B4' }, { formula: 'A2+1' }],
    ['south', { formula: 'SUMIF(A2:A4,A8,B2:B4)' }, { formula: 'COUNTIF(B2:B6,23)' }]]
  const result = JSON.parse(await tool.run({ name: 'shelves.xlsx', sheets: [{ sheet: 'Shelves', rows }, { sheet: 'Other', rows: [[{ formula: 'SUM(Shelves!B2:C4)' }, { formula: 'B1' }]] }] }, context))
  const XLSX = await import('xlsx')
  const book = XLSX.read(await readFile(result.path), { type: 'buffer' })
  const stored = (sheet: string, at: string) => (book.Sheets[sheet]![at] as { v?: unknown } | undefined)?.v
  expect([stored('Shelves', 'B5'), stored('Shelves', 'C5'), stored('Shelves', 'B6'), stored('Shelves', 'C6')]).toEqual([23, 4.6, 23, -45.9])
  expect(stored('Other', 'A1')).toBe(36.75)
  expect([stored('Shelves', 'B7'), stored('Shelves', 'C7'), stored('Other', 'B1')]).toEqual([undefined, undefined, undefined])
  expect([stored('Shelves', 'B8'), stored('Shelves', 'C8')]).toEqual([9, 2])
  await expect(tool.run({ name: 'text.xlsx', sheet: 'A', rows: [['north', 1], [{ formula: 'SUMIF(A1:A1,"north",B1:B1)' }, 2]] }, context)).rejects.toThrow('put the text in a cell')
  expect(result.sheets[0].rows[6]).toEqual(['Broken', { formula: 'B2/B4', calculatedValue: 'not calculated' }, { formula: 'A2+1', calculatedValue: 'not calculated' }])
})

it('a text file is read whatever its name ends in, and a file that is not text is refused in words', async () => {
  const plain = join(root, 'RELEASE-TRAIN'), rules = join(root, 'ferry.toml'), packed = join(root, 'tide.bin')
  await writeFile(plain, '7.2.0\n')
  await writeFile(rules, 'berth = 4\n')
  await writeFile(packed, Buffer.from([0x89, 0x00, 0xff, 0xfe, 0x01]))
  expect((await tools()('file_read', { path: plain })).content).toBe('7.2.0\n')
  expect((await tools()('file_read', { path: rules })).content).toBe('berth = 4\n')
  await expect(tools()('file_read', { path: packed })).rejects.toThrow('This file is not text, so no content was read.')
})

it('a table read carries, for a column of dates, how many days before today each row is, counted by code', async () => {
  const path = join(root, 'loans.csv'), now = new Date()
  const back = (days: number) => { const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days); return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}` }
  await writeFile(path, `borrower,lent on,book\nhan,${back(14)},atlas\nseo,${back(15)},\nmoon,${back(92)},herbal\nyu,${back(-3)},almanac\n`)
  const [sums] = (await tools()('file_read', { path })).sums
  expect(sums.days).toEqual([{ column: 'lent on', today: back(0), daysBeforeToday: [14, 15, 92, -3] }])
  const loose = join(root, 'loose.csv')
  await writeFile(loose, 'borrower,lent on\nhan,2026-02-30\nseo,last week\n')
  expect((await tools()('file_read', { path: loose })).sums).toBeUndefined()
})

it('a table read counts the rows and sums of each day of a date column, however many days it holds', async () => {
  const path = join(root, 'ferry.csv'), lines = ['sailed,pier,cars']
  for (let trip = 0; trip < 60; trip++) lines.push(`2031-03-${String(1 + trip % 20).padStart(2, '0')},${['east', 'west'][trip % 2]},${trip % 7}`)
  await writeFile(path, lines.join('\n') + '\n')
  const [sums] = (await tools()('file_read', { path })).sums
  expect(sums.by).toContainEqual({ sailed: '2031-03-04', rows: 3, cars: 3 + 2 + 1 })
  expect(sums.by.filter((line: Record<string, unknown>) => 'sailed' in line)).toHaveLength(20)
  expect(sums.by).toContainEqual({ pier: 'west', rows: 30, cars: lines.slice(1).filter(line => line.includes('west')).reduce((sum, line) => sum + Number(line.split(',')[2]), 0) })
  const once = join(root, 'once.csv')
  await writeFile(once, 'sailed,cars\n2031-03-01,4\n2031-03-02,5\n2031-03-03,6\n')
  expect((await tools()('file_read', { path: once })).sums[0].by).toEqual([])
})

it('a table read carries its sums by code, for each value of the columns that repeat and for each pair of them', async () => {
  const path = join(root, 'crates.csv')
  const lines = ['dock,grade,item,crates,note']
  for (const dock of ['north', 'south']) for (const grade of ['a', 'b', 'c']) for (const [at, item] of ['pear', 'plum', 'fig', 'lime'].entries()) lines.push(`${dock},${grade},${item},"1,${100 + at * 7 + (dock === 'south' ? 30 : 0) + (grade === 'b' ? 5 : 0)}",row ${lines.length}`)
  await writeFile(path, '\uFEFF' + lines.join('\n') + '\n')
  const read = await tools()('file_read', { path })
  const [sums] = read.sums
  expect(sums.rows).toBe(24)
  expect(sums.total).toEqual({ rows: 24, crates: 27052 })
  expect(sums.by).toContainEqual({ dock: 'south', rows: 12, crates: 13706 })
  expect(sums.by).toContainEqual({ dock: 'south', grade: 'b', rows: 4, crates: 4582 })
  expect(sums.by).toContainEqual({ grade: 'c', item: 'fig', rows: 2, crates: 2258 })
  expect(sums.by.some((line: Record<string, unknown>) => 'note' in line)).toBe(false)
  const text = join(root, 'plain.csv')
  await writeFile(text, 'name,town\nkim,busan\nlee,daegu\npark,busan\n')
  expect((await tools()('file_read', { path: text })).sums).toBeUndefined()
  const book = workbookTool(join(root, 'outputs'))
  const made = JSON.parse(await book.run({ name: 'crates.xlsx', sheet: 'Crates', rows: [['dock', 'crates'], ['north', 3], ['south', 4], ['north', 5], ['south', { formula: 'B2+B3' }]] }, context))
  const sheet = (await tools()('file_read', { path: made.path })).sums
  expect(sheet).toEqual([{ sheet: 'Crates', rows: 4, total: { rows: 4, crates: 19 }, by: [{ dock: 'north', rows: 2, crates: 8 }, { dock: 'south', rows: 2, crates: 11 }], computed: expect.any(String) }])
})

it('refuses nonrectangular workbooks and external or executable formula features', async () => {
  const tool = workbookTool(join(root, 'outputs'))
  for (const rows of [[[1], [2, 3]], [[{ formula: 'WEBSERVICE("https://example.com")' }]], [[{ formula: 'HYPERLINK(A1)' }]], [[{ formula: '[other.xlsx]A1' }]], [[{ formula: 'cmd|anything' }]]]) {
    await expect(tool.run({ name: 'summary.xlsx', sheet: 'Summary', rows }, context)).rejects.toThrow()
  }
  expect(await readdir(root)).toHaveLength(0)
})

it('creates multiple sheets with local cross-sheet formulas while rejecting unknown or external targets', async () => {
  const tool = workbookTool(join(root, 'outputs'))
  const sheets = [{ sheet: 'Summary', rows: [[{ formula: "SUM('Prepaid Expenses'!A1:A2)" }]] }, { sheet: 'Prepaid Expenses', rows: [[12], [18]] }]
  const result = JSON.parse(await tool.run({ name: 'linked.xlsx', sheets }, context))
  expect(result.sheets.map((sheet: { sheet: string }) => sheet.sheet)).toEqual(['Summary', 'Prepaid Expenses'])
  const XLSX = await import('xlsx')
  const workbook = XLSX.read(await readFile(result.path), { type: 'buffer', sheetStubs: true })
  expect(workbook.SheetNames).toEqual(['Summary', 'Prepaid Expenses'])
  expect(workbook.Sheets.Summary!.A1.f).toBe("SUM('PREPAID EXPENSES'!A1:A2)")
  for (const formula of ["'Missing'!A1", "'[external.xlsx]Prepaid Expenses'!A1", "WEBSERVICE('Prepaid Expenses'!A1)"]) {
    await expect(tool.run({ name: 'bad.xlsx', sheets: [{ sheet: 'Summary', rows: [[{ formula }]] }, sheets[1]] }, context)).rejects.toThrow()
  }
  await expect(tool.run({ name: 'bad.xlsx', sheets: [sheets[1], sheets[1]] }, context)).rejects.toThrow()
  await expect(tool.run({ name: 'bad.xlsx', sheets, sheet: 'Extra', rows: [[1]] }, context)).rejects.toThrow()
})

it('rejects CSV formula injection while preserving numeric negatives and quoted multiline values', async () => {
  const call = tools()
  for (const content of ['name,value\nitem,=1+2', 'name,value\nitem,"\t=HYPERLINK(A1)"', 'name,value\nitem,@SUM(A1)', 'sep=;\nname;value\nitem;=1+2', 'name;value\nitem;=1+2']) {
    await expect(call('file_create_copy', { name: 'unsafe.csv', content })).rejects.toThrow('formula-like')
  }
  const content = 'name,value,change\n"two\nlines",-123.45,+8.25%\n"a,b",+2,"-1,204"'
  const result = await call('file_create_copy', { name: 'safe.csv', content })
  expect(result.content).toBe(content)
})

it.each(['table.csv', 'table.CSV', 'table.tsv', 'table.TSV'])('preserves quoted delimiters, quotes, multiline cells, BOM and CRLF in %s', async (name) => {
  const delimiter = name.toLowerCase().endsWith('.tsv') ? '\t' : ','
  const content = `\uFEFFname${delimiter}note${delimiter}value\r\n한글${delimiter}"contains${delimiter}separator ""quoted""\r\nnext line"${delimiter}-12.5\r\nempty${delimiter}${delimiter}\r\n`
  const call = tools()
  const output = await call('file_create_copy', { name, content })
  expect(await readFile(output.path, 'utf8')).toBe(content)
  expect(output.tableValidation).toEqual({ valid: true, format: name.slice(-3).toLowerCase(), rows: 3, columns: 3 })
  expect((await call('file_read', { path: output.path })).tableValidation).toEqual(output.tableValidation)
})

it.each([
  ['table.csv', 'id,reason,status\nA1,Waiting,verified\nA2,Still waiting, incoming tomorrow,verified\n', 3, 4, 'Expected 3 columns but found 4'],
  ['table.csv', 'a,b,c\n1,2\n', 2, 3, 'Expected 3 columns but found 2'],
  ['table.tsv', 'a\tb\n1\t2\t\n', 2, 3, 'Expected 2 columns but found 3'],
  ['table.csv', 'a,b\n1,un"quoted\n', 2, 2, 'Unexpected quote'],
  ['table.tsv', 'a\tb\n1\t"unterminated\nnext line', 2, 2, 'Unclosed quoted cell'],
  ['table.csv', 'a,b\n1,"quoted"suffix\n', 2, 2, 'Unexpected text after a closing quote'],
  ['table.csv', 'a,b\n1,"first\nsecond"\n\n', 3, 2, 'Expected 2 columns but found 1'],
])('rejects malformed %s before saving and identifies the logical row and column', async (name, content, row, column, reason) => {
  const call = tools()
  await expect(call('file_create_copy', { name, content })).rejects.toThrow(`row ${row}, column ${column}: ${reason}`)
  expect(await readdir(root)).toEqual([])
})

it('also validates direct artifact saves, without creating an artifact or receipt for malformed tables', async () => {
  await expect(saveArtifact(join(root, 'outputs'), 'bad.csv', Buffer.from('a,b\n1,2,3'))).rejects.toThrow('row 2, column 3')
  await expect(saveArtifact(join(root, 'outputs'), 'unsafe.TSV', Buffer.from('a\tb\n1\t"\t=1+2"'))).rejects.toThrow('formula-like')
  expect(await readdir(root)).toEqual([])
})

it('keeps malformed input readable for repair and validates beyond the displayed page', async () => {
  const path = join(root, 'source.csv')
  const content = 'id,note\n' + 'item,waiting\n'.repeat(3000) + 'last,waiting, incoming tomorrow\n'
  await writeFile(path, content)
  const call = tools()
  const source = await call('file_read', { path })
  expect(source.truncated).toBe(true)
  expect(source.content).not.toContain('incoming tomorrow')
  expect(source.tableValidation).toMatchObject({ valid: false, columns: 2, error: { row: 3002, column: 3, message: expect.stringContaining('found 3') } })
  const corrected = content.replace('last,waiting, incoming tomorrow', 'last,"waiting, incoming tomorrow"')
  const output = await call('file_create_copy', { name: 'repaired.csv', content: corrected, sourcePath: path, expectedSha256: source.sha256 })
  expect(output.tableValidation).toEqual({ format: 'csv', valid: true, rows: 3002, columns: 2 })
  expect(await readFile(path, 'utf8')).toBe(content)
})

it('reports invalid quotes on read without hiding or silently changing the source', async () => {
  const path = join(root, 'source.tsv')
  const content = 'id\tnote\n1\t"unfinished'
  await writeFile(path, content)
  const source = await tools()('file_read', { path })
  expect(source.content).toBe(content)
  expect(source.tableValidation).toMatchObject({ valid: false, error: { row: 2, column: 2, message: expect.stringContaining('Unclosed') } })
})

it('checks control again before saving and verifies all rows beyond the preview limit', async () => {
  const tool = workbookTool(join(root, 'outputs'), () => { throw new Error('Control stopped') })
  const args = { name: 'bulk.xlsx', sheet: 'Data', rows: Array.from({ length: 100 }, (_, index) => [index, index * 17]) }
  await expect(tool.run(args, context)).rejects.toThrow('Control stopped')
  expect(await readdir(root)).toHaveLength(0)
  const output = JSON.parse(await workbookTool(join(root, 'outputs')).run(args, context))
  expect(output.truncated).toBe(true)
  expect(output.rowCount).toBe(100)
  expect(output.completeReadback).toBe(true)
})

it('find_files returns name/path candidates only when a finder is available, and is absent otherwise', async () => {
  const seen: string[] = []
  const withFinder = fileWorkTools({
    directory: join(root, 'outputs'),
    approveRead: async () => true,
    findFiles: async (query) => { seen.push(query); return { matches: query.includes('budget') ? [{ path: join(root, 'Q3 budget.xlsx'), name: 'Q3 budget.xlsx', folder: root, modified: '2026-09-01T00:00:00.000Z' }] : [], limited: false } },
  })
  const find = withFinder.find((tool) => tool.name === 'find_files')!
  const hit = JSON.parse(await find.run({ query: 'budget' }, { task: 'find it' }))
  expect(seen).toEqual(['budget'])
  expect(hit.matches).toHaveLength(1)
  expect(hit.matches[0].name).toBe('Q3 budget.xlsx')
  expect(JSON.stringify(hit)).not.toContain('content')
  const crate = fileWorkTools({ directory: join(root, 'outputs'), approveRead: async () => true, findFiles: async () => ({ matches: Array.from({ length: 34 }, (_, i) => ({ path: join(root, 'attic', `ledger-${i}.pdf`), name: `ledger-${i}.pdf`, folder: join(root, 'attic') })), limited: false }) }).find((tool) => tool.name === 'find_files')!
  const all = JSON.parse(await crate.run({ query: 'attic' }, { task: 'sort the attic' }))
  expect(all.matches).toHaveLength(34)
  expect(all.matches[33]).toEqual({ path: join(root, 'attic', 'ledger-33.pdf') })
  expect(all.limited).toBe(false)
  const miss = JSON.parse(await find.run({ query: 'nowhere' }, { task: 'find it' }))
  expect(miss.matches).toEqual([])
  await expect(find.run({ query: '' }, { task: 'find it' })).rejects.toThrow()
  await expect(find.run({ query: 'x'.repeat(121) }, { task: 'find it' })).rejects.toThrow()
  expect(fileWorkTools({ directory: join(root, 'outputs'), approveRead: async () => true }).some((tool) => tool.name === 'find_files')).toBe(false)
})

it('reads an approved script as text in full, and only after approval', async () => {
  const path = join(root, 'audit.py')
  await writeFile(path, 'print("audited")\n')
  const source = await tools()('file_read', { path })
  expect(source).toMatchObject({ content: 'print("audited")\n', offset: 0, nextOffset: null, truncated: false })
  expect(source.sha256).toMatch(/^[a-f0-9]{64}$/)
  await expect(tools(async () => false)('file_read', { path })).rejects.toThrow('declined')
  await expect(tools()('file_create_copy', { name: 'audit.py', content: 'print(1)\n' })).rejects.toThrow()
})

it('file_read opens an output of this chat by the name the person sees, the newest of two with that name, and refuses any other bare name', async () => {
  const call = tools()
  const first = await call('file_create_copy', { name: '도자기-수업-출석부.csv', content: '이름,출석\n다온,O\n' })
  await new Promise(done => setTimeout(done, 20))
  const second = await call('file_create_copy', { name: '도자기-수업-출석부.csv', content: '이름,출석\n다온,O\n하람,X\n' })
  expect(first.path).not.toBe(second.path)
  const read = await call('file_read', { path: '도자기-수업-출석부.csv' })
  expect(read.path).toBe(second.path)
  expect(read.content).toBe('이름,출석\n다온,O\n하람,X\n')
  await expect(call('file_read', { path: '가마-일정표.csv' })).rejects.toThrow('Supply an absolute path to a supported saved file.')
  await expect(call('file_read', { path: 'outputs/도자기-수업-출석부.csv' })).rejects.toThrow('Supply an absolute path to a supported saved file.')
  await writeFile(join(root, '유약-목록.csv'), 'x\n')
  await expect(call('file_read', { path: '유약-목록.csv' })).rejects.toThrow('Supply an absolute path to a supported saved file.')
  expect((await call('file_read', { path: first.path })).content).toBe('이름,출석\n다온,O\n')
})

it('a bare name opens only this chat\'s outputs, never a same-named file another chat saved in the shared folder', async () => {
  const directory = join(root, 'outputs')
  const earlier = await saveArtifact(directory, '등산-준비물.txt', Buffer.from('물, 장갑\n'))
  await new Promise(done => setTimeout(done, 20))
  await saveArtifact(directory, '등산-준비물.txt', Buffer.from('스틱, 모자\n'))
  const asked: string[] = []
  const read = fileWorkTools({ directory, approveRead: async (path) => { asked.push(path); return path === earlier.path }, outputs: () => [earlier.path] }).find((tool) => tool.name === 'file_read')!
  expect(JSON.parse(await read.run({ path: '등산-준비물.txt' }, context)).content).toBe('물, 장갑\n')
  expect(asked).toEqual([earlier.path])
  const stranger = fileWorkTools({ directory, approveRead: async () => true }).find((tool) => tool.name === 'file_read')!
  await expect(stranger.run({ path: '등산-준비물.txt' }, context)).rejects.toThrow('Supply an absolute path to a supported saved file.')
})

const shelf = async (files: Record<string, string | Buffer>, approveRead = async () => true) => {
  const home = join(root, '서류함'), hidden = join(root, 'private')
  await mkdir(hidden, { recursive: true })
  for (const [name, content] of Object.entries(files)) { await mkdir(join(home, name, '..'), { recursive: true }); await writeFile(join(home, name), content) }
  const all = fileWorkTools({ directory: join(root, 'outputs'), approveRead, findFiles: (query, signal) => findLocalFiles([home], hidden, query, signal) })
  return { home, call: async (name: string, args: Record<string, unknown>) => JSON.parse(await all.find((tool) => tool.name === name)!.run(args, context)) }
}

it('file_read opens a saved file by the name the person said, in one call, when exactly one file has it', async () => {
  const { home, call } = await shelf({ '등산 모임 회비 정산.md': '# 회비\n- 가을 산행 4만 원\n', '동호회/악보 목록 (봄).csv': '곡,조\n봄의 왈츠,G\n', '동호회/연습 일지.txt': '화요일 합주\n' })
  expect(await call('file_read', { path: '등산 모임 회비 정산.md' })).toMatchObject({ path: join(home, '등산 모임 회비 정산.md'), content: '# 회비\n- 가을 산행 4만 원\n' })
  expect((await call('file_read', { path: '악보 목록 (봄).csv' })).content).toBe('곡,조\n봄의 왈츠,G\n')
  expect((await call('file_read', { path: '동호회/연습 일지.txt' })).content).toBe('화요일 합주\n')
  expect((await call('file_read', { path: '동호회\\연습 일지.txt' })).content).toBe('화요일 합주\n')
  expect((await call('file_read', { path: '등산 모임 회비 정산.md'.normalize('NFD') })).content).toContain('가을 산행')
})

it('file_read names every candidate when several files share the name, and says so when none does', async () => {
  const { home, call } = await shelf({ '2월/화분 물주기 표.csv': '화분,요일\n몬스테라,월\n', '3월/화분 물주기 표.csv': '화분,요일\n몬스테라,목\n', '화분 물주기 표 초안.csv': 'x\n' })
  const several = await call('file_read', { path: '화분 물주기 표.csv' }).catch((error: Error) => error.message)
  expect(several).toContain('2 saved files have that name')
  expect(several).toContain(join(home, '2월', '화분 물주기 표.csv'))
  expect(several).toContain(join(home, '3월', '화분 물주기 표.csv'))
  expect(several).not.toContain('초안')
  expect((await call('file_read', { path: '3월/화분 물주기 표.csv' })).content).toContain('목')
  await expect(call('file_read', { path: '분갈이 일정.csv' })).rejects.toThrow('No saved file is named 분갈이 일정.csv')
  await expect(call('file_read', { path: '물주기 표.csv' })).rejects.toThrow('No saved file is named')
})

it('a file found by name still passes the read approval, and the workbook and package readers take a name too', async () => {
  const XLSX = await import('xlsx')
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['모종', 12], ['상토', 3]]), '텃밭')
  const files = { '텃밭 준비물.xlsx': XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer, '씨앗 주문.md': '상추 2봉\n' }
  const refused = await shelf(files, async () => false)
  await expect(refused.call('file_read', { path: '씨앗 주문.md' })).rejects.toThrow('declined')
  const { call } = await shelf(files)
  expect(JSON.stringify(await call('file_read_workbook', { path: '텃밭 준비물.xlsx', sheet: '텃밭' }))).toContain('모종')
  expect(JSON.stringify(await call('file_read_package', { path: '텃밭 준비물.xlsx' }))).toContain('xl/workbook.xml')
})
