import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest, pdfAnnotationStore, validPdfAnnotations } from '../electron/pdfAnnotationStore.mjs';

import { matches, parsePdfAnnotationSidecar } from '../electron/pdfAnnotationSchema.mjs';

const pdf = Buffer.from('%PDF fixture');
const identity = { sha256: digest(pdf), pages: 2 };
const settings = {
    mode: 'night', brightness: 70, zoom: 1.4, fitWidth: false,
    window: { x: 25, y: 25, width: 900, height: 760 },
    palettes: { background: ['#fde68a', '#bfdbfe', '#bbf7d0', '#fbcfe8'],
        ink: ['#000000', '#ff0000', '#0000ff'], highlight: ['#facc15', '#4ade80', '#38bdf8', '#f472b6'] },
    highlightThickness: 15, teleprompter: {},
};
const note = { id: 'one', page: 2, x: 12, y: 50, width: 120, height: 80, title: 'Prova',
    runs: [{ text: 'Uno', bold: true, italic: true, color: '#202040' }], background: '#fde68a',
    icons: ['sfx'], opacity: 60, fontSize: 14, linkTarget: { x: 140, y: 68 } };
const highlight = { id: 'stroke', page: 1, start: { x: 10, y: 20 }, end: { x: 100, y: 20 }, thickness: 15,
    color: '#facc15', opacity: 0.4 };
const data = { postIts: [note], highlights: [highlight], settings };
const empty = { ...data, postIts: [], highlights: [] };

async function fixture(t) {
    const folder = await mkdtemp(join(tmpdir(), 'atz-pdf-store-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const path = join(folder, 'copione.pdf');
    await writeFile(path, pdf);
    return { folder, path, sidecar: path + '.annotazioni.json', store: pdfAnnotationStore(path, identity) };
}

test('serialized writes keep the newest empty state and the previous valid backup, portable by content', async t => {
    const { path, folder, store, sidecar } = await fixture(t);
    assert.equal((await store.load()).status, 'missing');
    await Promise.all([store.save(data), store.save(empty)]);
    assert.deepEqual((await pdfAnnotationStore(path, identity).load()).data.postIts, []);
    assert.deepEqual(JSON.parse(await readFile(sidecar + '.bak')).postIts, [note]);
    const moved = join(folder, 'moved.pdf');
    await writeFile(moved, pdf);
    await writeFile(moved + '.annotazioni.json', await readFile(sidecar));
    assert.deepEqual((await pdfAnnotationStore(moved, identity).load()).data.settings, settings);
    assert.deepEqual(await readFile(path), pdf);
});

test('mismatched and externally replaced data are protected', async t => {
    const { path, store, sidecar } = await fixture(t);
    await store.load();
    await store.save(data);
    const original = await readFile(sidecar);
    const wrong = pdfAnnotationStore(path, { ...identity, pages: 1 });
    assert.equal((await wrong.load()).status, 'mismatch');
    await assert.rejects(wrong.save(empty));
    await writeFile(path, 'replacement');
    await assert.rejects(store.save(empty));
    assert.deepEqual(await readFile(sidecar), original);
    await writeFile(path, pdf);
    await writeFile(sidecar, 'changed elsewhere');
    await assert.rejects(store.save(empty));
    assert.equal(await readFile(sidecar, 'utf8'), 'changed elsewhere');
});

test('backup recovery requires consent and preserves the valid backup after replacing corrupt JSON', async t => {
    const { path, store, sidecar } = await fixture(t);
    await store.load();
    await store.save(data);
    await store.save(empty);
    const backup = await readFile(sidecar + '.bak');
    await writeFile(sidecar, 'broken structure');
    const resumed = pdfAnnotationStore(path, identity);
    assert.equal((await resumed.load()).status, 'recoverable');
    await assert.rejects(resumed.save(empty));
    assert.equal(await readFile(sidecar, 'utf8'), 'broken structure');
    resumed.allowRecovery();
    await resumed.save(empty);
    assert.deepEqual(await readFile(sidecar + '.bak'), backup);
});

test('a failed replacement keeps the last valid file and later writes can still succeed', async t => {
    const { store, sidecar } = await fixture(t);
    await store.load();
    await store.save(data);
    const original = await readFile(sidecar);
    await mkdir(sidecar + '.bak');
    await assert.rejects(store.save(empty));
    assert.deepEqual(await readFile(sidecar), original);
    await rm(sidecar + '.bak', { recursive: true });
    await store.save(empty);
    assert.deepEqual(JSON.parse(await readFile(sidecar)).postIts, []);
});

test('schema rejects invalid pages, HTML colors, non-horizontal strokes and duplicate IDs', () => {
    assert.equal(validPdfAnnotations(data, 2), true);
    assert.equal(validPdfAnnotations(data, 1), false);
    assert.equal(validPdfAnnotations({ ...data, postIts: [{ ...note, background: 'url(file:///)' }] }, 2), false);
    assert.equal(validPdfAnnotations({ ...data, highlights: [{ ...highlight, end: { ...highlight.end, y: 30 } }] }, 2), false);
    assert.equal(validPdfAnnotations({ ...data, postIts: [note, note] }, 2), false);
});

test('shared reader accepts Windows sidecars and verifies byte hash and page count separately', async t => {
    const { store, sidecar } = await fixture(t);
    await store.load();
    await store.save(data);
    const text = await readFile(sidecar, 'utf8');
    const parsed = parsePdfAnnotationSidecar(text);
    assert.equal(parsed.status, 'valid');
    assert.equal(matches(parsed.data, identity), true);
    assert.equal(matches(parsed.data, { ...identity, sha256: digest(Buffer.from('different PDF')) }), false);
    assert.equal(matches(parsed.data, { ...identity, pages: 3 }), false);
    assert.deepEqual(parsed.data.postIts, [note]);
    assert.deepEqual(parsed.data.highlights, [highlight]);
    assert.equal(parsePdfAnnotationSidecar(text.replace('"version": 1', '"version": 2')).status, 'blocked');
    assert.equal(parsePdfAnnotationSidecar(text.replace('"page": 2', '"page": 3')).status, 'corrupt');
    assert.equal(parsePdfAnnotationSidecar('{').status, 'corrupt');
});

test('Windows can load annotations with missing display preferences while strict clients retain validation', async t => {
    const { path, store, sidecar } = await fixture(t);
    await store.load();
    await store.save(data);
    const existing = JSON.parse(await readFile(sidecar, 'utf8'));
    delete existing.settings.mode;
    delete existing.settings.brightness;
    await writeFile(sidecar, JSON.stringify(existing));
    assert.equal((await pdfAnnotationStore(path, identity).load()).status, 'corrupt');
    const windows = () => pdfAnnotationStore(path, identity, { allowMissingDisplaySettings: true });
    const result = await windows().load();
    assert.equal(result.status, 'valid');
    assert.deepEqual(result.data.postIts, [note]);
    existing.settings.brightness = -1;
    await writeFile(sidecar, JSON.stringify(existing));
    assert.equal((await windows().load()).status, 'corrupt');
});
