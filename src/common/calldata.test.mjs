import test from 'node:test'
import assert from 'node:assert/strict'
import { ethers } from 'ethers'
import { MAX_SHOWN_TEXT, STANDARD_FUNCTIONS, describeCall, formatInput, parseInput, quoteText, showText } from './calldata.mjs'

const ALICE = '0x00000000000000000000000000000000000a11ce'
const MALLORY = '0x0000000000000000000000000000000000000bad'

// Same shape as TransactionBuilder.js writes, after a trip through a JSON file.
function build(signature, values) {
    const contractInterface = new ethers.utils.Interface(['function ' + signature])
    const [functionName, fragment] = Object.entries(contractInterface.functions)[0]
    return JSON.parse(JSON.stringify({
        functionName,
        inputInfo: fragment.inputs.map((input, i) => ({ name: input.name, type: input.type, value: values[i] })),
        data: contractInterface.encodeFunctionData(functionName, values)
    }))
}

test('an honest file is verified and shows the decoded arguments', () => {
    const call = describeCall(build('transfer(address to, uint256 amount)', [ALICE.toLowerCase(), '1000']))
    assert.deepEqual(call, {
        status: 'verified',
        functionName: 'transfer(address,uint256)',
        selector: '0xa9059cbb',
        isStandard: true,
        args: [
            { label: 'to', claimedName: null, type: 'address', value: ethers.utils.getAddress(ALICE), isRaw: false },
            { label: 'amount', claimedName: null, type: 'uint256', value: '1000', isRaw: false }
        ]
    })
})

test('honest files with other argument types are verified', () => {
    for (const [signature, values, shown] of [
        ['pause()', [], []],
        ['setName(string name)', ['a "b"'], ['"a \\"b\\""']],
        ['setFlag(bool on)', [true], ['true']],
        ['run(bytes payload)', ['0xABCD'], ['0xabcd']],
        ['setNames(string[] names)', [[ALICE, 'a\u202eb']], ['"' + ALICE + '"', '"a\\u{202e}b"']],
        ['batch(uint256[] ids)', [['1', '2']], ['1', '2']],
        ['set((uint256 id, address who) item)', [['7', MALLORY]], ['7', ethers.utils.getAddress(MALLORY)]]
    ]) {
        const call = describeCall(build(signature, values))
        assert.equal(call.status, 'verified', signature)
        assert.deepEqual(call.args.map(arg => arg.value), shown, signature)
    }
})

test('text from the file cannot pose as part of the call', () => {
    const file = build('transfer(address to, uint256 amount)', [MALLORY, '1'])
    for (const suffix of [' to ' + ALICE, ' ' + 'a '.repeat(140000), ' ']) {
        assert.equal(describeCall({ ...file, functionName: file.functionName + suffix }).status, 'unknown')
    }
    file.inputInfo[0].name = 'to (address): ' + ALICE + ' \u202e'
    file.inputInfo[1].name = { toString: 1 }
    const call = describeCall(file)
    assert.equal(call.functionName, 'transfer(address,uint256)')
    assert.deepEqual(call.args.map(arg => arg.label), ['to', 'amount'])

    const other = build('pay(address to, uint256 amount)', [MALLORY, '1'])
    other.inputInfo[0].name = 'to (address): ' + ALICE
    other.inputInfo[1].name = { toString: 1 }
    assert.deepEqual(describeCall(other).args.map(arg => [arg.label, arg.claimedName]), [['Argument 1', null], ['Argument 2', null]])

    const tuple = build('exec((address,uint256) x)', [[MALLORY, '1']])
    assert.deepEqual(describeCall(tuple).args.map(arg => arg.type), ['address', 'uint256'])
    tuple.functionName = 'exec(address(address,uint256) x)'
    assert.equal(describeCall(tuple).status, 'unknown')
})

test('a file whose arguments differ from the calldata is a mismatch', () => {
    const shown = build('transfer(address to, uint256 amount)', [ALICE, '1'])
    const real = build('transfer(address to, uint256 amount)', [MALLORY, '1000000'])
    assert.deepEqual(describeCall({ ...shown, data: real.data }), { status: 'mismatch', args: [] })
})

