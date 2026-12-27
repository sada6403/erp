import { useState, useEffect } from 'react'
import PageHeader from '@/components/shared/PageHeader'
import Modal from '@/components/shared/Modal'
import { Plus, Edit2, GitBranch, CheckCircle, XCircle, Trash2, AlertTriangle, Copy, Mail, MessageSquare, Send, Phone } from 'lucide-react'
import toast from 'react-hot-toast'
import { useAuthStore } from '@/store/authStore'

function getPerms(u: unknown): Record<string, unknown> {
  const user = u as Record<string, unknown>
  return (user?.role as Record<string, unknown>)?.permissions as Record<string, unknown>
    || user?.permissions as Record<string, unknown> || {}
}

export function formatWhatsAppMessage(data: {
  companyName?: string
  branchName: string
  branchCode?: string | null
  managerName?: string | null
  managerLoginId?: string | null
  managerEmail?: string | null
  temporaryPassword?: string | null
  branchPin?: string | null
  activationKey?: string | null
}): string {
  const lines: string[] = []
  lines.push(`🏢 *${data.companyName || 'Enterprise POS ERP'}*`)
  lines.push(`📍 *Branch Setup & Activation Details*`)
  lines.push(``)
  lines.push(`*Branch:* ${data.branchName}${data.branchCode ? ` (${data.branchCode})` : ''}`)
  if (data.managerName) lines.push(`*Manager:* ${data.managerName}`)
  if (data.managerLoginId) lines.push(`*Login User ID:* ${data.managerLoginId}`)
  if (data.managerEmail) lines.push(`*Login Email:* ${data.managerEmail}`)
  if (data.temporaryPassword) {
    lines.push(`*Temporary Password:* ${data.temporaryPassword}`)
    lines.push(`_(Note: You must change this temporary password on your first login)_`)
  }
  if (data.branchPin) lines.push(`*Branch PIN:* ${data.branchPin}`)
  if (data.activationKey) {
    lines.push(``)
    lines.push(`🔐 *Company Activation Key:*`)
    lines.push(`${data.activationKey}`)
  }
  lines.push(``)
  lines.push(`*Steps to Activate Branch POS:*`)
  lines.push(`1. Open the POS ERP desktop application.`)
  lines.push(`2. On the Activation screen, enter the *Company Activation Key* above.`)
  lines.push(`3. Select branch *${data.branchName}* and click Activate.`)
  lines.push(`4. Login using your User ID${data.managerEmail ? ' (or email)' : ''} and password.`)

  return lines.join('\n')
}

export function openWhatsAppCompose(phone: string, text: string) {
  let cleanPhone = phone.replace(/\D/g, '')
  if (cleanPhone.startsWith('0') && cleanPhone.length === 10) {
    cleanPhone = '94' + cleanPhone.slice(1)
  }
  const url = cleanPhone
    ? `https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`
    : `https://wa.me/?text=${encodeURIComponent(text)}`
  window.open(url, '_blank')
}

