import type { ListRow } from 'core'
import { t } from '../i18n.js'
import { displayTaskAnswer } from '../lib/threadLang.js'
import { botState } from '../../../shared/bot-state.js'
import { activityLabel } from '../lib/pendingStatus.js'
import { CAUSE_KEY } from '../lib/sentTurn.js'

export const rowPreview = (row: ListRow): string => rowLine(row) || row.role || ''
export const rowWaiting = (row: ListRow): string => row.waiting ? t('list.waiting') : !row.working && row.queued ? t('list.queued', { n: row.queued }) : ''

export function rowLabel(row: ListRow): string {
  const now = botState(row), doing = now === 'waiting' ? t('presence.waiting') : now === 'working' || now === 'thinking' ? activityLabel(t, row.step ? [row.step] : []) : undefined
  return [row.name, ...doing ? [doing] : [], ...row.queued ? [t('list.queued', { n: row.queued })] : [], ...row.unread ? [t('list.unread', { n: row.unread })] : []].join(', ')
}

function requestLine(row: ListRow): string {
  const part = row.part
  if (part?.state === 'failed') return t(CAUSE_KEY[part.cause ?? 'other'])
  if (part?.state === 'stopped') return t('inbox.stopped')
  if (part?.nothing) return t('request.nothing')
  if (part?.back && (part.state === 'done' || part.state === 'partial')) return displayTaskAnswer(part.back, row.lang)
  return part?.covers || t('request.from', { name: row.from ?? '' })
}

export function rowLine(row: ListRow): string {
  if (row.working && row.speaker) return t('list.groupWorking', { name: row.speaker })
  if (row.working && !row.from && row.step) return activityLabel(t, [row.step])
  if (row.working && row.saying) return displayTaskAnswer(row.saying, row.lang)
  if (row.working && !row.from) return activityLabel(t, [])
  if (row.failed) return t('list.failed')
  if (!row.line) return ''
  if (row.request) return requestLine(row)
  if (row.from) return t('list.from', { name: row.from, text: row.line })
  return row.mine ? t('list.you', { text: row.line }) : displayTaskAnswer(row.line, row.lang)
}