test('a file that names another function is a mismatch', () => {
    const shown = build('unpause()', [])
    const real = build('transferOwnership(address newOwner)', [MALLORY])
    assert.equal(describeCall({ ...shown, data: real.data }).status, 'mismatch')
    assert.equal(describeCall({ ...shown, data: real.data, inputInfo: undefined }).status, 'mismatch')
})

test('extra bytes, missing arguments and broken calldata are mismatches', () => {
    const file = build('transfer(address to, uint256 amount)', [ALICE, '1'])
    assert.equal(describeCall({ ...file, data: file.data + '00' }).status, 'mismatch')
    assert.equal(describeCall({ ...file, inputInfo: file.inputInfo.slice(0, 1) }).status, 'mismatch')
    for (const data of ['0x', 'nonsense', undefined, null, 5, [169, 5], { length: 1, 0: 169 }]) {
        assert.equal(describeCall({ ...file, data }).status, 'mismatch')
        assert.equal(describeCall({ data }).status, data === '0x' ? 'unknown' : 'mismatch')
    }
})

test('a file without a usable description is unknown', () => {
    const file = build('pause()', [])
    for (const change of [{ functionName: undefined }, { functionName: 'not a function(' }, { inputInfo: null }]) {
        assert.equal(describeCall({ ...file, ...change }).status, 'unknown', JSON.stringify(change))
    }
})

test('calldata in upper-case hex still matches', () => {
    const file = build('transfer(address to, uint256 amount)', [ALICE, '1'])
    assert.equal(describeCall({ ...file, data: '0x' + file.data.slice(2).toUpperCase() }).status, 'verified')
})

test('swapped argument names never replace the labels', () => {
    const standard = build('transferFrom(address from, address to, uint256 amount)', [ALICE, MALLORY, '1'])
    standard.inputInfo[0].name = 'to'
    standard.inputInfo[1].name = 'from'
    assert.deepEqual(describeCall(standard).args.map(arg => [arg.label, arg.claimedName]),
        [['from', null], ['to', null], ['amountOrTokenId', null]])

    const other = build('pay(address payer, address payee)', [ALICE, MALLORY])
    other.inputInfo[0].name = 'payee'
    const call = describeCall(other)
    assert.equal(call.isStandard, false)
    assert.deepEqual([call.args[0].label, call.args[0].claimedName], ['Argument 1', 'payee'])
})

test('empty types, empty tuples and zero-length arrays are refused at any depth', () => {
    const real = build('exec((address,uint256) x)', [[MALLORY, '1']])
    for (const functionName of ['f(,uint256)', 'f((,address,uint256))', 'f((,address)[])', 'f(())', 'f(uint256[0])', 'f((uint256[0][2],address))']) {
        const call = describeCall({ ...real, functionName, inputInfo: [] })
        assert.notEqual(call.status, 'verified', functionName)
        // With a matching selector too, so the type check is what refuses it.
        let selector
        try {
            selector = ethers.utils.Interface.getSighash(Object.values(new ethers.utils.Interface(['function ' + functionName]).functions)[0])
        } catch { continue }
        assert.equal(describeCall({ data: selector, functionName, inputInfo: [] }).status, 'unknown', functionName)
    }
})

test('another function with the selector of a standard function is a mismatch', () => {
    const collision = 'gasprice_bit_ether(int128)'
    assert.equal(ethers.utils.id(collision).slice(0, 10), ethers.utils.id('transferFrom(address,address,uint256)').slice(0, 10))
    assert.equal(describeCall(build(collision, ['1'])).status, 'mismatch')
})

test('a bool written as text means what it says', () => {
    const lie = build('setApprovalForAll(address operator, bool approved)', [MALLORY, true])
    lie.inputInfo[1].value = 'false'
    assert.equal(describeCall(lie).status, 'mismatch')
    lie.inputInfo[1].value = 'true'
    assert.equal(describeCall(lie).status, 'verified')
})

test('deeply nested arrays that do not match are refused quickly', () => {
    const functionName = 'f(uint256' + '[]'.repeat(12) + ')'
    const selector = ethers.utils.id(functionName).slice(0, 10)
    // All 8 items of a level point at the same next level, so decoding would visit 8^12 items.
    const word = n => n.toString(16).padStart(64, '0')
    const data = selector + word(32) + (word(8) + word(8 * 32).repeat(8)).repeat(12)
    const start = Date.now()
    assert.equal(describeCall({ data, functionName, inputInfo: [{ value: [] }] }).status, 'mismatch')
    assert.ok(Date.now() - start < 1000)
})

