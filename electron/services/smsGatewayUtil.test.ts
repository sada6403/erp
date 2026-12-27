import { describe, expect, it } from 'vitest'
import { auditBroadcast, auditSettingsChange, cleanSettingsPatch, cleanTexts, describeUnits, looksLikeLkMobile } from './smsGatewayUtil'

describe('SMS gateway helpers (POS)', () => {
  it('passes only known settings fields and trims them; an empty token means "keep"', () => {
    const p = cleanSettingsPatch({ provider: ' textlk ', sender_id: ' TKFRESH ', token: '   ', enabled: true, unit_cost: '4.5', hack: 'x', __proto__: { a: 1 } }, 'Admin')
    expect(p).toEqual({ provider: 'textlk', sender_id: 'TKFRESH', enabled: true, unit_cost: 4.5, updated_by: 'Admin' })
    expect(cleanSettingsPatch({ token: ' tk_abc ' }, null).token).toBe('tk_abc')
  })

  it('the audit record of a settings change never contains the token', () => {
    const patch = cleanSettingsPatch({ token: 'tk_SECRET_123456', sender_id: 'TK' }, 'Admin')
    const a = auditSettingsChange(patch)
    expect(JSON.stringify(a)).not.toContain('SECRET')
    expect(a.token).toBe('replaced')
    expect(auditSettingsChange({ clear_token: true }).token).toBe('removed')
    expect(auditSettingsChange({ enabled: true }).token).toBeUndefined()
  })

  it('the audit record of a broadcast has counts only, not the message or numbers', () => {
    const a = auditBroadcast({ audience: 'smartbuy', batch_id: 'b1' }, { recipients: 3, queued: 3, total_units: 9, texts: 'secret words', phones: ['0771234567'] })
    expect(JSON.stringify(a)).not.toMatch(/secret words|0771234567/)
    expect(a).toEqual({ audience: 'smartbuy', batch_id: 'b1', recipients: 3, queued: 3, total_units: 9 })
  })

  it('accepts Sri Lankan mobile formats and rejects others', () => {
    for (const ok of ['0771234567', '771234567', '+94771234567', '94 77 123 4567', '077-123-4567']) expect(looksLikeLkMobile(ok)).toBe(true)
    for (const bad of ['0112345678', '12345', '077123456', 'abcdefghij', '']) expect(looksLikeLkMobile(bad)).toBe(false)
  })

  it('cleans the three template texts and words the unit estimate', () => {
    expect(cleanTexts({ en: 'a', ta: 5 })).toEqual({ en: 'a', ta: '5', si: '' })
    expect(cleanTexts(null)).toEqual({ en: '', ta: '', si: '' })
    expect(describeUnits(0, 0)).toBe('Nothing to send')
    expect(describeUnits(1, 4)).toBe('1 SMS unit · about Rs 4.00')
    expect(describeUnits(3, null)).toBe('3 SMS units')
  })
})
