import { useMultisigHistory } from "@/common/state"
import { useEffect, useRef, useState } from "react"

export const DEPLOY_KEY = 'deploy'
const MAX_OWNERS = 50

export default function SafeDeployer ({safeFactory, setSafe, setError, tracker, pending}) {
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
    async function deploy() {
        setError(null)
        const safeAccountConfig = {
            // Only the owners on the screen: the list can still hold more, from before their number was lowered
            owners: Array.from({ length: numOwners || 1 }, (_, i) => owners[i] ?? ''),
            threshold: Number(threshold)
        }
        const text = 'Deploy a multisig with threshold ' + safeAccountConfig.threshold + ' and the owners ' + safeAccountConfig.owners.join(', ')

        try {
            let safeSdk
            const wasSent = await tracker.submit({ text, key: DEPLOY_KEY, isWanted: () => isMounted.current }, async () => {
                safeSdk = await safeFactory.deploySafe({ safeAccountConfig })
            })
            if (wasSent !== true) return // another one is running, or SafeManagement follows this one
            setNewSafe(safeSdk)
            addToMultisigHistory(await safeSdk.getAddress())
        } catch (e) {
            setError(isMounted.current ? e : new Error('Deploy a multisig: ' + (e?.message ?? e)))
        }
    }

    useEffect(() => {
        if (threshold > numOwners) {
            setThreshold(numOwners)
        } else if (threshold == 0) {
            setThreshold(1)
        }
    })

    return (
        <div className="box">
            <h2>Multisig Deployer</h2>
            <p>Deploy a new multisig</p>

            <label htmlFor="numOwners">Number of owners</label>
            <input className="input" type="number" min={1} max={MAX_OWNERS} id="numOwners" disabled={Boolean(pending)} value={numOwners || ''} onChange={e => setNumOwners(Math.min(MAX_OWNERS, Math.max(1, parseInt(e.target.value))))} />

            <label htmlFor="threshold">Threshold</label>
            <input className="input" type="number" min={1} id="threshold" disabled={Boolean(pending)} value={threshold} onChange={e => setThreshold(e.target.value)} />

            {
                [...Array(numOwners || 1).keys()].map(i => (
                    <div key={i}>
                        <label htmlFor={`owner${i}`}>Owner {i + 1}</label>
                        <input className="input" type="text" id={`owner${i}`} disabled={Boolean(pending)} value={owners[i]} onChange={e => {
                            const newOwners = [...owners]
                            newOwners[i] = e.target.value
                            setOwners(newOwners)
                        }} />
                    </div>
                ))
            }

            {!newSafe && <button className="button" disabled={Boolean(pending)} onClick={deploy}>Deploy</button>}
            { newSafe && (<>
                <p>Multisig deployed.</p>
                <button className="button is-primary" onClick={() => setSafe(newSafe)}>Connect to deployed multisig</button>
            </>)}
        </div>
    )
}