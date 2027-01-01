import test from 'node:test'
import assert from 'node:assert/strict'
import { ethers } from 'ethers'
import { describeCall, parseInput, quoteText, showText } from './calldata.mjs'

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
            { label: 'to', claimedName: null, type: 'address', value: ethers.utils.getAddress(ALICE) },
            { label: 'amount', claimedName: null, type: 'uint256', value: '1000' }
        ]
    })
})

test('honest files with other argument types are verified', () => {
    for (const [signature, values, shown] of [
        ['pause()', [], []],
        ['setName(string name)', ['a "b"'], ['"a \\"b\\""']],
        ['setFlag(bool on)', [true], ['true']],
        ['run(bytes payload)', ['0xABCD'], ['0xabcd']],
        ['setNames(string[] names)', [[ALICE, 'a\u202eb']], ['["' + ALICE + '", "a\\u{202e}b"]']],
        ['batch(uint256[] ids)', [['1', '2']], ['[1, 2]']],
        ['set((uint256 id, address who) item)', [['7', MALLORY]], ['[7, ' + ethers.utils.getAddress(MALLORY) + ']']]
    ]) {
        const call = describeCall(build(signature, values))
        assert.equal(call.status, 'verified', signature)
        assert.deepEqual(call.args.map(arg => arg.value), shown, signature)
    }
})

test('text from the file cannot pose as part of the call', () => {
    const file = build('transfer(address to, uint256 amount)', [MALLORY, '1'])
    file.functionName = 'transfer(address,uint256) to ' + ALICE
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
    tuple.functionName = 'exec(address(address,uint256) x)'
    assert.equal(describeCall(tuple).args[0].type, '(address,uint256)')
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
    assert.throws(() => parseInput(param('uint256[]'), '[20000000000000000000]'), /quotes/)
    assert.throws(() => parseInput(param('uint256[2]'), '[1]'), /Wrong number/)
    assert.throws(() => parseInput(param('uint256[]'), '1, 2'), /JSON list/)
    assert.throws(() => parseInput(param('uint256[]'), '{"length": 5}'), /Wrong number/)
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
