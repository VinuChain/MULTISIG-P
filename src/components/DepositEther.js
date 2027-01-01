import { useState } from "react"

const ethers = require('ethers')

export default function DepositEther ({ safe, provider, submit, setSuccess, setError }) {
    const [value, setValue] = useState('0')
    const [loading, setLoading] = useState(false)


    async function deposit () {
        setLoading(true)
        setSuccess(false)
        setError(null)
        try {
            const signer = provider.getSigner()
            const safeAddress = await safe.getAddress()
            const wasSent = await submit(async () => ({
                transactionResponse: await signer.sendTransaction({
                    to: safeAddress,
                    value: ethers.utils.parseEther(value)
                })
            }))
            if (!wasSent) throw new Error('your last deposit is still waiting.')
            setSuccess(true)
        } catch (e) {
            // The user may be looking at something else by now
            setError(new Error((e.isTimeout ? 'The deposit is not confirmed yet, and can still arrive. ' : 'Deposit failed: ') + e.message))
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