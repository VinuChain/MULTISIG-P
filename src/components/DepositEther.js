import { useState } from "react"

import { createSubmitter } from "@/common/snapshot.mjs"

const ethers = require('ethers')

export default function DepositEther ({ safe, provider, setSuccess, setError }) {
    const [value, setValue] = useState('0')
    const [loading, setLoading] = useState(false)

    const [submit] = useState(createSubmitter)

    async function deposit () {
        setLoading(true)
        try {
            const signer = provider.getSigner()
            const safeAddress = await safe.getAddress()
            const wasSent = await submit(async () => ({
                transactionResponse: await signer.sendTransaction({
                    to: safeAddress,
                    value: ethers.utils.parseEther(value)
                })
            }))
            if (wasSent) setSuccess(true)
        } catch (e) {
            // The user may be looking at something else by now
            setError(new Error('Deposit failed: ' + e.message))
        }
        setLoading(false)
    }

    return (
        <div className="box content">
            <h4>Deposit Ether</h4>
            <p>Send Ether to this address to deposit it into the multisig.</p>
            <label className="label">Value (VC)</label>
            <input className="input" value={value} onChange={e => setValue(e.target.value)} type="text" id="value" />
            <button className="button is-primary" disabled={loading} onClick={deposit}>Deposit</button>
            
        </div>
    )

}