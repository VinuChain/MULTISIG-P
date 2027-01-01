import { ethers } from 'ethers'

// Escapes characters that are invisible, that look like a space or that reorder or cover the text around them.
export function showText(text) {
    return String(text).replace(/(?! )[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]|\p{M}{3,}/gu, match =>
        [...match].map(char => '\\u{' + char.codePointAt(0).toString(16) + '}').join(''))
}

// For text that only the transaction file vouches for.
export function quoteText(text, maxLength = 100) {
    const chars = [...String(text)]
    return showText(JSON.stringify(chars.slice(0, maxLength).join('') + (chars.length > maxLength ? '…' : '')))
}

// Standard functions that move funds or control. Different functions can share a selector, so a file that
// gives one of these selectors another name is refused. The argument names here are trusted.
const STANDARD_FUNCTIONS = new Map(Object.values(new ethers.utils.Interface([
    // ERC-20, ERC-721 and ERC-1155
    'function transfer(address to, uint256 amount)',
    'function transferFrom(address from, address to, uint256 amountOrTokenId)',
    'function approve(address spender, uint256 amountOrTokenId)',
    'function increaseAllowance(address spender, uint256 addedValue)',
    'function decreaseAllowance(address spender, uint256 subtractedValue)',
    'function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)',
    'function setApprovalForAll(address operator, bool approved)',
    'function safeTransferFrom(address from, address to, uint256 tokenId)',
    'function safeTransferFrom(address from, address to, uint256 tokenId, bytes data)',
    'function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)',
    'function safeBatchTransferFrom(address from, address to, uint256[] ids, uint256[] amounts, bytes data)',
    'function mint(address to, uint256 amount)',
    // Ownership and roles
    'function transferOwnership(address newOwner)',
    'function renounceOwnership()',
    'function acceptOwnership()',
    'function grantRole(bytes32 role, address account)',
    'function revokeRole(bytes32 role, address account)',
    'function renounceRole(bytes32 role, address account)',
    // Proxies
    'function upgradeTo(address newImplementation)',
    'function upgradeToAndCall(address newImplementation, bytes data)',
    'function changeAdmin(address newAdmin)',
    'function upgrade(address proxy, address implementation)',
    'function upgradeAndCall(address proxy, address implementation, bytes data)',
    'function changeProxyAdmin(address proxy, address newAdmin)',
    // The multisig itself
    'function addOwnerWithThreshold(address owner, uint256 threshold)',
    'function removeOwner(address prevOwner, address owner, uint256 threshold)',
    'function swapOwner(address prevOwner, address oldOwner, address newOwner)',
    'function changeThreshold(uint256 threshold)',
    'function enableModule(address module)',
    'function disableModule(address prevModule, address module)',
    'function setFallbackHandler(address handler)',
    'function setGuard(address guard)',
    'function approveHash(bytes32 hashToApprove)',
    'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures)',
    'function multiSend(bytes transactions)'
]).functions).map(fragment => [ethers.utils.Interface.getSighash(fragment), fragment]))

// Solidity has no empty types, empty structs or zero-length arrays. ethers accepts them and then shifts the values after them.
function isRealType(param) {
    if (param.baseType == 'array') return param.arrayLength !== 0 && isRealType(param.arrayChildren)
    if (param.baseType == 'tuple') return param.components.length > 0 && param.components.every(isRealType)
    return Boolean(param.type)
}

// Converts what a person typed, or what a transaction file holds, to the value that gets encoded.
// Arrays and tuples are typed as JSON.
export function parseInput(param, value) {
    if (param.baseType == 'array' || param.baseType == 'tuple') {
        let items = value
        if (typeof value == 'string') {
            try {
                items = JSON.parse(value)
            } catch {
                throw new Error('Write ' + param.format() + ' as a JSON list, such as ["1", "2"].')
            }
        }
        const length = param.baseType == 'tuple' ? param.components.length : param.arrayLength
        if (!Array.isArray(items) || (length >= 0 && items.length !== length)) {
            throw new Error('Wrong number of values for ' + param.format() + '.')
        }
        return items.map((item, i) => parseInput(param.baseType == 'tuple' ? param.components[i] : param.arrayChildren, item))
    }
    if (param.type == 'bool') {
        const text = String(value).trim()
        if (text != 'true' && text != 'false') throw new Error('A bool must be true or false.')
        return text == 'true'
    }
    // JSON numbers above 2^53 have already lost digits.
    if (/^u?int/.test(param.type) && Number.isSafeInteger(value)) return String(value)
    if (typeof value != 'string') throw new Error('Put the ' + param.format() + ' value in quotes.')
    return value
}

function formatValue(param, value) {
    if (param.baseType == 'array') return '[' + value.map(item => formatValue(param.arrayChildren, item)).join(', ') + ']'
    if (param.baseType == 'tuple') {
        if (value.length !== param.components.length) throw new Error('Wrong number of tuple values')
        return '[' + param.components.map((component, i) => formatValue(component, value[i])).join(', ') + ']'
    }
    return showText(param.type == 'string' ? JSON.stringify(value) : value)
}

// A transaction file describes its call twice: `functionName` and `inputInfo` are text, `data` is
// what the multisig approves. Only `data` can be trusted, so everything returned here is decoded
// from it, except `claimedName`, which is the file's own name for an argument.
//   verified: the file's text and `data` describe the same call
//   mismatch: they describe different calls, or `data` is malformed
//   unknown:  there is no usable description to check `data` against
// Only a verified call may be signed.
export function describeCall({ data, functionName, inputInfo }) {
    const mismatch = { status: 'mismatch', args: [] }
    const unknown = { status: 'unknown', args: [] }
    if (!ethers.utils.isHexString(data)) return mismatch

    let contractInterface, fragment
    try {
        contractInterface = new ethers.utils.Interface(['function ' + functionName])
        fragment = Object.values(contractInterface.functions)[0]
    } catch {}
    if (!fragment || !fragment.inputs.every(isRealType)) return unknown

    try {
        const calldata = data.toLowerCase()
        const selector = contractInterface.getSighash(fragment)
        if (!calldata.startsWith(selector)) return mismatch

        const standard = STANDARD_FUNCTIONS.get(selector)
        if (standard && standard.format() !== fragment.format()) return mismatch
        if (!Array.isArray(inputInfo)) return unknown
        if (inputInfo.length !== fragment.inputs.length) return mismatch

        // Compare before decoding: decoding calldata nobody has checked can take very long.
        const values = fragment.inputs.map((input, i) => parseInput(input, inputInfo[i].value))
        if (contractInterface.encodeFunctionData(fragment, values) !== calldata) return mismatch
        const decoded = contractInterface.decodeFunctionData(fragment, calldata)
        if (decoded.length !== fragment.inputs.length) return mismatch

        return {
            status: 'verified',
            functionName: showText(fragment.format()),
            selector,
            isStandard: Boolean(standard),
            args: fragment.inputs.map((input, i) => {
                const claimedName = inputInfo[i].name
                return {
                    label: standard ? standard.inputs[i].name : 'Argument ' + (i + 1),
                    claimedName: !standard && typeof claimedName == 'string' && /^[A-Za-z_$][\w$]{0,63}$/.test(claimedName) ? claimedName : null,
                    type: showText(input.format()),
                    value: formatValue(input, decoded[i])
                }
            })
        }
    } catch {
        return mismatch
    }
}
