const ethers = require("ethers")
import { providers } from 'ethers'

import { useMetaMask } from "metamask-react"

import Safe, { EthersAdapter, SafeFactory, SafeAccountConfig } from '@safe-global/protocol-kit'
import { useEffect, useRef, useState } from 'react'
import SafeDeployer, { DEPLOY_KEY } from './SafeDeployer'
import SafeConnector from './SafeConnector'
import SafeInfo from './SafeInfo'
import TransactionManager from './TransactionManager'

import config from "../config.json"
import { RequestError, createTracker, getDeployedAddress, getReason } from '@/common/snapshot.mjs'
import { useMultisigHistory } from '@/common/state'

const REQUESTS_KEY = 'wallet-requests'

// Also survives a reload, for example after a change of account
function saveRequests(requests) {
    try {
        if (requests.pending || requests.stopped.length > 0) sessionStorage.setItem(REQUESTS_KEY, JSON.stringify(requests))
        else sessionStorage.removeItem(REQUESTS_KEY)
    } catch (e) {
        console.log(e)
    }
}

function loadRequests() {
    const isRequest = request => typeof request?.id == 'string' && typeof request.text == 'string'
    try {
        const { pending, stopped } = JSON.parse(sessionStorage.getItem(REQUESTS_KEY))
        return { pending: isRequest(pending) ? pending : null, stopped: stopped.filter(isRequest) }
    } catch {
        return { pending: null, stopped: [] }
    }
}

// Outside the component, which starts again when the network or the connection changes. A second tracker would
// allow a second submission, and the result of a request must still be shown if the screen has started again.
let onChange = () => {}
let shared = { pending: null, stopped: [], notices: [], error: null }
let isLoaded = false

function update(changes) {
    shared = { ...shared, ...changes }
    onChange(shared)
}

const tracker = createTracker((pending, stopped) => {
    saveRequests({ pending, stopped })
    update({ pending, stopped })
})

const setError = error => update({ error })

// Every result is kept until the next request starts, because an older request can end while another is pending
// `result` is a text, or a RequestError
// With `after`: only while that earlier result is still shown
function notify(result, after) {
    if (after && !shared.notices.includes(after)) return
    update({ notices: result ? [...shared.notices, result] : [] })
}

