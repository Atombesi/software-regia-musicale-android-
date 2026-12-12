import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceGobbo, normalizeGobboSpeed, remapGobboPosition } from '../utils/pdfGobbo.ts';

test('Gobbo speed is clamped and stepped in tenths', () => {
    assert.equal(normalizeGobboSpeed(0), 0.1);
    assert.equal(normalizeGobboSpeed(11), 10);
    assert.equal(normalizeGobboSpeed(0.7 + 0.1), 0.8);
    assert.equal(normalizeGobboSpeed(NaN), 1);
});

test('accumulated movement is independent of frame rate, including subpixel speeds', () => {
    for (const frames of [20, 60, 120]) {
        let top = 0;
        for (let frame = 0; frame < frames; frame++) top = advanceGobbo(top, 1000 / frames, 0.1, 900);
        assert.ok(Math.abs(top - 2) < 0.00001);
    }
    assert.equal(advanceGobbo(0, 1000, 1, 900), 20);
    assert.equal(advanceGobbo(880, 1000, 10, 900), 900);
});

test('anchors preserve their own offset in pages of different heights', () => {
    assert.equal(remapGobboPosition(150, [0, 100, 300, 400], [0, 120, 420, 540]), 195);
    assert.equal(remapGobboPosition(350, [0, 100, 300, 400], [0, 120, 420, 540]), 480);
    assert.equal(remapGobboPosition(50, [], []), 50);
});
