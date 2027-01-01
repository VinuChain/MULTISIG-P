import { ethers } from 'ethers'
import { MAX_NUMBER_LENGTH } from './calldata.mjs'

const INVALID = 'Invalid transaction file: '

// In bytes. Large enough for any call the network accepts in practice, small enough to check quickly
export const MAX_TRANSACTION_SIZE = 300000
const MAX_DEPTH = 16

function toAddress(value, field) {
    try {
        if (typeof value == 'string') return ethers.utils.getAddress(value)
    } catch {}
    throw new Error(INVALID + field + ' is not an address.')
}

// Compares addresses in any form that ethers accepts
export function isSameAddress(a, b) {
    try {
        return ethers.utils.getAddress(a) === ethers.utils.getAddress(b)
    } catch {
        return false
    }
}

// Copies an argument value as plain text, numbers, booleans and lists
function copyValue(value, depth = 0) {
    if (typeof value == 'string' || typeof value == 'boolean' || Number.isSafeInteger(value)) return value
    if (Array.isArray(value) && depth >= MAX_DEPTH) throw new Error('Lists nested more than ' + MAX_DEPTH + ' levels deep are not supported.')
    if (Array.isArray(value)) return value.map(item => copyValue(item, depth + 1))
    throw new Error(INVALID + 'wrong argument value.')
}

function copyInputInfo(inputInfo) {
    if (!Array.isArray(inputInfo)) return undefined
    return inputInfo.map(input => ({
        name: typeof input?.name == 'string' ? input.name : '',
        type: typeof input?.type == 'string' ? input.type : '',
        value: copyValue(input?.value)
    }))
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
        const text = raw.value?.hex ?? raw.value ?? 0
        if (String(text).length <= MAX_NUMBER_LENGTH) value = ethers.BigNumber.from(text)
    } catch {}
    if (!value || value.lt(0) || value.gt(ethers.constants.MaxUint256)) throw new Error(INVALID + 'wrong value.')

    const isContract = raw.type == 'contract'
    if (isContract ? !ethers.utils.isHexString(raw.data) || raw.data.length % 2 : raw.data && raw.data !== '0x') {
        throw new Error(INVALID + 'wrong call data.')
    }

    const transaction = {
        to: toAddress(raw.to, 'the recipient'),
        value,
        inputInfo: isContract ? copyInputInfo(raw.inputInfo) : null,
        functionName: isContract ? (typeof raw.functionName == 'string' ? raw.functionName : undefined) : 'transfer',
        nonce: raw.nonce,
        data: isContract ? raw.data : '',
        name: raw.name ?? '',
        type: raw.type,
        safeAddress: ownSafe,
        version: raw.version
    }
    if (new TextEncoder().encode(JSON.stringify(transaction)).length > MAX_TRANSACTION_SIZE) throw new Error('This transaction is too large.')
    return transaction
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
//   used:        the multisig has already used this nonce
//   waiting:     there are enough signatures, but earlier nonces come first
//   not-owner:   more signatures are needed, and this account cannot give one
export function getNextAction({ transaction, call, isReady, signerAddress, approvers, owners, threshold, safeNonce }) {
    if (transaction.type != 'simple' && call?.status != 'verified') return 'blocked'

    const nonceState = compareNonce(transaction.nonce, safeNonce)
    if (!isReady || !signerAddress || !owners || !threshold || nonceState == 'loading') return 'unavailable'
    if (nonceState == 'used') return 'used'

    const hasSigned = approvers.includes(signerAddress)
    const canStillSign = owners.includes(signerAddress) && !hasSigned
    // Executing counts as signing, but only for an owner.
    if (nonceState == 'next' && approvers.length + (canStillSign ? 1 : 0) >= threshold) return 'execute'
    if (approvers.length >= threshold) return 'waiting'
    if (hasSigned) return 'signed'
    return canStillSign ? 'sign' : 'not-owner'
}

// `safeNonce` is null until the multisig answers.
export function compareNonce(nonce, safeNonce) {
    if (safeNonce == null) return 'loading'
    if (nonce < safeNonce) return 'used'
    return nonce > safeNonce ? 'future' : 'next'
}
