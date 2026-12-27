/**
 * Pull cursor safety for the UTC session switch (see docs/mobile-app/PRODUCTION_RUNBOOK.md, "Timezone rollout").
 *
 * Sync pulls `updated_at > since`. If the MySQL server's own time zone is not UTC (Sri Lanka: +05:30), rows written
 * before the switch carry local-time stamps (read as UTC, so 5h30 "ahead"), and devices hold cursors derived from
 * them. Rows written after the switch are true UTC and sort 5h30 *behind* those cursors, so a device would miss them
 * until the clock catches up. SYNC_PULL_OVERLAP_MINUTES widens every pull window backwards. Re-sent rows are harmless
 * (upsert, last-write-wins by id). Default 0 = off; set 330 for 7 days after the switch, then remove.
 */
export function pullOverlapMinutes(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.SYNC_PULL_OVERLAP_MINUTES ?? 0)
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 24 * 60) : 0
}

/**
 * `updated_at` and `deleted_at` keep whole seconds, a pull's checkpoint has milliseconds, and a row is visible only once
 * its transaction commits. So a row stamped just before a checkpoint can appear after that pull has read the table. A
 * save finishing within about 4 seconds is still picked up by the next pull.
 */
export const PULL_SETTLE_SECONDS = 5

/**
 * Cursor for the first page of a changed-rows pull: also looks back over the settle window. Rows sent twice are
 * harmless (upsert; a till never overwrites a row it has not uploaded yet). Later pages continue from the last row.
 */
export function changesSinceSql(since: string): string {
  return pullSinceSql(new Date(new Date(since).getTime() - PULL_SETTLE_SECONDS * 1000).toISOString())
}

/**
 * Deletions are held back until they are older than the settle window, instead of looking back: the till's cursor is the
 * newest deletion it received, so a look-back would send that one on every pull and reopen its approval prompt.
 * Stamps ahead of the clock (written before the UTC switch) are not held.
 */
export const SETTLED_DELETIONS_SQL =
  `NOT (deleted_at > CURRENT_TIMESTAMP - INTERVAL ${PULL_SETTLE_SECONDS} SECOND AND deleted_at <= CURRENT_TIMESTAMP)`

/** The `since` cursor as a MySQL DATETIME(3) string, moved back by the overlap window. */
export function pullSinceSql(since: string, overlapMinutes: number = pullOverlapMinutes()): string {
  const ms = new Date(since).getTime() - overlapMinutes * 60_000
  return new Date(ms).toISOString().slice(0, 23).replace('T', ' ')
}
