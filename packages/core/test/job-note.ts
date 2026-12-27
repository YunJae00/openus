import { resumeText, type JobRecord } from '../src/job-record.js'
import { inside } from './outside-text.js'

const OWN = 'Your own note on your last job in this chat: '
export function jobNote(record: JobRecord | undefined): Record<string, unknown> {
  const { resume, lastJob } = resumeText(record, [], []), text = resume || lastJob
  const own = text.split('\n').find(line => line.startsWith(OWN)), results = inside(text, 'the tools of that job')
  return { ...JSON.parse(own!.slice(OWN.length)) as Record<string, unknown>, ...results ? JSON.parse(results) as Record<string, unknown> : {} }
}
