// SMS event catalogue and the three-language message. Pure (no imports).
//
// (Units are counted on the assembled text with countSms from ./units; kept separate so this file has no imports.)
// There is NO per-customer language. Every SMS carries the shop's chosen languages (default English + Tamil; Sinhala can be switched on in
// the SMS settings) in ONE message, built from the three template fields of the event. Any Tamil/Sinhala forces the whole message to UCS-2 (70 characters per unit), so keep each line short.
export type SmsCategory = 'transactional' | 'optout_honoured'
export const LANGS = ['en', 'ta', 'si'] as const
export type Lang = typeof LANGS[number]
export type Texts = Record<Lang, string>
/** Languages put in each SMS unless the shop setting says otherwise: Tamil + English. Sinhala templates are kept and can be switched back on in the SMS settings. */
export const DEFAULT_SMS_LANGS: Lang[] = ['en', 'ta']
/** Reads the stored setting ("en,ta" or an array); unknown or empty input gives the default. Order is always en, ta, si. */
export function parseLangs(v: unknown): Lang[] {
  const raw = Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(',') : []
  const set = new Set(raw.map(x => x.trim().toLowerCase()))
  const out = LANGS.filter(l => set.has(l))
  return out.length ? out : [...DEFAULT_SMS_LANGS]
}

export interface SmsEventDef {
  key: string
  group: 'Account' | 'Orders' | 'Delivery' | 'Bills & payments' | 'Smart Buy' | 'Wallet' | 'Agents'
  label: string
  /** transactional: always sent unless the number is blacklisted. optout_honoured: also skipped when the customer opted out. */
  category: SmsCategory
  vars: string[]
  defaults: Texts
}

const T = (en: string, ta: string, si: string): Texts => ({ en, ta, si })

