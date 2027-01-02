import Safe from '@safe-global/protocol-kit'

import { useEffect, useRef, useState } from 'react'

import config from "../config.json"

import { useMultisigHistory } from '@/common/state'

export default function SafeConnector ({ ethAdapter, setSafe, setError}) {
    const [safeAddress, setSafeAddress] = useState('')
    const lastRequest = useRef(0)
    const { multisigHistory, isHistoryDamaged, addToMultisigHistory, removeFromMultisigHistory } = useMultisigHistory()

    // Leaving this screen drops a connection that is not ready yet
    useEffect(() => () => { lastRequest.current++ }, [])

    async function connect(addressOverride) {
        const request = ++lastRequest.current
        try {
            const address = addressOverride || safeAddress
            const safe = await Safe.create({ ethAdapter, safeAddress: address, contractNetworks : config.safeConfig })
            // The user has chosen another one in the meantime
            if (request !== lastRequest.current) return
            setSafe(safe)
            setError(null)
            addToMultisigHistory(address)
        } catch (e) {
            if (request === lastRequest.current) setError(e)
        }
    }

    return (
        <div>
            <label htmlFor="safeAddress">Multisig address</label>
            <input className="input" type="text" id="safeAddress" value={safeAddress} onChange={e => setSafeAddress(e.target.value)} />

            <button className="button" onClick={() => connect(null)}>Connect</button>

            {isHistoryDamaged && <p className="notification is-warning">Some or all earlier multisigs could not be read, and are not shown here.</p>}
            {/* The second click of a double click on Remove could remove the next one, and with the index as the key, a held Enter key too */}
            {multisigHistory.length > 0 && <>
                <p>Or select from history:</p>
                <div>
                    {multisigHistory.map(address => {
                        return <span key={address}>
                            <p style={{verticalAlign: 'center'}}>{address.toString()}</p>
                            <button className="button is-success" onClick={() => connect(address)}>Connect</button>
                            <button className="button is-warning" onClick={e => { if (e.detail < 2) removeFromMultisigHistory(address) }}>Remove</button> </span>
                    })}
                </div>
            </>
            }
        </div>
    )
}