import { ethers } from 'ethers'

// Escapes characters that are invisible, that look like a space or that reorder or cover the text around them.
// Runs of spaces are escaped too, because they could push text to a new line that looks like one of ours.
// The characters given by number are drawn as a blank, although Unicode does not say so.
export function showText(text) {
    return String(text).replace(/(?! )[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\u{1D159}\u{13441}]|\p{M}{3,}| {2,}/gu, match =>
        [...match].map(char => '\\u{' + char.codePointAt(0).toString(16) + '}').join(''))
}

// For text that only the transaction file vouches for.
export function quoteText(text, maxLength = 100) {
    const chars = [...String(text)]
    return showText(JSON.stringify(chars.slice(0, maxLength).join('') + (chars.length > maxLength ? '…' : '')))
}

// Well-known functions that move funds or control, and the ones that manage VinuSwap. Different functions can share a selector, so a file that
// gives one of these selectors another name is refused. The argument names here are trusted, so they must fit every contract that has
// the function.
export const STANDARD_FUNCTIONS = new Map(Object.values(new ethers.utils.Interface([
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
    'function mint(address to, uint256 amountOrTokenId)',
    'function burn(uint256 amountOrTokenId)',
    'function burnFrom(address from, uint256 amount)',
    'function permit(address holder, address spender, uint256 nonce, uint256 expiry, bool allowed, uint8 v, bytes32 r, bytes32 s)',
    'function approveAndCall(address spender, uint256 amount, bytes data)',
    'function transferAndCall(address to, uint256 amount, bytes data)',
    // Wrapped tokens and vaults
    'function deposit()',
    'function withdraw()',
    'function withdraw(uint256 amountOrId)',
    'function withdraw(address tokenOrRecipient, uint256 amount)',
    'function withdrawTo(address to, uint256 amount)',
    'function emergencyWithdraw()',
    'function emergencyWithdraw(uint256 amountOrId)',
    'function deposit(uint256 assetsOrId, address receiver)',
    'function withdraw(uint256 assets, address receiver, address owner)',
    'function redeem(uint256 shares, address receiver, address owner)',
    'function deposit(uint256 amountOrId)',
    'function mint(uint256 amountOrId)',
    'function mint(uint256 shares, address receiver)',
    'function withdraw(address tokenOrRecipient, uint256 amount, address tokenOrRecipient2)',
    'function approve(address token, address spender, uint160 amount, uint48 expiration)',
    'function delegate(address delegatee)',
    // Staking
    'function delegate(uint256 toValidatorID)',
    'function undelegate(uint256 toValidatorID, uint256 amount)',
    'function withdraw(uint256 firstValue, uint256 secondValue)',
    'function claimRewards(uint256 validatorOrId)',
    'function restakeRewards(uint256 toValidatorID)',
    'function lockStake(uint256 toValidatorID, uint256 lockupDuration, uint256 amount)',
    'function unlockStake(uint256 toValidatorID, uint256 amount)',
    'function stake()',
    'function stake(uint256 amountOrId)',
    'function unstake(uint256 amountOrId)',
    // Ownership and roles
    'function initialize(address ownerOrOther)',
    'function setRoleAdmin(bytes32 role, bytes32 adminRole)',
    'function rollbackDefaultAdminDelay()',
    'function transferOwnership(address newOwner)',
    'function renounceOwnership()',
    'function acceptOwnership()',
    'function transferOwnership(address newOwner, bool direct, bool renounce)',
    'function setOwner(address newOwner)',
    'function setPendingOwner(address newOwner)',
    'function setAdmin(address newAdmin)',
    'function setPendingAdmin(address newAdmin)',
    'function acceptAdmin()',
    'function setGovernance(address newGovernance)',
    'function setMinter(address newMinter)',
    'function setOperator(address newOperator)',
    'function beginDefaultAdminTransfer(address newAdmin)',
    'function cancelDefaultAdminTransfer()',
    'function acceptDefaultAdminTransfer()',
    'function changeDefaultAdminDelay(uint48 newDelay)',
    'function pause()',
    'function unpause()',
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
    'function diamondCut(tuple(address facet, uint8 action, bytes4[] selectors)[] cuts, address init, bytes data)',
    // Contracts that pass calls on
    'function execute(address to, uint256 value, bytes data)',
    'function execute(address to, uint256 value, bytes data, uint8 operation)',
    'function execute(address to, uint256 value, bytes data, bytes32 predecessor, bytes32 salt)',
    'function executeBatch(address[] to, uint256[] values, bytes[] data, bytes32 predecessor, bytes32 salt)',
    'function schedule(address to, uint256 value, bytes data, bytes32 predecessor, bytes32 salt, uint256 delay)',
    'function scheduleBatch(address[] to, uint256[] values, bytes[] data, bytes32 predecessor, bytes32 salt, uint256 delay)',
    'function executeBatch(address[] to, uint256[] values, bytes[] data)',
    'function aggregate(tuple(address to, bytes data)[] calls)',
    'function aggregate3(tuple(address to, bool allowFailure, bytes data)[] calls)',
    'function aggregate3Value(tuple(address to, bool allowFailure, uint256 value, bytes data)[] calls)',
    'function multicall(bytes32 previousBlockhash, bytes[] data)',
    'function cancel(bytes32 id)',
    'function updateDelay(uint256 newDelay)',
    'function multicall(bytes[] data)',
    'function multicall(uint256 deadline, bytes[] data)',
    // VinuSwap management
    'function enableFeeAmount(uint24 fee, int24 tickSpacing)',
    'function setDefaultFeeManager(address newFeeManager)',
    'function setDefaultFeeManager(address factory, address newFeeManager)',
    'function setDefaultTickSpacing(address factory, uint24 fee, int24 tickSpacing)',
    'function setFeeManagerOverride(address pool, address newFeeManager)',
    'function setFeeProtocol(uint8 feeProtocol0, uint8 feeProtocol1)',
    'function setFeeProtocol(address pool, uint8 feeProtocol0, uint8 feeProtocol1)',
    'function transferFactoryOwnership(address factory, address newOwner)',
    'function collectProtocol(address recipient, uint128 amount0, uint128 amount1)',
    'function collectProtocolFees(address pool, uint128 amount0, uint128 amount1)',
    // The multisig itself
    'function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)',
    'function execTransactionFromModule(address to, uint256 value, bytes data, uint8 operation)',
    'function execTransactionFromModuleReturnData(address to, uint256 value, bytes data, uint8 operation)',
    'function addOwnerWithThreshold(address owner, uint256 threshold)',
    'function removeOwner(address prevOwner, address owner, uint256 threshold)',
    'function swapOwner(address prevOwner, address oldOwner, address newOwner)',
    'function changeThreshold(uint256 threshold)',
    'function enableModule(address module)',
    'function disableModule(address prevModule, address module)',
    'function setFallbackHandler(address handler)',
    'function setGuard(address guard)',
    'function setModuleGuard(address moduleGuard)',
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

// JSON.parse would round large and fractional numbers, so whole numbers become { number: '…' } and others are refused.
function parseList(text) {
    JSON.parse(text, (_, item) => {
        if (item && typeof item == 'object' && !Array.isArray(item)) throw new Error('Not a list')
        return item
    })
    return JSON.parse(text.replace(/"(?:[^"\\]|\\.)*"|-?\d[\d.eE+-]*/g, token => {
        if (token[0] == '"') return token
        if (!/^-?\d+$/.test(token)) throw new Error('Not a whole number')
        return '{"number":"' + token + '"}'
    }))
}

export const MAX_NUMBER_LENGTH = 80

// The value as text for a transaction file. Earlier versions of this page show it as it is, and a list or a
// bool would lose its meaning there.
export function formatInput(value) {
    return typeof value == 'string' ? value : JSON.stringify(value)
}

// Converts what a person typed, or what a transaction file holds, to the value that gets encoded.
// Arrays and tuples are typed as JSON.
export function parseInput(param, value) {
    if (param.baseType == 'array' || param.baseType == 'tuple') {
        let items = value
        if (typeof value == 'string') {
            try {
                items = parseList(value)
            } catch {
                throw new Error('Write ' + param.format() + ' as a JSON list of whole numbers or quoted texts, such as [1, 2] or ["a", "b"].')
            }
        }
        const length = param.baseType == 'tuple' ? param.components.length : param.arrayLength
        if (!Array.isArray(items) || (length >= 0 && items.length !== length)) {
            throw new Error('Wrong number of values for ' + param.format() + '.')
        }
        return items.map((item, i) => parseInput(param.baseType == 'tuple' ? param.components[i] : param.arrayChildren, item))
    }
    if (param.type == 'bool') {
        const text = typeof value == 'boolean' ? String(value) : typeof value == 'string' ? value.trim() : ''
        if (text != 'true' && text != 'false') throw new Error('A bool must be true or false.')
        return text == 'true'
    }
    if (/^u?int/.test(param.type)) {
        if (Number.isSafeInteger(value)) return String(value)
        if (typeof value?.number == 'string') value = value.number
        // A uint256 has at most 78 digits, and converting very long ones takes seconds
        if (value?.length > MAX_NUMBER_LENGTH) throw new Error('This number is too long for ' + param.format() + '.')
    }
    if (typeof value != 'string') throw new Error('Put the ' + param.format() + ' value in quotes.')
    return value
}

// What the page can lay out quickly, in characters
export const MAX_SHOWN_TEXT = 1000000

const shownTypes = new WeakMap()
function showType(param) {
    if (!shownTypes.has(param)) {
        const type = param.format()
        shownTypes.set(param, showText(type.length > 100 ? type.slice(0, 100) + '…' : type))
    }
    return shownTypes.get(param)
}

const OPERATIONS = { 0: ' (call)', 1: ' (delegatecall: the called code gets full control)' }

// Returns one line for each simple value, so that text from one value cannot pass for another one.
// The parts of an array or tuple are numbered: "Argument 1.2" is the second part of argument 1.
function listValues(param, label, value, isTrusted) {
    const type = showType(param)
    if (param.baseType == 'array' || param.baseType == 'tuple') {
        const parts = param.baseType == 'tuple' ? param.components : value.map(() => param.arrayChildren)
        if (value.length !== parts.length) throw new Error('Wrong number of tuple values')
        if (parts.length == 0) return [{ label, type, value: 'empty list', isRaw: false }]
        return parts.flatMap((part, i) => listValues(part, label + '.' + (i + 1), value[i], isTrusted))
    }
    const text = showText(param.type == 'string' ? JSON.stringify(value) : value)
    return [{
        label,
        type,
        value: text + (isTrusted && label == 'operation' ? OPERATIONS[text] ?? '' : ''),
        isRaw: param.type == 'bytes' && value != '0x'
    }]
}

// The call data has at least this many words of 32 bytes for a value. A tuple or a list of fixed length takes
// no space of its own, only its parts do. An empty list takes at least one word, for its length.
function countWords(value) {
    return Array.isArray(value) && value.length > 0 ? value.reduce((sum, item) => sum + countWords(item), 0) : 1
}

// Far more than any real function has, and longer ones take seconds to read
const MAX_FUNCTION_LENGTH = 20000
const MAX_TYPE_DEPTH = 20

// Far deeper than any real function too, and very deep ones overflow the stack
function isTooDeep(functionName) {
    let depth = -1 // the list of arguments itself
    for (const char of functionName) {
        if (char == '(' && ++depth > MAX_TYPE_DEPTH) return true
        if (char == ')') depth--
    }
    return new RegExp('(\\[\\d*\\]){' + (MAX_TYPE_DEPTH + 1) + '}').test(functionName)
}

// A transaction file describes its call twice: `functionName` and `inputInfo` are text, `data` is
// what the multisig approves. Only `data` can be trusted, so everything returned here is decoded
// from it, except `claimedName`, which is the file's own name for an argument.
//   verified: the file's text and `data` describe the same call
//   mismatch: they describe different calls, or `data` is malformed
//   unknown:  there is no usable description to check `data` against
//   large:    it is too long to show
// Only a verified call may be signed.
export function describeCall({ data, functionName, inputInfo }) {
    const mismatch = { status: 'mismatch', args: [] }
    const unknown = { status: 'unknown', args: [] }
    if (!ethers.utils.isHexString(data)) return mismatch

    // The form that the builder writes. Anything else can take long to read, or hide text behind the function.
    if (typeof functionName != 'string' || functionName.length > MAX_FUNCTION_LENGTH || !/^[\w$]+\([^\s]*\)$/.test(functionName) || isTooDeep(functionName)) return unknown

    let contractInterface, fragment
    try {
        contractInterface = new ethers.utils.Interface(['function ' + functionName])
        fragment = Object.values(contractInterface.functions)[0]
        if (fragment.format() !== functionName || !fragment.inputs.every(isRealType)) return unknown
    } catch {
        return unknown
    }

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
        if (values.length > 0 && countWords(values) * 64 > calldata.length) return mismatch
        if (contractInterface.encodeFunctionData(fragment, values) !== calldata) return mismatch
        const decoded = contractInterface.decodeFunctionData(fragment, calldata)
        if (decoded.length !== fragment.inputs.length) return mismatch

        const shownName = showText(fragment.format())
        const args = fragment.inputs.flatMap((input, i) => {
            const { name } = inputInfo[i]
            const claimedName = !standard && typeof name == 'string' && /^[A-Za-z_$][\w$]{0,63}$/.test(name) ? name : null
            const label = standard ? standard.inputs[i].name : 'Argument ' + (i + 1)
            return listValues(input, label, decoded[i], Boolean(standard)).map(line => ({ ...line, claimedName }))
        })
        const length = args.reduce((sum, { label, type, value }) => sum + label.length + type.length + value.length, shownName.length)
        if (length > MAX_SHOWN_TEXT) return { status: 'large', args: [] }

        return { status: 'verified', functionName: shownName, selector, isStandard: Boolean(standard), args }
    } catch {
        return mismatch
    }
}
