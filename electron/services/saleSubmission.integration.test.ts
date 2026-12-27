import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initializeSaleSubmissions, saleSubmissionIdentity, replaySaleSubmission, recordSaleSubmission } from './saleSubmission'

let db: Database.Database
beforeEach(() => {
  db = new Database(':memory:')
  initializeSaleSubmissions(db)
  db.exec('CREATE TABLE stock(quantity INTEGER); INSERT INTO stock VALUES(10)')
})
afterEach(() => db.close())
const payload = { request_id: 'sale-request-0001', items: [{ product_id: 'p', quantity: 2 }], paid_amount: 20 }
const response = { id: payload.request_id, invoice_number: 'B-1', bill_type: 'RETAIL' }

it('replays a lost acknowledgement without deducting stock a second time', () => {
  const identity = saleSubmissionIdentity(payload, 'branch', 'cashier')!
  const submit = () => db.transaction(() => {
    const replay = replaySaleSubmission(db, identity)
    if (replay) return replay
    db.prepare('UPDATE stock SET quantity=quantity-2').run()
    recordSaleSubmission(db, identity, response)
    return response
  }).immediate()
  expect(submit()).toEqual(response)
  expect(submit()).toEqual(response)
  expect(db.prepare('SELECT quantity FROM stock').get()).toEqual({ quantity: 8 })
})

it('rejects payload, branch and actor changes under an accepted ID', () => {
  const identity = saleSubmissionIdentity(payload, 'branch', 'cashier')!
  db.transaction(() => recordSaleSubmission(db, identity, response))()
  for (const changed of [
    saleSubmissionIdentity({ ...payload, paid_amount: 30 }, 'branch', 'cashier')!,
    saleSubmissionIdentity(payload, 'other-branch', 'cashier')!,
    saleSubmissionIdentity(payload, 'branch', 'other-cashier')!,
  ]) expect(() => replaySaleSubmission(db, changed)).toThrow('reused')
})

it('rolls business writes back if the durable receipt cannot be inserted', () => {
  db.exec("CREATE TRIGGER reject_receipt BEFORE INSERT ON local_sale_submissions BEGIN SELECT RAISE(ABORT,'receipt failed'); END")
  const identity = saleSubmissionIdentity(payload, 'branch', 'cashier')!
  expect(() => db.transaction(() => {
    db.prepare('UPDATE stock SET quantity=quantity-2').run()
    recordSaleSubmission(db, identity, response)
  })()).toThrow('receipt failed')
  expect(db.prepare('SELECT quantity FROM stock').get()).toEqual({ quantity: 10 })
  expect(replaySaleSubmission(db, identity)).toBeUndefined()
})

it('canonicalizes key order and ID case while preserving legacy callers', () => {
  const first = saleSubmissionIdentity(payload, 'branch', 'cashier')!
  const second = saleSubmissionIdentity({ paid_amount: 20, items: [{ quantity: 2, product_id: 'p' }], request_id: 'SALE-REQUEST-0001' }, 'branch', 'cashier')!
  expect(second).toEqual(first)
  expect(saleSubmissionIdentity({ items: [] }, 'branch', 'cashier')).toBeUndefined()
  expect(() => recordSaleSubmission(db, first, response)).toThrow('inside')
  initializeSaleSubmissions(db)
})
