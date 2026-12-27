import { useEffect, useState } from 'react'
import PageHeader from '@/components/shared/PageHeader'
import NumberInput from '@/components/shared/NumberInput'
import toast from 'react-hot-toast'

type Row = Record<string, unknown>

// Company-wide, synced to every till, saved as soon as it is switched (separate from the scheme defaults below).
function WalletOnlineSetting() {
  const [onlineOnly, setOnlineOnly] = useState<boolean | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    window.api.walletAdmin.settingsGet().then((res: { success: boolean; data?: { online_only: boolean } }) => {
      if (res.success && res.data) setOnlineOnly(res.data.online_only)
    }).catch(() => toast.error('Failed to load the wallet setting'))
  }, [])

  const change = async (next: boolean) => {
    setSaving(true)
    try {
      const res = await window.api.walletAdmin.settingsSave({ online_only: next })
      if (!res.success) throw new Error(String(res.error || 'Failed to save'))
      setOnlineOnly(next)
      toast.success(next ? 'Wallet payments now need the internet' : 'Wallet payments now work offline')
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="card space-y-3">
      <h3 className="font-semibold text-sm" style={{ color: 'var(--text-1)' }}>Wallet Payments</h3>
      <label className="flex items-center gap-2 cursor-pointer">
        <input type="checkbox" className="w-4 h-4" checked={onlineOnly === true} disabled={onlineOnly === null || saving}
          onChange={e => void change(e.target.checked)} />
        <span className="text-sm" style={{ color: 'var(--text-2)' }}>Require internet for wallet payments</span>
      </label>
      <p className="text-xs" style={{ color: 'var(--text-3)' }}>
        Off (default, suited to a single till): wallet payments work offline. If two tills spend the same money, the second
        payment is refused when it syncs and appears in Sync Monitor to be collected or written off. On: the till confirms
        the balance with the cloud first, so without internet the wallet cannot be used. Every till must be updated and synced.
      </p>
    </div>
  )
}

