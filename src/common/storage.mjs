// Reads what recoil-persist has stored. Damaged data is kept under another key, and `isDamaged` tells the user.
export function createConverter(keepDamaged) {
    const converter = {
        isDamaged: false,
        parse(text) {
            try {
                const state = JSON.parse(text)
                if (state && typeof state == 'object' && !Array.isArray(state)) return state
            } catch {}
            converter.isDamaged = true
            keepDamaged(text)
            return {}
        },
        stringify: JSON.stringify
    }
    return converter
}

// The entries of a saved list that can be used, and whether any had to be left out
export function readList(value, isUsable) {
    const list = Array.isArray(value) ? value.filter(isUsable) : []
    return { list, isDamaged: !Array.isArray(value) || list.length < value.length }
}
