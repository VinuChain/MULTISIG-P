import test from 'node:test'
import assert from 'node:assert/strict'
import { ethers } from 'ethers'
import { createSubmitter, loadSnapshot, pollSnapshot } from './snapshot.mjs'

const OWNER = '0x1111111111111111111111111111111111111111'
const SAFE = '0x2222222222222222222222222222222222222222'

function deferred() {
    let resolve, reject
    const promise = new Promise((yes, no) => { resolve = yes; reject = no })
    return { promise, resolve, reject }
}

// Lets every settled promise run its callbacks
const settle = () => new Promise(resolve => setImmediate(resolve))

function watch(options) {
    const snapshots = []
    const errors = []
    const stop = pollSnapshot({ interval: 1, onSnapshot: s => snapshots.push(s), onError: e => errors.push(e.message), ...options })
    return { snapshots, errors, stop }
}

test('a snapshot carries its own transaction, and the hash is of that transaction', async () => {
    const transaction = { safeAddress: SAFE, type: 'simple', to: OWNER, value: ethers.BigNumber.from(5), nonce: 3, data: '' }
    const safe = {
        getAddress: async () => SAFE,
        createTransaction: async ({ safeTransactionData }) => ({ data: safeTransactionData }),
        getTransactionHash: async ({ data }) => 'hash of ' + data.to + ' ' + data.value + ' ' + data.nonce + ' ' + data.data,
        getOwnersWhoApprovedTx: async hash => ['approver of ' + hash],
        getOwners: async () => [OWNER],
        getThreshold: async () => 2,
        getNonce: async () => 3
    }
    const provider = { getSigner: () => ({ getAddress: async () => OWNER }) }
    const snapshot = await loadSnapshot({ safe, provider, transaction })
    const hash = 'hash of ' + OWNER + ' 5 3 0x'
    assert.equal(snapshot.transaction, transaction)
    assert.equal(snapshot.safe, safe)
    assert.equal(snapshot.hash, hash)
    assert.equal(snapshot.safeTransaction.data.to, OWNER)
    assert.deepEqual(snapshot.approvers, ['approver of ' + hash])
    assert.deepEqual([snapshot.owners, snapshot.threshold, snapshot.safeNonce, snapshot.signerAddress], [[OWNER], 2, 3, OWNER])

    // The screen still shows a transaction of the other multisig
    const other = { ...safe, getAddress: async () => OWNER }
    await assert.rejects(loadSnapshot({ safe: other, provider, transaction }), /another multisig/)
})

test('results and errors that arrive after stopping are ignored', async () => {
    for (const finish of ['resolve', 'reject']) {
        const answer = deferred()
        let calls = 0
        const { snapshots, errors, stop } = watch({ load: () => { calls++; return answer.promise } })
        stop()
        answer[finish](new Error('late'))
        await settle()
        await new Promise(resolve => setTimeout(resolve, 10))
        assert.deepEqual([snapshots, errors, calls], [[], [], 1])
    }
})

test('a failed refresh clears the last state, and polling goes on', async () => {
    const answers = [deferred(), deferred(), deferred()]
    const reached = answers.map(deferred)
    let calls = 0
    const { snapshots, errors, stop } = watch({
        load: () => {
            reached[calls]?.resolve()
            return answers[calls++]?.promise ?? new Promise(() => {})
        }
    })
    answers[0].resolve('first')
    await reached[1].promise
    assert.deepEqual(snapshots, ['first'])
    answers[1].reject(new Error('offline'))
    await reached[2].promise
    assert.deepEqual([snapshots, errors], [['first', null], ['offline']])
    answers[2].resolve('second')
    await settle()
    stop()
    assert.deepEqual(snapshots, ['first', null, 'second'])
})

test('requests never overlap', async () => {
    const answer = deferred()
    let calls = 0
    const { stop } = watch({ load: () => { calls++; return answer.promise } })
    await new Promise(resolve => setTimeout(resolve, 20))
    stop()
    assert.equal(calls, 1)
})

test('a request that never ends counts as failed', async () => {
    const failed = deferred()
    const snapshots = []
    const stop = pollSnapshot({ load: () => new Promise(() => {}), onSnapshot: s => snapshots.push(s), onError: failed.resolve, timeout: 5 })
    const error = await failed.promise
    stop()
    assert.match(error.message, /in time/)
    assert.deepEqual(snapshots, [null])
})

test('a second click while the first is pending sends nothing', async () => {
    const submit = createSubmitter()
    const mined = deferred()
    let sent = 0
    const send = async () => { sent++; return { transactionResponse: { wait: () => mined.promise } } }
    const first = submit(send)
    assert.equal(await submit(send), false)
    await settle()
    // Sent, but not mined yet
    assert.equal(await submit(send), false)
    assert.equal(sent, 1)
    mined.resolve()
    assert.equal(await first, true)
    assert.equal(await submit(async () => { sent++ }), true)
    assert.equal(sent, 2)
})

test('a rejected or reverted submission is reported and can be tried again', async () => {
    const submit = createSubmitter()
    await assert.rejects(submit(async () => { throw new Error('rejected') }), /rejected/)
    await assert.rejects(submit(async () => ({ transactionResponse: { wait: async () => { throw new Error('reverted') } } })), /reverted/)
    assert.equal(await submit(async () => {}), true)
})

test('a transaction that the wallet sent again with a higher fee counts as sent', async () => {
    const replaced = (cancelled, status) => async () => ({ transactionResponse: { wait: async () => {
        throw Object.assign(new Error('transaction was replaced'), { code: 'TRANSACTION_REPLACED', cancelled, receipt: { status } })
    } } })
    const submit = createSubmitter()
    assert.equal(await submit(replaced(false, 1)), true)
    await assert.rejects(submit(replaced(false, 0)), /replaced/)
    await assert.rejects(submit(replaced(true, 1)), /replaced/)
})
