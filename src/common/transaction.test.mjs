import test from 'node:test'
import assert from 'node:assert/strict'
import { ethers } from 'ethers'
import { describeCall, parseInput } from './calldata.mjs'
import { MAX_TRANSACTION_SIZE, compareNonce, getNextAction, isSameAddress, parseTransaction, toSafeTransactionData } from './transaction.mjs'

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

test('a file cannot crash or freeze the page', () => {
    const long = '9'.repeat(280000)
    for (const value of [long, { type: 'BigNumber', hex: '0x' + long }]) {
        assert.throws(() => parseTransaction({ ...transfer, value }, options), /wrong value/)
    }
    let deep = []
    for (let i = 0; i < 5000; i++) deep = [deep]
    const withInput = input => parseTransaction({ ...contractCall, inputInfo: [input, contractCall.inputInfo[1]] }, options)

    assert.throws(() => withInput({ name: 'to', type: 'address', value: deep }), /nested more than 16/)
    assert.throws(() => withInput(null), /argument value/)
    assert.throws(() => withInput({ value: { type: 'BigNumber' } }), /argument value/)
    // Fields we do not know are dropped, however deep they are
    assert.deepEqual(withInput({ ...contractCall.inputInfo[0], extra: deep }), contractCall)
    assert.throws(() => parseTransaction({ ...contractCall, name: 'x'.repeat(MAX_TRANSACTION_SIZE) }, options), /too large/)

    // The slowest call that fits
    const contractInterface = new ethers.utils.Interface(['function f(string[] x)'])
    const value = Array(1400).fill('')
    const start = Date.now()
    const call = describeCall(parseTransaction({
        ...contractCall,
        functionName: 'f(string[])',
        inputInfo: [{ name: 'x', type: 'string[]', value }],
        data: contractInterface.encodeFunctionData('f', [value])
    }, options))
    assert.equal(call.args.length, 1400)
    assert.ok(Date.now() - start < 2000)
})

test('the size limit counts bytes, as the file size does', () => {
    const name = '\u5b57'.repeat(MAX_TRANSACTION_SIZE / 3)
    assert.ok(name.length < MAX_TRANSACTION_SIZE)
    assert.throws(() => parseTransaction({ ...transfer, name }, options), /too large/)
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

const action = (approvers, change = {}) => getNextAction({
    transaction: contractCall, call: describeCall(contractCall), isReady: true, signerAddress: ALICE,
    owners: [ALICE, BOB, TOKEN], threshold: 3, safeNonce: 3, approvers, ...change
})

test('only a verified call can be signed or executed', () => {
    for (const change of [{ functionName: undefined }, { inputInfo: undefined }, { functionName: 'pause()' }, { data: '0x' }]) {
        const transaction = parseTransaction({ ...contractCall, ...change }, options)
        for (const approvers of [[], [BOB], [ALICE], [ALICE, BOB, TOKEN]]) {
            assert.equal(action(approvers, { transaction, call: describeCall(transaction) }), 'blocked', JSON.stringify(change))
        }
    }
    assert.equal(action([], { call: null }), 'blocked')
})

test('the next action follows the signatures', () => {
    assert.equal(action([]), 'sign')
    assert.equal(action([BOB]), 'sign')
    assert.equal(action([BOB, TOKEN]), 'execute')
    assert.equal(action([ALICE]), 'signed')
    assert.equal(action([ALICE, BOB, TOKEN]), 'execute')
    assert.equal(action([], { threshold: 1 }), 'execute')
    assert.equal(action([], { transaction: transfer, call: null, safeNonce: 0 }), 'sign')
    for (const change of [{ isReady: false }, { signerAddress: null }, { threshold: null }, { owners: null }, { safeNonce: null }]) {
        assert.equal(action([], change), 'unavailable')
    }
})

test('an account that is not an owner cannot give the last signature', () => {
    const outsider = { owners: [BOB, TOKEN, SAFE] }
    assert.equal(action([BOB, TOKEN], outsider), 'not-owner')
    assert.equal(action([BOB, TOKEN, SAFE], outsider), 'execute')
})

test('used nonces stop everything and future nonces only stop execution', () => {
    for (const approvers of [[], [ALICE], [BOB, TOKEN], [ALICE, BOB, TOKEN]]) assert.equal(action(approvers, { safeNonce: 4 }), 'used')
    assert.equal(action([], { transaction: transfer, call: null, safeNonce: 1 }), 'used')
    assert.equal(action([BOB, TOKEN], { safeNonce: 2 }), 'sign')
    assert.equal(action([ALICE, BOB, TOKEN], { safeNonce: 2 }), 'waiting')
})

test('files as the builder writes them, typed values included, stay usable', () => {
    for (const [signature, typed] of [
        ['pay(address to, bool urgent)', [ALICE.toLowerCase(), 'false']],
        ['setIds(uint256[] ids)', ['[]']],
        ['setIds(uint256[] ids)', ['[1, "2"]']],
        ['setNote(string note, int256 change)', ['a  b', '-5']],
        ['setItems((address who, bool on)[] items)', ['[["' + ALICE + '", true]]']]
    ]) {
        const contractInterface = new ethers.utils.Interface(['function ' + signature])
        const [functionName, fragment] = Object.entries(contractInterface.functions)[0]
        const values = fragment.inputs.map((input, i) => parseInput(input, typed[i]))
        const transaction = parseTransaction(throughJson({
            ...contractCall,
            functionName,
            inputInfo: fragment.inputs.map(({ name, type }, i) => ({ name, type, value: values[i] })),
            data: contractInterface.encodeFunctionData(functionName, values)
        }), options)
        assert.equal(action([], { transaction, call: describeCall(transaction) }), 'sign', signature)
    }

    // Older files hold the typed text. Those that say false but encode true have to be built again.
    const old = { functionName: 'setOn(bool)', inputInfo: [{ name: 'on', type: 'bool', value: 'false' }] }
    const encode = on => new ethers.utils.Interface(['function setOn(bool on)']).encodeFunctionData('setOn', [on])
    assert.equal(describeCall({ ...old, data: encode('false') }).status, 'mismatch')
    assert.equal(describeCall({ ...old, data: encode(false) }).status, 'verified')
})

test('saved transactions without a version or type are refused with a reason', () => {
    const { version, type, ...first } = throughJson(contractCall)
    assert.throws(() => parseTransaction(first, options), /Unsupported transaction version/)
    assert.throws(() => parseTransaction({ ...first, version }, options), /unknown type/)
})

test('nonces are compared, 0 included', () => {
    assert.equal(compareNonce(0, null), 'loading')
    assert.equal(compareNonce(0, 0), 'next')
    assert.equal(compareNonce(0, 1), 'used')
    assert.equal(compareNonce(5, 3), 'future')
})

test('addresses match in every form ethers accepts, and damaged ones never do', () => {
    const address = ethers.utils.getAddress('0xabcdefabcdefabcdefabcdefabcdefabcdefabcd')
    for (const form of [address, address.toLowerCase(), address.slice(2).toLowerCase(), ethers.utils.getIcapAddress(address)]) {
        assert.equal(isSameAddress(form, address), true, form)
    }
    for (const other of [undefined, null, '', 5, {}, '0x1111111111111111111111111111111111111111']) {
        assert.equal(isSameAddress(other, address), false)
    }
    assert.equal(isSameAddress('', ''), false)
})
