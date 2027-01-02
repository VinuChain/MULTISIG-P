import { RequestError } from '@/common/snapshot.mjs'
import { useMultisigHistory } from "@/common/state"
import { useEffect, useRef, useState } from "react"

export const DEPLOY_KEY = 'deploy'
const MAX_OWNERS = 50

export default function SafeDeployer ({safeFactory, setSafe, setError, notify, tracker, pending}) {
    const [owners, setOwners] = useState([])
    const [numOwners, setNumOwners] = useState(1)
    const [threshold, setThreshold] = useState(1)
    const [newSafe, setNewSafe] = useState(null)
    const isMounted = useRef(false)

    useEffect(() => {
        isMounted.current = true
        return () => { isMounted.current = false }
    }, [])

    const { addToMultisigHistory } = useMultisigHistory()
    const safeAccountConfig = {
        // Only the owners on the screen: the list can still hold more, from before their number was lowered
        owners: Array.from({ length: numOwners || 1 }, (_, i) => owners[i] ?? ''),
        threshold: Number(threshold)
    }
    const description = 'threshold ' + safeAccountConfig.threshold + ' and the owners ' + safeAccountConfig.owners.join(', ')

    async function deploy() {
        setError(null)
        notify(null)
        try {
            let safeSdk
            const wasSent = await tracker.submit({ text: 'Deploy a multisig with ' + description, key: DEPLOY_KEY, isWanted: () => isMounted.current }, async () => {
                safeSdk = await safeFactory.deploySafe({ safeAccountConfig })
            })
            if (wasSent !== true) return // another one is running, or SafeManagement follows this one
            const address = await safeSdk.getAddress()
            setNewSafe({ safe: safeSdk, address, description })
            addToMultisigHistory(address)
            if (!isMounted.current) notify('Your new multisig is ' + address + ', with ' + description + '. You can connect to it from the history.')
        } catch (e) {
            const error = RequestError.from(e, 'Deploy a multisig with ' + description)
            notify(error)
            explainExisting(error)
        }
    }

    // The same owners in the same order with the same threshold always get the same address, so that a deployment
    // cannot happen twice by mistake. The node's error for a second one does not say that.
    async function explainExisting(error) {
        try {
            const address = await safeFactory.predictSafeAddress(safeAccountConfig)
            if (!await safeFactory.getEthAdapter().isContractDeployed(address)) return
            notify(new RequestError('There is already a multisig that was deployed with ' + description + ': ' + address +
                '. You can connect to it.' + (safeAccountConfig.owners.length > 1 ?
                ' For another one with the same owners and threshold, enter the owners in a different order.' : '')), error)
        } catch (e) {
            console.log(e) // for example an invalid owner, which the first error has named
        }
    }

    const isThresholdValid = Number.isInteger(safeAccountConfig.threshold) && safeAccountConfig.threshold >= 1 &&
        safeAccountConfig.threshold <= safeAccountConfig.owners.length

    return (
        <div className="box">
            <h2>Multisig Deployer</h2>
            <p>Deploy a new multisig</p>

            <label htmlFor="numOwners">Number of owners (at most {MAX_OWNERS})</label>
            <input className="input" type="number" min={1} max={MAX_OWNERS} id="numOwners" disabled={Boolean(pending)} value={numOwners || ''} onChange={e => setNumOwners(Math.min(MAX_OWNERS, Math.max(1, parseInt(e.target.value))))} />

            <label htmlFor="threshold">Threshold</label>
            <input className="input" type="number" min={1} id="threshold" disabled={Boolean(pending)} value={threshold} onChange={e => setThreshold(e.target.value)} />
            {!isThresholdValid && <p>The threshold must be a whole number from 1 to the number of owners.</p>}

            {
                [...Array(numOwners || 1).keys()].map(i => (
                    <div key={i}>
                        <label htmlFor={`owner${i}`}>Owner {i + 1}</label>
                        <input className="input" type="text" id={`owner${i}`} disabled={Boolean(pending)} value={owners[i] ?? ''} onChange={e => {
                            const newOwners = [...owners]
                            newOwners[i] = e.target.value
                            setOwners(newOwners)
                        }} />
                    </div>
                ))
            }

            {newSafe?.description !== description && <button className="button" disabled={Boolean(pending) || !isThresholdValid} onClick={deploy}>Deploy</button>}
            { newSafe && (<>
                {/* The fields can be different by now */}
                <p style={{overflowWrap: 'anywhere'}}>Multisig {newSafe.address} deployed, with {newSafe.description}.</p>
                <button className="button is-primary" onClick={() => setSafe(newSafe.safe)}>Connect to deployed multisig</button>
            </>)}
        </div>
    )
}