import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultColumnLimits, defaultColumnWidths, fitColumnWidths, moveColumnDivider } from '../utils/windowsColumnWidths.ts';
import { readColumnWidths, saveColumnWidths } from '../electron/windowsColumnPreferences.mjs';

test('two-column drag respects the playlist size and leaves the other layout unchanged', () => {
    const narrow = moveColumnDivider(defaultColumnWidths, 'two', -90, defaultColumnLimits);
    const wide = moveColumnDivider(narrow, 'two', 90, defaultColumnLimits);
    assert.equal(narrow.two, 20);
    assert.equal(wide.two, 50);
    assert.deepEqual(wide.three, defaultColumnWidths.three);
});

test('each divider keeps the other fixed while enforcing all three minimums', () => {
    const left = moveColumnDivider(defaultColumnWidths, 'left', 90, defaultColumnLimits);
    assert.deepEqual(left.three, { left: 35, right: 25 });
    const right = moveColumnDivider(left, 'right', 90, defaultColumnLimits);
    assert.deepEqual(right.three, { left: 35, right: 15 });
    const widestLeft = moveColumnDivider(right, 'left', 90, defaultColumnLimits);
    assert.deepEqual(widestLeft.three, { left: 45, right: 15 });
    assert.equal(moveColumnDivider(widestLeft, 'left', -90, defaultColumnLimits).three.left, 20);
    assert.equal(moveColumnDivider(right, 'right', -90, defaultColumnLimits).three.right, 25);
    assert.equal(widestLeft.two, defaultColumnWidths.two);
});

test('both layouts survive restart and saved positions adapt to tighter INI limits', async t => {
    const folder = await mkdtemp(join(tmpdir(), 'atz-columns-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const file = join(folder, 'windows-column-widths.json');
    assert.equal(readColumnWidths(file), undefined);
    saveColumnWidths(file, defaultColumnWidths);
    const saved = { two: 48, three: { left: 35, right: 25 } };
    saveColumnWidths(file, saved);
    assert.deepEqual(readColumnWidths(file), saved);
    assert.deepEqual(fitColumnWidths(readColumnWidths(file), {
        minWidthScaletta: 25, maxWidthScaletta: 32, minWidthSfx: 50, minWidthNote: 20,
    }), { two: 32, three: { left: 30, right: 20 } });
    assert.throws(() => saveColumnWidths(file, { two: 25, three: { left: 25, right: NaN } }));
    assert.deepEqual(readColumnWidths(file), saved);
});
