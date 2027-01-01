export interface CommandBox {
  binary: string
  home: string
  cwd: string
  roots: string[]
  network: boolean
}

const quoted = (text: string): string => `'${text}'`
const slashed = (path: string): string => path.replaceAll('\\', '/')

export function boxedCommand(tool: string, command: string, box: CommandBox): string | undefined {
  if ([box.binary, box.home, box.cwd, ...box.roots].some(path => /['\r\n]/.test(path))) return undefined
  const settings = [
    'windows.sandbox=unelevated',
    'sandbox_mode=workspace-write',
    `sandbox_workspace_write.writable_roots=[${box.roots.map(quoted).join(',')}]`,
    `sandbox_workspace_write.network_access=${box.network}`,
    'sandbox_workspace_write.exclude_tmpdir_env_var=true',
    'sandbox_workspace_write.exclude_slash_tmp=true',
    'shell_environment_policy.inherit=all',
  ]
  if (tool === 'Bash') {
    const flags = settings.map(setting => `-c ${quoted(setting.replaceAll('\'', '\'\\\'\''))}`).join(' ')
    const packed = Buffer.from(command, 'utf8').toString('base64').replaceAll('/', '_').replaceAll('+', '-')
    const inner = `cd "$BOX_AT" && eval "$(printf %s ${packed} | tr _- /+ | base64 -d)"`
    return `(export BOX_AT="$PWD" CODEX_HOME=${quoted(box.home)}; cd ${quoted(slashed(box.cwd))} && ${quoted(slashed(box.binary))} sandbox ${flags} -- bash -c ${quoted(inner)})`
  }
  if (tool === 'PowerShell') {
    const flags = settings.map(setting => `-c ${quoted(setting.replaceAll('\'', '\'\''))}`).join(' ')
    const inner = `Set-Location -LiteralPath $env:BOX_AT\n${command}\nif ($LASTEXITCODE) { exit $LASTEXITCODE }`
    const packed = Buffer.from(inner, 'utf16le').toString('base64')
    return `$env:BOX_AT = (Get-Location).Path; $env:CODEX_HOME = ${quoted(box.home)}; Push-Location -LiteralPath ${quoted(box.cwd)}; try { & ${quoted(box.binary)} sandbox ${flags} -- (Get-Process -Id $PID).Path -NoProfile -NonInteractive -EncodedCommand ${packed} } finally { Pop-Location }`
  }
  return undefined
}
