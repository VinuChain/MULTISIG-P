import { describeCall, quoteText, showText } from "@/common/calldata.mjs"
import { compareNonce, getNextAction, toSafeTransactionData } from "@/common/transaction.mjs"
import { maybeFormatEther } from "@/common/utils"
import { useEffect, useMemo, useState } from "react"

function formatTransactionFilename(transaction) {
    return (transaction.name || 'transaction_' + transaction.nonce).replace(/[^\w.-]+/g, '_') + '.json'
}

export default function ExecuteTransaction({ safe, provider, transaction: transactionInfo, setError }) {
    const [safeTransaction, setSafeTransaction] = useState(null)
    const [threshold, setThreshold] = useState(null)
    const [owners, setOwners] = useState(null)
    const [transactionHash, setTransactionHash] = useState(null)
    const [approvers, setApprovers] = useState([])
    const [signerAddress, setSignerAddress] = useState(null)
    const [safeNonce, setSafeNonce] = useState(null)

    async function updateTransactionFields() {
        if (!transactionInfo) return

        try {
            const newSafeTransaction = await safe.createTransaction({safeTransactionData: toSafeTransactionData(transactionInfo)})
            setSafeTransaction(newSafeTransaction)

            const safeTxHash = await safe.getTransactionHash(newSafeTransaction)
            setTransactionHash(safeTxHash)

            const newApprovers = await safe.getOwnersWhoApprovedTx(safeTxHash)
            setApprovers(newApprovers)

            setOwners(await safe.getOwners())

            const newThreshold = await safe.getThreshold()
            setThreshold(newThreshold)
        } catch (e) {
            setError(e)
        }
    }

    async function updateNonce() {
        if (!safe) return

        try {
            setSafeNonce(await safe.getNonce())
        } catch (e) {
            setError(e)
        }
    }

    useEffect(() => {
        updateTransactionFields()
        updateNonce()
    }, [safe, transactionInfo])

    async function updateSignerAddress() {
        const signer = await provider.getSigner()
        setSignerAddress(await signer.getAddress())
    }

    useEffect(() => {
        updateSignerAddress()
    }, [provider])

    useEffect(() => {
        const interval = setInterval(async () => {
            await Promise.all([updateTransactionFields(), updateNonce()])
        }, 3000)
        return () => clearInterval(interval)
      }, [])

    // The screen redraws every 3 seconds, so decode only when the transaction changes.
    const call = useMemo(() => transactionInfo.type == 'contract' ? describeCall(transactionInfo) : null, [transactionInfo])
    const action = getNextAction({
        transaction: transactionInfo,
        call,
        isReady: Boolean(safeTransaction),
        signerAddress,
        approvers,
        owners,
        threshold,
        safeNonce
    })
    const nonceState = compareNonce(transactionInfo.nonce, safeNonce)

    async function signOnChain () {
        if (action != 'sign') return
        setError(null)
        try {
            const transactionHash = await safe.getTransactionHash(safeTransaction)
            await safe.approveTransactionHash(transactionHash)
            const newApprovers = await safe.getOwnersWhoApprovedTx(transactionHash)
            setApprovers(newApprovers)
            setError(null)
        } catch (e) {
            console.log(e)
            setError(e)
        }
    }

    async function execute() {
        if (action != 'execute') return

        try {
            await safe.executeTransaction(safeTransaction)
            setError(null)
        } catch (e) {
            console.log(e)
            setError(e)
        }
    }

    return (
        <div>
            <div className="content box" style={{overflowWrap: 'anywhere'}}>
                <h4>Transaction Info</h4>
                <p>Multisig: {transactionInfo.safeAddress}</p>
                <p>Type: {transactionInfo.type == 'simple' ? 'Transfer' : 'Contract call'}</p>
                <p>Tokens with transaction (VC): {maybeFormatEther(transactionInfo.value)}</p>
                <p>To: {transactionInfo.to}</p>
                <p>Nonce: {transactionInfo.nonce}</p>
                <p>Hash: {transactionHash}</p>
                {nonceState == 'used' && <p>Safe nonce is higher than transaction nonce. Either the transaction has been executed or another transaction with the same nonce took its place.</p>}
                {nonceState == 'future' && <p className="notification is-warning">This transaction can only be executed after the multisig has used every nonce from {safeNonce} to {transactionInfo.nonce - 1}.</p>}
                {(nonceState == 'next' || nonceState == 'future') && <p>Signers: {approvers.join(', ') + ' (' + approvers.length + '/' + threshold + ')'}</p>}
                {call && <>
                    {call.status == 'verified' && <>
                        <p>Function: {call.functionName}</p>
                        <p>Selector: {call.selector}</p>
                        {call.args.length > 0 && <p>Arguments, read from the call data:</p>}
                        <ul>
                            {call.args.map((arg, i) => (
                                <li key={i}>{arg.label + ' (' + arg.type + '): '}<bdi dir="ltr">{arg.value}</bdi>{arg.claimedName && <em>{' (the file calls it ' + quoteText(arg.claimedName) + ', not checked)'}</em>}</li>
                            ))}
                        </ul>
                        {call.args.some(arg => arg.isRaw) && <p className="notification is-warning">This call carries raw bytes that are not decoded here. They can contain another call. Decode them before you sign.</p>}
                        {call.isStandard && <p className="notification is-warning">Check that the address above is the contract you expect, for example the right token. Anyone can deploy a contract with this function.</p>}
                        {!call.isStandard && <p className="notification is-warning">Check this function against the source of the contract at the address above before you sign. The function name comes from the transaction file, and different functions can share the selector {call.selector}.</p>}
                    </>}
                    {call.status == 'mismatch' && <p className="notification is-danger">This transaction cannot be signed here. The function and arguments in the file do not match the call data the multisig would approve. Ask the person who sent the file to build it again.</p>}
                    {call.status == 'unknown' && <p className="notification is-danger">This transaction cannot be signed here. The file does not describe its call, so there is nothing to check the call data against. Ask the person who sent the file to build it again.</p>}
                    <p>Call data:</p>
                    <pre style={{whiteSpace: 'pre-wrap', wordBreak: 'break-all'}}>{showText(transactionInfo.data)}</pre>
                </>}
                {transactionInfo.name && <p>Name given by the file, not checked: <bdi dir="ltr">{quoteText(transactionInfo.name)}</bdi></p>}
            </div>
            {action == 'signed' && <p>You have already signed this transaction. Export the transaction and send it to the other members of the multisig.</p>}
            {action == 'sign' && <div>
                <p>You can now sign the transaction.</p>
                <button className="button is-primary" onClick={signOnChain}>Sign On-Chain</button>
            </div>}
            {action == 'execute' && <div>
                <p>There are enough signatures to execute the transaction.</p>
                <p className="is-info">Note: Executing the transaction counts as signing it.</p>
                <button className="button is-primary" onClick={execute}>Execute</button>
            </div>}
            {action == 'waiting' && <p>There are enough signatures. You can execute this transaction once the multisig has used the earlier nonces.</p>}
            {action == 'not-owner' && <p>This transaction needs more signatures, and the connected account is not an owner of the multisig.</p>}
            {action == 'unavailable' && <p className="is-error">Error interfacing with the multisig.</p>}

            {action != 'blocked' && <a className="button" download={formatTransactionFilename(transactionInfo)} href={'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(transactionInfo))}>Export Transaction</a>}

        </div>
    )
}