export default function BranchesPage() {
  const { user } = useAuthStore()
  const isSupermarket = user?.business_type === 'supermarket'
  const perms = getPerms(user)
  const isAdmin = Boolean(perms.all)

  const [pendingStocks, setPendingStocks] = useState<{ branch_name: string; item_count: number; total_qty: number }[]>([])
  const [pendingName, setPendingName] = useState('')
  const [branches, setBranches] = useState<Record<string,unknown>[]>([])
  const [users, setUsers] = useState<Record<string,unknown>[]>([])
  const [showForm,   setShowForm]   = useState(false)
  const [editing,    setEditing]    = useState<Record<string,unknown> | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Record<string,unknown> | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [shareTarget, setShareTarget] = useState<Record<string,unknown> | null>(null)

  const load = async () => {
    try {
      if (isAdmin && user?.business_type === 'furniture') {
        const pending = await window.api.admin.branches.getPendingStocks()
        if (pending.success) setPendingStocks(pending.data as typeof pendingStocks)
      }
      const [branchRes, userRes] = await Promise.all([
        window.api.admin.branches.list(),
        window.api.admin.users.list(),
      ])
      if (branchRes.success) {
        const data = branchRes.data as Record<string,unknown>[]
        setBranches(data)
      } else {
        toast.error(branchRes.error || 'Failed to load branches')
      }
      if (userRes.success) setUsers(userRes.data as Record<string,unknown>[])
      else toast.error(userRes.error || 'Failed to load users')
      return branchRes.success ? branchRes.data as Record<string,unknown>[] : null
    } catch (err: any) {
      toast.error(err.message || 'Failed to load branches')
      return null
    }
  }

  useEffect(() => { load() }, [])

  async function handleDelete() {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      const res = await (window.api.admin.branches as unknown as { delete: (id: string) => Promise<{ success: boolean; error?: string }> }).delete(deleteTarget.id as string)
      if (res.success) {
        toast.success(`"${deleteTarget.name}" deleted`)
        setDeleteTarget(null)
        load()
      } else {
        toast.error(res.error || 'Delete failed')
      }
    } catch {
      toast.error('Delete failed')
    }
    setDeleting(false)
  }

  const [resendingId, setResendingId] = useState<string | null>(null)

  async function handleResend(b: Record<string,unknown>) {
    setResendingId(String(b.id))
    try {
      const res = await window.api.admin.branches.resendManagerCredentials(String(b.id))
      if (res.success) toast.success(`New login details emailed to ${String(b.manager_email || 'manager')}`)
      else toast.error(res.error || 'Email could not be sent')
    } catch (err: any) {
      toast.error(err.message || 'Email could not be sent')
    } finally { setResendingId(null) }
  }

  const isMain = (b: Record<string,unknown>) =>
    String(b.id) === 'b1111111-1111-4111-8111-111111111111'

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <PageHeader
        title="Branch Management"
        subtitle={`${branches.length} branches`}
        actions={
          <>
          <button
            onClick={() => { setPendingName(''); setEditing(null); setShowForm(true) }}
            className="btn-primary btn-sm gap-1.5"
          >
            <Plus size={14} /> Add Branch
          </button>
          </>
        }
      />

      <div className="flex-1 overflow-auto p-6">
        {isAdmin && user?.business_type === 'furniture' && pendingStocks.length > 0 && (
          <div className="mb-6 rounded-xl border border-amber-500/30 p-4 space-y-3">
            <h3 className="font-semibold">Pending Furniture Branch Stock</h3>
            <p className="text-sm text-slate-400">Create the matching branch to apply its imported stock automatically.</p>
            {pendingStocks.map(row => (
              <div key={row.branch_name} className="flex items-center justify-between gap-4">
                <span>{row.branch_name} / {row.item_count} items / {row.total_qty} units</span>
                <button className="btn-primary btn-sm" onClick={() => { setPendingName(row.branch_name); setEditing(null); setShowForm(true) }}>Create Branch</button>
              </div>
            ))}
          </div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {branches.map(b => (
            <div
              key={b.id as string}
              className={`card hover:border-slate-600 transition-colors ${isMain(b) ? 'border-brand-500/40' : ''}`}
            >
              <div className="flex items-start justify-between mb-3">
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${isMain(b) ? 'bg-brand-500/30' : 'bg-brand-600/20'}`}>
                  <GitBranch size={18} className="text-brand-400" />
                </div>
                <div className="flex items-center gap-1">
                  {b.is_active
                    ? <CheckCircle size={14} className="text-green-400" />
                    : <XCircle size={14} className="text-red-400" />}
                  {isAdmin && (
                    <button
                      onClick={async () => {
                        const fresh = await load()
                        const freshB = fresh?.find((x: Record<string,unknown>) => x.id === b.id) ?? b
                        setEditing(freshB); setShowForm(true)
                      }}
                      className="btn-ghost btn-sm p-1.5"
                      title="Edit branch"
                    >
                      <Edit2 size={13} />
                    </button>
                  )}
                  {isAdmin && !isMain(b) && (
                    <button
                      onClick={() => setDeleteTarget(b)}
                      className="btn-ghost btn-sm p-1.5 text-red-400 hover:text-red-300 hover:bg-red-900/20"
                      title="Delete branch"
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 mb-1">
                <h3 className="font-bold" style={{ color: 'var(--text-1)' }}>{b.name as string}</h3>
                {b.code
                  ? <button
                      type="button"
                      onClick={async () => { await navigator.clipboard.writeText(String(b.code)); toast.success('Branch code copied') }}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-brand-600/20 text-brand-300 text-xs font-mono rounded"
                      title="Copy branch code"
                    >
                      {String(b.code)}
                      <Copy size={10} />
                    </button>
                  : null}
              </div>
              <p className="text-xs mt-1" style={{ color: 'var(--text-3)' }}>
                Manager: {String(b.manager_name || 'Unassigned')}
              </p>
              {!isSupermarket && (
                <p className="text-xs" style={{ color: 'var(--text-3)' }}>
                  SmartBuy Manager: {String(b.smartbuy_manager_name || 'Unassigned')}
                </p>
              )}
              <p className="text-xs" style={{ color: 'var(--text-3)' }}>{b.address as string || 'No address'}</p>
              {isAdmin && (
                <div className="mt-2.5 pt-2 border-t border-slate-700/50 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShareTarget(b)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-emerald-600/20 text-emerald-300 hover:bg-emerald-600/30 border border-emerald-500/30 transition-colors"
                    title="Send activation key and manager credentials via WhatsApp"
                  >
                    <MessageSquare size={13} className="text-emerald-400" /> Share via WhatsApp
                  </button>
                  {b.manager_email ? (
                    <button
                      type="button"
                      onClick={() => handleResend(b)}
                      disabled={resendingId === String(b.id)}
                      className="inline-flex items-center gap-1 text-xs text-brand-300 hover:text-brand-200 disabled:opacity-50 py-1"
                      title={`Email new temporary login details to ${String(b.manager_email)}`}
                    >
                      <Mail size={12} /> {resendingId === String(b.id) ? 'Sending…' : 'Resend email'}
                    </button>
                  ) : null}
                </div>
              )}
              <p className="text-xs mt-1.5" style={{ color: 'var(--text-3)' }}>
                {`${String(b.phone ?? '')}${b.email ? ` · ${String(b.email)}` : ''}`}
              </p>
            </div>
          ))}
        </div>
      </div>

      {showForm && !editing && (
        <CreateBranchWizard
          initialName={pendingName}
          onClose={() => setShowForm(false)}
          onDone={() => { setShowForm(false); load() }}
        />
      )}
      {showForm && editing && (
        <BranchForm
          branch={editing}
          users={users}
          onClose={() => setShowForm(false)}
          onSave={() => { setShowForm(false); load() }}
        />
      )}

      {/* Delete Confirmation */}
      {deleteTarget && (
        <Modal
          title="Delete Branch"
          onClose={() => setDeleteTarget(null)}
          footer={
            <>
              <button onClick={() => setDeleteTarget(null)} className="btn-secondary">Cancel</button>
              <button
                onClick={handleDelete}
                disabled={deleting}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-semibold disabled:opacity-50 flex items-center gap-2"
              >
                <Trash2 size={14} />
                {deleting ? 'Deleting…' : 'Yes, Delete Branch'}
              </button>
            </>
          }
        >
          <div className="space-y-3">
            <div className="flex items-start gap-3 p-3 rounded-lg bg-red-900/20 border border-red-700/30">
              <AlertTriangle size={18} className="text-red-400 flex-shrink-0 mt-0.5" />
              <div>
                <p className="text-sm text-red-200 font-medium">
                  Delete "{deleteTarget.name as string}"?
                </p>
                <p className="text-xs text-red-300/70 mt-1">
                  This cannot be undone. The branch must have no active users or invoices.
                </p>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {shareTarget && (
        <WhatsAppShareModal
          branch={shareTarget}
          onClose={() => setShareTarget(null)}
        />
      )}
    </div>
  )
}

function WhatsAppShareModal({ branch, onClose }: { branch: Record<string, unknown>; onClose: () => void }) {
  const [loading, setLoading] = useState(true)
  const [resetting, setResetting] = useState(false)
  const [phone, setPhone] = useState(String(branch.phone || ''))
  const [credentials, setCredentials] = useState<{
    branch_name: string
    branch_code?: string | null
    manager_name?: string | null
    manager_login_id?: string | null
    manager_email?: string | null
    temporary_password?: string | null
    activation_key?: string | null
    company_name?: string | null
    cloud_api_url?: string | null
  } | null>(null)

  useEffect(() => {
    let cancelled = false
    window.api.admin.branches.getShareCredentials(String(branch.id))
      .then((res: { success: boolean; data?: any; error?: string }) => {
        if (cancelled) return
        if (res.success && res.data) {
          setCredentials(res.data)
          if (res.data.branch_phone && !phone) {
            setPhone(res.data.branch_phone)
          }
        } else {
          toast.error(res.error || 'Failed to load branch details')
        }
      })
      .catch((err: any) => {
        if (!cancelled) toast.error(err.message || 'Failed to load branch details')
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [branch.id])

  async function handleResetPassword() {
    if (!confirm(`Generate a new temporary password for ${credentials?.manager_name || 'the manager'} and send via WhatsApp?`)) return
    setResetting(true)
    try {
      const res = await window.api.admin.branches.resetAndGetCredentials(String(branch.id))
      if (res.success && res.data) {
        setCredentials(res.data)
        toast.success('New temporary password generated!')
      } else {
        toast.error(res.error || 'Failed to reset password')
      }
    } catch (err: any) {
      toast.error(err.message || 'Failed to reset password')
    } finally {
      setResetting(false)
    }
  }

  const messageText = credentials ? formatWhatsAppMessage({
    companyName: credentials.company_name || '',
    branchName: credentials.branch_name,
    branchCode: credentials.branch_code,
    managerName: credentials.manager_name,
    managerLoginId: credentials.manager_login_id,
    managerEmail: credentials.manager_email,
    temporaryPassword: credentials.temporary_password,
    activationKey: credentials.activation_key,
  }) : ''

  function handleSend() {
    if (!phone.trim()) {
      toast.error('Please enter the manager WhatsApp mobile number')
      return
    }
    openWhatsAppCompose(phone, messageText)
  }

  async function handleCopy() {
    await navigator.clipboard.writeText(messageText)
    toast.success('Credentials copied to clipboard!')
  }

  return (
    <Modal
      title="Share via WhatsApp"
      onClose={onClose}
      footer={
        <div className="flex justify-between items-center w-full">
          <button
            type="button"
            onClick={handleCopy}
            disabled={loading || !credentials}
            className="btn-secondary btn-sm gap-1.5"
          >
            <Copy size={13} /> Copy Details
          </button>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="btn-secondary btn-sm">Close</button>
            <button
              type="button"
              onClick={handleSend}
              disabled={loading || !credentials}
              className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs flex items-center gap-1.5 shadow-sm transition-colors disabled:opacity-50"
            >
              <Send size={13} /> Open WhatsApp
            </button>
          </div>
        </div>
      }
    >
      {loading ? (
        <div className="py-8 text-center text-slate-400 text-sm">Loading branch details…</div>
      ) : credentials ? (
        <div className="space-y-4">
          <div className="p-3 rounded-xl bg-slate-800/60 border border-slate-700/60 space-y-2">
            <div className="flex justify-between text-xs">
              <span className="text-slate-400">Branch:</span>
              <span className="text-white font-medium">{credentials.branch_name} {credentials.branch_code ? `(${credentials.branch_code})` : ''}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-slate-400">Manager:</span>
              <span className="text-white font-medium">{credentials.manager_name || 'Unassigned'}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-slate-400">Login User ID:</span>
              <span className="text-brand-300 font-mono font-semibold">{credentials.manager_login_id || 'None'}</span>
            </div>
            {credentials.manager_email ? (
              <div className="flex justify-between text-xs">
                <span className="text-slate-400">Login Email:</span>
                <span className="text-slate-300 font-mono">{credentials.manager_email}</span>
              </div>
            ) : null}
            <div className="flex justify-between text-xs items-center">
              <span className="text-slate-400">Company Key:</span>
              <span className="text-emerald-400 font-mono font-bold text-xs select-all">{credentials.activation_key || 'None'}</span>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Branch Manager WhatsApp Mobile Number *
            </label>
            <div className="relative">
              <Phone size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={phone}
                onChange={e => setPhone(e.target.value)}
                placeholder="e.g. 0771234567 or +94771234567"
                className="input pl-9 text-xs py-2 w-full font-mono"
              />
            </div>
            <p className="text-[11px] text-slate-500 mt-1">Enter mobile number to compose message directly in WhatsApp.</p>
          </div>

          <div className="p-3 rounded-xl bg-emerald-950/20 border border-emerald-800/30 flex items-center justify-between">
            <div>
              <p className="text-xs text-emerald-200 font-medium">Temporary Password</p>
              <p className="text-[11px] text-slate-400">
                {credentials.temporary_password
                  ? <span className="font-mono text-emerald-300 font-bold">{credentials.temporary_password}</span>
                  : 'Already created. Generate a new temporary password if needed.'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleResetPassword}
              disabled={resetting}
              className="btn-secondary btn-sm text-xs py-1 px-2.5"
            >
              {resetting ? 'Generating…' : 'Generate New Password'}
            </button>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Message Preview</label>
            <textarea
              readOnly
              rows={7}
              value={messageText}
              className="w-full p-2.5 rounded-lg bg-slate-900 border border-slate-700 font-mono text-[11px] text-slate-300 resize-none select-all focus:outline-none"
            />
          </div>
        </div>
      ) : (
        <div className="py-6 text-center text-red-400 text-sm">Failed to load branch details</div>
      )}
    </Modal>
  )
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const LOGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/i
const WIZARD_STEPS = ['Manager Details', 'Branch Details', 'Review & Create']

function ReviewRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 py-1.5 text-sm border-b border-slate-700/50 last:border-0">
      <span className="text-slate-400">{label}</span>
      <span className="text-slate-100 font-medium text-right break-all">{value || '—'}</span>
    </div>
  )
}

function CreateBranchWizard({ onClose, onDone, initialName = '' }: { onClose: () => void; onDone: () => void; initialName?: string }) {
  const [step, setStep] = useState(0)
  const [saving, setSaving] = useState(false)
  const [resending, setResending] = useState(false)
  const [whatsappPhone, setWhatsappPhone] = useState('')
  const [result, setResult] = useState<{ id: string; manager_login_id?: string | null; manager_email: string | null; email_sent: boolean; email_skipped?: boolean; email_error: string | null; admin_email?: string | null; activation_sent?: boolean; activation_error?: string | null } | null>(null)
  const [form, setForm] = useState({
    manager_name: '', manager_login_id: '', manager_email: '',
    name: initialName, code: '', branch_pin: '', address: '', phone: '', email: '',
  })
  const f = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm(p => ({ ...p, [k]: e.target.value }))

  const validate = (target: number): string | null => {
    if (target >= 0) {
      if (!form.manager_name.trim()) return 'Manager name is required'
      if (form.manager_login_id.trim() && !LOGIN_ID_RE.test(form.manager_login_id.trim())) {
        return 'User ID: use 2–64 letters, numbers, dots, underscores or hyphens'
      }
      if (form.manager_email.trim() && !EMAIL_RE.test(form.manager_email.trim())) return 'Enter a valid manager email'
    }
    if (target >= 1) {
      if (!form.name.trim()) return 'Branch name is required'
      if (!/^\d{4,6}$/.test(form.branch_pin)) return 'Branch PIN must be 4–6 digits'
      if (form.email.trim() && !EMAIL_RE.test(form.email.trim())) return 'Branch email is not valid'
    }
    return null
  }

  const next = () => {
    const err = validate(step)
    if (err) { toast.error(err); return }
    setStep(s => s + 1)
  }

  const create = async () => {
    const err = validate(1)
    if (err) { toast.error(err); return }
    setSaving(true)
    try {
      const res = await window.api.admin.branches.create({
        ...form,
        manager_name: form.manager_name.trim(),
        manager_login_id: form.manager_login_id.trim().toLowerCase() || undefined,
        manager_email: form.manager_email.trim().toLowerCase() || '',
        code: form.code.toUpperCase().trim() || null,
        is_active: 1,
      })
      if (!res.success) { toast.error(res.error || 'Branch could not be created'); return }
      const data = res.data as NonNullable<typeof result>
      setResult(data)
      setWhatsappPhone(String((data as any).branch_phone || form.phone || ''))
      toast.success('Branch and manager created')
    } catch (e: any) {
      toast.error(e.message || 'Branch could not be created')
    } finally { setSaving(false) }
  }

  const resend = async () => {
    if (!result) return
    setResending(true)
    try {
      const res = await window.api.admin.branches.resendManagerCredentials(result.id)
      if (res.success) setResult({ ...result, email_sent: true, email_error: null })
      else setResult({ ...result, email_error: res.error || 'Email delivery failed' })
    } catch (e: any) {
      setResult({ ...result, email_error: e.message || 'Email delivery failed' })
    } finally { setResending(false) }
  }

  if (result) {
    const shareMessage = formatWhatsAppMessage({
      companyName: (result as any).company_name || '',
      branchName: form.name,
      branchCode: form.code,
      managerName: form.manager_name,
      managerLoginId: result.manager_login_id,
      managerEmail: result.manager_email || form.manager_email || null,
      temporaryPassword: (result as any).temporary_password,
      branchPin: form.branch_pin,
      activationKey: (result as any).activation_key,
    })

    return (
      <Modal
        title="Branch Created"
        onClose={onDone}
        footer={
          <div className="flex justify-between items-center w-full">
            <button
              type="button"
              onClick={() => {
                if (!whatsappPhone.trim()) {
                  toast.error('Enter manager WhatsApp mobile number')
                  return
                }
                openWhatsAppCompose(whatsappPhone, shareMessage)
              }}
              className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs flex items-center gap-1.5 shadow-sm transition-colors"
            >
              <MessageSquare size={14} /> Send via WhatsApp
            </button>
            <button onClick={onDone} className="btn-primary">Done</button>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 p-3 rounded-lg bg-green-900/20 border border-green-700/30">
            <CheckCircle size={18} className="text-green-400 flex-shrink-0 mt-0.5" />
            <div className="text-sm text-green-200 space-y-1">
              <p>
                Branch <strong>{form.name}</strong> and its manager <strong>{form.manager_name}</strong> were created.
              </p>
              {result.manager_login_id && (
                <p className="text-xs text-green-300">
                  Login User ID: <span className="font-mono font-bold select-all px-1.5 py-0.5 rounded bg-green-950/60">{result.manager_login_id}</span>
                </p>
              )}
            </div>
          </div>

          {/* WhatsApp Share Card */}
          <div className="p-4 rounded-xl bg-emerald-950/30 border border-emerald-700/40 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-emerald-400 font-semibold text-sm">
                <MessageSquare size={16} /> Send Details to Manager via WhatsApp
              </div>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-medium">Quick Share</span>
            </div>
            <p className="text-xs text-slate-300">
              Send the Company Activation Key, Manager User ID & Temporary Password directly to the Branch Manager via WhatsApp.
            </p>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-400">Branch Manager WhatsApp Number</label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Phone size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                  <input
                    type="text"
                    value={whatsappPhone}
                    onChange={e => setWhatsappPhone(e.target.value)}
                    placeholder="e.g. 0771234567 or +94771234567"
                    className="input pl-9 text-xs py-2 w-full font-mono"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (!whatsappPhone.trim()) {
                      toast.error('Enter manager WhatsApp number')
                      return
                    }
                    openWhatsAppCompose(whatsappPhone, shareMessage)
                  }}
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-xs flex items-center gap-1.5 whitespace-nowrap shadow-sm transition-colors"
                >
                  <Send size={13} /> Open WhatsApp
                </button>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(shareMessage)
                  toast.success('Credentials & activation key copied to clipboard!')
                }}
                className="btn-secondary btn-sm text-xs gap-1.5"
              >
                <Copy size={12} /> Copy Details
              </button>
            </div>
          </div>

          {result.manager_email ? (
            result.email_sent ? (
              <div className="flex items-start gap-3 p-3 rounded-lg bg-slate-800/60 border border-slate-700">
                <Mail size={18} className="text-brand-400 flex-shrink-0 mt-0.5" />
                <p className="text-sm text-slate-200">
                  Login details were emailed to <strong>{result.manager_email}</strong>. The manager must change the temporary password at first login.
                </p>
              </div>
            ) : (
              <div className="p-3 rounded-lg bg-amber-900/20 border border-amber-700/30 space-y-2">
                <div className="flex items-start gap-3">
                  <AlertTriangle size={18} className="text-amber-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm text-amber-200 font-medium">Email was not delivered to {result.manager_email}</p>
                    <p className="text-xs text-amber-300/80 mt-1">{result.email_error || 'Email delivery failed.'}</p>
                    <p className="text-xs text-amber-300/80 mt-1">Open <strong>System → Settings → Email (SMTP)</strong>, enable email and enter the SMTP details (use <em>Send test email</em> to verify), then press Resend.</p>
                  </div>
                </div>
                <button onClick={resend} disabled={resending} className="btn-secondary btn-sm gap-1.5">
                  <Mail size={13} /> {resending ? 'Sending…' : 'Resend login email'}
                </button>
              </div>
            )
          ) : null}
          {result.activation_sent ? (
            <div className="flex items-start gap-3 p-3 rounded-lg bg-slate-800/60 border border-slate-700">
              <Mail size={18} className="text-brand-400 flex-shrink-0 mt-0.5" />
              <p className="text-sm text-slate-200">
                The POS activation key was emailed to you at <strong>{result.admin_email}</strong>.
              </p>
            </div>
          ) : (
            <div className="flex items-start gap-3 p-3 rounded-lg bg-amber-900/20 border border-amber-700/30">
              <AlertTriangle size={18} className="text-amber-400 flex-shrink-0 mt-0.5" />
              <div>
                <p className="text-sm text-amber-200 font-medium">POS activation key email was not sent</p>
                <p className="text-xs text-amber-300/80 mt-1">{result.activation_error || 'Check the email (SMTP) settings.'}</p>
              </div>
            </div>
          )}
        </div>
      </Modal>
    )
  }

  return (
    <Modal
      title="Add Branch"
      onClose={onClose}
      footer={
        <>
          <button onClick={step === 0 ? onClose : () => setStep(s => s - 1)} className="btn-secondary">
            {step === 0 ? 'Cancel' : 'Back'}
          </button>
          {step < 2
            ? <button onClick={next} className="btn-primary">Next</button>
            : <button onClick={create} disabled={saving} className="btn-primary">{saving ? 'Creating…' : 'Create Branch'}</button>}
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex items-center gap-2 text-xs">
          {WIZARD_STEPS.map((label, i) => (
            <div key={label} className="flex items-center gap-2">
              <span className={`w-5 h-5 rounded-full flex items-center justify-center font-bold ${i <= step ? 'bg-brand-500 text-white' : 'bg-slate-700 text-slate-400'}`}>{i + 1}</span>
              <span className={i === step ? 'text-slate-100 font-medium' : 'text-slate-500'}>{label}</span>
              {i < WIZARD_STEPS.length - 1 && <span className="text-slate-600">›</span>}
            </div>
          ))}
        </div>

        {step === 0 && (
          <div className="space-y-3">
            <p className="text-xs text-slate-400">A branch needs a manager first. The manager will log in using their User ID and password.</p>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Manager Full Name *</label>
              <input value={form.manager_name} onChange={f('manager_name')} className="input" placeholder="e.g. Nimal Perera" autoFocus />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Manager User ID <span className="text-slate-500">(optional — auto-generated if blank)</span></label>
              <input value={form.manager_login_id} onChange={f('manager_login_id')} className="input font-mono" placeholder="e.g. kandy.manager" autoComplete="username" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Manager Email <span className="text-slate-500">(optional)</span></label>
              <input value={form.manager_email} onChange={f('manager_email')} className="input" type="email" placeholder="manager@company.com (optional)" />
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">Branch Name *</label>
                <input value={form.name} onChange={f('name')} className="input" placeholder="e.g. Kandy Branch" autoFocus />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">Branch Code</label>
                <input value={form.code} onChange={f('code')} className="input font-mono uppercase" placeholder="e.g. KDY" maxLength={10} />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Branch Login PIN * <span className="text-slate-500">(4–6 digits)</span></label>
              <input
                value={form.branch_pin}
                onChange={e => setForm(p => ({ ...p, branch_pin: e.target.value.replace(/\D/g, '').slice(0, 6) }))}
                className="input font-mono tracking-widest text-center text-lg"
                placeholder="e.g. 1001" maxLength={6} inputMode="numeric"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Address</label>
              <textarea value={form.address} onChange={f('address')} className="input w-full resize-none" rows={2} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">Phone</label>
                <input value={form.phone} onChange={f('phone')} className="input" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">Branch Email</label>
                <input value={form.email} onChange={f('email')} className="input" type="email" />
              </div>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <div className="rounded-lg p-3 border border-slate-700 bg-slate-800/40">
              <p className="text-xs font-semibold text-slate-300 mb-1">Manager</p>
              <ReviewRow label="Name" value={form.manager_name} />
              <ReviewRow label="User ID" value={form.manager_login_id.trim().toLowerCase() || 'Auto-generated'} />
              <ReviewRow label="Email" value={form.manager_email} />
            </div>
            <div className="rounded-lg p-3 border border-slate-700 bg-slate-800/40">
              <p className="text-xs font-semibold text-slate-300 mb-1">Branch</p>
              <ReviewRow label="Name" value={form.name} />
              <ReviewRow label="Code" value={form.code.toUpperCase()} />
              <ReviewRow label="Branch PIN" value={'•'.repeat(form.branch_pin.length)} />
              <ReviewRow label="Address" value={form.address} />
              <ReviewRow label="Phone" value={form.phone} />
              <ReviewRow label="Email" value={form.email} />
            </div>
            <p className="text-xs text-slate-400">
              The manager and branch are created together. Share the manager&apos;s User ID and temporary password (via WhatsApp or copy); if an email is entered, login details will also be emailed.
            </p>
          </div>
        )}
      </div>
    </Modal>
  )
}

function BranchForm({
  branch, users, onClose, onSave,
}: {
  branch: Record<string,unknown> | null
  users: Record<string,unknown>[]
  onClose: () => void
  onSave: () => void
}) {
  const { user } = useAuthStore()
  const isSupermarket = user?.business_type === 'supermarket'
  const isMain = String(branch?.id || '') === 'b1111111-1111-4111-8111-111111111111'

  const hasExistingPin = Boolean(branch?.has_branch_pin)
  const [form, setForm] = useState({
    name:       String(branch?.name       || ''),
    code:       String(branch?.code       || ''),
    branch_pin: '', // PINs are stored hashed — blank means "keep current PIN"
    address:    String(branch?.address    || ''),
    phone:      String(branch?.phone      || ''),
    email:      String(branch?.email      || ''),
    manager_id: String(branch?.manager_id || ''),
    smartbuy_manager_id: String(branch?.smartbuy_manager_id || ''),
    is_active:  branch ? Boolean(branch.is_active ?? true) : true,
  })
  const [saving, setSaving] = useState(false)

  const f = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm(p => ({ ...p, [k]: e.target.value }))

  const save = async () => {
    if (!form.name.trim()) { toast.error('Branch name required'); return }
    if (form.branch_pin && !/^\d{4,6}$/.test(form.branch_pin)) {
      toast.error('Branch PIN must be 4–6 digits'); return
    }
    setSaving(true)
    try {
        const payload: Record<string, unknown> = {
          ...form,
          code:       form.code.toUpperCase().trim() || null,
          branch_pin: form.branch_pin.trim() || null,
          manager_id: form.manager_id || null,
          smartbuy_manager_id: form.smartbuy_manager_id || null,
          is_active:  form.is_active ? 1 : 0,
        }
      // Blank PIN on an existing branch = keep the current (hashed) PIN
      if (branch && !form.branch_pin.trim()) delete payload.branch_pin
      const res = branch
        ? await window.api.admin.branches.update(branch.id as string, payload)
        : await window.api.admin.branches.create(payload)
      if (!res.success) {
        toast.error(res.error || 'Save failed'); return
      }
      toast.success(branch ? 'Branch updated' : 'Branch created')
      onSave()
    } catch (err: any) {
      toast.error(err.message || 'Save failed')
    } finally { setSaving(false) }
  }

  return (
    <Modal
      title={branch ? (isMain ? 'Edit Main Branch' : `Edit Branch — ${branch.name as string}`) : 'Add Branch'}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} className="btn-secondary">Cancel</button>
          <button onClick={save} disabled={saving} className="btn-primary">
            {saving ? 'Saving…' : 'Save Changes'}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Branch Name *</label>
            <input value={form.name} onChange={f('name')} className="input" placeholder="e.g. Main Branch" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">
              Branch Code
            </label>
            <input
              value={form.code}
              onChange={f('code')}
              className="input font-mono uppercase"
              placeholder="e.g. MAIN, BR01"
              maxLength={10}
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">Branch Manager</label>
          <select value={form.manager_id} onChange={f('manager_id')} className="input">
            <option value="">Unassigned</option>
            {users
              .filter(u => Boolean(u.is_active))
              .map(u => (
                <option key={String(u.id)} value={String(u.id)}>
                  {String(u.name || 'User')} · {String(u.role_name || 'Staff')}
                </option>
              ))}
          </select>
          <p className="text-[11px] mt-1" style={{ color: 'var(--text-3)' }}>
            This user will be treated as the branch contact/owner for branch-level workflows.
          </p>
        </div>

        {!isSupermarket && branch && (
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Assigned SmartBuy Manager</label>
            <select value={form.smartbuy_manager_id} onChange={f('smartbuy_manager_id')} className="input">
              <option value="">Unassigned</option>
              {users
                .filter(u => u.session_scope === 'smartBuy' && String(u.branch_id || '') === String(branch.id || ''))
                .map(u => (
                  <option key={String(u.id)} value={String(u.id)}>{String(u.name || 'User')}</option>
                ))}
            </select>
            <p className="text-[11px] mt-1" style={{ color: 'var(--text-3)' }}>
              Only users with the SmartBuy Manager role who already belong to this branch can be assigned. Used for SmartBuy reports (e.g. "Manager Name" on the branch performance report) — does not affect login access.
            </p>
          </div>
        )}

        <div className="rounded-lg p-3 border border-slate-700 bg-slate-800/40">
          <div className="grid grid-cols-2 gap-3 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Branch Login PIN
                {hasExistingPin
                  ? <span className="text-slate-500 ml-1">(leave blank to keep current)</span>
                  : <span className="text-red-400 ml-1">*</span>}
              </label>
              <input
                value={form.branch_pin}
                onChange={e => {
                  const v = e.target.value.replace(/\D/g, '').slice(0, 6)
                  setForm(p => ({ ...p, branch_pin: v }))
                }}
                className="input font-mono tracking-widest text-center text-lg"
                placeholder={hasExistingPin ? '••••' : 'e.g. 1001'}
                maxLength={6}
                inputMode="numeric"
              />
            </div>
            <div className="text-xs text-slate-400 leading-relaxed pb-1">
              <p className="font-medium text-slate-300 mb-0.5">How it works:</p>
              <p>Staff enter this PIN at the POS terminal to select their branch before logging in with their personal PIN.</p>
              <p className="text-slate-500 mt-1">4–6 digits only.</p>
            </div>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">Address</label>
          <textarea
            value={form.address}
            onChange={f('address')}
            className="input w-full resize-none"
            rows={2}
            placeholder="Street address, city, postal code"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Phone</label>
            <input value={form.phone} onChange={f('phone')} className="input" placeholder="+94 11 000 0000" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Email</label>
            <input value={form.email} onChange={f('email')} className="input" placeholder="branch@company.com" type="email" />
          </div>
        </div>

        <div className="flex items-center justify-between p-3 rounded-lg border border-slate-700 bg-slate-800/40">
          <div>
            <p className="text-sm font-medium text-slate-200">Branch Active</p>
            <p className="text-xs text-slate-500 mt-0.5">
              {isMain ? 'Main Branch must always remain active' : 'Inactive branches cannot process sales'}
            </p>
          </div>
          <button
            type="button"
            disabled={isMain}
            onClick={() => !isMain && setForm(p => ({ ...p, is_active: !p.is_active }))}
            className={`relative w-11 h-6 rounded-full transition-colors ${form.is_active ? 'bg-brand-500' : 'bg-slate-600'} ${isMain ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
          >
            <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${form.is_active ? 'translate-x-5' : 'translate-x-0'}`} />
          </button>
        </div>
      </div>
    </Modal>
  )
}
