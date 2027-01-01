import { useEffect, useMemo, useRef, useState } from "react"
import ExecuteTransaction from "./ExecuteTransaction"
import ContractManager from "./ContractManager"
import SimpleTransfer from "./SimpleTransfer"
import DepositEther from "./DepositEther"
import { useTransactionHistory } from "@/common/state"
import { quoteText } from "@/common/calldata.mjs"
import { MAX_TRANSACTION_SIZE, isSameAddress, parseTransaction } from "@/common/transaction.mjs"

import config from "@/config"

export default function TransactionManager ({ safe, setError, provider, submit, submitDeposit, pending, setPending }) {
    const [transaction, setTransaction] = useState(null)
    const lastStep = useRef(0)
    const [showChoice, setShowChoice] = useState('none')
    const [callChoice, setCallChoice] = useState('none')
    const [success, setSuccess] = useState(false)
    const [showExplainer, setShowExplainer] = useState(false)
    const { transactionHistory, isHistoryDamaged, addToTransactionHistory, removeFromTransactionHistory } = useTransactionHistory()

    const [safeAddress, setSafeAddress] = useState('')

    useEffect(() => {
        async function loadSafeAddress() {
            setSafeAddress(await safe.getAddress())
        }
        loadSafeAddress()
    }, [safe])

    // Leaving this multisig is a step too
    useEffect(() => () => { lastStep.current++ }, [])

    function openTransaction(transaction) {
        lastStep.current++
        setTransaction(transaction)
        setSuccess(false)
        setError(null)
    }

    function closeTransaction() {
        lastStep.current++
        setTransaction(null)
        setError(null)
    }

    // Builds or reads a transaction, saves it and opens it. If the user does something else in the meantime,
    // it is only saved, and an error is not shown above the other thing.
    async function openNewTransaction(build) {
        const step = ++lastStep.current
        try {
            const raw = await build()
            const transaction = parseTransaction(raw, { safeAddress: await safe.getAddress(), schemaVersion: config.schemaVersion })
            addToTransactionHistory(transaction)
            if (step === lastStep.current) openTransaction(transaction)
        } catch (e) {
            console.log(e)
            if (step === lastStep.current) setError(e)
        }
    }

    function choose(setChoice, choice) {
        lastStep.current++
        setChoice(choice)
    }

    async function handleFileTransactionChange(e) {
        const file = e.target.files[0]
        if (!file) return
        await openNewTransaction(async () => {
            if (file.size > MAX_TRANSACTION_SIZE) throw new Error('This file is too large for a transaction file.')
            return JSON.parse(await file.text())
        })
    }

    const relevantCachedTransactions = useMemo(() => transactionHistory
        .filter(cached => isSameAddress(cached?.safeAddress, safeAddress))
        .map(cached => {
            try {
                return { cached, transaction: parseTransaction(cached, { safeAddress, schemaVersion: config.schemaVersion }) }
            } catch (e) {
                // Transactions saved by the first releases have no version or type.
                return { cached, problem: e.message }
            }
        }), [transactionHistory, safeAddress])

    return (
        <div>
            { transaction ? <div>
                    <ExecuteTransaction provider={provider} safe={safe} transaction={transaction} setError={setError} submit={submit} pending={pending} setPending={setPending} />
                    <button className="button" onClick={closeTransaction}>Back to Transaction Selection</button>
                </div> : <div>
                    <p>You are currently connected to the multisig. To execute a transaction, you can either build a new transaction or load an existing transaction from a file.</p>
                    <p>You can also use this interface to deposit native tokens to the multisig.</p>
                    <a onClick={() => setShowExplainer(!showExplainer)}>Why can&apos;t I use Metamask to deposit funds directly?</a>
                    <p></p>
                    {showExplainer && <>
                        <p>It&apos;s a complex topic that has to do with <a href="https://eips.ethereum.org/EIPS/eip-2930">EIP-2929</a> and the Berlin hardfork, but the summary is that there are two ways to transfer funds: one is correct, the other is slightly flawed. </p>
                        <p>Metamask implements the slightly flawed one, and <a href="https://github.com/MetaMask/metamask-extension/issues/11863">doesn&apos;t implement the necessary workarounds to make it work correctly</a>. This makes the multisig deposits fail.</p>
                        <p>Refer to <a href="https://web.archive.org/web/20230322001522/https://help.safe.global/en/articles/5249851-why-can-t-i-transfer-eth-from-a-contract-into-a-safe">Safe Global&apos;s FAQ</a> for additional info.</p>
                    
                    </>}
                    <select className="select" value={showChoice} onChange={e => choose(setShowChoice, e.target.value)}>
                        <option value="none">Select an option</option>
                        <option value="abi">Build a new transaction</option>
                        <option value="transaction">Load a transaction file</option>
                        <option value="deposit">Deposit native tokens to the multisig</option>
                    </select>
                    
                    {
                    showChoice == 'abi' && <div>
                        <div>
                            <p>Which type of call do you want to perform?</p>
                            <select className="select" value={callChoice} onChange={e => choose(setCallChoice, e.target.value)}>
                                <option value="none">Select an option</option>
                                <option value="contract">Call a contract</option>
                                <option value="transfer">Transfer native tokens from the multisig</option>
                            </select>
                        </div>
                        {callChoice == 'contract' && <ContractManager provider={provider} safe={safe} openNewTransaction={openNewTransaction} setError={setError} />}
                        {callChoice == 'transfer' && <SimpleTransfer safe={safe} openNewTransaction={openNewTransaction} />}
                    </div>}
                    {showChoice == 'transaction' && <div className="file">
                    <label className="file-label">
                        <input className="file-input" type="file" onChange={handleFileTransactionChange} accept=".json" />
                        <span className="file-cta">
                        <span className="file-icon">
                            <i className="fas fa-upload"></i>
                        </span>
                        <span className="file-label">
                            Choose a file…
                        </span>
                        </span>
                    </label>
                </div>}
                    {showChoice == 'deposit' && <DepositEther provider={provider} safe={safe} submit={submitDeposit} setSuccess={setSuccess} setError={setError} />}

                </div>
            }
            {isHistoryDamaged && !transaction && <p className="notification is-warning">The list of saved transactions could not be read. The next transaction you build or load starts a new list.</p>}
            {relevantCachedTransactions.length > 0 && !transaction && <>
                <p>Or use a cached transaction:</p>
                <div>
                    {relevantCachedTransactions.map(({ cached, transaction, problem }, index) => {
                        return <span key={index}>
                            <p style={{verticalAlign: 'center'}}><bdi dir="ltr">{cached.name ? quoteText(cached.name) : 'N/A'}</bdi></p>
                            {problem && <p>{problem} Build it again to use it.</p>}
                            {transaction && <button className="button is-success" onClick={() => openTransaction(transaction)}>Use</button>}
                            <button className="button is-warning" onClick={() => removeFromTransactionHistory(cached)}>Remove</button>
                        </span>
                    })}
                </div>
            </>
            }
            {success && showChoice == 'deposit' && !transaction &&
                <article className="message is-success">
                <div className="message-header">
                    <p>Info</p>
                    <button className="delete" aria-label="delete" onClick={() => setSuccess(false)}></button>
                </div>
                <div className="message-body">
                    Your deposit to the multisig was successful.
                </div>
                </article>
            }
        </div>
    )
}
