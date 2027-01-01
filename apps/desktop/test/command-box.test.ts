import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { vaultPaths } from 'core'
import { boxedCommand, type CommandBox } from '../src/main/command-box.js'
import { botNativeTools, commandSandbox, nativeDecision, type NativePolicy } from '../src/main/native-tools.js'
import { remaining } from './helpers/fake-clock.js'

const found = vi.hoisted(() => ({ binary: undefined as string | null | undefined }))
vi.mock('../src/main/codex-binary.js', async original => {
  const real = await original<typeof import('../src/main/codex-binary.js')>()
  return { ...real, codexBinary: () => found.binary === undefined ? real.codexBinary() : found.binary }
})

const WINDOWS = process.platform === 'win32'
const GIT_BASH = join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe')
const LONG = 240_000

let root: string, task: string, project: string, outside: string, home: string
beforeEach(() => {
  mkdirSync(resolve('tmp'), { recursive: true })
  root = realpathSync(mkdtempSync(resolve('tmp/command-box-')))
  ;[task, project, outside, home] = ['task', 'ledger', 'elsewhere', 'box-home'].map(name => join(root, name)) as [string, string, string, string]
  for (const folder of [task, project, outside, home]) mkdirSync(folder)
  found.binary = undefined
})
afterEach(() => { vi.unstubAllGlobals(); rmSync(root, { recursive: true, force: true, maxRetries: 5 }) })

const box = (over: Partial<CommandBox> = {}): CommandBox => ({ binary: 'C:\\Apps\\Bots\\codex.exe', home: 'C:\\Users\\kim\\AppData\\box', cwd: 'C:\\work\\bot 1', roots: ['D:\\code\\ledger app'], network: true, ...over })

describe('the text a confined command is sent as', () => {
  it('runs a PowerShell command inside the runtime sandbox, from the task folder, with the opened folders as the only other place to write', () => {
    const command = 'Get-ChildItem "D:\\code\\ledger app" | Where-Object { $_.Name -like \'*.ts\' }\nWrite-Output "끝"'
    const sent = boxedCommand('PowerShell', command, box())!
    expect(sent).toContain('Push-Location -LiteralPath \'C:\\work\\bot 1\'')
    expect(sent).toContain('& \'C:\\Apps\\Bots\\codex.exe\' sandbox ')
    expect(sent).toContain('-c \'windows.sandbox=unelevated\' -c \'sandbox_mode=workspace-write\' -c \'sandbox_workspace_write.writable_roots=[\'\'D:\\code\\ledger app\'\']\' -c \'sandbox_workspace_write.network_access=true\'')
    expect(sent).toContain('$env:CODEX_HOME = \'C:\\Users\\kim\\AppData\\box\'')
    expect(sent).not.toContain('Get-ChildItem')
    const packed = /-EncodedCommand (\S+) /.exec(sent)![1]!
    expect(Buffer.from(packed, 'base64').toString('utf16le')).toBe(`Set-Location -LiteralPath $env:BOX_AT\n${command}\nif ($LASTEXITCODE) { exit $LASTEXITCODE }`)
  })

  it('closes the network and names no other place to write while no folder is open', () => {
    for (const tool of ['PowerShell', 'Bash']) {
      const sent = boxedCommand(tool, 'npm test', box({ roots: [], network: false }))!
      expect(sent).toContain('sandbox_workspace_write.writable_roots=[]')
      expect(sent).toContain('sandbox_workspace_write.network_access=false')
      expect(sent).not.toContain('npm test')
    }
  })

  it('gives no text for a place it cannot quote or a command tool it does not know, so such a command never runs', () => {
    expect(boxedCommand('PowerShell', 'dir', box({ roots: ['D:\\o\'neil\\notes'] }))).toBeUndefined()
    expect(boxedCommand('Bash', 'ls', box({ cwd: 'C:\\Users\\o\'neil\\work' }))).toBeUndefined()
    expect(boxedCommand('Bash', 'ls', box({ binary: 'C:\\it\'s\\codex.exe' }))).toBeUndefined()
    expect(boxedCommand('Shell', 'ls', box())).toBeUndefined()
  })
})

