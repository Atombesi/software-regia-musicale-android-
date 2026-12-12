import test from 'node:test';
import assert from 'node:assert/strict';
import { centerPdfPostIt, closestVisiblePdfPage, fitPdfPostIt, movePdfPostIt, pdfPostItLinkStart, groupPdfPostIts, pdfPostItLabel } from '../utils/pdfPostIt.ts';

const note = { id: 'a', page: 2, x: 60, y: 80, width: 100, height: 50, fontSize: 14 };
const page = { width: 300, height: 500 };

test('placement and dragging keep the note within differently sized pages', () => {
    assert.deepEqual(fitPdfPostIt({ ...note, x: 290, y: 490 }, page), { ...note, x: 200, y: 450 });
    assert.deepEqual(movePdfPostIt(note, { width: 520, height: 330 }, 500, -100), { ...note, x: 420, y: 0 });
});

test('each corner keeps its opposite anchor and preserves the font size', () => {
    const expected = {
        nw: { x: 70, y: 85, width: 90, height: 45 },
        ne: { x: 60, y: 85, width: 110, height: 45 },
        sw: { x: 70, y: 80, width: 90, height: 55 },
        se: { x: 60, y: 80, width: 110, height: 55 },
    };
    for (const [corner, geometry] of Object.entries(expected)) {
        assert.deepEqual(movePdfPostIt(note, page, 10, 5, corner), { ...note, ...geometry });
    }
});

test('minimum note size never extends beyond a very small page', () => {
    assert.deepEqual(fitPdfPostIt(note, { width: 20, height: 18 }), { ...note, x: 0, y: 0, width: 20, height: 18 });
});

test('a zoomed and clipped page is centered in the visible intersection in page units', () => {
    const visible = { left: 150, right: 450, top: 300, bottom: 500 };
    const source = { number: 1, rect: { left: 0, right: 600, top: 0, bottom: 1000 } };
    const target = closestVisiblePdfPage(visible, [source]);
    assert.deepEqual(centerPdfPostIt(note, page, target.page.rect, target.visible), { ...note, x: 100, y: 175 });
});

test('a gap selects the closest visible page and fits the note in its visible part', () => {
    const viewport = { left: 0, right: 500, top: 100, bottom: 500 };
    const upper = { number: 1, rect: { left: 0, right: 300, top: -230, bottom: 270 } };
    const lower = { number: 2, rect: { left: 0, right: 500, top: 318, bottom: 648 } };
    const target = closestVisiblePdfPage(viewport, [upper, lower]);
    assert.equal(target.page.number, 2);
    assert.deepEqual(centerPdfPostIt(note, { width: 500, height: 330 }, target.page.rect, target.visible),
        { ...note, x: 200, y: 66 });
});

test('pages completely outside the viewport never receive a note', () => {
    const viewport = { left: 0, right: 100, top: 0, bottom: 200 };
    assert.equal(closestVisiblePdfPage(viewport, [{ number: 4, rect: { left: 100, right: 500, top: 0, bottom: 200 } }]), undefined);
});

test('a default note wider than the visible portion is reduced to fit it', () => {
    const source = { left: 10, right: 610, top: 0, bottom: 1000 };
    const visible = { left: 10, right: 160, top: 100, bottom: 400 };
    const placed = centerPdfPostIt(note, page, source, visible);
    assert.deepEqual(placed, { ...note, x: 0, y: 100, width: 75 });
});

test('link uses the nearest edge or corner and remains anchored after moving or resizing', () => {
    const linked = { ...note, linkTarget: { x: 180, y: 120 } };
    assert.deepEqual(pdfPostItLinkStart(linked), { x: 160, y: 120 });
    assert.deepEqual(pdfPostItLinkStart({ ...linked, linkTarget: { x: 190, y: 170 } }), { x: 160, y: 130 });
    const moved = movePdfPostIt(linked, page, -20, -20);
    assert.deepEqual(moved.linkTarget, linked.linkTarget);
    assert.deepEqual(pdfPostItLinkStart(moved), { x: 140, y: 110 });
    const resized = movePdfPostIt(linked, page, 30, 0, 'se');
    assert.deepEqual(resized.linkTarget, linked.linkTarget);
    assert.equal(pdfPostItLinkStart(resized), undefined);
    assert.equal(pdfPostItLinkStart(note), undefined);
});

test('post-it list groups every page and orders by y then x without mutating annotations', () => {
    const notes = [
        { ...note, id: 'page-40', page: 40 },
        { ...note, id: 'right', x: 120 },
        { ...note, id: 'below', y: 120 },
        { ...note, id: 'left', x: 12 },
    ];
    const grouped = groupPdfPostIts(notes);
    assert.deepEqual([...grouped.keys()], [2, 40]);
    assert.deepEqual(grouped.get(2).map(item => item.id), ['left', 'right', 'below']);
    assert.equal(notes[0].id, 'page-40');
});

test('post-it list labels prefer title, first non-empty line, icon labels and default', () => {
    const entry = { title: '  Titolo  ', runs: [{ text: '\n \nDue', bold: true }, { text: ' parole\nTerza' }], icons: ['music','sfx'] };
    assert.equal(pdfPostItLabel(entry), 'Titolo');
    assert.equal(pdfPostItLabel({ ...entry, title: ' ' }), 'Due parole');
    assert.equal(pdfPostItLabel({ ...entry, title: '', runs: [] }), 'Musiche, SFX');
    assert.equal(pdfPostItLabel({ title: '', runs: [], icons: [] }), 'Post-it');
});
