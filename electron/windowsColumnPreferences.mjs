import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function readColumnWidths(file) {
    try {
        return JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
        if (error.code !== 'ENOENT') console.error('Larghezze colonne:', error);
        return undefined;
    }
}

export function saveColumnWidths(file, widths) {
    const { two, three } = widths ?? {};
    if (![two, three?.left, three?.right].every(value => Number.isFinite(value) && value >= 0 && value <= 100)) {
        throw new Error('Larghezze colonne non valide.');
    }
    mkdirSync(dirname(file), { recursive: true });
    const temporary = file + '.tmp';
    writeFileSync(temporary, JSON.stringify({ two, three: { left: three.left, right: three.right } }), 'utf8');
    renameSync(temporary, file);
}