export default function SafeManagement() {
    const { status, connect, account, chainId, ethereum } = useMetaMask()
    const [safeFactory, setSafeFactory] = useState(null)
    const [provider, setProvider] = useState(null)
    const [safe, setSafe] = useState(null)
    const [ethAdapter, setEthAdapter] = useState(null)
    const [loadError, setLoadError] = useState(null)
    const [showChoice, setShowChoice] = useState('connect')
    const [{ pending, stopped, notices, error }, setShared] = useState(shared)
    const { addToMultisigHistory } = useMultisigHistory()
    const addToHistory = useRef(null)

    addToHistory.current = addToMultisigHistory

    useEffect(() => {
        onChange = setShared
        setShared(shared)
        if (!isLoaded) tracker.restore(loadRequests())
        isLoaded = true
        return () => { onChange = () => {} }
    }, [])

    const unsent = stopped.filter(({ hash }) => !hash)
    const sent = stopped.filter(({ hash }) => hash)
    const failures = notices.filter(result => result instanceof RequestError)
    const successes = notices.filter(result => !failures.includes(result))

    // Nothing else waits for a request from before a reload, or one that the node could not confirm
    const restoredHash = pending?.isRestored ? pending.hash : null
    const restoredId = pending?.id
    const restoredText = pending?.text
    const restoredKey = pending?.key
    useEffect(() => {
        if (!provider || !restoredHash) return
        let isActive = true
        const timer = setInterval(async () => {
            try {
                const receipt = await provider.getTransactionReceipt(restoredHash)
                // An earlier check has reported it, or the user stopped waiting
                if (!receipt || !isActive) return
                isActive = false
                tracker.finish(restoredId)
                if (receipt.status === 0) {
                    notify(new RequestError('Your last request failed. Transaction: ' + restoredHash + '. Request: ' + restoredText))
                    return
                }
                const address = restoredKey === DEPLOY_KEY ? getDeployedAddress(receipt) : null
                if (address) addToHistory.current(address)
                notify('Your last request was mined: ' + restoredText + '. Transaction: ' + restoredHash +
                    (address ? '. Your new multisig is ' + address + '. You can connect to it from the history.' : ''))
            } catch (e) {
                console.log(e)
            }
        }, 5000)
        return () => {
            isActive = false
            clearInterval(timer)
        }
    }, [provider, restoredHash, restoredId, restoredText, restoredKey])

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
            setLoadError(e)
        }
    }

    const shownError = error ?? loadError

    useEffect(() => {
        loadFactory()
    }, [status])


    if (status != 'connected') {
        return null
    }

    return (
        <div className="box">
            {shownError &&
                <article key={error ? 'request' : 'load'} className="message is-danger">
                <div className="message-header">
                  <p>Error</p>
                  <button className="delete" aria-label="delete" onClick={e => { if (e.detail < 2) error ? setError(null) : setLoadError(null) }}></button>
                </div>
                <div className="message-body" style={{overflowWrap: 'anywhere'}}>
                {getReason(shownError)}
                </div>
              </article>
            }
            {/* The key gives the next request another button, so that a held Enter key cannot stop it too */}
            {pending && <div key={pending.id} className="notification is-info" style={{overflowWrap: 'anywhere'}}>
                <p>Your last request is not finished: {pending.text}.{unsent.length == 0 && ' If your wallet asks for something, it is for this request.'}</p>
                {pending.hash && <p>Transaction: {pending.hash}</p>}
                {pending.hash && pending.isRestored && <p>It was sent, but it is not confirmed yet. This page keeps checking. If you changed its fee, look for the new transaction in your wallet before you send it again.</p>}
                <p>If your wallet shows that it was finished, rejected, dropped or replaced, you can stop waiting for it.</p>
                {/* The second click of a double click could stop the next one */}
                <button className="button" onClick={e => { if (e.detail < 2) tracker.stop(pending.id) }}>Stop waiting</button>
            </div>}
            {unsent.length > 0 && <div className="notification is-warning" style={{overflowWrap: 'anywhere'}}>
                <p>Your wallet may still show requests that you stopped waiting for. Reject them there, and check what you confirm:</p>
                <ul>{unsent.map(({ id, text, isRestored }) => <li key={id}>
                    {text} {isRestored && <button className="button is-small" onClick={e => { if (e.detail < 2) tracker.forget(id) }}>My wallet no longer shows it</button>}
                </li>)}</ul>
            </div>}
            {sent.length > 0 && <div className="notification is-info" style={{overflowWrap: 'anywhere'}}>
                <p>You confirmed these in your wallet after you stopped waiting for them, so they were sent. This page follows them when your last request is finished:</p>
                <ul>{sent.map(({ id, text, hash }) => <li key={id}>{text}. Transaction: {hash}</li>)}</ul>
            </div>}
            {[failures, successes].map((results, i) => results.length > 0 && <div key={i} className={'notification ' + (i == 0 ? 'is-danger' : 'is-success')} style={{overflowWrap: 'anywhere'}}>
                <button className="delete" aria-label="delete" onClick={e => { if (e.detail < 2) update({ notices: shared.notices.filter(result => !results.includes(result)) }) }}></button>
                {results.map((result, j) => <p key={j}>{result.message ?? result}</p>)}
            </div>)}
            {safe ? <>
                <SafeInfo safe={safe} />
                <TransactionManager notify={notify} safe={safe} provider={provider} setError={setError} tracker={tracker} pending={pending} />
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
                            <SafeDeployer notify={notify} safeFactory={safeFactory} setSafe={connectSafe} setError={setError} tracker={tracker} pending={pending} />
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