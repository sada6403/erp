// MySQL can pick one of two transactions as a deadlock victim (error 1213) when both lock rows that do not exist yet.
// Nothing of the victim was committed, so running it again is safe and almost always succeeds.
import type { QueryClient } from './db'

export const DEADLOCK_ATTEMPTS = 5

export function isDeadlock(error: unknown): boolean {
  const e = error as { errno?: number; code?: string } | null
  return e?.errno === 1213 || e?.code === 'ER_LOCK_DEADLOCK'
}

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/**
 * Runs `work` inside START TRANSACTION ... COMMIT. A deadlock rolls the attempt back and runs `work` again (up to
 * `attempts` times, with a short random wait so the competing transactions do not collide again). Any other error is
 * rolled back and thrown. `work` must only change the database through `client`, so a rolled-back attempt leaves nothing.
 */
export async function inTransactionRetrying<T>(
  client: QueryClient,
  work: () => Promise<T>,
  options: { attempts?: number; wait?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const attempts = options.attempts ?? DEADLOCK_ATTEMPTS
  const wait = options.wait ?? pause
  for (let attempt = 1; ; attempt++) {
    await client.query('START TRANSACTION')
    try {
      const result = await work()
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK')
      if (!isDeadlock(error) || attempt >= attempts) throw error
      await wait(attempt * 15 + Math.floor(Math.random() * 40))
    }
  }
}
