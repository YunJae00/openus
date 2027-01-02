import { moveTab } from '../lib/tabRow.js'
import { useEffect, useMemo, useReducer, useState, useSyncExternalStore, type ReactNode } from 'react'
import { FileText, Globe, Image as ImageIcon, Search, X } from 'lucide-react'
import type { BotProfile, ListRow, ProfileRoutine } from 'core'
import type { BotDto } from '../../../shared/types.js'
import { Avatar, avatarFace } from '../components/Avatar.js'
import { ChatAttachment } from '../components/ChatAttachment.js'
import { useLeaving } from '../lib/useLeaving.js'
import { useEscape } from '../lib/useEscape.js'
import { linkedFiles } from '../markdown.js'
import { api } from '../api.js'
import { t, uiLocale, type StringKey } from '../i18n.js'
import { rowTime } from './time.js'

const SUNDAY = new Date(2000, 0, 2)
const clock = (hour: number, minute: number) => new Date(2000, 0, 1, hour, minute).toLocaleTimeString(uiLocale(), { hour: 'numeric', minute: '2-digit' })
const weekday = (day: number) => new Date(SUNDAY.getFullYear(), SUNDAY.getMonth(), SUNDAY.getDate() + day).toLocaleDateString(uiLocale(), { weekday: 'short' })
const RUN: Record<NonNullable<ProfileRoutine['last']>['state'], StringKey> = { started: 'profile.runStarted', done: 'profile.runDone', failed: 'profile.runFailed', stopped: 'profile.runStopped', missed: 'profile.runMissed', capped: 'profile.runCapped' }

export function routineWhen(routine: ProfileRoutine): string {
  const at = routine.schedule
  if (!at) return t('profile.whenNew')
  const time = clock(at.hour, at.minute)
  if (at.on) return t('profile.once', { date: new Date(`${at.on}T00:00`).toLocaleDateString(uiLocale(), { month: 'long', day: 'numeric' }), time })
  const days = [...at.days].sort((a, b) => a - b)
  const when = days.length === 7 ? t('profile.daily', { time }) : days.join() === '1,2,3,4,5' ? t('profile.weekdays', { time }) : t('profile.days', { days: days.map(weekday).join(', '), time })
  return at.every ? t('profile.every', { when, n: at.every }) : when
}

export function routineState(routine: ProfileRoutine): string {
  return [...routine.paused ? [t('profile.paused')] : [], ...routine.last ? [t('profile.last', { time: rowTime(routine.last.at), state: t(RUN[routine.last.state]) })] : []].join(' · ')
}

function Part({ heading, none, testId, children }: { heading: StringKey; none: boolean; testId: string; children: ReactNode }) {
  return <section className="known" data-testid={testId}>
    <h3>{t(heading)}</h3>
    {none ? <p className="known-none">{t('profile.none')}</p> : <ul>{children}</ul>}
  </section>
}

type Filed = Parameters<typeof linkedFiles>[0][number] & { at?: string; attachments?: string[] }
export type LibraryKind = 'file' | 'image' | 'page'
export interface LibraryItem { kind: LibraryKind; name: string; at: string; open: string; from: 'made' | 'sent' | 'web' }
const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i
const PAGE = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g

export function libraryItems(messages: readonly Filed[]): LibraryItem[] {
  const found = new Map<string, LibraryItem>()
  let at = ''
  const put = (item: LibraryItem) => { found.delete(item.open); found.set(item.open, item) }
  for (const message of messages) {
    at = message.at ?? at
    for (const id of message.attachments ?? []) put({ kind: IMAGE.test(id) ? 'image' : 'file', name: id.slice(37), at, open: id, from: 'sent' })
    for (const id of linkedFiles([message]).split('\n').filter(Boolean)) put({ kind: IMAGE.test(id) ? 'image' : 'file', name: id.replace(/^[0-9a-f-]{36}-/i, ''), at, open: id, from: 'made' })
    if (message.role === 'assistant') for (const link of message.text.matchAll(PAGE)) put({ kind: 'page', name: link[1]!, at, open: link[2]!, from: 'web' })
  }
  return [...found.values()].reverse()
}

