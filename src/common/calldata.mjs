import { ethers } from 'ethers'

// Escapes characters that are invisible or that reorder the text around them.
export function showText(text) {
    return String(text).replace(/[\p{C}\u2028\u2029]/gu, char => '\\u{' + char.codePointAt(0).toString(16) + '}')
}

function formatValue(param, value) {
    if (param.baseType == 'array') return '[' + value.map(item => formatValue(param.arrayChildren, item)).join(', ') + ']'
    if (param.baseType == 'tuple') return '[' + param.components.map((component, i) => formatValue(component, value[i])).join(', ') + ']'
    if (param.type == 'string') return showText(JSON.stringify(value))
    return String(value)
}

// A transaction file describes its call twice: `functionName` and `inputInfo` are text, `data` is
// what the multisig approves. Only `data` can be trusted, so everything returned here is decoded
// from it or rebuilt from the parsed function, except argument names, which must be plain identifiers.
//   verified: the file's text and `data` describe the same call
//   mismatch: they describe different calls, or `data` is malformed, so nobody should sign
//   unknown:  there is no usable description to check `data` against
export function describeCall({ data, functionName, inputInfo }) {
    const mismatch = { status: 'mismatch', args: [] }
    const unknown = { status: 'unknown', args: [] }
    if (!ethers.utils.isHexString(data)) return mismatch

    let contractInterface, fragment
    try {
        contractInterface = new ethers.utils.Interface(['function ' + functionName])
        fragment = Object.values(contractInterface.functions)[0]
    } catch {}
    if (!fragment) return unknown

    try {
        const calldata = data.toLowerCase()
        if (!calldata.startsWith(contractInterface.getSighash(fragment))) return mismatch
        if (!Array.isArray(inputInfo)) return unknown

        const fromFile = contractInterface.encodeFunctionData(fragment, inputInfo.map(input => input.value))
        const decoded = contractInterface.decodeFunctionData(fragment, calldata)
        if (fromFile !== calldata || decoded.length !== fragment.inputs.length) return mismatch

        return {
            status: 'verified',
            functionName: fragment.format(),
            args: fragment.inputs.map((input, i) => {
                const name = inputInfo[i].name
                return {
                    name: typeof name == 'string' && /^[A-Za-z_$][\w$]*$/.test(name) ? name : 'Input ' + i,
                    type: input.format(),
                    value: formatValue(input, decoded[i])
                }
            })
        }
    } catch {
        return mismatch
    }
}
