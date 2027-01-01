const ethers = require("ethers")
import { providers } from 'ethers'

import { useMetaMask } from "metamask-react"

import Safe, { EthersAdapter, SafeFactory, SafeAccountConfig } from '@safe-global/protocol-kit'
import { useEffect, useState } from 'react'
import SafeDeployer from './SafeDeployer'
import SafeConnector from './SafeConnector'
import SafeInfo from './SafeInfo'
import TransactionManager from './TransactionManager'

import config from "../config.json"
import { createTracker } from '@/common/snapshot.mjs'

const PENDING_KEY = 'pending-request'

// Also survives a reload, for example after a change of account
function savePending(pending) {
    try {
        if (pending) sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending))
        else sessionStorage.removeItem(PENDING_KEY)
    } catch (e) {
        console.log(e)
    }
}

function loadPending() {
    try {
        const pending = JSON.parse(sessionStorage.getItem(PENDING_KEY))
        return typeof pending?.id == 'string' && typeof pending.text == 'string' ? pending : null
    } catch {
        return null
    }
}

export default function SafeManagement() {
    const { status, connect, account, chainId, ethereum } = useMetaMask()
    const [safeFactory, setSafeFactory] = useState(null)
    const [provider, setProvider] = useState(null)
    const [safe, setSafe] = useState(null)
    const [ethAdapter, setEthAdapter] = useState(null)
    const [error, setError] = useState(null)
    const [showChoice, setShowChoice] = useState('connect')
    // Kept here, so that disconnecting does not allow a second submission while one is pending
    const [pending, setPending] = useState(null)
    const [tracker] = useState(() => createTracker(newPending => {
        savePending(newPending)
        setPending(newPending)
    }))

    useEffect(() => {
        const saved = loadPending()
        if (saved) tracker.restore(saved)
    }, [tracker])

    // Nothing else waits for a request from before a reload, or one that the node could not confirm
    const restoredHash = pending?.isRestored ? pending.hash : null
    const restoredId = pending?.id
    useEffect(() => {
        if (!provider || !restoredHash) return
        const timer = setInterval(async () => {
            try {
                const receipt = await provider.getTransactionReceipt(restoredHash)
                if (!receipt) return
                tracker.finish(restoredId)
                if (receipt.status === 0) setError(new Error('Your last request failed. Transaction: ' + restoredHash))
            } catch (e) {
                console.log(e)
            }
        }, 5000)
        return () => clearInterval(timer)
    }, [provider, restoredHash, restoredId, tracker])

    // A multisig that loads late must not replace the one on the screen
    function connectSafe(newSafe) {
        setSafe(current => current ?? newSafe)
    }

    async function loadFactory() {
        try {
            if (status == 'connected') {
                const newProvider = new providers.Web3Provider(ethereum)
                const send = newProvider.send.bind(newProvider)
                newProvider.send = (method, params) => tracker.ask(method, () => send(method, params))
                setProvider(newProvider)
                const newEthAdapter = new EthersAdapter({
                    ethers,
                    signerOrProvider: newProvider.getSigner(0)
                })
                setEthAdapter(newEthAdapter)
                const newSafeFactory = await SafeFactory.create({ ethAdapter: newEthAdapter, contractNetworks : config.safeConfig, safeVersion: '1.4.1' })
                setSafeFactory(newSafeFactory)
                console.log(newSafeFactory)
            }
        } catch (e) {
            setError(e)
        }
    }

    function formatError(e) {
        if (e.message.length <= 300) return e.message
        return e.message.substring(0, 300) + '...'
    }

    useEffect(() => {
        loadFactory()
    }, [status])


    if (status != 'connected') {
        return null
    }

    return (
        <div className="box">
            {error &&
                <article className="message is-danger">
                <div className="message-header">
                  <p>Error</p>
                  <button className="delete" aria-label="delete" onClick={() => setError(null)}></button>
                </div>
                <div className="message-body">
                {formatError(error)}
                </div>
              </article>
            }
            {pending && <div className="notification is-info" style={{overflowWrap: 'anywhere'}}>
                <p>Your last request is not finished: {pending.text}. If your wallet asks for something, it is for this request.</p>
                {pending.hash && <p>Transaction: {pending.hash}</p>}
                <p>If your wallet shows that it was finished, rejected, dropped or replaced, you can stop waiting for it.</p>
                <button className="button" onClick={tracker.stop}>Stop waiting</button>
            </div>}
            {safe ? <>
                <SafeInfo safe={safe} />
                <TransactionManager safe={safe} provider={provider} setError={setError} tracker={tracker} pending={pending} />
                <button className="button is-danger is-light" onClick={() => setSafe(null)}>Disconnect from multisig</button>
            </> : (
                <div>
                    <p>No multisig connected.</p>
                    <select className="select" value={showChoice} onChange={e => setShowChoice(e.target.value)}>
                        <option value="connect">Connect to an existing multisig</option>
                        <option value="deploy">Deploy a new multisig</option>
                    </select>
                    {!safeFactory && <p>No SafeFactory deployed</p>}
                    {
                        safeFactory && showChoice == 'deploy' && <div>
                            <SafeDeployer safeFactory={safeFactory} setSafe={connectSafe} setError={setError} tracker={tracker} pending={pending} />
                        </div>
                    }
                    { ethAdapter && showChoice == 'connect' &&
                        <SafeConnector setSafe={connectSafe} setError={setError} ethAdapter={ethAdapter} />
                    }
                </div>
            )}
        </div>
    )
}