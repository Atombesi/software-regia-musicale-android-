export const minGobboSpeed = 0.1;
export const maxGobboSpeed = 10;
export const defaultGobboSpeed = 1;

export function normalizeGobboSpeed(value: number) {
    return Math.min(maxGobboSpeed, Math.max(minGobboSpeed,
        Number.isFinite(value) ? Math.round(value * 10) / 10 : defaultGobboSpeed));
}

export function advanceGobbo(top: number, elapsedMs: number, speed: number, bottom: number) {
    return Math.min(bottom, top + Math.max(0, elapsedMs) * speed * 0.02);
}

export function remapGobboPosition(top: number, before: number[], after: number[]) {
    if (!before.length || before.length !== after.length) return top;
    let low = 0;
    let high = before.length - 1;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (before[middle] <= top) low = middle;
        else high = middle - 1;
    }
    const distance = top - before[low];
    const interval = before[low + 1] - before[low];
    return after[low] + (interval > 0 ? distance * (after[low + 1] - after[low]) / interval : distance);
}
