import { describeCall, quoteText, showText } from "@/common/calldata.mjs"
import { checkSnapshot, executeSnapshot, loadSnapshot, needsSignature, pollSnapshot } from "@/common/snapshot.mjs"
import { compareNonce, getNextAction } from "@/common/transaction.mjs"
import { maybeFormatEther } from "@/common/utils"
import { useEffect, useMemo, useRef, useState } from "react"

// The frame shows where a text from the file ends, so that a part of it cannot look like the next argument
const TEXT_STYLE = { display: 'inline-block', border: '1px solid', padding: '0 0.25em' }

function formatTransactionFilename(transaction) {
    return (transaction.name || 'transaction_' + transaction.nonce).replace(/[^\w.-]+/g, '_') + '.json'
}

// `submit` and `pending` belong to SafeManagement, so that leaving this screen does not allow a second submission.
// `pending` is the transaction that was submitted last and is not finished.
export default function ExecuteTransaction({ safe, provider, transaction: transactionInfo, setError, submit, pending, setPending }) {
    const [snapshot, setSnapshot] = useState(null)
    const [refreshes, setRefreshes] = useState(0)
    const [pollError, setPollError] = useState(null)
    const isMounted = useRef(false)

    useEffect(() => {
        isMounted.current = true
        return () => { isMounted.current = false }
    }, [])

    useEffect(() => {
        setSnapshot(null)
        return pollSnapshot({
            load: () => loadSnapshot({ safe, provider, transaction: transactionInfo }),
            onSnapshot: newSnapshot => {
                setSnapshot(newSnapshot)
                setPollError(null)
            },
            onError: setPollError
        })
    }, [safe, provider, transactionInfo, refreshes])

    // The screen redraws every 3 seconds, so decode only when the transaction changes.
    const call = useMemo(() => transactionInfo.type == 'contract' ? describeCall(transactionInfo) : null, [transactionInfo])
    const isReady = snapshot?.transaction === transactionInfo && snapshot.safe === safe && snapshot.provider === provider
    const { hash, approvers = [], owners, threshold, safeNonce = null, signerAddress } = isReady ? snapshot : {}
    const action = getNextAction({ transaction: transactionInfo, call, isReady, signerAddress, approvers, owners, threshold, safeNonce })
    const nonceState = compareNonce(transactionInfo.nonce, safeNonce)

    async function run(send) {
        // The wallet must not ask about this transaction while the screen shows another one
        function assertWanted() {
            if (!isMounted.current) throw new Error('Not sent, because you left the screen.')
        }

        setError(null)
        try {
            const wasSent = await submit(async () => {
                setPending(transactionInfo)
                const current = await checkSnapshot({ snapshot, call, action })
                assertWanted()
                return send(current, assertWanted)
            })
            if (!wasSent) return // another one is running
        } catch (e) {
            console.log(e)
            setError(isMounted.current ? e : new Error('Nonce ' + transactionInfo.nonce + ' to ' + transactionInfo.to + ': ' + e.message))
        }
        // No other action until the new state is known
        setSnapshot(null)
        setRefreshes(count => count + 1)
        setPending(null)
    }

    async function signOnChain () {
        if (action != 'sign') return
        await run(current => current.safe.approveTransactionHash(current.hash))
    }

    async function execute() {
        if (action != 'execute') return
        await run(executeSnapshot)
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
                <p>Hash: {hash}</p>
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
                                <li key={i}>{arg.label + ' (' + arg.type + '): '}<bdi dir="ltr" style={arg.type == 'string' ? TEXT_STYLE : undefined}>{arg.value}</bdi>{arg.claimedName && <em>{' (the file calls it ' + quoteText(arg.claimedName) + ', not checked)'}</em>}</li>
                            ))}
                        </ul>
                        {call.args.some(arg => arg.isRaw) && <p className="notification is-warning">This call carries raw bytes that are not decoded here. They can contain another call. Decode them before you sign.</p>}
                        {call.isStandard && <p className="notification is-warning">Check that the address above is the contract you expect, for example the right token. Anyone can deploy a contract with this function.</p>}
                        {!call.isStandard && <p className="notification is-warning">Check this function against the source of the contract at the address above before you sign. The function name comes from the transaction file, and different functions can share the selector {call.selector}.</p>}
                    </>}
                    {call.status == 'mismatch' && <p className="notification is-danger">This transaction cannot be signed here. The function and arguments in the file do not match the call data the multisig would approve. Ask the person who sent the file to build it again.</p>}
                    {call.status == 'large' && <p className="notification is-danger">This transaction cannot be signed here, because its arguments are too long to show.</p>}
                    {call.status == 'unknown' && <p className="notification is-danger">This transaction cannot be signed here. The file does not describe its call, so there is nothing to check the call data against. Ask the person who sent the file to build it again.</p>}
                    <p>Call data:</p>
                    <pre style={{whiteSpace: 'pre-wrap', wordBreak: 'break-all'}}>{showText(transactionInfo.data)}</pre>
                </>}
                {transactionInfo.name && <p>Name given by the file, not checked: <bdi dir="ltr">{quoteText(transactionInfo.name)}</bdi></p>}
            </div>
            {action == 'signed' && <p>You have already signed this transaction. Export the transaction and send it to the other members of the multisig.</p>}
            {action == 'sign' && <div>
                <p>You can now sign the transaction.</p>
                <button className="button is-primary" disabled={Boolean(pending)} onClick={signOnChain}>Sign On-Chain</button>
            </div>}
            {action == 'execute' && <div>
                <p>There are enough signatures to execute the transaction.</p>
                {approvers.length < threshold && <p className="is-info">Note: Executing the transaction counts as signing it.</p>}
                {needsSignature(snapshot) && <p>Your wallet asks twice: first to sign this transaction, then to send it.</p>}
                <button className="button is-primary" disabled={Boolean(pending)} onClick={execute}>Execute</button>
            </div>}
            {action == 'waiting' && <p>There are enough signatures. You can execute this transaction once the multisig has used the earlier nonces.</p>}
            {action == 'not-owner' && <p>This transaction needs more signatures, and the connected account is not an owner of the multisig.</p>}
            {pending === transactionInfo && <p>Confirm the request in your wallet, then wait until it is mined. If nothing changes after 10 minutes, reload this page.</p>}
            {action == 'unavailable' && <p>Waiting for the multisig and the wallet to answer.{pollError && ' The last request failed: ' + quoteText(pollError.message ?? pollError, 140)}</p>}

            {action != 'blocked' && <a className="button" download={formatTransactionFilename(transactionInfo)} href={'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(transactionInfo))}>Export Transaction</a>}

        </div>
    )
}
