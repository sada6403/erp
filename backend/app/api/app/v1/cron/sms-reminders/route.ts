import { timingSafeEqual } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { runRemindersAll } from '@/lib/sms/reminders'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Reminder run (SMS: Smart Buy / credit-bill due + overdue, agent weekly + monthly summaries). Meant to be called hourly by a scheduler,
// but NOTHING calls it until a scheduler is set up on the server (a deploy step that needs Moni's go). Same secret as /cron/notifications.
// Safe to call more often: every message has an idempotency key. Messages are only queued here; the SMS drain sends them.
async function run(req: NextRequest) {
  const expected = process.env.CRON_SECRET
  if (expected) {
    const got = req.headers.get('x-cron-secret') || ''
    const a = Buffer.from(expected), b = Buffer.from(got)
    if (a.length !== b.length || !timingSafeEqual(a, b)) return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, { status: 401 })
  } else if (process.env.NODE_ENV === 'production') {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, { status: 401 })
  }
  const results = await runRemindersAll()
  const { scheduleSmsDrain } = await import('@/lib/sms/smsService')
  scheduleSmsDrain()
  return NextResponse.json({ results })
}
export const POST = run
export const GET = run
