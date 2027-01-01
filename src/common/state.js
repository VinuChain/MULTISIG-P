import { useMemo } from 'react'
import { atom, useRecoilState } from 'recoil'
import { recoilPersist } from 'recoil-persist'

// Values come back as plain JSON. parseTransaction turns a saved transaction into a usable one.
const { persistAtom } = recoilPersist()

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
const toList = value => Array.isArray(value) ? value : []

// The updates below use the current list, because others may have changed it since the last render.
function useMultisigHistory() {
    const [multisigHistory, setMultisigHistory] = useRecoilState(multisigHistoryState)

    function removeFromMultisigHistory(address) {
        setMultisigHistory(current => toList(current).filter(other => other !== address))
    }

    function addToMultisigHistory(address) {
        setMultisigHistory(current => [address, ...toList(current).filter(other => other !== address)])
    }

    return {
        isHistoryDamaged: !Array.isArray(multisigHistory),
        multisigHistory: toList(multisigHistory),
        addToMultisigHistory,
        removeFromMultisigHistory
    }
}

function useTransactionHistory() {
    const [transactionHistory, setTransactionHistory] = useRecoilState(transactionHistoryState)

    function addToTransactionHistory(transaction) {
        setTransactionHistory(current => [transaction, ...toList(current)])
    }

    function removeFromTransactionHistory(transaction) {
        setTransactionHistory(current => toList(current).filter(other => other !== transaction))
    }

    return {
        isHistoryDamaged: !Array.isArray(transactionHistory),
        transactionHistory: useMemo(() => toList(transactionHistory), [transactionHistory]),
        addToTransactionHistory,
        removeFromTransactionHistory
    }
}

export {
    multisigHistoryState,
    useMultisigHistory,
    useTransactionHistory
}