export function libraryGroups(items: readonly LibraryItem[], query: string, kind: LibraryKind | 'all'): { date: string; items: LibraryItem[] }[] {
  const words = query.trim().toLocaleLowerCase(), groups: { date: string; items: LibraryItem[] }[] = []
  for (const item of items) {
    if ((kind !== 'all' && item.kind !== kind) || !item.name.toLocaleLowerCase().includes(words)) continue
    const date = item.at ? new Date(item.at).toLocaleDateString(uiLocale(), { year: 'numeric', month: 'long', day: 'numeric' }) : ''
    const group = groups.find(one => one.date === date)
    if (group) group.items.push(item)
    else groups.push({ date, items: [item] })
  }
  return groups
}

const KINDS: readonly (LibraryKind | 'all')[] = ['all', 'file', 'image', 'page']
const KIND_ICON = { file: FileText, image: ImageIcon, page: Globe }

function Library({ about, messages, onFile }: { about: BotProfile | null | undefined; messages: readonly Filed[]; onFile(href: string): void }) {
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<LibraryKind | 'all'>('all')
  const [shown, setShown] = useState<string | null>(null)
  const items = useMemo(() => libraryItems(messages), [messages])
  const groups = libraryGroups(items, query, kind)
  const listed = useMemo(() => new Set(items.map(item => item.open)), [items])
  const earlier = (about?.files ?? []).flatMap(file => {
    try { return [{ ...file, href: decodeURIComponent(file.href) }] } catch { return [] }
  }).filter(file => !listed.has(file.href) && (kind === 'all' || kind === (IMAGE.test(file.name) ? 'image' : 'file')) && file.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <div className="library" data-testid="library">
    <label className="list-search"><Search size={15} aria-hidden /><input type="search" data-testid="library-search" placeholder={t('panel.search')} aria-label={t('panel.search')} value={query} onChange={event => setQuery(event.target.value)} /></label>
    <div className="library-kinds" role="group" aria-label={t('panel.kind')}>{KINDS.map(one => <button key={one} type="button" className="library-kind" data-testid={`library-kind-${one}`} aria-pressed={kind === one} onClick={() => setKind(one)}>{t(`panel.${one}`)}</button>)}</div>
    {groups.map(group => <section key={group.date} className="known" data-testid="library-group">
      <h3>{group.date}</h3>
      <ul>{group.items.map(item => {
        const Icon = KIND_ICON[item.kind]
        return <li key={item.open} data-kind={item.kind}>
          {item.from === 'web'
            ? <a className="profile-file" href={item.open} target="_blank" rel="noopener noreferrer"><Icon size={14} aria-hidden />{item.name}</a>
            : <button type="button" className="profile-file" aria-expanded={item.from === 'sent' ? shown === item.open : undefined} onClick={() => item.from === 'made' ? onFile(item.open) : setShown(shown === item.open ? null : item.open)}><Icon size={14} aria-hidden />{item.name}</button>}
          {shown === item.open && <ChatAttachment id={item.open} />}
        </li>
      })}</ul>
    </section>)}
    {earlier.length > 0 && <section className="known" data-testid="profile-files">
      <h3>{t('profile.files')}</h3>
      <ul>{earlier.map(file => <li key={file.href}><button type="button" className="profile-file" onClick={() => onFile(file.href)}><FileText size={14} aria-hidden />{file.name}</button></li>)}</ul>
    </section>}
    {about && !groups.length && !earlier.length && <p className="known-none" data-testid="library-none">{t(items.length || about?.files.length ? 'list.noMatches' : 'profile.none')}</p>}
  </div>
}

const ASKED = 'engram:open-bot-panel'
const panels = new Set<string>(), heard = new Set<() => void>()
const tell = () => { for (const one of heard) one() }
export const botPanel = {
  shown: (room: string): boolean => panels.has(room),
  open(room: string): void { localStorage.setItem(ASKED, room); window.dispatchEvent(new Event(ASKED)) },
  take(room: string): void {
    if (localStorage.getItem(ASKED) !== room) return
    localStorage.removeItem(ASKED)
    panels.add(room)
    tell()
  },
  close(room: string): void { panels.delete(room); tell() },
  subscribe(listener: () => void): () => void { heard.add(listener); return () => { heard.delete(listener) } },
}

export function useBotPanel(room: string): boolean {
  useEffect(() => {
    const look = () => botPanel.take(room)
    look()
    window.addEventListener('storage', look)
    window.addEventListener(ASKED, look)
    return () => { window.removeEventListener('storage', look); window.removeEventListener(ASKED, look) }
  }, [room])
  const shown = () => botPanel.shown(room)
  return useSyncExternalStore(botPanel.subscribe, shown, shown)
}

export function BotPanel({ row, messages, pairs = [], onPair, mode, screen, onClose, onFile }: { row: ListRow; messages: readonly Filed[]; pairs?: readonly Pick<BotDto, 'id' | 'name' | 'avatar'>[]; onPair?: (other: string) => void; mode: 'docked' | 'sheet'; screen?: ReactNode; onClose(): void; onFile(href: string): void }) {
  const [about, setAbout] = useState<BotProfile | null>()
  const [tab, setTab] = useState<'activity' | 'library'>('activity')
  const [, attach] = useLeaving<HTMLElement>('--motion-slow')
  const [attempt, retry] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    let active = true
    void api.botProfile(row.room).then(value => { if (active) setAbout(value) }, () => { if (active) setAbout(null) })
    return () => { active = false }
  }, [row.room, messages.length, attempt])
  useEscape(onClose)
  return <aside ref={attach} className="work-panel bot-panel" data-testid="profile-sheet" data-mode={mode} aria-label={t('list.profile')}>
    <header className="work-panel-head">
      <div className="work-tabs" role="tablist" onKeyDown={moveTab}>{(['activity', 'library'] as const).map(one => <button key={one} type="button" role="tab" className="work-tab" data-testid={`panel-tab-${one}`} aria-selected={tab === one} tabIndex={tab === one ? 0 : -1} onClick={() => setTab(one)}>{t(`panel.${one}`)}</button>)}</div>
      <button type="button" className="work-panel-act" data-testid="panel-close" aria-label={t('list.close')} title={t('list.close')} onClick={onClose}><X size={15} aria-hidden /></button>
    </header>
    <div key={tab} className="bot-panel-body" role="tabpanel" data-motion="enter">
      {about === undefined && <p className="known-none" role="status">{t('settingsUi.loading')}</p>}
      {about === null && <button type="button" className="secondary" onClick={() => { setAbout(undefined); retry() }}>{t('settings.retry')}</button>}
      {tab === 'activity' ? <div className="profile">
        <Avatar name={row.name} seed={row.room} {...avatarFace(row.avatar)} size={72} />
        <h2 data-testid="profile-name">{row.name}</h2>
        <p className="profile-line">{t(row.primary ? 'list.lead' : 'list.teammate')}</p>
        {row.role && <p className="profile-note" data-testid="profile-role">{row.role}</p>}
        <section className="known" data-testid="profile-screen"><h3>{t('panel.screen')}</h3>{screen ?? <p className="known-none">{t('panel.noScreen')}</p>}</section>
        {pairs.length > 0 && <Part heading="pair.threads" none={false} testId="profile-pairs">{pairs.map(one => <li key={one.id}><button type="button" className="profile-file" data-testid="profile-pair" onClick={() => onPair?.(one.id)}><Avatar name={one.name} seed={one.id} {...avatarFace(one.avatar)} size={20} />{one.name}</button></li>)}</Part>}
        {about && <>
          <Part heading="profile.routines" none={!about.routines.length} testId="profile-routines">{about.routines.map((routine, at) => {
            const state = routineState(routine)
            return <li key={at} data-paused={routine.paused || undefined}><span>{routine.what}</span><span className="shared-note">{[routineWhen(routine), ...state ? [state] : []].join(' · ')}</span></li>
          })}</Part>
          <Part heading="profile.facts" none={!about.facts.length} testId="profile-facts">{about.facts.map(fact => <li key={fact}>{fact}</li>)}</Part>
        </>}
      </div> : <Library about={about} messages={messages} onFile={onFile} />}
    </div>
  </aside>
}
