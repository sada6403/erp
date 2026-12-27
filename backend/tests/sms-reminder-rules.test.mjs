// When a reminder is due: the cadence for Smart Buy contributions, credit bills and the agent summaries. Pure, no database.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CONTRIBUTION_STEPS, INVOICE_STEPS, colomboDay, colomboHour, daysFromDue, inWindow, CUSTOMER_HOURS, AGENT_HOURS, isAgentMonthlyDay, isAgentWeeklyDay, isoWeek, monthKey, pickStep,
} from '../lib/sms/reminderRules.ts'

const step = (offsets, d) => { const s = pickStep(offsets, d); return s ? `${s.kind}:${s.key}` : null }

test('RR-01 monthly installment: reminders 3 days before and on the due day, then 1, 7 and 14 days overdue; nothing in between', () => {
  const M = CONTRIBUTION_STEPS.monthly
  const seen = []
  for (let d = -6; d <= 20; d++) { const s = step(M, d); if (s) seen.push([d, s]) }
  // each step is reachable on its day and the day after (grace), so a missed day still sends once; a later step takes over from an earlier one
  assert.deepEqual(seen, [[-3, 'due:d-3'], [-2, 'due:d-3'], [0, 'due:d+0'], [1, 'overdue:d+1'], [2, 'overdue:d+1'], [7, 'overdue:d+7'], [8, 'overdue:d+7'], [14, 'overdue:d+14'], [15, 'overdue:d+14']])
  assert.equal(step(M, -4), null)
  assert.equal(step(M, 3), null)
  assert.equal(step(M, 30), null) // after the third overdue reminder it stops
})

test('RR-02 weekly installment has its own, shorter cadence', () => {
  const W = CONTRIBUTION_STEPS.weekly
  assert.equal(step(W, -1), 'due:d-1')
  assert.equal(step(W, 0), 'due:d+0')
  assert.equal(step(W, 2), 'overdue:d+2')
  assert.equal(step(W, -3), null)
})

test('RR-03 credit bill: 2 days before, on the day, then 3, 10 and 30 days overdue', () => {
  assert.deepEqual([-2, 0, 3, 10, 30].map(d => step(INVOICE_STEPS, d)), ['due:d-2', 'due:d+0', 'overdue:d+3', 'overdue:d+10', 'overdue:d+30'])
  assert.equal(step(INVOICE_STEPS, 5), null)
})

test('RR-04 days from the due date count whole Colombo days', () => {
  assert.equal(daysFromDue('2026-12-10', '2026-12-10'), 0)
  assert.equal(daysFromDue('2026-12-10', '2026-12-13'), 3)
  assert.equal(daysFromDue('2026-12-10', '2026-12-07'), -3)
  assert.equal(daysFromDue('2026-12-31T00:00:00.000Z', '2027-01-02'), 2)
})

test('RR-05 Colombo clock: 20:00 UTC is already tomorrow in Sri Lanka; customers only 9-19, agents 7-11', () => {
  const lateUtc = new Date('2026-12-24T20:00:00Z')
  assert.equal(colomboDay(lateUtc), '2026-12-25')
  assert.equal(colomboHour(lateUtc), 1)
  assert.equal(inWindow(lateUtc, CUSTOMER_HOURS), false)
  assert.equal(inWindow(new Date('2026-12-24T04:00:00Z'), CUSTOMER_HOURS), true) // 09:30 Colombo
  assert.equal(inWindow(new Date('2026-12-24T13:30:00Z'), CUSTOMER_HOURS), false) // 19:00 Colombo is out
  assert.equal(inWindow(new Date('2026-12-24T02:00:00Z'), AGENT_HOURS), true) // 07:30
  assert.equal(inWindow(new Date('2026-12-24T06:00:00Z'), AGENT_HOURS), false) // 11:30
})

test('RR-06 agent summaries: weekly on Monday (Tuesday if missed), monthly on the 1st (2nd if missed); one key per week / month', () => {
  assert.equal(isAgentWeeklyDay('2026-12-21'), true) // Monday
  assert.equal(isAgentWeeklyDay('2026-12-22'), true)
  assert.equal(isAgentWeeklyDay('2026-12-23'), false)
  assert.equal(isAgentMonthlyDay('2026-12-01'), true)
  assert.equal(isAgentMonthlyDay('2026-12-02'), true)
  assert.equal(isAgentMonthlyDay('2026-12-03'), false)
  assert.equal(isoWeek('2026-12-21'), isoWeek('2026-12-22'))
  assert.notEqual(isoWeek('2026-12-21'), isoWeek('2026-12-28'))
  assert.equal(isoWeek('2026-12-28'), '2026-W53')
  assert.equal(isoWeek('2027-01-04'), '2027-W01')
  assert.equal(monthKey('2026-12-02'), '2026-12')
})
