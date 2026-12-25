import test from 'node:test'
import assert from 'node:assert/strict'
import { ethers } from 'ethers'
import { describeCall } from './calldata.mjs'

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
        args: [
            { name: 'to', type: 'address', value: ethers.utils.getAddress(ALICE) },
            { name: 'amount', type: 'uint256', value: '1000' }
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
    assert.deepEqual(call.args.map(arg => arg.name), ['Input 0', 'Input 1'])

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
