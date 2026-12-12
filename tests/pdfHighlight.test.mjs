import test from 'node:test';
import assert from 'node:assert/strict';
import { finishPdfHighlight, pdfHighlightPoint } from '../utils/pdfHighlight.ts';

const stroke = {
    id: 'one', page: 5, start: { x: 30, y: 25 }, end: { x: 30, y: 25 },
    thickness: 12, color: '#facc15', opacity: 0.4,
};

test('a PDF highlight stays horizontal in both directions and keeps its metadata', () => {
    assert.deepEqual(finishPdfHighlight(stroke, 10), { ...stroke, end: { x: 10, y: 25 } });
    assert.deepEqual(finishPdfHighlight(stroke, 110), { ...stroke, end: { x: 110, y: 25 } });
    assert.deepEqual(stroke.end, { x: 30, y: 25 });
});

test('screen coordinates are converted to unscaled PDF units and clamped at page edges', () => {
    const page = scale => ({
        size: { width: 200, height: 300 },
        element: { getBoundingClientRect: () => ({ left: 10, top: -50, width: 200 * scale, height: 300 * scale }) },
    });
    assert.deepEqual(pdfHighlightPoint(page(2), 110, 30), { x: 50, y: 40 });
    assert.deepEqual(pdfHighlightPoint(page(0.5), 35, -30), { x: 50, y: 40 });
    assert.deepEqual(pdfHighlightPoint(page(1), -100, 800), { x: 0, y: 300 });
    assert.equal(pdfHighlightPoint(page(0), 0, 0), undefined);
});
