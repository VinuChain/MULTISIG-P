import { ethers } from 'ethers'

const INVALID = 'Invalid transaction file: '

function toAddress(value, field) {
    try {
        if (typeof value == 'string') return ethers.utils.getAddress(value)
    } catch {}
    throw new Error(INVALID + field + ' is not an address.')
}

// Checks a transaction from a file, the browser's history or the builder, and returns a copy with only the
// known fields, in the form the review screen shows and the multisig approves. Throws if anything is wrong.
export function parseTransaction(raw, { safeAddress, schemaVersion }) {
    if (!raw || typeof raw != 'object') throw new Error(INVALID + 'it is not a transaction.')
    if (raw.version !== schemaVersion) throw new Error('Unsupported transaction version.')
    if (raw.type != 'simple' && raw.type != 'contract') throw new Error(INVALID + 'unknown type.')

    const ownSafe = ethers.utils.getAddress(safeAddress)
    if (toAddress(raw.safeAddress, 'the multisig') !== ownSafe) {
        throw new Error('This transaction was made for another multisig.')
    }
    if (!Number.isSafeInteger(raw.nonce) || raw.nonce < 0) throw new Error(INVALID + 'wrong nonce.')
    if (typeof (raw.name ?? '') != 'string') throw new Error(INVALID + 'wrong name.')

    let value
    try {
        value = ethers.BigNumber.from(raw.value ?? 0)
    } catch {}
    if (!value || value.lt(0) || value.gt(ethers.constants.MaxUint256)) throw new Error(INVALID + 'wrong value.')

    const isContract = raw.type == 'contract'
    if (isContract ? !ethers.utils.isHexString(raw.data) || raw.data.length % 2 : raw.data && raw.data !== '0x') {
        throw new Error(INVALID + 'wrong call data.')
    }

    return {
        to: toAddress(raw.to, 'the recipient'),
        value,
        inputInfo: isContract ? raw.inputInfo : null,
        functionName: isContract ? raw.functionName : 'transfer',
        nonce: raw.nonce,
        data: isContract ? raw.data : '',
        name: raw.name ?? '',
        type: raw.type,
        safeAddress: ownSafe,
        version: raw.version
    }
}

// What the multisig approves. Keep in step with what the review screen shows.
export function toSafeTransactionData(transaction) {
    return {
        to: transaction.to,
        value: transaction.value,
        nonce: transaction.nonce,
        data: transaction.type == 'contract' ? transaction.data : '0x'
    }
}

// `call` is the result of describeCall, or null for a plain transfer.
//   blocked:     the call is not verified, so it can be neither signed nor executed
//   unavailable: the multisig or the wallet has not answered
export function getNextAction({ transaction, call, isReady, signerAddress, approvers, threshold }) {
    if (transaction.type != 'simple' && call?.status != 'verified') return 'blocked'
    if (!isReady || !signerAddress || !threshold) return 'unavailable'
    if (approvers.includes(signerAddress)) return approvers.length >= threshold ? 'execute' : 'signed'
    return approvers.length >= threshold - 1 ? 'execute' : 'sign'
}

// `safeNonce` is null until the multisig answers.
export function compareNonce(nonce, safeNonce) {
    if (safeNonce == null) return 'loading'
    if (nonce < safeNonce) return 'used'
    return nonce > safeNonce ? 'future' : 'next'
}