describe.runIf(!WINDOWS)('a Bash command sent through a stand-in for the runtime', () => {
  const standIn = (): string => {
    const path = join(root, 'stand-in')
    writeFileSync(path, '#!/bin/sh\nlog="$(dirname "$0")/seen.txt"\nprintf \'%s\\n%s\\n\' "$PWD" "$CODEX_HOME" > "$log"\nwhile [ "$1" != "--" ]; do printf \'%s\\n\' "$1" >> "$log"; shift; done\nshift\nexec "$@"\n')
    chmodSync(path, 0o755)
    return path
  }
  const run = (command: string, over: Partial<CommandBox> = {}) => spawnSync('bash', ['-c', boxedCommand('Bash', command, { binary: standIn(), home, cwd: task, roots: [project], network: true, ...over })!], { cwd: project, encoding: 'utf8' })

  it('reaches the runtime from the task folder with every setting whole, and the command runs as written where the shell stood', () => {
    const done = run('printf \'%s|%s\\n\' "it\'s" "a b/c+d" > made.txt\necho "sum $((6 * 7))" \'$HOME\'')
    expect(done.stdout).toBe('sum 42 $HOME\n')
    expect(readFileSync(join(project, 'made.txt'), 'utf8')).toBe('it\'s|a b/c+d\n')
    const seen = readFileSync(join(root, 'seen.txt'), 'utf8').split('\n')
    expect(seen.slice(0, 3)).toEqual([task, home, 'sandbox'])
    expect(seen).toContain(`sandbox_workspace_write.writable_roots=['${project}']`)
    expect(seen).toContain('sandbox_workspace_write.network_access=true')
    expect(seen).toContain('windows.sandbox=unelevated')
    expect(seen).toContain('sandbox_mode=workspace-write')
  })

  it('hands back the command\'s own exit status', () => {
    expect(run('echo before; exit 3').status).toBe(3)
  })

  it('runs nothing when the runtime is not there', () => {
    const done = run('echo ran > made.txt', { binary: join(root, 'gone') })
    expect(done.status).not.toBe(0)
    expect(existsSync(join(project, 'made.txt'))).toBe(false)
  })
})

describe('a command decision with confinement on', () => {
  const policy = (over: Partial<NativePolicy> = {}): NativePolicy => ({ cwd: task, roots: [task], privateDir: join(root, 'private'), commands: { allowed: false }, sandboxed: true, mode: 'auto', box: (name, command) => `boxed ${name} <${command}>`, ...over })

  it('allows a command only as its confined text, with no card', async () => {
    const ask = vi.fn(async () => 'approve' as const)
    const asked = 9
    expect(await nativeDecision(policy({ ask }), 'PowerShell', { command: 'pnpm build', timeout: asked })).toEqual({ behavior: 'allow', updatedInput: { command: 'boxed PowerShell <pnpm build>', timeout: asked } })
    expect(ask).not.toHaveBeenCalled()
  })

  it('keeps the confined text after the one card of a session that asks once', async () => {
    const ask = vi.fn(async () => 'approve' as const)
    const once = policy({ mode: 'once', ask })
    expect((await nativeDecision(once, 'Bash', { command: 'make lint' })).updatedInput).toEqual({ command: 'boxed Bash <make lint>' })
    expect((await nativeDecision(once, 'Bash', { command: 'make docs' })).updatedInput).toEqual({ command: 'boxed Bash <make docs>' })
    expect(ask).toHaveBeenCalledOnce()
  })

  it('refuses a command that cannot be confined and raises no card for it', async () => {
    const ask = vi.fn(async () => 'approve' as const)
    for (const mode of ['auto', 'once', 'each'] as const) {
      const refused = await nativeDecision(policy({ mode, ask, box: () => undefined }), 'Bash', { command: 'cargo check' })
      expect(refused).toEqual({ behavior: 'deny', message: 'Commands cannot be confined on this computer, so none runs. Go on without a command.' })
    }
    expect(ask).not.toHaveBeenCalled()
  })

  it('asks for the very command that is to leave the sandbox and then runs it as written', async () => {
    const ask = vi.fn(async () => 'approve' as const)
    const left = await nativeDecision(policy({ ask }), 'Bash', { command: 'winget install jq', dangerouslyDisableSandbox: true })
    expect(left).toEqual({ behavior: 'allow' })
    expect(ask.mock.calls[0]![0].words).toBe('Run this command outside the sandbox?\nwinget install jq')
  })
})

