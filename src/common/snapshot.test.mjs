import test from 'node:test'
import assert from 'node:assert/strict'
import { ethers } from 'ethers'
import { checkSnapshot, createSubmitter, executeSnapshot, loadSnapshot, pollSnapshot } from './snapshot.mjs'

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

// A multisig whose state the test can change
function createSafe(state) {
    const sent = []
    return {
        sent,
        provider: { getSigner: () => ({ getAddress: async () => state.signer }) },
        safe: {
            getAddress: async () => SAFE,
            createTransaction: async ({ safeTransactionData }) => ({ data: safeTransactionData }),
            getTransactionHash: async ({ data }) => 'hash ' + data.nonce,
            getOwnersWhoApprovedTx: async () => state.approvers,
            getOwners: async () => state.owners,
            getThreshold: async () => state.threshold,
            getNonce: async () => state.nonce,
            getBalance: async () => ethers.BigNumber.from(state.balance ?? 5),
            signTransaction: async ({ data }) => ({ data, signature: 'of ' + state.signer }),
            executeTransaction: async safeTransaction => { sent.push(['unsigned', safeTransaction]) },
            getContractManager: () => ({ safeContract: { execTransaction: async (signed, options) => { sent.push(['signed', signed, options]) } } })
        }
    }
}

test('nothing is sent if the state changed after the last refresh', async () => {
    const transaction = { safeAddress: SAFE, type: 'simple', to: OWNER, value: ethers.BigNumber.from(5), nonce: 3, data: '' }
    const start = { signer: OWNER, owners: [OWNER, SAFE], approvers: [], threshold: 1, nonce: 3 }
    const changes = { nonce: 4, signer: SAFE, owners: [SAFE], threshold: 2 }
    for (const [key, value] of Object.entries(changes)) {
        const state = { ...start }
        const { safe, provider } = createSafe(state)
        const snapshot = await loadSnapshot({ safe, provider, transaction })
        assert.equal((await checkSnapshot({ snapshot, call: null, action: 'execute' })).hash, 'hash 3')
        state[key] = value
        await assert.rejects(checkSnapshot({ snapshot, call: null, action: 'execute' }), /has changed/, key)
    }

    const { safe, provider } = createSafe(start)
    const snapshot = await loadSnapshot({ safe, provider, transaction })
    safe.getNonce = () => new Promise(() => {})
    await assert.rejects(checkSnapshot({ snapshot, call: null, action: 'execute', timeout: 5 }), /in time/)
})

test('an owner who can execute alone signs the nonce', async () => {
    const transaction = { safeAddress: SAFE, type: 'simple', to: OWNER, value: ethers.BigNumber.from(5), nonce: 3, data: '' }
    for (const [change, kind] of [[{}, 'signed'], [{ approvers: [OWNER] }, 'signed'], [{ threshold: 2, approvers: [SAFE] }, 'unsigned'], [{ owners: [SAFE], approvers: [SAFE] }, 'unsigned']]) {
        const { safe, provider, sent } = createSafe({ signer: OWNER, owners: [OWNER, SAFE], approvers: [], threshold: 1, nonce: 3, ...change })
        await executeSnapshot(await loadSnapshot({ safe, provider, transaction }))
        assert.equal(sent.length, 1)
        assert.equal(sent[0][0], kind)
        assert.equal(sent[0][1].data.nonce, 3)
        if (kind == 'signed') assert.deepEqual([sent[0][1].signature, sent[0][2]], ['of ' + OWNER, { from: OWNER }])
    }
})

test('a sole owner who leaves or lacks funds is not asked to sign or send', async () => {
    const transaction = { safeAddress: SAFE, type: 'simple', to: OWNER, value: ethers.BigNumber.from(5), nonce: 3, data: '' }
    const state = { signer: OWNER, owners: [OWNER], approvers: [], threshold: 1, nonce: 3 }
    const { safe, provider, sent } = createSafe(state)
    let signatures = 0
    const sign = safe.signTransaction
    safe.signTransaction = transaction => { signatures++; return sign(transaction) }
    const snapshot = await loadSnapshot({ safe, provider, transaction })

    await assert.rejects(executeSnapshot(snapshot, () => { throw new Error('left') }), /left/)
    assert.deepEqual([signatures, sent.length], [0, 0])
    // Left while the wallet asked for the signature
    await assert.rejects(executeSnapshot(snapshot, () => { if (signatures > 0) throw new Error('left') }), /left/)
    assert.deepEqual([signatures, sent.length], [1, 0])

    state.balance = 4
    await assert.rejects(executeSnapshot(snapshot), /enough VC/)
    assert.deepEqual([signatures, sent.length], [1, 0])
})

test('a slow answer is still used, without a second request beside it', async () => {
    const answer = deferred()
    const isSlow = deferred()
    const snapshots = []
    let calls = 0
    const stop = pollSnapshot({
        load: () => { calls++; return answer.promise },
        onSnapshot: s => snapshots.push(s),
        onError: isSlow.resolve,
        interval: 1000,
        timeout: 5
    })
    assert.match((await isSlow.promise).message, /in time/)
    answer.resolve('slow')
    await settle()
    stop()
    assert.deepEqual([snapshots, calls], [[null, 'slow'], 1])
})

test('a request without any answer is given up', async () => {
    const second = deferred()
    let calls = 0
    const stop = pollSnapshot({ load: () => { if (++calls == 2) second.resolve(); return new Promise(() => {}) }, onSnapshot: () => {}, onError: () => {}, interval: 1, timeout: 2, maxWait: 5 })
    await second.promise
    stop()
})

test('a transaction that is never mined can be tried again', async () => {
    const submit = createSubmitter({ maxWait: 5 })
    await assert.rejects(submit(async () => ({ transactionResponse: { hash: '0xabc', wait: () => new Promise(() => {}) } })), /Not mined.*0xabc/)
    assert.equal(await submit(async () => {}), true)
})
