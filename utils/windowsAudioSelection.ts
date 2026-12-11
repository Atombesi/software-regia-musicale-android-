export function windowsAudioSelection<T extends { name: string }>(
    files: ArrayLike<T>, target: string
): T[] {
    const selected = Array.from(files);
    if (target !== 'track') return selected.slice(0, 1);
    return selected.sort((left, right) => left.name.localeCompare(right.name));
}