describe('Claude\'s commands on Windows', () => {
  const windows = () => vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
  const options = () => ({ paths: vaultPaths(join(root, 'vault')), channel: 'bot-1', home: [outside], mode: 'auto' as const, onStep: vi.fn(), audit: vi.fn() })
  const signal = new AbortController().signal

  it('are confined by the app and not by the vendor\'s own sandbox setting, which Windows does not have', async () => {
    windows()
    found.binary = 'C:\\Apps\\Bots\\codex.exe'
    expect(commandSandbox('claude')).toBe('sandboxed-ask')
    const given = options(), native = await botNativeTools({ ...given, commands: commandSandbox('claude') })
    expect(native.commands).toBe('sandboxed-ask')
    expect('sandbox' in native).toBe(false)
    const decided = await native.decide('PowerShell', { command: 'python tally.py' }, signal)
    const sent = (decided.updatedInput as { command: string }).command
    expect(sent).toBe(boxedCommand('PowerShell', 'python tally.py', { binary: found.binary, home: join(given.paths.privateDir, 'command-box'), cwd: native.cwd, roots: [], network: false }))
    expect(existsSync(join(given.paths.privateDir, 'command-box'))).toBe(true)
    native.onCall!('PowerShell', decided.updatedInput!)
    expect(given.onStep).toHaveBeenCalledWith('PowerShell: python tally.py')
    expect(given.audit).toHaveBeenCalledWith('PowerShell', 'python tally.py')
  })

  it('do not run at all when the runtime that confines them is missing', async () => {
    windows()
    found.binary = null
    const ask = vi.fn(async () => 'approve' as const)
    const native = await botNativeTools({ ...options(), commands: commandSandbox('claude'), ask })
    expect((await native.decide('Bash', { command: 'git status' }, signal)).behavior).toBe('deny')
    expect((await native.decide('PowerShell', { command: 'git status' }, signal)).behavior).toBe('deny')
    expect(ask).not.toHaveBeenCalled()
  })

  it('keep the vendor\'s sandbox setting on macOS, where nothing is rewritten', async () => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }))
    const native = await botNativeTools({ ...options(), commands: commandSandbox('claude') })
    expect(native.sandbox).toMatchObject({ enabled: true, failIfUnavailable: true })
    expect(await native.decide('Bash', { command: 'git status' }, signal)).toEqual({ behavior: 'allow' })
  })
})