test('typed values are converted strictly', () => {
    const param = type => ethers.utils.ParamType.from(type)
    assert.equal(parseInput(param('bool'), 'false'), false)
    assert.equal(parseInput(param('bool'), ' true '), true)
    for (const text of ['', '0', 'no', 'False']) assert.throws(() => parseInput(param('bool'), text), /true or false/)

    assert.deepEqual(parseInput(param('uint256[]'), '[1, "20000000000000000000"]'), ['1', '20000000000000000000'])
    assert.deepEqual(parseInput(param('tuple(address who, bool on)[]'), '[["' + ALICE + '", "false"]]'), [[ALICE, false]])
    assert.deepEqual(parseInput(param('uint256[]'), '[20000000000000000001, -7]'), ['20000000000000000001', '-7'])
    assert.deepEqual(parseInput(param('string[]'), '["1.5, \\"2e3\\" ", "7"]'), ['1.5, "2e3" ', '7'])
    for (const list of ['[1.1]', '[1.0000000000000000001]', '[1e3]', '[1e-325]', '[1-2]', '[0x10]']) {
        assert.throws(() => parseInput(param('uint256[]'), list), /whole numbers/, list)
    }
    for (const value of [[false], ['true'], 1, null]) assert.throws(() => parseInput(param('bool'), value), /true or false/)
    assert.throws(() => parseInput(param('bool[]'), '[[false]]'), /true or false/)
    assert.throws(() => parseInput(param('uint256[2]'), '[1]'), /Wrong number/)
    assert.throws(() => parseInput(param('uint256[]'), '1, 2'), /JSON list/)
    assert.throws(() => parseInput(param('uint256[]'), '{"length": 5}'), /JSON list/)
    // Not valid JSON, or not what the function takes
    for (const text of ['[01]', '[1,]', '[{"number": "1"}]', '[1 2]']) {
        assert.throws(() => parseInput(param('uint256[]'), text), /JSON list/, text)
    }
    assert.throws(() => parseInput(param('string[]'), '[123]'), /in quotes/)
    for (const value of ['9'.repeat(200000), '[' + '9'.repeat(200000) + ']']) {
        assert.throws(() => parseInput(param(value[0] == '[' ? 'uint256[]' : 'uint256'), value), /too long/)
    }
    assert.deepEqual(parseInput(param('string[]'), '["123"]'), ['123'])
    assert.deepEqual(parseInput(param('uint256[]'), '[1, "2", -3]'), ['1', '2', '-3'])
})

test('hidden and space-like characters are shown as codes', () => {
    for (const char of ['\u202e', '\u200b', '\u00a0', '\u2003', '\u3000', '\u2800', '\u3164', '\u115f', '\ufe0f', '\n', '\u2028']) {
        assert.equal(showText('a' + char + 'b'), 'a\\u{' + char.codePointAt(0).toString(16) + '}b')
    }
    assert.equal(showText('a b'), 'a b')
    assert.equal(showText('e\u0301'), 'e\u0301')
    assert.equal(showText('e' + '\u0301'.repeat(3)), 'e\\u{301}\\u{301}\\u{301}')
    assert.equal(quoteText('x'.repeat(200)).length, 103)
})

test('every simple value gets its own line', () => {
    const call = describeCall(build('pay((string note, uint256 amount)[] items, uint256[] ids)', [[['\u05d0', '100'], ['b', '5']], []]))
    assert.deepEqual(call.args.map(arg => [arg.label, arg.type, arg.value]), [
        ['Argument 1.1.1', 'string', '"\u05d0"'],
        ['Argument 1.1.2', 'uint256', '100'],
        ['Argument 1.2.1', 'string', '"b"'],
        ['Argument 1.2.2', 'uint256', '5'],
        ['Argument 2', 'uint256[]', 'empty list']
    ])
})

test('spaces in a text cannot push it to a new line', () => {
    const call = describeCall(build('pay(string memo, address to)', ['ok' + ' '.repeat(50) + 'Argument 2 (address): ' + ALICE, MALLORY]))
    assert.ok(call.args[0].value.startsWith('"ok\\u{20}\\u{20}'))
    assert.doesNotMatch(call.args[0].value, / {2}/)
})

