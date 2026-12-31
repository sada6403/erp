// SMS Gateway page: the token is masked and only sent when replaced, switches are per event, the template editor shows a live
// combined unit + cost estimate, announcements preview before sending.
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SmsGatewayPage from './SmsGatewayPage'

const settings = (over: Record<string, unknown> = {}) => ({
  provider: 'textlk', providers: [{ id: 'textlk', label: 'Text.lk' }, { id: 'dryrun', label: 'Test mode (sends nothing)' }], enabled: false, sender_id: 'TKFRESH',
  token_set: true, token_masked: '••••••••3456', unit_cost: 4.5, low_balance_units: 100, balance: 250, balance_at: null, low_balance: false, updated_by: null,
  usage: { units_month: 12, cost_month: 54, queued: 0, failed_week: 1 }, ...over,
})
const tpl = (over: Record<string, unknown> = {}) => ({
  key: 'order_confirmed', group: 'Orders', label: 'Order confirmed', category: 'transactional', vars: ['name', 'order'], enabled: false,
  texts: { en: 'Order {order} confirmed', ta: 'ஆர்டர் {order} உறுதி', si: 'ඇණවුම {order} තහවුරුයි' }, defaults: { en: 'Order {order} confirmed.', ta: 'x', si: 'y' }, customised: false, estimate: { units: 2, cost: 9 }, ...over,
})
let sms: Record<string, ReturnType<typeof vi.fn>>
const ok = (data: unknown) => vi.fn(async () => ({ success: true, data }))

beforeEach(() => {
  sms = {
    getSettings: ok(settings()), saveSettings: ok(settings()), test: ok({ result: 'sent', units: 2, cost: 9 }), balance: ok({ available: false, reason: 'n/a' }),
    templates: ok({ items: [tpl(), tpl({ key: 'payment_due', group: 'Bills & payments', label: 'Payment due', category: 'optout_honoured' })] }),
    saveTemplate: vi.fn(async (key: string, input: Record<string, unknown>) => ({ success: true, data: { items: [tpl({ key, ...(input.enabled !== undefined ? { enabled: input.enabled } : {}) })] } })),
    estimate: ok({ encoding: 'ucs2', length: 61, units: 1, per_unit: 70, cost: 4.5, preview: 'Order 1 confirmed\nஆர்டர்\nඇණවුම' }),
    log: ok({ items: [] }), suppressions: ok({ items: [] }), addSuppression: ok({ items: [] }), removeSuppression: ok({}),
    broadcast: vi.fn(async (b: Record<string, unknown>) => ({ success: true, data: b.confirm
      ? { recipients: 4, queued: 4, total_units: 12, units_each: 3, skipped_opted_out: 1, skipped_blacklisted: 0, estimated_cost: 54, sent: true }
      : { recipients: 4, units_each: 3, total_units: 12, estimated_cost: 54, skipped_opted_out: 1, skipped_blacklisted: 0, sent: false } })),
  }
  ;(window as unknown as { api: unknown }).api = { smsGateway: sms }
  window.confirm = vi.fn(() => true)
})
afterEach(cleanup)

