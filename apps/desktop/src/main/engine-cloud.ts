import { gateModelCalls } from './model-call-gate.js'
import { delimiter, dirname, join } from 'node:path'
import { setCloudEngineFactory, traced, traceFolder, type Engine } from 'core'
import { ClaudeEngine, type ClaudeInputs } from './engine-claude.js'
import { SessionPool } from './engine-claude-session.js'
import { CodexEngine } from './engine-codex.js'
import { afterFirstClaudeSession, claudeSessionStarted, installedClaudeBinary, loadClaudeSdk } from './claude-runtime.js'
import { accountEnvironment, activeAccountProfile } from './account-profiles.js'
import { brainConnection, clearBrainConnection, connectionFetch, hasBrainConnection, loadBrainConnections, probeConnection } from './brain-connections.js'
import { logSessionTools } from './session-diagnostics.js'
import type { CloudLoginOptions } from './run-text.js'

export { codexBinary } from './codex-binary.js'

export type CloudEngineId = 'claude' | 'codex'

export function claudeBinary(): string | null {
  return installedClaudeBinary()
}

export function withHelpersOnPath(binary: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const helpers = join(dirname(dirname(binary)), 'codex-path')
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) if (value !== undefined) out[key] = value
  const key = Object.keys(out).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
  out[key] = out[key] ? `${helpers}${delimiter}${out[key]}` : helpers
  return out
}

export interface CloudEngine extends Engine {
  readonly id: CloudEngineId
  readonly label: string
  login(options?: CloudLoginOptions): Promise<{ ok: boolean; message?: string }>
  logout(): Promise<void>
  forgetStatus?(): void
  confirmAuth?(): void
}


const claudeSessions = new SessionPool()

export const claudeInputs: ClaudeInputs = {
  binary: claudeBinary,
  sdk: loadClaudeSdk,
  env: profile => accountEnvironment('claude', profile),
  loadConnections: loadBrainConnections,
  hasConnection: profile => hasBrainConnection('claude', profile),
  connection: profile => brainConnection('claude', profile),
  fetch: connectionFetch,
  clearConnection: profile => clearBrainConnection('claude', profile),
  probeConnection: profile => probeConnection('claude', undefined, profile),
  logTools: job => logSessionTools('claude', job),
  started: claudeSessionStarted,
  afterFirstSession: afterFirstClaudeSession,
  sessions: claudeSessions,
}

export function claudeEngine(profile = activeAccountProfile('claude')): ClaudeEngine {
  return new ClaudeEngine(claudeInputs, profile)
}

export function closeClaudeSessions(): void {
  claudeSessions.closeAll()
}

const instances = new Map<string, CloudEngine>()

export function cloudEngine(id: CloudEngineId, profile = activeAccountProfile(id)): CloudEngine {
  const key = `${id}:${profile}`
  let engine = instances.get(key)
  if (!engine) {
    const trace = process.env['ENGRAM_TRACE']?.trim()
    engine = traced(gateModelCalls(id === 'claude' ? claudeEngine(profile) : new CodexEngine(profile)), trace ? traceFolder(trace) : undefined)
    instances.set(key, engine)
  }
  return engine
}

export function closeEngineSession(key: string): void {
  for (const id of ['claude', 'codex'] as const) cloudEngine(id).closeSession?.(key)
}

export function installCloudEngines(): void {
  setCloudEngineFactory((id) => cloudEngine(id))
}