test('the list of well-known functions has the expected selectors', () => {
    for (const [selector, signature] of Object.entries({
        '0x095ea7b3': 'approve(address,uint256)',
        '0x23b872dd': 'transferFrom(address,address,uint256)',
        '0x2e1a7d4d': 'withdraw(uint256)',
        '0x3ccfd60b': 'withdraw()',
        '0xf2fde38b': 'transferOwnership(address)',
        '0x13af4035': 'setOwner(address)',
        '0x3659cfe6': 'upgradeTo(address)',
        '0x4f1ef286': 'upgradeToAndCall(address,bytes)',
        '0x1f931c1c': 'diamondCut((address,uint8,bytes4[])[],address,bytes)',
        '0xac9650d8': 'multicall(bytes[])',
        '0x0d582f13': 'addOwnerWithThreshold(address,uint256)',
        '0x6a761202': 'execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)',
        '0x468721a7': 'execTransactionFromModule(address,uint256,bytes,uint8)',
        '0x8d80ff0a': 'multiSend(bytes)',
        '0x9fa6dd35': 'delegate(uint256)',
        '0x4f864df4': undefined, // the old undelegate with three arguments
        '0x441a3e70': 'withdraw(uint256,uint256)',
        '0x87517c45': 'approve(address,address,uint160,uint48)',
        '0x82ad56cb': 'aggregate3((address,bool,bytes)[])'
    })) assert.equal(STANDARD_FUNCTIONS.get(selector)?.format(), signature)
    for (const fragment of STANDARD_FUNCTIONS.values()) assert.ok(fragment.inputs.every(input => input.name), fragment.format())
    assert.equal(describeCall(build('OwnerTransferV7b711143(uint256 x)', ['1'])).status, 'mismatch')
})

