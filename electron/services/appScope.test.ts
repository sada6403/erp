// P6c: who may manage mobile-app users, and over which branch.
import { describe, expect, it } from 'vitest'
import { appScopeFor, can, canManagePay, inScope, scopeParam } from './appScope'

describe('appScopeFor', () => {
  it('Super Admin is global', () => {
    const s = appScopeFor({ all: true }, 'b1')!
    expect(s.global).toBe(true)
    expect(can(s, 'global') && can(s, 'users') && can(s, 'features')).toBe(true)
    expect(scopeParam(s)).toBeNull()
    expect(inScope(s, 'any-branch')).toBe(true)
  })
  it('a branch admin with app_users_manage works on their own branch only, and cannot do company-wide things', () => {
    const s = appScopeFor({ app_users_manage: true }, 'b1')!
    expect(s.global).toBe(false)
    expect(can(s, 'users')).toBe(true); expect(can(s, 'features')).toBe(false); expect(can(s, 'global')).toBe(false)
    expect(scopeParam(s)).toBe('b1')
    expect(inScope(s, 'b1')).toBe(true); expect(inScope(s, 'b2')).toBe(false); expect(inScope(s, null)).toBe(false)
  })
  it('app_features_manage alone allows features but not invites / levels', () => {
    const s = appScopeFor({ app_features_manage: true }, 'b1')!
    expect(can(s, 'features')).toBe(true); expect(can(s, 'users')).toBe(false)
  })
  it('staff_reports alone opens the dashboard for the branch, nothing else', () => {
    const s = appScopeFor({ staff_reports: true }, 'b1')!
    expect(can(s, 'reports')).toBe(true); expect(can(s, 'users')).toBe(false); expect(can(s, 'features')).toBe(false); expect(can(s, 'global')).toBe(false)
    expect(scopeParam(s)).toBe('b1')
    expect(can(appScopeFor({ all: true }, null), 'reports')).toBe(true)
    expect(appScopeFor({ staff_reports: true }, null)).toBeNull()
  })
  it('nobody else gets anything: no permission, or a branch role with no branch', () => {
    expect(appScopeFor({ employees: true }, 'b1')).toBeNull()
    expect(appScopeFor({ app_users_manage: true }, null)).toBeNull()
    expect(appScopeFor(null, 'b1')).toBeNull()
    expect(can(null, 'users')).toBe(false)
  })
})

describe('canManagePay', () => {
  it('only a Super Admin may view or change pay, bank, salary and target', () => {
    expect(canManagePay(appScopeFor({ all: true }, null))).toBe(true)
    expect(canManagePay(appScopeFor({ app_users_manage: true }, 'b1'))).toBe(false)
    expect(canManagePay(appScopeFor({ app_users_manage: true, app_features_manage: true, staff_reports: true }, 'b1'))).toBe(false)
    expect(canManagePay(null)).toBe(false)
  })
})
