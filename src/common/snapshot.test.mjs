import test from 'node:test'
import assert from 'node:assert/strict'
import { ethers } from 'ethers'
import { RequestError, checkSnapshot, createTracker, executeSnapshot, getDeployedAddress, loadSnapshot, pollSnapshot } from './snapshot.mjs'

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

test('a request that never ends counts as failed, and no other one is sent', async () => {
    const failed = deferred()
    const snapshots = []
    let calls = 0
    const stop = pollSnapshot({ load: () => { calls++; return new Promise(() => {}) }, onSnapshot: s => snapshots.push(s), onError: failed.resolve, interval: 1, timeout: 5 })
    const error = await failed.promise
    await new Promise(resolve => setTimeout(resolve, 20))
    stop()
    assert.match(error.message, /slow to answer/)
    assert.deepEqual([snapshots, calls], [[null], 1])
})

test('a second click while the first is pending sends nothing', async () => {
    const { submit: track } = createTracker()
    const submit = send => track({ text: 'request' }, send)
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
    const { submit: track } = createTracker()
    const submit = send => track({ text: 'request' }, send)
    await assert.rejects(submit(async () => { throw new Error('rejected') }), /rejected/)
    await assert.rejects(submit(async () => ({ transactionResponse: { wait: async () => { throw new Error('reverted') } } })), /reverted/)
    assert.equal(await submit(async () => {}), true)
})

test('a transaction that the wallet sent again with a higher fee counts as sent', async () => {
    const replaced = (cancelled, status) => async () => ({ transactionResponse: { wait: async () => {
        throw Object.assign(new Error('transaction was replaced'), { code: 'TRANSACTION_REPLACED', cancelled, receipt: { status } })
    } } })
    const { submit: track } = createTracker()
    const submit = send => track({ text: 'request' }, send)
    assert.equal(await submit(replaced(false, 1)), true)
    await assert.rejects(submit(replaced(false, 0)), /replaced/)
    await assert.rejects(submit(replaced(true, 1)), /replaced/)
})

const withSignatures = transaction => ({ ...transaction, addSignature: signature => transaction.signatures.push('approval of ' + signature.signer) })