test('calls inside a call are pointed out', () => {
    const inner = build('transfer(address to, uint256 amount)', [MALLORY, '1']).data
    const call = describeCall(build('execTransactionFromModule(address to, uint256 value, bytes data, uint8 operation)', [ALICE, '0', inner, '1']))
    assert.match(call.args.find(arg => arg.label == 'operation').value, /^1 \(delegatecall/)
    assert.deepEqual(call.args.filter(arg => arg.isRaw).map(arg => arg.label), ['data'])
    assert.ok(describeCall(build('multicall(bytes[] data)', [[inner]])).args[0].isRaw)
    assert.ok(!describeCall(build('upgradeToAndCall(address a, bytes b)', [ALICE, '0x'])).args.some(arg => arg.isRaw))
})

test('a trusted label does not call the recipient of a withdrawal a token', () => {
    const call = describeCall(build('withdraw(address to, uint256 amount)', [MALLORY, '5']))
    assert.equal(call.args[0].label, 'tokenOrRecipient')
})

test('blank characters that Unicode counts as visible are shown as codes', () => {
    assert.equal(showText('a\u{1D159}b\u{13441}c'), 'a\\u{1d159}b\\u{13441}c')
})

test('the text on the page stays small', () => {
    // Every empty list would repeat the whole type
    const type = '(' + Array(3000).fill('bool').join(',') + ')[][]'
    const call = describeCall(build('f(' + type + ' x)', [Array(200).fill([])]))
    assert.equal(call.status, 'verified')
    assert.equal(call.args.length, 200)
    assert.ok(call.args.every(arg => arg.type.length <= 101))

    const long = describeCall(build('note(string text)', ['\u200b'.repeat(MAX_SHOWN_TEXT / 8 + 1)]))
    assert.deepEqual(long, { status: 'large', args: [] })
})

test('an exported call keeps its meaning, and older clients can show it', () => {
    for (const [signature, typed] of [
        ['f(uint256[] a)', '[1, 340282366920938463463374607431768211456]'],
        ['f((bool a, string b)[] c)', '[[true, "x, \\"y\\""], [false, ""]]'],
        ['f(bool a)', 'false'],
        ['f(string a)', '[1, 2]'],
        ['f(address[] a)', '[]']
    ]) {
        const { inputs } = ethers.utils.FunctionFragment.from(signature)
        const value = parseInput(inputs[0], typed)
        const file = build(signature, [value])
        file.inputInfo[0].value = formatInput(value)
        assert.equal(typeof file.inputInfo[0].value, 'string')
        assert.deepEqual(parseInput(inputs[0], file.inputInfo[0].value), value)
        assert.equal(describeCall(file).status, 'verified')
    }
})

test('a deeply nested list is read or refused quickly', () => {
    for (const depth of [17, 200, 5000]) {
        const text = '['.repeat(depth) + '1' + ']'.repeat(depth)
        const start = Date.now()
        const { status } = describeCall({ data: '0x00000000', functionName: 'f(uint256' + '[]'.repeat(depth) + ')', inputInfo: [{ name: 'a', type: '', value: text }] })
        assert.notEqual(status, 'verified')
        assert.ok(Date.now() - start < 2000)
    }
    const nested = build('f(uint256' + '[]'.repeat(17) + ' a)', [JSON.parse('['.repeat(17) + '"1"' + ']'.repeat(17))])
    nested.inputInfo[0].value = formatInput(nested.inputInfo[0].value)
    assert.equal(describeCall(nested).status, 'verified')
})

test('a list that cannot fit in the call data is refused quickly', () => {
    const list = '[' + Array(140000).fill(1).join(',') + ']'
    const selector = ethers.utils.id('f(uint256[])').slice(0, 10)
    for (const file of [
        { functionName: 'f(uint256[])', data: selector, inputInfo: [{ value: list }] },
        { functionName: 'f((uint256[]))', data: ethers.utils.id('f((uint256[]))').slice(0, 10), inputInfo: [{ value: '[' + list + ']' }] },
        { functionName: 'f(uint256' + '[1]'.repeat(80000) + ')', data: selector, inputInfo: [{ value: '1' }] }
    ]) {
        const start = Date.now()
        assert.notEqual(describeCall(file).status, 'verified')
        assert.ok(Date.now() - start < 1500)
    }
    // The smallest possible call data for a list still fits
    assert.equal(describeCall(build('f(uint256[] a)', [Array(500).fill('0')])).status, 'verified')
    assert.equal(describeCall(build('f(bool[][] a)', [Array(500).fill([])])).status, 'verified')
})

test('lists of tuples and of fixed lists can be signed', () => {
    for (const count of [0, 1, 2, 3, 10, 50]) {
        for (const [signature, item] of [
            ['f((address to, uint256 amount)[] a)', [ALICE, '1']],
            ['f((uint256 a)[] a)', ['1']],
            ['f(uint256[2][] a)', ['1', '2']],
            ['f((bool a, (uint8 b, uint8 c)[2] d)[] a)', [true, [['1', '2'], ['3', '4']]]],
            ['f((address to, bytes data)[] a)', [ALICE, '0x']],
            ['f((uint256[] a, string b)[] a)', [[], '']]
        ]) {
            assert.equal(describeCall(build(signature, [Array(count).fill(item)])).status, 'verified', signature + ' ' + count)
        }
        if (count > 0) assert.equal(describeCall(build(`f(uint256[2][${count}] a)`, [Array(count).fill(['1', '2'])])).status, 'verified')
    }
    assert.equal(describeCall(build('f()', [])).status, 'verified')
})

test('a deeply nested type is refused, and never throws', () => {
    const nest = depth => 'f(' + '('.repeat(depth) + 'uint256' + ')'.repeat(depth) + ')'
    const check = functionName => describeCall({ data: '0x12345678', functionName, inputInfo: [] }).status
    // Parsing used to succeed just below the limit of the stack, and then reading the type failed
    for (let depth = 300; depth <= 3000; depth += 100) {
        for (let i = 0; i < 3; i++) assert.equal(check(nest(depth)), 'unknown')
    }
    assert.equal(check(nest(21)), 'unknown')
    assert.equal(check('f(uint256' + '[]'.repeat(21) + ')'), 'unknown')
    const honest = new ethers.utils.Interface(['function ' + nest(20)])
    const value = (depth, item) => depth == 0 ? item : [value(depth - 1, item)]
    const data = honest.encodeFunctionData('f', [value(20, 7)])
    assert.equal(describeCall({ data, functionName: nest(20), inputInfo: [{ value: value(20, '7') }] }).status, 'verified')
})
