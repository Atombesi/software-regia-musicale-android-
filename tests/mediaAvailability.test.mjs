import test from 'node:test';
import assert from 'node:assert/strict';
import { sfxFileIsMissing, sfxIsPlayable, trackIsPlayable } from '../utils/mediaAvailability.ts';

test('a missing track cannot start playback while resolved local and WebView URLs can', () => {
    assert.equal(trackIsPlayable({ type: 'separator', url: '' }), false);
    assert.equal(trackIsPlayable({ path: 'Audio/Assente.wav', url: '' }), false);
    assert.equal(trackIsPlayable({ url: 'C:/Scena/Assente.wav' }), false);
    for (const url of ['file:///C:/Teatro/Audio.wav', 'http://localhost/_capacitor_file_/Audio.wav', 'blob:http://localhost/example']) {
        assert.equal(trackIsPlayable({ url }), true);
    }
});

test('an empty or label-only SFX slot differs from an occupied slot with a missing file', () => {
    for (const slot of [undefined, { label: 'Promemoria', url: '' }]) {
        assert.equal(sfxFileIsMissing(slot), false);
        assert.equal(sfxIsPlayable(slot), false);
    }
    const item = { label: 'Porta', path: 'Effetti/Porta.wav', url: '' };
    assert.equal(sfxFileIsMissing(item), true);
    assert.equal(sfxIsPlayable(item), false);
    assert.equal(sfxFileIsMissing({ ...item, url: 'file:///C:/Teatro/Porta.wav' }), false);
    assert.equal(sfxIsPlayable({ ...item, url: 'file:///C:/Teatro/Porta.wav' }), true);
    assert.deepEqual(item, { label: 'Porta', path: 'Effetti/Porta.wav', url: '' });
});