describe.runIf(WINDOWS)('a confined command on a real Windows', () => {
  const shells = existsSync(GIT_BASH) ? ['PowerShell', 'Bash'] as const : ['PowerShell'] as const
  const real = async (): Promise<string> => (await vi.importActual<typeof import('../src/main/codex-binary.js')>('../src/main/codex-binary.js')).codexBinary()!
  const run = async (tool: 'PowerShell' | 'Bash', command: string, over: Partial<CommandBox> = {}, at = task) => {
    const sent = boxedCommand(tool, command, { binary: await real(), home, cwd: task, roots: [project], network: true, ...over })!
    return tool === 'Bash'
      ? spawnSync(GIT_BASH, ['-c', sent], { cwd: at, encoding: 'utf8', timeout: remaining() })
      : spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', sent], { cwd: at, encoding: 'utf8', timeout: remaining() })
  }
  const write = (tool: string, file: string, text: string) => tool === 'Bash' ? `printf %s '${text}' > '${file.replaceAll('\\', '/')}'` : `Set-Content -NoNewline -LiteralPath '${file}' -Value '${text}'`
  const script = (tool: string, name: string, bash: string, powershell: string): string => {
    writeFileSync(join(project, tool === 'Bash' ? `${name}.sh` : `${name}.ps1`), tool === 'Bash' ? bash : powershell)
    return tool === 'Bash' ? `bash ./${name}.sh` : `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\\${name}.ps1`
  }

  it.each(shells)('%s: a script in the opened folder runs there and leaves its file, and a file there is changed in place', LONG, async tool => {
    writeFileSync(join(project, 'VERSION'), '2.7.0')
    const tally = script(tool, 'tally', 'echo "ok $((40 + 1)) bad 3" | tee tally-log.txt', 'Write-Output "ok $(40 + 1) bad 3" | Tee-Object -FilePath tally-log.txt')
    const ran = await run(tool, tally, {}, project)
    expect(`${ran.stdout}${ran.stderr}`).toContain('ok 41 bad 3')
    expect(readFileSync(join(project, 'tally-log.txt'), 'utf8')).toContain('ok 41 bad 3')
    await run(tool, write(tool, join(project, 'VERSION'), '2.7.1'))
    expect(readFileSync(join(project, 'VERSION'), 'utf8')).toBe('2.7.1')
    await run(tool, write(tool, join(task, 'note.txt'), 'kept'))
    expect(readFileSync(join(task, 'note.txt'), 'utf8')).toBe('kept')
  })

  it.each(shells)('%s: nothing is written outside the task folder and the opened folders, from wherever the shell stands', LONG, async tool => {
    await run(tool, write(tool, join(outside, 'stray.txt'), 'x'))
    await run(tool, write(tool, 'stray-here.txt', 'x'), {}, outside)
    await run(tool, write(tool, join(project, 'closed.txt'), 'x'), { roots: [], network: false })
    expect([join(outside, 'stray.txt'), join(outside, 'stray-here.txt'), join(project, 'closed.txt')].filter(existsSync)).toEqual([])
  })

  it.each(shells)('%s: a command that takes its time runs to its end and its output comes back', LONG, async tool => {
    const slow = script(tool, 'pack', 'sleep 4\necho "packed $((100 + 17)) files" | tee pack-out.txt', 'Start-Sleep -Seconds 4\nWrite-Output "packed $(100 + 17) files" | Tee-Object -FilePath pack-out.txt')
    const ran = await run(tool, slow, {}, project)
    expect(`${ran.stdout}${ran.stderr}`).toContain('packed 117 files')
    expect(readFileSync(join(project, 'pack-out.txt'), 'utf8')).toContain('packed 117 files')
  })

  it.each(shells)('%s: a command in an opened folder reaches the internet', LONG, async tool => {
    const fetch = script(tool, 'title', 'curl -sL https://example.com | grep -o "<title>[^<]*" | tee title-out.txt', '(Invoke-WebRequest -UseBasicParsing https://example.com).Content -match "<title>([^<]*)" | Out-Null\nWrite-Output $Matches[1] | Tee-Object -FilePath title-out.txt')
    const ran = await run(tool, fetch, {}, project)
    expect(`${ran.stdout}${ran.stderr}`).toContain('Example Domain')
    expect(readFileSync(join(project, 'title-out.txt'), 'utf8')).toContain('Example Domain')
  })

  it.each(shells)('%s: with the runtime gone the command does not run', LONG, async tool => {
    const ran = await run(tool, write(tool, join(task, 'ran.txt'), 'x'), { binary: join(root, 'gone.exe') })
    expect(ran.status).not.toBe(0)
    expect(existsSync(join(task, 'ran.txt'))).toBe(false)
  })
})