// Admin Configuration Module — company-wide Smart Buy defaults. Every field
// here only pre-fills the "New Smart Buy Scheme" form; each scheme can
// still override its own minimum members, late fee, repayment duration,
// etc. at creation. Stored in the same app_settings key-value store as the
// rest of the app's Settings page (window.api.settings.get/update) — no
// parallel config system.
export default function SmartBuySettingsPage() {
  const [form, setForm] = useState({
    smartbuy_default_min_members: 50,
    smartbuy_default_late_payment_days: 5,
    smartbuy_default_late_fee_amount: 0,
    smartbuy_default_repayment_months: 12,
    smartbuy_enforce_registration_lock: true,
    smartbuy_calc_good_margin_pct: 15,
    smartbuy_calc_min_margin_pct: 0,
    smartbuy_calc_cash_risk_pct: 10,
  })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    window.api.settings.get().then((res: { success: boolean; data?: Row }) => {
      if (res.success && res.data) {
        setForm(f => ({
          smartbuy_default_min_members: Number(res.data!.smartbuy_default_min_members ?? f.smartbuy_default_min_members),
          smartbuy_default_late_payment_days: Number(res.data!.smartbuy_default_late_payment_days ?? f.smartbuy_default_late_payment_days),
          smartbuy_default_late_fee_amount: Number(res.data!.smartbuy_default_late_fee_amount ?? f.smartbuy_default_late_fee_amount),
          smartbuy_default_repayment_months: Number(res.data!.smartbuy_default_repayment_months ?? f.smartbuy_default_repayment_months),
          smartbuy_enforce_registration_lock: res.data!.smartbuy_enforce_registration_lock !== false,
          smartbuy_calc_good_margin_pct: Number(res.data!.smartbuy_calc_good_margin_pct ?? f.smartbuy_calc_good_margin_pct),
          smartbuy_calc_min_margin_pct: Number(res.data!.smartbuy_calc_min_margin_pct ?? f.smartbuy_calc_min_margin_pct),
          smartbuy_calc_cash_risk_pct: Number(res.data!.smartbuy_calc_cash_risk_pct ?? f.smartbuy_calc_cash_risk_pct),
        }))
      } else if (!res.success) {
        toast.error('Failed to load settings')
      }
    }).catch(() => toast.error('Failed to load settings')).finally(() => setLoading(false))
  }, [])

  const save = async () => {
    setSaving(true)
    try {
      const res = await window.api.settings.update(form)
      if (res.success) toast.success('Smart Buy defaults saved')
      else toast.error(String(res.error || 'Failed to save'))
    } catch (err) {
      toast.error((err as Error)?.message || 'Failed to save')
    } finally {
      setSaving(false)
    }
  }

  const num = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm(f => ({ ...f, [k]: parseFloat(e.target.value) || 0 }))

  if (loading) {
    return <div className="flex items-center justify-center h-full" style={{ color: 'var(--text-3)' }}>Loading...</div>
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <PageHeader title="Smart Buy — Admin Configuration" subtitle="Company-wide defaults for new schemes. Nothing here is hardcoded — every value is overridable per scheme."
        actions={<button onClick={save} disabled={saving} className="btn-primary btn-sm">{saving ? 'Saving...' : 'Save Defaults'}</button>}
      />

      <div className="flex-1 overflow-auto p-6 max-w-2xl space-y-6">
        <WalletOnlineSetting />

        <div className="card space-y-4">
          <h3 className="font-semibold text-sm" style={{ color: 'var(--text-1)' }}>Minimum Members</h3>
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Default Minimum Members to Activate</label>
            <NumberInput value={form.smartbuy_default_min_members} onChange={num('smartbuy_default_min_members')} className="input" min={1} />
            <p className="text-xs mt-1" style={{ color: 'var(--text-3)' }}>A scheme stays "Pending" — no draws, no first-installment collection — until enrolled members reach this number, unless overridden at creation.</p>
          </div>
        </div>

        <div className="card space-y-4">
          <h3 className="font-semibold text-sm" style={{ color: 'var(--text-1)' }}>Late Payment Rules</h3>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Grace Period (days into the month)</label>
              <NumberInput value={form.smartbuy_default_late_payment_days} onChange={num('smartbuy_default_late_payment_days')} className="input" min={0} />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Late Fee (Rs.)</label>
              <NumberInput value={form.smartbuy_default_late_fee_amount} onChange={num('smartbuy_default_late_fee_amount')} className="input" min={0} />
            </div>
          </div>
          <p className="text-xs" style={{ color: 'var(--text-3)' }}>A cycle contribution recorded after this day of the month automatically adds the late fee on top. Set grace days to 0 to disable by default.</p>
        </div>

        <div className="card space-y-4">
          <h3 className="font-semibold text-sm" style={{ color: 'var(--text-1)' }}>Repayment</h3>
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Default Repayment Duration (months)</label>
            <NumberInput value={form.smartbuy_default_repayment_months} onChange={num('smartbuy_default_repayment_months')} className="input" min={1} />
            <p className="text-xs mt-1" style={{ color: 'var(--text-3)' }}>How long a winner has to repay the balance between their product's value and what they'd already contributed.</p>
          </div>
        </div>

        <div className="card space-y-3">
          <h3 className="font-semibold text-sm" style={{ color: 'var(--text-1)' }}>Registration Lock</h3>
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={form.smartbuy_enforce_registration_lock}
              onChange={e => setForm(f => ({ ...f, smartbuy_enforce_registration_lock: e.target.checked }))} className="w-4 h-4" />
            <span className="text-sm" style={{ color: 'var(--text-2)' }}>Enforce each scheme's Registration Opens / Closes dates</span>
          </label>
          <p className="text-xs" style={{ color: 'var(--text-3)' }}>When on, new-member enrollment is rejected outside a scheme's registration window (set per scheme). Turn off to allow enrollment any time regardless of those dates.</p>
        </div>

        <div className="card space-y-4">
          <h3 className="font-semibold text-sm" style={{ color: 'var(--text-1)' }}>Viability Calculator Thresholds</h3>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Good Margin % (🟢 threshold)</label>
              <NumberInput value={form.smartbuy_calc_good_margin_pct} onChange={num('smartbuy_calc_good_margin_pct')} className="input" min={0} step="0.1" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Minimum Margin % (🔴 floor)</label>
              <NumberInput value={form.smartbuy_calc_min_margin_pct} onChange={num('smartbuy_calc_min_margin_pct')} className="input" step="0.1" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Cash Flow Risk % (of income)</label>
              <NumberInput value={form.smartbuy_calc_cash_risk_pct} onChange={num('smartbuy_calc_cash_risk_pct')} className="input" min={0} step="0.1" />
            </div>
          </div>
          <p className="text-xs" style={{ color: 'var(--text-3)' }}>
            The Scheme Viability Calculator classifies a projection 🟢 Profitable at or above the Good Margin, 🔴 Loss below the Minimum Margin (or a negative profit), and 🟡 Low Profit in between.
            Cash-flow risk is 🟢 Low when the projection never dips cash-negative, 🔴 High when the peak cash requirement exceeds this % of expected income, and 🟡 Medium in between.
          </p>
        </div>
      </div>
    </div>
  )
}
