// "Require internet for wallet payments" (company setting, off by default): the till reserves the money in the cloud
// before it completes the sale, so two offline tills cannot both spend the same balance.
import type { getDb } from '../database'
import { decryptSecret } from '../ipc/settings'
import { CloudApi } from './cloudApi'
import { createCompanyStore } from './companyWorkspace'
import { newWalletTransactionId } from './walletLedger'

type Db = ReturnType<typeof getDb>
type Json = Record<string, unknown>

/** app_settings key (synced to every till). '1' = on; missing or anything else = wallet payments work offline. */
export const WALLET_ONLINE_ONLY_KEY = 'wallet_online_only'
const store = createCompanyStore()

export function walletRequiresInternet(db: Db): boolean {
  const row = db.prepare('SELECT value FROM app_settings WHERE setting_key=?').get(WALLET_ONLINE_ONLY_KEY) as { value: string | null } | undefined
  return row?.value === '1'
}

export function walletCloud(): CloudApi {
  const settings = (store.get('app_settings') as Json) || {}
  const baseUrl = String(settings.cloud_api_url || '').trim()
  const apiKey = decryptSecret(settings.cloud_api_key).trim()
  if (!baseUrl || !apiKey) throw new Error('This device is not connected to the cloud (Settings > Cloud Sync)')
  return new CloudApi({ baseUrl, apiKey, deviceId: (store.get('device_id') as string | undefined) ?? null })
}

export interface WalletReservation {
  /** The id the local ledger line must use. */
  transactionId: string
  /** Frees the money again unless the payment was recorded on this till. */
  releaseUnlessSpent: () => Promise<void>
}

/** Returns null when the setting is off. Throws (and the sale must not happen) when the cloud cannot confirm the money. */
export async function reserveWalletSpend(db: Db, input: { customerId: string; amount: number }): Promise<WalletReservation | null> {
  if (!walletRequiresInternet(db)) return null
  const transactionId = newWalletTransactionId()
  let cloud: CloudApi
  const release = async () => {
    if (db.prepare('SELECT 1 FROM smartbuy_wallet_transactions WHERE id=?').get(transactionId)) return
    await cloud.walletRelease(transactionId).catch(error => console.warn('[wallet] hold not released; it expires by itself', error))
  }
  try {
    cloud = walletCloud()
    await cloud.walletHold({ transaction_id: transactionId, customer_id: input.customerId, amount: input.amount })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Wallet payment needs the internet and a cloud confirmation: ${message}`)
  }
  return { transactionId, releaseUnlessSpent: release }
}
