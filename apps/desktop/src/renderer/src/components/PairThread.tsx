import { Lock, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { BotDto, RoomJobsDto } from '../../../shared/types.js'
import { api } from '../api.js'
import { t } from '../i18n.js'
import { toMessage, type BotMessage } from '../lib/botThreads.js'
import { pairRows } from '../lib/pairThread.js'
import { partNote, partOf } from '../lib/sentTurn.js'
import { threadT, type ThreadLang } from '../lib/threadLang.js'
import { useLeaving } from '../lib/useLeaving.js'
import { useEscape } from '../lib/useEscape.js'
import { Avatar, avatarFace } from './Avatar.js'
import { RequestLine, type Speaker } from './BotMessages.js'

const NONE: RoomJobsDto = { jobs: [] }

function useOtherRoom(other: string): { messages: BotMessage[]; jobs: RoomJobsDto } {
  const [seen, setSeen] = useState<{ messages: BotMessage[]; jobs: RoomJobsDto }>({ messages: [], jobs: NONE })
  useEffect(() => {
    let live = true
    const load = () => void Promise.all([api.botTranscript(other), api.roomJobs(other)]).then(([turns, jobs]) => { if (live) setSeen({ messages: turns.map(toMessage), jobs }) }).catch(() => undefined)
    load()
    const off = api.onEvent(event => { if (event.type === 'tasks:changed' || event.type === 'room:changed' || event.type === 'chat:done') load() })
    return () => { live = false; off() }
  }, [other])
  return seen
}

export function PairThread({ room, other, bots, messages, jobs, lang, mode, onClose }: { room: string; other: string; bots: readonly BotDto[]; messages: readonly BotMessage[]; jobs: RoomJobsDto; lang: ThreadLang; mode: 'docked' | 'sheet'; onClose(): void }) {
  const [, attach] = useLeaving<HTMLElement>('--motion-slow')
  const theirs = useOtherRoom(other)
  useEscape(onClose)
  const face = (id: string, name = ''): Speaker => { const bot = bots.find(one => one.id === id); return { id, name: bot?.name.trim() || name, ...bot?.avatar ? { avatar: bot.avatar } : {} } }
  const rows = pairRows(room, other, messages, theirs.messages), pair = [face(room), face(other, rows.find(row => row.room === room)?.message.by?.name)]
  return <aside ref={attach} className="work-panel pair-thread" data-testid="pair-thread" data-mode={mode} aria-label={t('pair.threads')}>
    <header className="work-panel-head">
      <span className="pair-faces">{pair.map(one => <Avatar key={one.id} name={one.name} seed={one.id} {...avatarFace(one.avatar)} size={20} />)}</span>
      <strong className="work-panel-title" data-testid="pair-title">{pair.map(one => one.name).join(', ')}</strong>
      <button type="button" className="work-panel-act" data-testid="pair-close" aria-label={t('list.close')} title={t('list.close')} onClick={onClose}><X size={15} aria-hidden /></button>
    </header>
    <div className="bot-panel-body pair-rows">
      {rows.map((row, at) => {
        const from = row.room === room ? jobs : theirs.jobs
        return <RequestLine key={row.message.key ?? at} message={row.message} speaker={face(row.message.by!.id, row.message.by!.name)} receiver={face(row.room)} lang={lang} part={partOf(row.message, from)} note={partNote(row.message, from)} />
      })}
    </div>
    <p className="pair-readonly" data-testid="pair-readonly"><Lock size={13} aria-hidden />{threadT(lang)('pair.readOnly')}</p>
  </aside>
}
