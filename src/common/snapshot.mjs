import { getNextAction, isSameAddress, toSafeTransactionData } from './transaction.mjs'

// Everything the review screen needs to decide what can be done. It is loaded and replaced as one, and it
// carries the multisig and the transaction it belongs to, so the screen cannot show one and use another.
export async function loadSnapshot({ safe, provider, transaction }) {
    if (!isSameAddress(await safe.getAddress(), transaction.safeAddress)) {
        throw new Error('This transaction was made for another multisig.')
    }
    const safeTransaction = await safe.createTransaction({ safeTransactionData: toSafeTransactionData(transaction) })
    const hash = await safe.getTransactionHash(safeTransaction)
    const [approvers, owners, threshold, safeNonce, signerAddress] = await Promise.all([
        safe.getOwnersWhoApprovedTx(hash),
        safe.getOwners(),
        safe.getThreshold(),
        safe.getNonce(),
        Promise.resolve(provider.getSigner()).then(signer => signer.getAddress())
    ])
    return { safe, provider, transaction, safeTransaction, hash, approvers, owners, threshold, safeNonce, signerAddress }
}

// Rejects if the promise takes too long. The request itself goes on.
async function within(promise, time, message) {
    let timeoutId
    const tooLate = new Promise((_, reject) => { timeoutId = setTimeout(() => reject(Object.assign(new Error(message), { isTimeout: true })), time) })
    try {
        return await Promise.race([promise, tooLate])
    } finally {
        clearTimeout(timeoutId)
    }
}

// Loads the state again right before a submission. Throws if it no longer allows what the screen offered.
export async function checkSnapshot({ snapshot, call, action, timeout = 120000 }) {
    const { safe, provider, transaction } = snapshot
    const current = await within(loadSnapshot({ safe, provider, transaction }), timeout, 'The multisig did not answer in time.')
    const isSame = ['hash', 'signerAddress', 'threshold'].every(key => current[key] === snapshot[key])
    if (!isSame || getNextAction({ ...current, call, isReady: true }) !== action) {
        throw new Error('The multisig or your account has changed in the meantime. Check the transaction again.')
    }
    return current
}

// The contract accepts the sender's own approval without checking which nonce it was for. If no other owner's
// approval is needed, the same payment could then be made twice. A signature covers the nonce.
export function needsSignature({ owners, threshold, signerAddress }) {
    return threshold === 1 && owners.includes(signerAddress)
}

// `assertWanted` throws if the user no longer looks at this transaction.
export async function executeSnapshot({ safe, safeTransaction, owners, threshold, signerAddress }, assertWanted = () => {}) {
    if (!needsSignature({ owners, threshold, signerAddress })) return safe.executeTransaction(safeTransaction)
    // safe.executeTransaction would replace the signature if this owner has also approved on chain
    const value = safeTransaction.data.value
    if ((await safe.getBalance()).lt(value)) throw new Error('The multisig does not hold enough VC for this transaction.')
    assertWanted()
    const signed = await safe.signTransaction(safeTransaction)
    assertWanted()
    return safe.getContractManager().safeContract.execTransaction(signed, { from: signerAddress })
}

// Calls `load` again and again, one call at a time, until the returned function is called. `onSnapshot` gets
// null when a call fails or is slow, because the last result may then be out of date. A slow call can still
// deliver its result. After `maxWait` it is given up.
export function pollSnapshot({ load, onSnapshot, onError, interval = 3000, timeout = 20000, maxWait = 120000 }) {
    let isActive = true
    let timer
    let slowTimer
    let endWait

    function fail(error) {
        if (!isActive) return
        onSnapshot(null)
        onError(error)
    }

    async function poll() {
        slowTimer = setTimeout(() => fail(new Error('The multisig did not answer in time.')), timeout)
        const tooLate = new Promise((_, reject) => {
            endWait = setTimeout(() => reject(new Error('The multisig did not answer.')), maxWait)
        })
        try {
            const snapshot = await Promise.race([load(), tooLate])
            if (isActive) onSnapshot(snapshot)
        } catch (e) {
            fail(e)
        } finally {
            clearTimeout(slowTimer)
            clearTimeout(endWait)
        }
        if (isActive) timer = setTimeout(poll, interval)
    }
    poll()

    return () => {
        isActive = false
        for (const id of [timer, slowTimer, endWait]) clearTimeout(id)
    }
}

// Runs one submission at a time. A call during another one is ignored and returns false.
export function createSubmitter({ maxWait = 600000 } = {}) {
    let isBusy = false
    return async function submit(send) {
        if (isBusy) return false
        isBusy = true
        try {
            const response = (await send())?.transactionResponse
            if (!response) return true
            try {
                await within(response.wait(), maxWait, 'Not mined after ' + maxWait / 60000 + ' minutes. Check your wallet. Transaction: ' + response.hash)
            } catch (e) {
                // The wallet sent the same call again with a higher fee
                const isRepriced = e?.code == 'TRANSACTION_REPLACED' && e.cancelled === false && e.receipt?.status === 1
                if (!isRepriced) throw e
            }
            return true
        } finally {
            isBusy = false
        }
    }
}