export const SMS_EVENTS: SmsEventDef[] = [
  { key: 'account_welcome', group: 'Account', label: 'Welcome on registration', category: 'transactional', vars: ['name'],
    defaults: T('Welcome {name}! Your account is ready.', 'வரவேற்கிறோம் {name}! உங்கள் கணக்கு தயார்.', 'සාදරයෙන් පිළිගනිමු {name}! ඔබගේ ගිණුම සූදානම්.') },
  { key: 'staff_invite', group: 'Account', label: 'Staff app login (user id + temporary password)', category: 'transactional', vars: ['id', 'password'],
    defaults: T('Your staff app login. User ID: {id} Temporary password: {password} You must change it at first login.', 'உங்கள் பணியாளர் செயலி உள்நுழைவு. பயனர் ஐடி: {id} தற்காலிக கடவுச்சொல்: {password} முதல் உள்நுழைவில் மாற்ற வேண்டும்.', 'ඔබගේ කාර්ය මණ්ඩල යෙදුම් ප්‍රවේශය. පරිශීලක අංකය: {id} තාවකාලික මුරපදය: {password} පළමු පිවිසුමේදී වෙනස් කළ යුතුය.') },
  { key: 'password_reset_otp', group: 'Account', label: 'Forgot password: reset code (OTP)', category: 'transactional', vars: ['code', 'minutes'],
    defaults: T('Your password reset code is {code}. Valid {minutes} min. Do not share it with anyone.', 'உங்கள் கடவுச்சொல் மீட்பு குறியீடு {code}. {minutes} நிமிடம் செல்லும். யாரிடமும் பகிர வேண்டாம்.', 'ඔබගේ මුරපද යළි පිහිටුවීමේ කේතය {code}. විනාඩි {minutes}ක් වලංගුයි. කිසිවෙකු සමඟ බෙදා නොගන්න.') },
  { key: 'account_enabled', group: 'Account', label: 'Account enabled', category: 'transactional', vars: ['name'],
    defaults: T('Your account is now active.', 'உங்கள் கணக்கு செயல்படுத்தப்பட்டது.', 'ඔබගේ ගිණුම සක්‍රිය කර ඇත.') },

  { key: 'order_placed', group: 'Orders', label: 'Order placed', category: 'transactional', vars: ['order', 'amount'],
    defaults: T('Order {order} received. Total Rs {amount}.', 'ஆர்டர் {order} பெறப்பட்டது. மொத்தம் ரூ {amount}.', 'ඇණවුම {order} ලැබුණි. මුළු රු {amount}.') },
  { key: 'order_admin_alert', group: 'Orders', label: 'New order (to the shop admin)', category: 'transactional', vars: ['order', 'customer', 'items', 'amount', 'address'],
    defaults: T('New order {order} from {customer}: {items}. Total Rs {amount}. Deliver to {address}.', 'புதிய ஆர்டர் {order} - {customer}: {items}. மொத்தம் ரூ {amount}. முகவரி: {address}.', 'නව ඇණවුම {order} - {customer}: {items}. මුළු රු {amount}. ලිපිනය: {address}.') },
  { key: 'order_confirmed', group: 'Orders', label: 'Order confirmed', category: 'transactional', vars: ['order'],
    defaults: T('Order {order} is confirmed.', 'ஆர்டர் {order} உறுதிசெய்யப்பட்டது.', 'ඇණවුම {order} තහවුරු කර ඇත.') },
  { key: 'order_packed', group: 'Orders', label: 'Order packed / ready', category: 'transactional', vars: ['order'],
    defaults: T('Order {order} is packed and ready.', 'ஆர்டர் {order} பேக் செய்யப்பட்டு தயார்.', 'ඇණවුම {order} ඇසුරුම් කර සූදානම්.') },
  { key: 'order_out_for_delivery', group: 'Orders', label: 'Order out for delivery', category: 'transactional', vars: ['order'],
    defaults: T('Order {order} is out for delivery.', 'ஆர்டர் {order} டெலிவரிக்கு புறப்பட்டது.', 'ඇණවුම {order} බෙදාහැරීමට පිටත් විය.') },
  { key: 'order_delivered', group: 'Orders', label: 'Order delivered', category: 'transactional', vars: ['order'],
    defaults: T('Order {order} delivered. Thank you!', 'ஆர்டர் {order} டெலிவரி செய்யப்பட்டது. நன்றி!', 'ඇණවුම {order} බෙදාහැරියා. ස්තූතියි!') },
  { key: 'order_cancelled', group: 'Orders', label: 'Order cancelled', category: 'transactional', vars: ['order'],
    defaults: T('Order {order} was cancelled.', 'ஆர்டர் {order} ரத்து செய்யப்பட்டது.', 'ඇණවුම {order} අවලංගු කරන ලදී.') },

  { key: 'delivery_code', group: 'Delivery', label: 'Delivery verification / hand-over code', category: 'transactional', vars: ['order', 'code'],
    defaults: T('Delivery code {code} for order {order}. Tell it only to the delivery person.', 'ஆர்டர் {order} டெலிவரி குறியீடு {code}. டெலிவரி நபரிடம் மட்டும் சொல்லுங்கள்.', 'ඇණවුම {order} බෙදාහැරීමේ කේතය {code}. බෙදාහරින්නාට පමණක් කියන්න.') },

  { key: 'bill_sent', group: 'Bills & payments', label: 'Bill / invoice sent', category: 'transactional', vars: ['bill', 'amount'],
    defaults: T('Bill {bill}: Rs {amount}. Thank you.', 'பில் {bill}: ரூ {amount}. நன்றி.', 'බිල {bill}: රු {amount}. ස්තූතියි.') },
  { key: 'payment_received', group: 'Bills & payments', label: 'Payment received / receipt', category: 'transactional', vars: ['amount', 'receipt'],
    defaults: T('Payment Rs {amount} received. Receipt {receipt}.', 'ரூ {amount} செலுத்தல் பெறப்பட்டது. ரசீது {receipt}.', 'රු {amount} ගෙවීම ලැබුණි. රිසිට්පත {receipt}.') },
  { key: 'payment_due', group: 'Bills & payments', label: 'Payment reminder: due', category: 'optout_honoured', vars: ['amount', 'due'],
    defaults: T('Payment of Rs {amount} is due on {due}.', 'ரூ {amount} செலுத்த வேண்டிய தேதி {due}.', 'රු {amount} ගෙවිය යුතු දිනය {due}.') },
  { key: 'payment_overdue', group: 'Bills & payments', label: 'Payment reminder: overdue', category: 'optout_honoured', vars: ['amount', 'due'],
    defaults: T('Rs {amount} due on {due} is overdue. Please pay soon.', 'ரூ {amount} ({due}) தாமதமாகிவிட்டது. விரைவில் செலுத்தவும்.', 'රු {amount} ({due}) ප්‍රමාදයි. ඉක්මනින් ගෙවන්න.') },
  { key: 'refund_processed', group: 'Bills & payments', label: 'Refund processed', category: 'transactional', vars: ['amount'],
    defaults: T('Refund of Rs {amount} processed.', 'ரூ {amount} திரும்பப்பெறுதல் செயலாக்கப்பட்டது.', 'රු {amount} ආපසු ගෙවීම සිදු කරන ලදී.') },

  // M7: an agent registered a Smart Buy customer in the field: first the login (user id + temporary password), then the fee receipt.
  { key: 'customer_invite', group: 'Smart Buy', label: 'Registration complete: app login (user id + temporary password)', category: 'transactional', vars: ['id', 'password'],
    defaults: T('Smart Buy registration complete. App login - User ID: {id} Temporary password: {password} Change it at first login.', 'ஸ்மார்ட் பை பதிவு முடிந்தது. பயனர் ஐடி: {id} தற்காலிக கடவுச்சொல்: {password} முதல் உள்நுழைவில் மாற்றவும்.', 'Smart Buy ලියාපදිංචිය සම්පූර්ණයි. පරිශීලක ID: {id} තාවකාලික මුරපදය: {password} පළමු ඇතුල්වීමේදී වෙනස් කරන්න.') },
  { key: 'membership_receipt', group: 'Smart Buy', label: 'First contribution receipt (at registration)', category: 'transactional', vars: ['amount', 'receipt', 'scheme'],
    defaults: T('Smart Buy {scheme}: first contribution Rs {amount} received. Receipt {receipt}.', 'ஸ்மார்ட் பை {scheme}: முதல் தவணை ரூ {amount} பெறப்பட்டது. ரசீது {receipt}.', 'Smart Buy {scheme}: පළමු වාරිකය රු {amount} ලැබුණි. රිසිට්පත {receipt}.') },
  { key: 'sb_contribution_received', group: 'Smart Buy', label: 'Contribution received', category: 'transactional', vars: ['scheme', 'amount', 'receipt'],
    defaults: T('Smart Buy {scheme}: Rs {amount} received. Receipt {receipt}.', 'ஸ்மார்ட் பை {scheme}: ரூ {amount} பெறப்பட்டது. ரசீது {receipt}.', 'Smart Buy {scheme}: රු {amount} ලැබුණි. රිසිට්පත {receipt}.') },
  { key: 'sb_contribution_due', group: 'Smart Buy', label: 'Contribution due', category: 'optout_honoured', vars: ['scheme', 'amount', 'due'],
    defaults: T('Smart Buy {scheme}: Rs {amount} is due on {due}.', 'ஸ்மார்ட் பை {scheme}: ரூ {amount} {due} அன்று செலுத்த வேண்டும்.', 'Smart Buy {scheme}: රු {amount} {due} ගෙවිය යුතුයි.') },
  { key: 'sb_contribution_overdue', group: 'Smart Buy', label: 'Contribution overdue', category: 'optout_honoured', vars: ['scheme', 'amount', 'due'],
    defaults: T('Smart Buy {scheme}: Rs {amount} is overdue (due {due}).', 'ஸ்மார்ட் பை {scheme}: ரூ {amount} தாமதம் ({due}).', 'Smart Buy {scheme}: රු {amount} ප්‍රමාදයි ({due}).') },
  { key: 'sb_winner', group: 'Smart Buy', label: 'Winner announcement', category: 'optout_honoured', vars: ['name', 'scheme'],
    defaults: T('Congratulations {name}! You won the {scheme} draw. To claim your prize, visit the shop or call your agent.', 'வாழ்த்துகள் {name}! {scheme} குலுக்கலில் வென்றீர்கள். பரிசைப் பெற கடைக்கு வாருங்கள் அல்லது முகவரை அழையுங்கள்.', 'සුබ පැතුම් {name}! {scheme} දිනුවා. ත්‍යාගය ලබාගැනීමට වෙළඳසැලට පැමිණෙන්න හෝ නියෝජිතයා අමතන්න.') },
  { key: 'sb_winner_announced', group: 'Smart Buy', label: 'Winner announced (to the other members of the scheme)', category: 'optout_honoured', vars: ['scheme', 'cycle', 'winner', 'link'],
    defaults: T('Smart Buy {scheme}: cycle {cycle} winner is {winner}. {link}', 'ஸ்மார்ட் பை {scheme}: சுழற்சி {cycle} வெற்றியாளர் {winner}. {link}', 'Smart Buy {scheme}: චක්‍රය {cycle} ජයග්‍රාහකයා {winner}. {link}') },
  { key: 'sb_prize_ready', group: 'Smart Buy', label: 'Prize ready to collect (final settlement only)', category: 'optout_honoured', vars: ['scheme'],
    defaults: T('Your {scheme} prize is ready to collect.', 'உங்கள் {scheme} பரிசு பெற தயார்.', 'ඔබගේ {scheme} ත්‍යාගය ලබාගැනීමට සූදානම්.') },
  { key: 'sb_cycle_update', group: 'Smart Buy', label: 'Cycle / scheme update', category: 'optout_honoured', vars: ['scheme', 'cycle'],
    defaults: T('Smart Buy {scheme}: cycle {cycle} has started.', 'ஸ்மார்ட் பை {scheme}: சுழற்சி {cycle} தொடங்கியது.', 'Smart Buy {scheme}: චක්‍රය {cycle} ආරම්භ විය.') },

  { key: 'wallet_credited', group: 'Wallet', label: 'Wallet credited (refund / prize)', category: 'transactional', vars: ['amount', 'balance'],
    defaults: T('Rs {amount} added to your wallet. Balance Rs {balance}.', 'ரூ {amount} வாலட்டில் சேர்க்கப்பட்டது. இருப்பு ரூ {balance}.', 'පසුම්බියට රු {amount} එක් විය. ශේෂය රු {balance}.') },
  { key: 'wallet_spend_otp', group: 'Wallet', label: 'Wallet spending code (OTP)', category: 'transactional', vars: ['code', 'minutes'],
    defaults: T('Your wallet code is {code}. Valid {minutes} min. Share it only to spend your wallet balance.', 'உங்கள் வாலட் குறியீடு {code}. {minutes} நிமிடம் செல்லும். வாலட்டைப் பயன்படுத்த மட்டும் பகிருங்கள்.', 'ඔබේ පසුම්බි කේතය {code}. මිනිත්තු {minutes}ක් වලංගුයි. පසුම්බිය භාවිතයට පමණක් කියන්න.') },
  { key: 'wallet_debited', group: 'Wallet', label: 'Wallet used on a purchase', category: 'transactional', vars: ['amount', 'balance'],
    defaults: T('Rs {amount} used from your wallet. Balance Rs {balance}.', 'வாலட்டிலிருந்து ரூ {amount} பயன்படுத்தப்பட்டது. இருப்பு ரூ {balance}.', 'පසුම්බියෙන් රු {amount} භාවිතා විය. ශේෂය රු {balance}.') },
  // Sent to the agent (staff), not a customer: operational, so always sent unless the number is blacklisted.
  { key: 'agent_collections_weekly', group: 'Agents', label: 'Agent: collections this week', category: 'transactional', vars: ['count', 'amount', 'overdue'],
    defaults: T('Collections this week: {count} members, Rs {amount} ({overdue} overdue).', 'இந்த வார வசூல்: {count} உறுப்பினர்கள், ரூ {amount} ({overdue} தாமதம்).', 'මෙම සතියේ එකතු කිරීම්: සාමාජිකයින් {count}, රු {amount} (පසුවූ {overdue}).') },
  { key: 'agent_collections_monthly', group: 'Agents', label: 'Agent: collections this month', category: 'transactional', vars: ['count', 'amount', 'overdue'],
    defaults: T('Collections this month: {count} members, Rs {amount} ({overdue} overdue).', 'இந்த மாத வசூல்: {count} உறுப்பினர்கள், ரூ {amount} ({overdue} தாமதம்).', 'මෙම මාසයේ එකතු කිරීම්: සාමාජිකයින් {count}, රු {amount} (පසුවූ {overdue}).') },
]

