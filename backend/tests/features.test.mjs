// P6b: the pure feature-switch rules. Restrict-only; everything on by default.
import test from 'node:test'
import assert from 'node:assert/strict'
import { FEATURES, ALL_FEATURES, featuresOfRoles, effectiveFeatures, hasFeature, groupOf, isFeature, NO_RESTRICTIONS } from '../lib/app/features.ts'

const R = (role = [], user = []) => ({ role: new Set(role), user: new Set(user) })

test('FT-01 the catalogue is the agreed list', () => {
  assert.deepEqual(FEATURES.agent, ['buy_for_customer', 'add_member', 'collections', 'billing', 'deliveries', 'visits', 'commission'])
  assert.deepEqual(FEATURES.manager, ['team_view', 'targets'])
  assert.deepEqual(FEATURES.smartbuy, ['wallet_spend'])
  assert.deepEqual(FEATURES.customer, ['wallet_checkout'])
  assert.equal(ALL_FEATURES.length, 11)
})

test('FT-02 no restrictions = no change: a person has every feature of their roles', () => {
  assert.deepEqual(effectiveFeatures(['agent']).sort(), [...FEATURES.agent, ...FEATURES.manager].sort())
  assert.deepEqual(effectiveFeatures(['customer']), ['wallet_checkout'])
  assert.deepEqual(effectiveFeatures(['customer', 'smartbuy']).sort(), ['wallet_checkout', 'wallet_spend'])
  assert.deepEqual(effectiveFeatures([], NO_RESTRICTIONS), [])
})

test('FT-03 a role restriction switches the feature off for everyone with that role', () => {
  const r = R(['commission'])
  assert.equal(hasFeature(['agent'], 'commission', r), false)
  assert.equal(hasFeature(['agent'], 'visits', r), true)
})

test('FT-04 a person restriction switches it off for that person only', () => {
  assert.equal(hasFeature(['agent'], 'visits', R([], ['visits'])), false)
  assert.equal(hasFeature(['agent'], 'visits', R()), true)
})

test('FT-05 restrict-only: nothing grants a feature the roles do not have', () => {
  assert.equal(hasFeature(['customer'], 'commission'), false)
  assert.equal(hasFeature(['customer'], 'wallet_spend'), false)
  assert.equal(hasFeature(['agent'], 'wallet_checkout'), false)
  // an "on" marker anywhere has no effect: only the two restriction sets exist
  assert.deepEqual(effectiveFeatures(['customer'], R([], ['commission'])), ['wallet_checkout'])
})

test('FT-06 helpers', () => {
  assert.equal(groupOf('targets'), 'manager')
  assert.equal(isFeature('nope'), false)
  assert.deepEqual(featuresOfRoles(['smartbuy']), ['wallet_spend'])
})
