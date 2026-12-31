// When a reminder is due. Pure (no imports) so it can be tested with plain dates; the engine in ./reminders.ts only adds the database.
// Everything is in Sri Lanka time (UTC+5:30): a "day" is a Colombo calendar day.
export type Frequency = 'weekly' | 'monthly'

/** Days relative to the due date: negative = before it, 0 = the day itself, positive = overdue. */
export const CONTRIBUTION_STEPS: Record<Frequency, { due: number[]; overdue: number[] }> = {
  // vc16: one day before the due date and on it (customers and agents), then the overdue steps
  monthly: { due: [-1, 0], overdue: [1, 7, 14] },
  weekly: { due: [-1, 0], overdue: [2, 7, 14] },
}
export const INVOICE_STEPS = { due: [-2, 0], overdue: [3, 10, 30] }
/** A step missed on its exact day (server down) is still sent the next day, never later. */
export const GRACE_DAYS = 1
/** Customer SMS go out between these Colombo hours only (no 3 a.m. reminders). Agents get theirs early in the morning. */
export const CUSTOMER_HOURS = { from: 9, to: 19 }
export const AGENT_HOURS = { from: 7, to: 11 }

const COLOMBO_OFFSET_MS = 5.5 * 3_600_000
const DAY = 86_400_000

/** The Colombo wall clock of an instant, as a Date whose UTC fields are the Colombo fields. */
export const colombo = (now: Date) => new Date(now.getTime() + COLOMBO_OFFSET_MS)
export const colomboDay = (now: Date) => colombo(now).toISOString().slice(0, 10)
export const colomboHour = (now: Date) => colombo(now).getUTCHours()
export const inWindow = (now: Date, w: { from: number; to: number }) => { const h = colomboHour(now); return h >= w.from && h < w.to }

/** Whole days from `due` (YYYY-MM-DD) to `today` (YYYY-MM-DD): 0 on the day, 3 = three days overdue, -2 = due in two days. */
export function daysFromDue(due: string, today: string): number {
  return Math.round((Date.parse(today.slice(0, 10) + 'T00:00:00Z') - Date.parse(due.slice(0, 10) + 'T00:00:00Z')) / DAY)
}

export type Step = { kind: 'due' | 'overdue'; offset: number; key: string }

/** The reminder that is due today for an unpaid installment, or null. Picks the latest step that is reached and within the grace. */
export function pickStep(offsets: { due: number[]; overdue: number[] }, daysFromDueDate: number): Step | null {
  const all: Step[] = [
    ...offsets.due.map(o => ({ kind: 'due' as const, offset: o, key: `d${o >= 0 ? '+' : ''}${o}` })),
    ...offsets.overdue.map(o => ({ kind: 'overdue' as const, offset: o, key: `d+${o}` })),
  ].sort((a, b) => a.offset - b.offset)
  let hit: Step | null = null
  for (const s of all) if (daysFromDueDate >= s.offset && daysFromDueDate - s.offset <= GRACE_DAYS) hit = s
  return hit
}

/** ISO week label (2026-W52) of a Colombo day, for the "once per week" key. */
export function isoWeek(day: string): string {
  const d = new Date(Date.parse(day + 'T00:00:00Z'))
  const dow = (d.getUTCDay() + 6) % 7 // Monday = 0
  d.setUTCDate(d.getUTCDate() - dow + 3) // the Thursday of this week decides the year
  const y = d.getUTCFullYear()
  const jan4 = new Date(Date.UTC(y, 0, 4))
  const week = 1 + Math.round(((d.getTime() - jan4.getTime()) / DAY - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7)
  return `${y}-W${String(week).padStart(2, '0')}`
}

/** Weekly agent summary: Monday (or Tuesday, if Monday was missed; the key keeps it to one). Monthly: the 1st or 2nd. */
export const isAgentWeeklyDay = (day: string) => { const w = new Date(Date.parse(day + 'T00:00:00Z')).getUTCDay(); return w === 1 || w === 2 }
export const isAgentMonthlyDay = (day: string) => { const n = Number(day.slice(8, 10)); return n === 1 || n === 2 }
export const monthKey = (day: string) => day.slice(0, 7)