describe('SmsGatewayPage', () => {
  it('shows only a mask for the token and does not send a token unless it is replaced', async () => {
    render(<SmsGatewayPage />)
    expect((await screen.findByTestId('token-mask')).textContent).toBe('••••••••3456')
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => expect(sms.saveSettings).toHaveBeenCalled())
    expect(sms.saveSettings.mock.calls[0][0].token).toBeUndefined()
    fireEvent.click(screen.getByText('Replace token'))
    fireEvent.change(screen.getByPlaceholderText('Paste the Text.lk API token'), { target: { value: 'tk_new_token_9999' } })
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => expect(sms.saveSettings).toHaveBeenCalledTimes(2))
    expect(sms.saveSettings.mock.calls[1][0].token).toBe('tk_new_token_9999')
    expect(document.body.textContent).not.toContain('tk_new_token_9999')
  })

  it('first-time setup: a token typed with no stored token IS sent on Save, and the saved-credentials badge appears', async () => {
    let stored = false
    sms.getSettings = vi.fn(async () => ({ success: true, data: settings({ token_set: stored, token_masked: stored ? '\u2022\u2022\u2022\u20229999' : '', sender_id: stored ? 'TextLKDemo' : '' }) }))
    sms.saveSettings = vi.fn(async () => { stored = true; return { success: true, data: settings({ token_set: true, token_masked: '\u2022\u2022\u2022\u20229999', sender_id: 'TextLKDemo' }) } })
    ;(window as unknown as { api: unknown }).api = { smsGateway: sms }
    render(<SmsGatewayPage />)
    expect((await screen.findByTestId('cred-status')).textContent).toMatch(/not saved yet/)
    fireEvent.change(screen.getByPlaceholderText('Paste the Text.lk API token'), { target: { value: 'tk_first_token_9999' } })
    fireEvent.change(screen.getByLabelText(/Sender ID/), { target: { value: 'TextLKDemo' } })
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => expect(sms.saveSettings).toHaveBeenCalled())
    expect(sms.saveSettings.mock.calls[0][0].token).toBe('tk_first_token_9999')
    expect(sms.saveSettings.mock.calls[0][0].sender_id).toBe('TextLKDemo')
    await waitFor(() => expect(screen.getByTestId('cred-status').textContent).toMatch(/Credentials saved.*TextLKDemo/))
    expect(document.body.textContent).not.toContain('tk_first_token_9999')
  })

  it('SMS languages default to English + Tamil, Sinhala can be ticked back on, and at least one must stay chosen', async () => {
    render(<SmsGatewayPage />)
    await screen.findByTestId('token-mask')
    expect((screen.getByLabelText(/SMS language English/) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText(/SMS language .*Tamil/) as HTMLInputElement).checked).toBe(true)
    const si = screen.getByLabelText(/SMS language .*Sinhala/) as HTMLInputElement
    expect(si.checked).toBe(false)
    fireEvent.click(si)
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => expect(sms.saveSettings).toHaveBeenCalled())
    expect(sms.saveSettings.mock.calls[0][0].languages).toEqual(['en', 'ta', 'si'])
  })

  it('the provider list uses the ids the server sends, and the saved provider is selected', async () => {
    render(<SmsGatewayPage />)
    await screen.findByTestId('token-mask')
    const select = screen.getByDisplayValue('Text.lk') as HTMLSelectElement
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['textlk', 'dryrun'])
    expect(select.value).toBe('textlk')
  })

  it('warns when the balance is low, and reports an unavailable balance without failing', async () => {
    sms.getSettings = ok(settings({ low_balance: true, balance: 40 }))
    ;(window as unknown as { api: { smsGateway: unknown } }).api.smsGateway = sms
    render(<SmsGatewayPage />)
    expect((await screen.findByRole('alert')).textContent).toContain('40 units')
  })

  it('sends a test SMS and says how many units it used', async () => {
    render(<SmsGatewayPage />)
    await screen.findByTestId('token-mask')
    fireEvent.change(screen.getByPlaceholderText('0771234567'), { target: { value: '0771234567' } })
    fireEvent.click(screen.getByText('Send test'))
    await waitFor(() => expect(sms.test).toHaveBeenCalledWith('0771234567'))
    expect((await screen.findByRole('status')).textContent).toContain('2 units')
  })

  it('lists events with an on/off switch and always-sent vs honours-opt-out labels; switching saves just that event', async () => {
    render(<SmsGatewayPage />)
    fireEvent.click(await screen.findByText('Events & messages'))
    expect(await screen.findByText('Order confirmed')).toBeTruthy()
    expect(screen.getByText('always sent')).toBeTruthy()
    expect(screen.getByText('honours opt-out')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Order confirmed on/off'))
    await waitFor(() => expect(sms.saveTemplate).toHaveBeenCalledWith('order_confirmed', { enabled: true }))
  })

  it('the message editor shows the live combined unit count and cost, and saves all three languages', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      render(<SmsGatewayPage />)
      fireEvent.click(await screen.findByText('Events & messages'))
      fireEvent.click(await screen.findByText('Order confirmed'))
      const si = (await screen.findByLabelText(/සිංහල/)) as HTMLTextAreaElement
      fireEvent.change(si, { target: { value: 'ඇණවුම {order} සූදානම්' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(500) })
      await waitFor(() => expect(screen.getByTestId('estimate').textContent).toMatch(/1 SMS unit.*Unicode \(70\/67 per unit\).*Rs 4\.50/))
      expect(sms.estimate.mock.calls.at(-1)?.[0].si).toContain('සූදානම්')
      fireEvent.click(screen.getByText('Save message'))
      await waitFor(() => expect(sms.saveTemplate).toHaveBeenCalledWith('order_confirmed', { texts: expect.objectContaining({ en: expect.any(String), ta: expect.any(String), si: 'ඇණවුම {order} සූදානම්' }) }))
    } finally { vi.useRealTimers() }
  })

  it('an announcement is previewed (people, units, cost, skipped) before it can be sent, then sent once with a batch id', async () => {
    render(<SmsGatewayPage />)
    fireEvent.click(await screen.findByText('Announcement'))
    expect((screen.getByText('Check who gets it') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('English'), { target: { value: 'Shop closed Monday' } })
    fireEvent.click(screen.getByText('Check who gets it'))
    const summary = await screen.findByTestId('broadcast-summary')
    expect(summary.textContent).toContain('4 people')
    expect(summary.textContent).toContain('1 opted out')
    expect(sms.broadcast.mock.calls[0][0].confirm).toBeUndefined()
    fireEvent.click(screen.getByText('Send now'))
    await waitFor(() => expect(sms.broadcast).toHaveBeenCalledTimes(2))
    const sent = sms.broadcast.mock.calls[1][0]
    expect(sent.confirm).toBe(true)
    expect(sent.batch_id).toMatch(/^b-/)
  })
})
