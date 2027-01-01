import { toSafeTransactionData } from './transaction.mjs'

// Everything the review screen needs to decide what can be done. It is loaded and replaced as one, and it
// carries the transaction it belongs to, so the screen cannot show one transaction and submit another.
export async function loadSnapshot({ safe, provider, transaction }) {
    const safeTransaction = await safe.createTransaction({ safeTransactionData: toSafeTransactionData(transaction) })
    const hash = await safe.getTransactionHash(safeTransaction)
    const [approvers, owners, threshold, safeNonce, signerAddress] = await Promise.all([
        safe.getOwnersWhoApprovedTx(hash),
        safe.getOwners(),
        safe.getThreshold(),
        safe.getNonce(),
        Promise.resolve(provider.getSigner()).then(signer => signer.getAddress())
    ])
    return { transaction, safeTransaction, hash, approvers, owners, threshold, safeNonce, signerAddress }
}

// Calls `load` again and again, one call at a time, until the returned function is called. `onSnapshot` gets
// null when a call fails or takes too long, because the last result may then be out of date.
export function pollSnapshot({ load, onSnapshot, onError, interval = 3000, timeout = 20000 }) {
    let isActive = true
    let timer

    async function poll() {
        let timeoutId
        try {
            const tooLate = new Promise((_, reject) => {
                timeoutId = setTimeout(() => reject(new Error('The multisig did not answer in time.')), timeout)
            })
            const snapshot = await Promise.race([load(), tooLate])
            if (isActive) onSnapshot(snapshot)
        } catch (e) {
            if (isActive) {
                onSnapshot(null)
                onError(e)
            }
        } finally {
            clearTimeout(timeoutId)
        }
        if (isActive) timer = setTimeout(poll, interval)
    }
    poll()

    return () => {
        isActive = false
        clearTimeout(timer)
    }
}

// Runs one submission at a time. A call during another one is ignored and returns false.
export function createSubmitter() {
    let isBusy = false
    return async function submit(send) {
        if (isBusy) return false
        isBusy = true
        try {
            const result = await send()
            await result?.transactionResponse?.wait()
            return true
        } finally {
            isBusy = false
        }
    }
}
