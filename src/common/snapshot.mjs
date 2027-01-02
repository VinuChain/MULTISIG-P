import { ethers } from 'ethers'
import { getNextAction, isSameAddress, toSafeTransactionData } from './transaction.mjs'

// Everything the review screen needs to decide what can be done. It is loaded and replaced as one, and it
// carries the multisig and the transaction it belongs to, so the screen cannot show one and use another.
export async function loadSnapshot({ safe, provider, transaction }) {
    if (!isSameAddress(await safe.getAddress(), transaction.safeAddress)) {
        throw new Error('This transaction was made for another multisig.')
    }
    const safeTransaction = await safe.createTransaction({ safeTransactionData: toSafeTransactionData(transaction) })
    const hash = await safe.getTransactionHash(safeTransaction)
    // This asks for one owner after another, so read the values that can change under it last
    const approvers = await safe.getOwnersWhoApprovedTx(hash)
    const [owners, threshold, safeNonce, signerAddress] = await Promise.all([
        safe.getOwners(),
        safe.getThreshold(),
        safe.getNonce(),
        Promise.resolve(provider.getSigner()).then(signer => signer.getAddress())
    ])
    return { safe, provider, transaction, safeTransaction, hash, approvers, owners, threshold, safeNonce, signerAddress }
}

// Loads the state again right before a submission. Throws if it no longer allows what the screen offered.
export async function checkSnapshot({ snapshot, call, action }) {
    const { safe, provider, transaction } = snapshot
    const current = await loadSnapshot({ safe, provider, transaction })
    const isSame = ['hash', 'signerAddress', 'threshold'].every(key => current[key] === snapshot[key])
    if (!isSame || getNextAction({ ...current, call, isReady: true }) !== action) {
        throw new Error('The multisig or your account has changed in the meantime. Check the transaction again.')
    }
    return current
}

const getOthers = ({ approvers, signerAddress }) => approvers.filter(owner => owner !== signerAddress)

// The contract accepts the sender's own approval without checking which nonce it was for, and an approval of
// another owner also if it was for the next nonce. If another execution uses this nonce first, the call could
// then run as the next transaction, and the same payment goes out twice. A signature covers the nonce. Someone
// who is not an owner cannot sign, but then enough owners have approved both transactions.
export function needsSignature({ owners, signerAddress }) {
    return owners.includes(signerAddress)
}

// Tells the contract to look up an approval that it has stored
function createApproval(owner) {
    const data = '0x' + owner.slice(2).toLowerCase().padStart(64, '0') + '0'.repeat(64) + '01'
    return { signer: owner, data, staticPart: () => data, dynamicPart: () => '' }
}

// `assertWanted` throws if the user no longer wants this. Not with safe.executeTransaction, which always adds
// the sender's own approval.
export async function executeSnapshot(snapshot, assertWanted = () => {}) {
    const { safe, safeTransaction, threshold, signerAddress } = snapshot
    if ((await safe.getBalance()).lt(safeTransaction.data.value)) {
        throw new Error('The multisig does not hold enough VC for this transaction.')
    }
    assertWanted()
    const isSigning = needsSignature(snapshot)
    const signed = isSigning ? await safe.signTransaction(safeTransaction) : safeTransaction
    assertWanted()
    for (const owner of getOthers(snapshot).slice(0, isSigning ? threshold - 1 : threshold)) {
        signed.addSignature(createApproval(owner))
    }
    return safe.getContractManager().safeContract.execTransaction(signed, { from: signerAddress })
}

// Calls `load` again and again, one call at a time, until the returned function is called. `onSnapshot` gets
// null when a call fails or is slow, because the last result may then be out of date. A slow call can still
// deliver its result.
export function pollSnapshot({ load, onSnapshot, onError, interval = 3000, timeout = 20000 }) {
    let isActive = true
    let timer
    let slowTimer

    function fail(error) {
        if (!isActive) return
        onSnapshot(null)
        onError(error)
    }

    async function poll() {
        slowTimer = setTimeout(() => fail(new Error('The multisig is slow to answer. If this does not change, reload the page.')), timeout)
        try {
            const snapshot = await load()
            if (isActive) onSnapshot(snapshot)
        } catch (e) {
            fail(e)
        } finally {
            clearTimeout(slowTimer)
        }
        if (isActive) timer = setTimeout(poll, interval)
    }
    poll()

    return () => {
        isActive = false
        clearTimeout(timer)
        clearTimeout(slowTimer)
    }
}

// The address of the multisig that a deployment has created, or null. The address is indexed only since version 1.4.1
const PROXY_CREATION = ethers.utils.id('ProxyCreation(address,address)')
export function getDeployedAddress(receipt) {
    const log = receipt?.logs?.find(({ topics }) => topics[0] == PROXY_CREATION)
    if (!log) return null
    return ethers.utils.getAddress(ethers.utils.hexDataSlice(log.topics[1] ?? log.data, 12, 32))
}

// The error of a wallet or node can be very long
export function getReason(e) {
    const text = String(e?.message ?? e)
    return text.length <= 300 ? text : text.substring(0, 300) + '...'
}

// An error that names its request. Its text is shown in full, because only the reason can be too long.
export class RequestError extends Error {
    static from(e, text) {
        return e instanceof RequestError ? e : new RequestError(text + ': ' + getReason(e))
    }
}

// True if the wallet sent the same call again with a higher fee, and it was mined
const isRepriced = e => e?.code == 'TRANSACTION_REPLACED' && e.cancelled === false && e.receipt?.status === 1