// A multisig whose state the test can change
function createSafe(state) {
    const sent = []
    return {
        sent,
        provider: { getSigner: () => ({ getAddress: async () => state.signer }) },
        safe: {
            getAddress: async () => SAFE,
            createTransaction: async ({ safeTransactionData }) => withSignatures({ data: safeTransactionData, signatures: [] }),
            getTransactionHash: async ({ data }) => 'hash ' + data.nonce,
            getOwnersWhoApprovedTx: async () => state.approvers,
            getOwners: async () => state.owners,
            getThreshold: async () => state.threshold,
            getNonce: async () => state.nonce,
            getBalance: async () => ethers.BigNumber.from(state.balance ?? 5),
            signTransaction: async ({ data }) => withSignatures({ data, signatures: ['signed by ' + state.signer] }),
            getContractManager: () => ({ safeContract: { execTransaction: async (signed, options) => { sent.push([signed.signatures, signed.data, options]) } } })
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

    // Used while the approvals are still being read
    const state = { ...start }
    const { safe, provider } = createSafe(state)
    const snapshot = await loadSnapshot({ safe, provider, transaction })
    safe.getOwnersWhoApprovedTx = async () => { await settle(); state.nonce = 4; return [] }
    await assert.rejects(checkSnapshot({ snapshot, call: null, action: 'execute' }), /has changed/)
})

test('an owner who executes always signs the nonce', async () => {
    const transaction = { safeAddress: SAFE, type: 'simple', to: OWNER, value: ethers.BigNumber.from(5), nonce: 3, data: '' }
    const signed = 'signed by ' + OWNER, other = 'approval of ' + SAFE
    for (const [change, signatures] of [
        [{}, [signed]],
        [{ approvers: [OWNER] }, [signed]],
        [{ threshold: 2, approvers: [SAFE] }, [signed, other]],
        [{ threshold: 2, approvers: [OWNER, SAFE] }, [signed, other]],
        // The others are enough, but their approvals of the next nonce would count too
        [{ approvers: [OWNER, SAFE] }, [signed]],
        [{ owners: [SAFE], approvers: [SAFE] }, [other]]
    ]) {
        const { safe, provider, sent } = createSafe({ signer: OWNER, owners: [OWNER, SAFE], approvers: [], threshold: 1, nonce: 3, ...change })
        await executeSnapshot(await loadSnapshot({ safe, provider, transaction }))
        assert.equal(sent.length, 1)
        assert.deepEqual([sent[0][0], sent[0][1].nonce, sent[0][2]], [signatures, 3, { from: OWNER }])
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
    assert.match((await isSlow.promise).message, /slow to answer/)
    answer.resolve('slow')
    await settle()
    stop()
    assert.deepEqual([snapshots, calls], [[null, 'slow'], 1])
})

test('the wallet is not asked after the user stopped or left', async () => {
    for (const method of ['eth_sendTransaction', 'eth_signTypedData_v4']) {
        const states = []
        const tracker = createTracker(state => states.push(state))
        const gas = deferred()
        let isWanted = true, asked = 0
        const ask = () => tracker.ask(method, async () => { asked++; return '0xhash' })
        const submit = () => tracker.submit({ text: 'request', isWanted: () => isWanted }, async () => { await gas.promise; await ask() })
        const left = submit()
        isWanted = false
        gas.resolve()
        await assert.rejects(left, /left the screen/)
        assert.equal(states.at(-1), null)

        isWanted = true
        const stopped = submit()
        tracker.stop()
        await assert.rejects(stopped, /stopped waiting/)
        assert.equal(asked, 0)
        assert.equal(await submit(), true)
        assert.equal(asked, 1)
    }
})

test('the hash is known before the node has the transaction, and an old request cannot end a new one', async () => {
    const states = []
    const tracker = createTracker(state => states.push(state))
    const first = deferred(), second = deferred()
    const send = end => async () => { await tracker.ask('eth_sendTransaction', async () => '0xhash'); await end.promise }
    const one = tracker.submit({ text: 'one', key: 'a' }, send(first))
    await settle()
    assert.deepEqual([states.at(-1).text, states.at(-1).key, states.at(-1).hash], ['one', 'a', '0xhash'])
    tracker.stop()
    const two = tracker.submit({ text: 'two' }, send(second))
    first.resolve()
    await one
    assert.equal(states.at(-1).text, 'two')
    assert.equal(await tracker.submit({ text: 'three' }, send(second)), false)
    second.resolve()
    assert.equal(await two, true)
    assert.equal(states.at(-1), null)
})

test('a request from before a reload blocks new ones until it is finished', async () => {
    const states = []
    const tracker = createTracker(state => states.push(state))
    tracker.restore({ pending: { id: 'old', text: 'deposit', hash: '0xhash' }, stopped: [] })
    assert.equal(states.at(-1).isRestored, true)
    assert.equal(await tracker.submit({ text: 'new' }, async () => {}), false)
    tracker.finish('other')
    assert.equal(states.length, 1)
    tracker.finish('old')
    assert.equal(await tracker.submit({ text: 'new' }, async () => {}), true)
})

test('a stopped request cannot reach the wallet under the name of the next one', async () => {
    const tracker = createTracker()
    const gas = deferred(), signature = deferred()
    const asked = []
    const ask = (method, name, answer = '0xhash') => tracker.ask(method, async () => { asked.push(name); return answer })

    // Stopped while the node estimates the gas
    const first = tracker.submit({ text: 'A' }, async () => { await gas.promise; await ask('eth_sendTransaction', 'A') })
    tracker.stop()
    await assert.rejects(tracker.submit({ text: 'B' }, async () => ask('eth_sendTransaction', 'B')), /may still reach your wallet/)
    gas.resolve()
    await assert.rejects(first, /stopped waiting/)
    assert.equal(await tracker.submit({ text: 'B' }, async () => ask('eth_sendTransaction', 'B')), true)
    assert.deepEqual(asked, ['B'])

    // Stopped while the wallet shows its signature request: the transaction does not follow
    const second = tracker.submit({ text: 'C' }, async assertWanted => {
        await ask('eth_signTypedData_v4', 'C signature', signature.promise)
        assertWanted()
        await ask('eth_sendTransaction', 'C')
    })
    await settle()
    tracker.stop()
    assert.equal(await tracker.submit({ text: 'D' }, async () => ask('eth_sendTransaction', 'D')), true)
    signature.resolve()
    await assert.rejects(second, /stopped waiting/)
    assert.deepEqual(asked, ['B', 'C signature', 'D'])

    // Stopped after the signature, while the node estimates the gas: the wallet has no request, but could still get one
    const estimate = deferred()
    const third = tracker.submit({ text: 'E' }, async () => {
        await ask('eth_signTypedData_v4', 'E signature')
        await estimate.promise
        await ask('eth_sendTransaction', 'E')
    })
    await settle()
    tracker.stop()
    await assert.rejects(tracker.submit({ text: 'F' }, async () => ask('eth_sendTransaction', 'F')), /may still reach your wallet/)
    estimate.resolve()
    await assert.rejects(third, /stopped waiting/)
    assert.deepEqual(asked, ['B', 'C signature', 'D', 'E signature'])
})

test('a request outside the tracker works after another one has ended', async () => {
    const tracker = createTracker()
    const ask = () => tracker.ask('eth_sendTransaction', async () => '0xhash')
    await tracker.submit({ text: 'deposit' }, ask)
    assert.equal(await ask(), '0xhash')
})

test('a transaction that was sent stays pending if the node does not confirm it', async () => {
    const states = []
    const tracker = createTracker(state => states.push(state))
    const sendThen = fail => async () => { await tracker.ask('eth_sendTransaction', async () => '0xhash'); return fail() }
    assert.equal(await tracker.submit({ text: 'deposit' }, sendThen(() => { throw new Error('no connection') })), 'unconfirmed')
    assert.deepEqual([states.at(-1).hash, states.at(-1).isRestored], ['0xhash', true])
    assert.equal(await tracker.submit({ text: 'deposit' }, async () => {}), false)
    tracker.finish(states.at(-1).id)

    // These are final
    for (const error of [{ code: 'CALL_EXCEPTION', receipt: { status: 0 } }, { code: 'TRANSACTION_REPLACED', cancelled: true }]) {
        const fail = () => ({ transactionResponse: { wait: async () => { throw Object.assign(new Error('final'), error) } } })
        await assert.rejects(tracker.submit({ text: 'deposit' }, sendThen(fail)), /final/)
        assert.equal(states.at(-1), null)
    }
})

test('a deployment that the wallet sent again with a higher fee is followed under its new hash', async () => {
    const states = []
    const tracker = createTracker(state => states.push(state))
    // protocol-kit waits for the receipt itself, so the error comes from `send`
    const send = cancelled => async () => {
        await tracker.ask('eth_sendTransaction', async () => '0xfirst')
        throw Object.assign(new Error('transaction was replaced'), { code: 'TRANSACTION_REPLACED', cancelled, receipt: { status: 1, transactionHash: '0xsecond' } })
    }
    assert.equal(await tracker.submit({ text: 'deploy', key: 'deploy' }, send(false)), 'unconfirmed')
    const { hash, isRestored, key } = states.at(-1)
    assert.deepEqual([hash, isRestored, key], ['0xsecond', true, 'deploy'])
    tracker.finish(states.at(-1).id)
    await assert.rejects(tracker.submit({ text: 'deploy', key: 'deploy' }, send(true)), /replaced/)
    assert.equal(states.at(-1), null)
})

test('a stopped request is named until the wallet has answered it', async () => {
    for (const isRejected of [false, true]) {
        const states = []
        const tracker = createTracker((pending, stopped) => states.push([pending?.text, stopped.map(({ text }) => text)]))
        const answer = deferred(), other = deferred()
        const ask = reply => () => tracker.ask('eth_sendTransaction', async () => {
            await reply.promise
            if (isRejected) throw new Error('rejected')
            return '0xhash'
        })
        const first = tracker.submit({ text: 'A' }, ask(answer)).catch(() => {})
        await settle()
        tracker.stop()
        assert.deepEqual(states.at(-1), [undefined, ['A']])
        const second = tracker.submit({ text: 'B' }, ask(other)).catch(() => {})
        assert.deepEqual(states.at(-1), ['B', ['A']])
        answer.resolve()
        await first
        assert.deepEqual(states.at(-1), ['B', []])
        other.resolve()
        await second
        assert.deepEqual(states.at(-1), [undefined, []])
    }

    // One that was sent is no longer in the wallet
    const states = []
    const tracker = createTracker((pending, stopped) => states.push(stopped))
    const mined = deferred()
    const sent = tracker.submit({ text: 'A' }, async () => { await tracker.ask('eth_sendTransaction', async () => '0xhash'); await mined.promise })
    await settle()
    tracker.stop()
    assert.deepEqual(states.at(-1), [])
    mined.resolve()
    await sent
})

test('a request that the wallet may still show is named after a reload too', async () => {
    for (const isStoppedBefore of [false, true]) {
        // The state that the page saves
        let saved
        const save = (pending, stopped) => { saved = structuredClone({ pending, stopped }) }
        const old = createTracker(save)
        old.submit({ text: 'A' }, () => old.ask('eth_sendTransaction', () => new Promise(() => {})))
        await settle()
        if (isStoppedBefore) old.stop()

        const tracker = createTracker(save)
        tracker.restore(saved)
        if (!isStoppedBefore) tracker.stop()
        const mined = deferred()
        const second = tracker.submit({ text: 'B' }, () => mined.promise)
        assert.equal(saved.pending.text, 'B')
        assert.deepEqual(saved.stopped.map(({ text, isRestored }) => [text, isRestored]), [['A', true]])
        tracker.forget(saved.stopped[0].id)
        assert.deepEqual([saved.pending.text, saved.stopped], ['B', []])
        mined.resolve()
        await second
    }
})

test('a request that was sent and then stopped is not called a failure', async () => {
    for (const isRepriced of [false, true]) {
        const states = []
        const tracker = createTracker(state => states.push(state))
        const answer = deferred()
        const first = tracker.submit({ text: 'deploy', key: 'deploy' }, async () => {
            await tracker.ask('eth_sendTransaction', async () => '0xfirst')
            await answer.promise
            throw Object.assign(new Error('no connection'), isRepriced &&
                { code: 'TRANSACTION_REPLACED', cancelled: false, receipt: { status: 1, transactionHash: '0xsecond' } })
        })
        await settle()
        tracker.stop()
        answer.resolve()
        if (isRepriced) {
            assert.equal(await first, 'unconfirmed')
            assert.deepEqual([states.at(-1).hash, states.at(-1).key], ['0xsecond', 'deploy'])
        } else await assert.rejects(first, /Sent, but you stopped waiting for it. Transaction: 0xfirst. Request: deploy/)
    }
})

test('a deployment that is repriced while another request is pending is followed next', async () => {
    let state
    const tracker = createTracker((pending, stopped) => { state = { pending, stopped } })
    const answer = deferred(), other = deferred()
    const receipt = { status: 1, transactionHash: '0xsecond' }
    const first = tracker.submit({ text: 'deploy', key: 'deploy' }, async () => {
        await tracker.ask('eth_sendTransaction', async () => '0xfirst')
        await answer.promise
        throw Object.assign(new Error('replaced'), { code: 'TRANSACTION_REPLACED', cancelled: false, receipt })
    })
    await settle()
    tracker.stop()
    const second = tracker.submit({ text: 'B' }, () => other.promise)
    answer.resolve()
    assert.equal(await first, 'unconfirmed')
    assert.deepEqual([state.pending.text, state.stopped.map(({ hash }) => hash)], ['B', ['0xsecond']])
    other.resolve()
    assert.equal(await second, true)
    assert.deepEqual([state.pending.key, state.pending.hash, state.pending.isRestored, state.stopped], ['deploy', '0xsecond', true, []])
})

test('a request that is stopped and then confirmed is shown until it is mined', async () => {
    for (const isOtherPending of [false, true]) {
        let state
        const tracker = createTracker((pending, stopped) => { state = { pending, stopped } })
        const answer = deferred(), mined = deferred(), other = deferred()
        const first = tracker.submit({ text: 'A', key: 'a' }, async () => {
            await tracker.ask('eth_sendTransaction', () => answer.promise)
            await mined.promise
        })
        await settle()
        tracker.stop()
        const second = isOtherPending && tracker.submit({ text: 'B' }, () => other.promise)
        answer.resolve('0xhash')
        await settle()
        if (isOtherPending) {
            assert.equal(state.pending.text, 'B')
            assert.deepEqual(state.stopped.map(({ text, hash }) => [text, hash]), [['A', '0xhash']])
        } else assert.deepEqual([state.pending.text, state.pending.key, state.pending.hash, state.stopped], ['A', 'a', '0xhash', []])
        mined.resolve()
        assert.equal(await first, true)
        assert.deepEqual([state.pending?.text, state.stopped], [isOtherPending ? 'B' : undefined, []])
        other.resolve()
        await second
    }
})

test('a request confirmed after it was stopped is followed when the other one has ended', async () => {
    for (const isReloaded of [false, true]) {
        let state
        const save = (pending, stopped) => { state = structuredClone({ pending, stopped }) }
        const tracker = createTracker(save)
        const answer = deferred(), other = deferred(), mined = deferred()
        const first = tracker.submit({ text: 'A', key: 'deploy' }, async () => {
            await tracker.ask('eth_sendTransaction', () => answer.promise)
            await mined.promise
        })
        await settle()
        tracker.stop()
        const second = tracker.submit({ text: 'B' }, () => other.promise)
        answer.resolve('0xhash')
        await settle()
        let latest = tracker
        if (isReloaded) {
            const saved = state
            latest = createTracker(save)
            latest.restore(saved)
            assert.deepEqual([state.pending.text, state.stopped.map(({ text }) => text)], ['B', ['A']])
            latest.finish(state.pending.id)
        } else {
            other.resolve()
            await second
        }
        // Only a restored one needs the page to look for its receipt
        assert.deepEqual([state.pending.text, state.pending.key, state.pending.hash, Boolean(state.pending.isRestored), state.stopped],
            ['A', 'deploy', '0xhash', isReloaded, []])
        latest.stop()
        assert.deepEqual(state, { pending: null, stopped: [] })
        other.resolve()
        mined.resolve()
        await Promise.all([first, second])
    }
})

test('a request confirmed after it was stopped is kept if the node fails', async () => {
    let state
    const tracker = createTracker((pending, stopped) => { state = { pending, stopped } })
    const answer = deferred(), other = deferred(), node = deferred()
    const first = tracker.submit({ text: 'A', key: 'deploy' }, async () => {
        await tracker.ask('eth_sendTransaction', () => answer.promise)
        await node.promise
    })
    await settle()
    tracker.stop()
    const second = tracker.submit({ text: 'B' }, () => other.promise)
    answer.resolve('0xhash')
    await settle()
    node.reject(new Error('bad gateway'))
    assert.equal(await first, 'unconfirmed')
    assert.deepEqual([state.pending.text, state.stopped.map(({ text, hash }) => [text, hash])], ['B', [['A', '0xhash']]])
    other.resolve()
    await second
    assert.deepEqual([state.pending.text, state.pending.key, state.pending.hash, state.pending.isRestored], ['A', 'deploy', '0xhash', true])
})

test('stopping a request never stops the one that takes its place', async () => {
    let state
    const tracker = createTracker(pending => { state = pending })
    tracker.restore({ pending: { id: 'b', text: 'B', hash: '0xb' }, stopped: [{ id: 'a', text: 'A', hash: '0xa' }] })
    tracker.stop('b')
    tracker.stop('b')
    assert.equal(state.text, 'A')
    tracker.stop('a')
    assert.equal(state, null)
})

test('the rejection of a stopped request names it while another one is pending', async () => {
    let state
    const tracker = createTracker(pending => { state = pending })
    const answer = deferred(), other = deferred()
    const first = tracker.submit({ text: 'A' }, () => tracker.ask('eth_sendTransaction', () => answer.promise))
    await settle()
    tracker.stop()
    const second = tracker.submit({ text: 'B' }, () => other.promise)
    answer.reject(new Error('user rejected transaction' + ' (details)'.repeat(100)))
    await assert.rejects(first, e => {
        assert.match(e.message, /stopped waiting for. Request: A. user rejected transaction/)
        assert.ok(e.message.length < 420)
        // It names the request already
        assert.equal(RequestError.from(e, 'A'), e)
        return e instanceof RequestError
    })
    assert.equal(RequestError.from(new Error('no answer'), 'A').message, 'A: no answer')
    assert.equal(state.text, 'B')
    other.resolve()
    await second
})

test('the address of a deployed multisig is read from the receipt', () => {
    const topic = ethers.utils.id('ProxyCreation(address,address)')
    const word = '0x' + SAFE.slice(2).toLowerCase().padStart(64, '0')
    const other = { topics: ['0x' + '1'.repeat(64)], data: '0x' }
    assert.equal(getDeployedAddress({ logs: [other, { topics: [topic, word], data: '0x' + '0'.repeat(64) }] }), ethers.utils.getAddress(SAFE))
    assert.equal(getDeployedAddress({ logs: [{ topics: [topic], data: word + '0'.repeat(64) }] }), ethers.utils.getAddress(SAFE))
    assert.equal(getDeployedAddress({ logs: [other] }), null)
})
