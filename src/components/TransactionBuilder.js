import { useEffect, useState } from "react"

import { parseInput } from "@/common/calldata.mjs"

const ethers = require('ethers')

import config from "@/config"

export default function TransactionBuilder ( { contract, setTransaction, safe, setError } ) {
    const [chosenFunction, setChosenFunction] = useState('')
    const [value, setValue] = useState('0')
    const [inputs, setInputs] = useState([])
    const [transactionName, setTransactionName] = useState('')

    const functions = contract?.interface?.functions || {}
    const choices = Object.keys(functions).filter(f => functions[f].stateMutability == 'nonpayable' || functions[f].stateMutability == 'payable')

    useEffect(() => {
        if (!chosenFunction && choices.length > 0) {
            setChosenFunction(choices[0])
        }
    }, [contract])

    useEffect(() => {
        if (inputs && contract.interface.functions[chosenFunction]) {
            setInputs(Array(contract.interface.functions[chosenFunction].inputs.length).fill(''))
        } else {
            setInputs([])
        }
    }, [chosenFunction])
    
    function updateInput(i, value) {
        const newInputs = [...inputs]
        newInputs[i] = value
        setInputs(newInputs)
    }

    async function buildTransaction() {
        try {
            const { inputs: params } = functions[chosenFunction]
            const values = params.map((input, i) => parseInput(input, inputs[i]))
            const nonce = await safe.getNonce()

            await setTransaction({
                to : contract.address,
                value : ethers.utils.parseEther(value),
                inputInfo : params.map(({ name, type }, i) => ({ name, type, value: values[i] })),
                functionName : chosenFunction,
                nonce,
                data: contract.interface.encodeFunctionData(chosenFunction, values),
                name : transactionName || (chosenFunction + '_' + nonce),
                type : 'contract',
                safeAddress: await safe.getAddress(),
                version : config.schemaVersion
            })
        } catch (e) {
            setError(e)
        }
    }

    return (
        <div>
            <p className="is-success">ABI loaded successfully. Choose the function to call.</p>
            
            <p className="is-warning">Note: All numerical values (except transaction value) must be inserted in integer format! Write arrays and tuples as JSON lists, such as [1, 2] or [&quot;a&quot;, &quot;b&quot;].</p>
            <select className="select" onChange={e => setChosenFunction(e.target.value)} value={chosenFunction}>
                {choices.map(funcName => <option key={funcName} value={funcName}>{funcName}</option>)}
            </select>
            {choices.length == 0 && <p>This contract has no function that can be called.</p>}
            {chosenFunction && <div>
                <div className="box">
                    {functions[chosenFunction].inputs.map((input, i) =>
                        <div key={i}>
                            <label htmlFor={input.name || 'input' + i}>{(input.name || 'Input ' + i) + ' (' + input?.type + ') '}</label>
                            <input className="input" type="text" value={inputs[i] ?? ''} onChange={e => updateInput(i, e.target.value)}/>
                        </div>
                    )}
                </div>
                <label htmlFor="value">Tokens to be sent with the transaction (VC)</label>
                <input id="value" className="input" type="text" value={value} onChange={e => setValue(e.target.value)} />
                <label htmlFor="transactionName">Transaction Name (will not be saved on-chain)</label>
                <input id="transactionName" className="input" type="text" value={transactionName} onChange={e => setTransactionName(e.target.value)} />
                <button className="button is-primary" onClick={buildTransaction}>Build Transaction</button>
            </div>}
        </div>
    )
}