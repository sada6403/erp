// An existing POS database (users.email NOT NULL) is upgraded in place: every user and every dependent row is kept,
// foreign keys and indexes survive, and email-less users can then be stored. Running it again changes nothing.
import { describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const state = vi.hoisted(() => ({ data: {} as Record<string, any>, directory: '' }))
vi.mock('electron-store', () => ({ default: class {
  get(key: string, fallback?: unknown) { return state.data[key] ?? fallback }
  set(key: string, value: unknown) { state.data[key] = value }
  delete(key: string) { delete state.data[key] }
} }))
vi.mock('electron', () => ({
  app: { getPath: () => state.directory, isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
}))

describe('users.email nullable upgrade of an existing database', () => {
  it('keeps all data and relaxes only the NOT NULL constraint', async () => {
    state.directory = fs.mkdtempSync(path.join(os.tmpdir(), 'users-email-up-'))
    let database = await import('../database')
    await database.initDatabase()
    let db = database.getDb()
    const roleId = (db.prepare('SELECT id FROM roles LIMIT 1').get() as { id: string }).id
    const usersBefore = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n
    db.prepare(`INSERT INTO users (id, role_id, name, email, password_hash, pin_hash) VALUES ('u-keep', ?, 'Keeper', 'keep@example.test', 'h', 'p')`).run(roleId)

    // Rebuild users the way an older POS created it: email TEXT NOT NULL UNIQUE, and forget the migration.
    const ddl = (db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='users'`).get() as { sql: string }).sql
    expect(ddl).not.toMatch(/email\s+TEXT\s+NOT\s+NULL/i)
    const legacy = ddl.replace(/(\bemail\s+TEXT)(\s+UNIQUE)/i, '$1 NOT NULL$2')
    expect(legacy).not.toBe(ddl)
    db.pragma('foreign_keys = OFF')
    db.pragma('legacy_alter_table = ON')
    db.transaction(() => {
      db.exec('ALTER TABLE users RENAME TO users_tmp')
      db.exec(legacy)
      db.exec('INSERT INTO users SELECT * FROM users_tmp')
      db.exec('DROP TABLE users_tmp')
    })()
    db.pragma('legacy_alter_table = OFF')
    db.exec(`DELETE FROM app_migrations WHERE name='users_email_nullable_v1'`)
    expect((db.prepare('PRAGMA table_info(users)').all() as any[]).find(c => c.name === 'email').notnull).toBe(1)
    expect(() => db.prepare(`INSERT INTO users (id, role_id, name, email, password_hash) VALUES ('u-x', ?, 'X', NULL, 'h')`).run(roleId)).toThrow(/NOT NULL/)
    db.close()

    vi.resetModules()
    database = await import('../database')
    await database.initDatabase()
    db = database.getDb()
    expect((db.prepare('PRAGMA table_info(users)').all() as any[]).find(c => c.name === 'email').notnull).toBe(0)
    expect((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n).toBe(usersBefore + 1)
    expect(db.prepare(`SELECT name, email, pin_hash FROM users WHERE id='u-keep'`).get()).toEqual({ name: 'Keeper', email: 'keep@example.test', pin_hash: 'p' })
    expect(db.prepare(`SELECT 1 FROM app_migrations WHERE name='users_email_nullable_v1'`).get()).toBeTruthy()
    // Other tables still point at users, and the temp table is gone.
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE 'users_pre_nullable%' OR name='users_tmp'`).all()).toEqual([])
    expect((db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE sql LIKE '%users_pre_nullable_email%'`).get() as { n: number }).n).toBe(0)
    expect(db.pragma('foreign_key_check')).toEqual([])
    db.prepare(`INSERT INTO users (id, role_id, name, email, password_hash) VALUES ('u-null', ?, 'No email', NULL, 'h')`).run(roleId)
    expect(() => db.prepare(`INSERT INTO users (id, role_id, name, email, password_hash) VALUES ('u-dup', ?, 'Dup', 'keep@example.test', 'h')`).run(roleId)).toThrow(/UNIQUE/)
    db.close()
  })
})
