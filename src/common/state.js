import { useMemo } from 'react'
import { atom, useRecoilState } from 'recoil'
import { recoilPersist } from 'recoil-persist'
import { createConverter, readList } from './storage.mjs'

// Values come back as plain JSON. parseTransaction turns a saved transaction into a usable one.
const converter = createConverter(text => {
    try {
        localStorage.setItem('recoil-persist-damaged', text)
    } catch {}
})
const { persistAtom } = recoilPersist({ converter })

const multisigHistoryState = atom({
    key: 'multisigHistory',
    default: [],
    effects_UNSTABLE: [persistAtom],
})

const transactionHistoryState = atom({
    key: 'transactionHistory',
    default: [],
    effects_UNSTABLE: [persistAtom],
})

// Stored data can be damaged
const isAddress = value => typeof value == 'string'
const isTransaction = value => Boolean(value) && typeof value == 'object'
const toAddresses = value => readList(value, isAddress).list
const toTransactions = value => readList(value, isTransaction).list

// The updates below use the current list, because others may have changed it since the last render.
function useMultisigHistory() {
    const [multisigHistory, setMultisigHistory] = useRecoilState(multisigHistoryState)

    function removeFromMultisigHistory(address) {
        setMultisigHistory(current => toAddresses(current).filter(other => other !== address))
    }

    function addToMultisigHistory(address) {
        setMultisigHistory(current => [address, ...toAddresses(current).filter(other => other !== address)])
    }

    return {
        isHistoryDamaged: converter.isDamaged || readList(multisigHistory, isAddress).isDamaged,
        multisigHistory: [...new Set(toAddresses(multisigHistory))],
        addToMultisigHistory,
        removeFromMultisigHistory
    }
}

function useTransactionHistory() {
    const [transactionHistory, setTransactionHistory] = useRecoilState(transactionHistoryState)

    function addToTransactionHistory(transaction) {
        setTransactionHistory(current => [transaction, ...toTransactions(current)])
    }

    function removeFromTransactionHistory(transaction) {
        setTransactionHistory(current => toTransactions(current).filter(other => other !== transaction))
    }

    return {
        isHistoryDamaged: converter.isDamaged || readList(transactionHistory, isTransaction).isDamaged,
        transactionHistory: useMemo(() => toTransactions(transactionHistory), [transactionHistory]),
        addToTransactionHistory,
        removeFromTransactionHistory
    }
}

export {
    multisigHistoryState,
    useMultisigHistory,
    useTransactionHistory
}