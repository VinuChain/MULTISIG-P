import test from 'node:test'
import assert from 'node:assert/strict'
import { ethers } from 'ethers'
import { describeCall } from './calldata.mjs'
import { compareNonce, getNextAction, parseTransaction, toSafeTransactionData } from './transaction.mjs'

const SAFE = ethers.utils.getAddress('0x000000000000000000000000000000000000cafe')
const TOKEN = ethers.utils.getAddress('0x000000000000000000000000000000000000beef')
const ALICE = ethers.utils.getAddress('0x00000000000000000000000000000000000a11ce')
const BOB = ethers.utils.getAddress('0x0000000000000000000000000000000000000b0b')
const options = { safeAddress: SAFE, schemaVersion: 1 }

const erc20 = new ethers.utils.Interface(['function transfer(address to, uint256 amount)'])
const contractCall = {
    version: 1,
    type: 'contract',
    name: 'pay Alice',
    to: TOKEN,
    value: ethers.BigNumber.from(5),
    nonce: 3,
    data: erc20.encodeFunctionData('transfer', [ALICE, '1']),
    functionName: 'transfer(address,uint256)',
    inputInfo: [{ name: 'to', type: 'address', value: ALICE }, { name: 'amount', type: 'uint256', value: '1' }],
    safeAddress: SAFE
}
const transfer = { version: 1, type: 'simple', name: '', to: ALICE, value: ethers.BigNumber.from(7), nonce: 0, data: '', functionName: 'transfer', inputInfo: null, safeAddress: SAFE }
const throughJson = value => JSON.parse(JSON.stringify(value))

test('honest transactions survive a file or the browser history unchanged', () => {
    for (const transaction of [contractCall, transfer]) {
        const parsed = parseTransaction(throughJson(transaction), options)
        assert.deepEqual(parsed, transaction)
        assert.deepEqual(parseTransaction(throughJson(parsed), options), parsed)
    }
})

test('what gets approved is what is shown', () => {
    const { to, value, nonce, data } = parseTransaction(contractCall, options)
    assert.deepEqual(toSafeTransactionData(parseTransaction(contractCall, options)), { to, value, nonce, data })
    assert.equal(toSafeTransactionData(parseTransaction(transfer, options)).data, '0x')
})

test('invalid transactions are refused', () => {
    for (const change of [
        { version: undefined }, { version: 0 }, { version: 2 }, { version: '1' },
        { type: 'other' }, { type: undefined },
        { safeAddress: TOKEN }, { safeAddress: undefined }, { safeAddress: null },
        { nonce: -1 }, { nonce: 1.5 }, { nonce: '3' }, { nonce: undefined },
        { name: {} }, { name: 5 },
        { to: undefined }, { to: 'alice.eth' }, { to: [TOKEN] }, { to: TOKEN.slice(0, -1) },
        { value: '-1' }, { value: 'lots' }, { value: { type: 'BigNumber' } }, { value: '0x1' + '0'.repeat(64) },
        { data: undefined }, { data: '0x123' }, { data: 'text' }, { data: [1] }
    ]) {
        assert.throws(() => parseTransaction({ ...contractCall, ...change }, options), undefined, JSON.stringify(change))
    }
    assert.throws(() => parseTransaction({ ...transfer, data: contractCall.data }, options), /call data/)
    for (const raw of [null, undefined, 5, 'text', []]) assert.throws(() => parseTransaction(raw, options))
})

test('a transaction for another multisig says so', () => {
    assert.throws(() => parseTransaction({ ...contractCall, safeAddress: BOB }, options), /another multisig/)
})

test('addresses are shown in one form', () => {
    const parsed = parseTransaction({ ...contractCall, to: ethers.utils.getIcapAddress(TOKEN), safeAddress: SAFE.toLowerCase() }, options)
    assert.deepEqual([parsed.to, parsed.safeAddress], [TOKEN, SAFE])
})

test('unknown fields are dropped', () => {
    const parsed = parseTransaction({ ...contractCall, operation: 1, gasToken: BOB }, options)
    assert.deepEqual(Object.keys(parsed).sort(), Object.keys(contractCall).sort())
})

test('only a verified call can be signed or executed', () => {
    const ready = { isReady: true, signerAddress: ALICE, threshold: 2 }
    for (const change of [{ functionName: undefined }, { inputInfo: undefined }, { functionName: 'pause()' }, { data: '0x' }]) {
        const transaction = parseTransaction({ ...contractCall, ...change }, options)
        for (const approvers of [[], [BOB], [ALICE], [ALICE, BOB]]) {
            assert.equal(getNextAction({ ...ready, transaction, call: describeCall(transaction), approvers }), 'blocked', JSON.stringify(change))
        }
    }
    assert.equal(getNextAction({ ...ready, transaction: contractCall, call: null, approvers: [] }), 'blocked')
})

test('the next action follows the signatures', () => {
    const action = (approvers, change = {}) => getNextAction({
        transaction: contractCall, call: describeCall(contractCall), isReady: true, signerAddress: ALICE, threshold: 3, approvers, ...change
    })
    assert.equal(action([]), 'sign')
    assert.equal(action([BOB]), 'sign')
    assert.equal(action([BOB, TOKEN]), 'execute')
    assert.equal(action([ALICE]), 'signed')
    assert.equal(action([ALICE, BOB, TOKEN]), 'execute')
    assert.equal(action([], { threshold: 1 }), 'execute')
    assert.equal(action([], { transaction: transfer, call: null }), 'sign')
    for (const change of [{ isReady: false }, { signerAddress: null }, { threshold: null }]) assert.equal(action([], change), 'unavailable')
})

test('nonces are compared, 0 included', () => {
    assert.equal(compareNonce(0, null), 'loading')
    assert.equal(compareNonce(0, 0), 'next')
    assert.equal(compareNonce(0, 1), 'used')
    assert.equal(compareNonce(5, 3), 'future')
})
