import { RequestError } from '@/common/snapshot.mjs'
import { useEffect, useRef, useState } from "react"

const ethers = require('ethers')

export default function DepositEther ({ safe, provider, tracker, pending, notify, setError }) {
    const [value, setValue] = useState('0')
    const isMounted = useRef(false)

    useEffect(() => {
        isMounted.current = true
        return () => { isMounted.current = false }
    }, [])

    async function deposit () {
        setError(null)
        notify(null)
        try {
            const signer = provider.getSigner()
            const safeAddress = await safe.getAddress()
            const text = 'Deposit ' + value + ' VC to multisig ' + safeAddress
            const wasSent = await tracker.submit({ text, isWanted: () => isMounted.current }, async () => ({
                transactionResponse: await signer.sendTransaction({
                    to: safeAddress,
                    value: ethers.utils.parseEther(value)
                })
            }))
            if (wasSent === true) notify('Your request was mined: ' + text)
        } catch (e) {
            // The user may be looking at something else by now
            setError(RequestError.from(e, 'Deposit ' + value + ' VC'))
        }
    }

    return (
        <div className="box content">
            <h4>Deposit Ether</h4>
            <p>Send Ether to this address to deposit it into the multisig.</p>
            <label className="label">Value (VC)</label>
            <input className="input" value={value} onChange={e => setValue(e.target.value)} type="text" id="value" />
            <button className="button is-primary" disabled={Boolean(pending)} onClick={deposit}>Deposit</button>
            
        </div>
    )

}