/** The admin broadcast has no stored template (the three texts are typed per send) and always honours opt-out. */
export const BROADCAST_EVENT = 'broadcast'

export const EVENT_BY_KEY = new Map(SMS_EVENTS.map(e => [e.key, e]))
export function categoryOf(eventKey: string): SmsCategory {
  if (eventKey === 'test') return 'transactional' // the admin's own test message is not marketing
  return eventKey === BROADCAST_EVENT ? 'optout_honoured' : EVENT_BY_KEY.get(eventKey)?.category ?? 'optout_honoured'
}

/** A variable value as it may appear in an SMS: one line, no control characters, at most 60 characters. */
export function cleanVar(v: unknown): string {
  return String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 60)
}

/** Replaces {name} placeholders. A variable that was not supplied becomes empty (and is reported), never the literal "{name}". */
export function renderTemplate(text: string, vars: Record<string, unknown>): { text: string; missing: string[] } {
  const missing: string[] = []
  const out = String(text ?? '').replace(/\{(\w+)\}/g, (_m, k: string) => {
    const v = vars[k]
    if (v === undefined || v === null || v === '') { missing.push(k); return '' }
    return cleanVar(v)
  })
  return { text: out.replace(/[ \t]{2,}/g, ' ').trim(), missing }
}

/** Variables used in a text that the event does not provide (a typo such as {ordr} would otherwise go out blank). */
export function unknownVars(text: string, allowed: string[]): string[] {
  const found = new Set<string>()
  for (const m of String(text ?? '').matchAll(/\{(\w+)\}/g)) if (!allowed.includes(m[1])) found.add(m[1])
  return [...found]
}

