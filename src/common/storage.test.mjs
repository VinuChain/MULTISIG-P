import test from 'node:test'
import assert from 'node:assert/strict'
import { createConverter, readList } from './storage.mjs'

test('damaged storage becomes empty, is kept and is reported', () => {
    for (const text of ['null', '[]', '5', '{"transactionHistory": [']) {
        const kept = []
        const converter = createConverter(damaged => kept.push(damaged))
        assert.deepEqual(converter.parse(text), {})
        assert.deepEqual([converter.isDamaged, kept], [true, [text]])
    }
    const converter = createConverter(() => assert.fail())
    const state = { transactionHistory: [{ nonce: 1 }] }
    assert.deepEqual(converter.parse(converter.stringify(state)), state)
    assert.equal(converter.isDamaged, false)
})

test('usable entries of a damaged list remain', () => {
    const isText = value => typeof value == 'string'
    assert.deepEqual(readList(['a', null, 'b'], isText), { list: ['a', 'b'], isDamaged: true })
    assert.deepEqual(readList(null, isText), { list: [], isDamaged: true })
    assert.deepEqual(readList(['a'], isText), { list: ['a'], isDamaged: false })
})