// Follows one wallet request at a time. `onChange` gets the pending one, { id, text, key, hash }, or null, and
// the stopped ones that the wallet can still show, as { id, text, key }. `isRestored` tells that one is from
// before the page was reloaded, so that its answer cannot be seen. One with a `hash` was confirmed after all,
// while another request was pending. It becomes the pending one when that has ended.
// There is no time limit, because a transaction can still be mined much later. Only the user can know that the
// wallet has dropped it, and then calls `stop`.
export function createTracker(onChange = () => {}) {
    let pending = null
    // The last submission, until it has ended. That can be after `stop`. `isAtWallet` means that the wallet has
    // its request, so that it cannot ask for another one.
    let current = null
    let stopped = []

    function change(newPending) {
        pending = newPending ?? stopped.find(({ hash }) => hash) ?? null
        if (!newPending && pending) stopped = stopped.filter(other => other !== pending)
        onChange(pending, stopped)
    }

    // The wallet has answered
    function forget(id) {
        if (!stopped.some(other => other.id === id)) return
        stopped = stopped.filter(other => other.id !== id)
        change(pending)
    }

    function finish(id) {
        if (pending?.id === id) change(null)
    }

    return {
        finish,
        // Ignored if `id` is no longer the pending one, for example if another one has just taken its place
        stop(id = pending?.id) {
            if (pending?.id !== id) return
            if (pending && !pending.hash && (pending.isRestored || (current?.isAtWallet && pending.id === current.id))) {
                const { text, key, isRestored = false } = pending
                stopped = [...stopped, { id, text, key, isRestored }]
            }
            change(null)
        },
        // The user says that the wallet no longer shows it
        forget,
        // What was there before the page was reloaded. `isRestored` means that only its receipt can end it
        restore(saved) {
            stopped = [...stopped, ...saved.stopped.map(other => ({ ...other, isRestored: true }))]
            change(pending ?? (saved.pending && { ...saved.pending, isRestored: true }))
        },
        // Sends a request to the wallet. Here, because ethers first asks the node for things like the gas, and
        // afterwards waits for the node before it returns the hash.
        async ask(method, request) {
            const isTransaction = method == 'eth_sendTransaction'
            if (!current || !(isTransaction || method.startsWith('eth_signTypedData'))) return request()
            const submission = current
            submission.assertWanted()
            submission.isAtWallet = true
            const { id, text, key } = submission
            let answer
            try {
                answer = await request()
            } catch (e) {
                forget(id)
                throw e
            }
            if (!isTransaction) {
                forget(id)
                submission.isAtWallet = false // the transaction follows
                return answer
            }
            submission.hash = answer
            if (pending && pending.id !== id) {
                stopped = stopped.map(other => other.id === id ? { ...other, hash: answer } : other)
                change(pending)
            } else {
                // Also if the user stopped waiting, but then confirmed it
                stopped = stopped.filter(other => other.id !== id)
                change({ id, text, key, hash: answer })
            }
            return answer
        },
        // Returns true if it was mined, false if another request is pending, and 'unconfirmed' if it was sent but
        // its result is not known here. It then stays pending until `finish`. `send` gets a function that throws
        // after `stop`, or if `isWanted` returns false.
        async submit({ text, key, isWanted = () => true }, send) {
            if (pending) return false
            // It would be taken for the new request
            if (current && !current.isAtWallet) {
                throw new Error('The request that you stopped may still reach your wallet. Wait a moment and try again, or reload the page.')
            }
            const id = Date.now() + '-' + Math.random()
            const submission = {
                id,
                text,
                key,
                isAtWallet: false,
                assertWanted() {
                    if (pending?.id !== id) throw new Error('Not sent, because you stopped waiting for it.')
                    if (!isWanted()) throw new Error('Not sent, because you left the screen.')
                }
            }
            let isFollowed = false
            current = submission
            change({ id, text, key })
            try {
                const result = await send(submission.assertWanted)
                try {
                    await result?.transactionResponse?.wait()
                } catch (e) {
                    if (!isRepriced(e)) throw e
                }
                finish(id)
                return true
            } catch (e) {
                // `send` was waiting for the first transaction, so its result is missing. The new one has it.
                if (isRepriced(e)) {
                    const hash = e.receipt.transactionHash
                    const repriced = { id, text, key, hash, isRestored: true }
                    if (pending && pending.id !== id) {
                        isFollowed = true
                        stopped = [...stopped.filter(other => other.id !== id), repriced]
                        change(pending)
                    } else change(repriced)
                    return 'unconfirmed'
                }
                // Without a receipt, a transaction that was sent can still be mined, for example if the node did not answer
                if (!submission.hash || e?.receipt || e?.code == 'TRANSACTION_REPLACED') {
                    const isOther = pending && pending.id !== id
                    finish(id)
                    if (isOther) {
                        throw new RequestError('Not completed: an earlier request that you stopped waiting for. ' +
                            (submission.hash ? 'Transaction: ' + submission.hash + '. ' : '') + 'Request: ' + text + '. ' + getReason(e))
                    }
                    throw e
                }
                if (stopped.some(other => other.id === id)) {
                    // Confirmed after it was stopped. It becomes the pending one later, so keep it
                    isFollowed = true
                    stopped = stopped.map(other => other.id === id ? { ...other, isRestored: true } : other)
                    change(pending)
                    return 'unconfirmed'
                }
                if (pending?.id !== id) throw new RequestError('Sent, but you stopped waiting for it. Transaction: ' + submission.hash + '. Request: ' + text)
                change({ ...pending, isRestored: true })
                return 'unconfirmed'
            } finally {
                if (!isFollowed) forget(id)
                if (current === submission) current = null
            }
        }
    }
}