export type Assembled = { text: string; parts: Partial<Texts>; missing: string[] }

/** English, then Tamil, then Sinhala, one per line, in a single message. An empty language field is left out. */
export function assemble(texts: Partial<Texts>, vars: Record<string, unknown>, langs: readonly Lang[] = DEFAULT_SMS_LANGS): Assembled {
  const parts: Partial<Texts> = {}
  const missing = new Set<string>()
  for (const l of LANGS) {
    const r = renderTemplate(texts[l] ?? '', vars)
    r.missing.forEach(m => missing.add(m))
    if (r.text) parts[l] = r.text
  }
  const chosen = LANGS.filter(l => langs.includes(l))
  let text = chosen.map(l => parts[l]).filter(Boolean).join('\n')
  // A template written ONLY in a language that is switched off must still send something rather than silently nothing.
  if (!text) text = LANGS.map(l => parts[l]).filter(Boolean).join('\n')
  return { text, parts, missing: [...missing] }
}

/** Sample values for the live estimate while an admin edits a template (long-ish, so the estimate errs on the high side). */
export const SAMPLE_VARS: Record<string, string> = {
  name: 'Kamal Perera', order: 'ONL-1023', amount: '12,500.00', code: '4821', bill: 'INV-10045', receipt: 'RC-20781',
  id: 'JAF-01', password: 'Ab3xK9pQ2m', scheme: 'Gold Saver', due: '2026-12-31', balance: '8,250.00', cycle: '6', count: '12', overdue: '3',
  customer: 'Nimal Silva', items: 'Tomato Seeds x4, Basil x2', address: '12 Temple Road, Colombo', minutes: '5',
}
