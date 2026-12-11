import test from 'node:test';
import assert from 'node:assert/strict';
import { applyRemoteAssetUrls, downloadRemoteAssets, getRemoteAssetCollisions, remoteAssetKey } from '../utils/remoteAssetDownload.ts';

const masterPath = 'C:/Spettacoli/Scaletta.ATZ';
const song = { id: 'song-1', title: 'Apertura', path: 'C:/Spettacoli/Musiche/apertura.mp3', originalFileName: 'apertura.mp3', url: '', trimStart: 2 };
const applause = { id: 'sfx-1', label: 'applause-3', path: 'C:/Spettacoli/SFX/applause.mp3', originalFileName: 'applause.mp3', url: '', customGain: 0 };
const radio = { id: 'sfx-2', label: 'Radio polizia', path: 'C:/Spettacoli/SFX/radio.mp3', originalFileName: 'radio.mp3', url: '' };
const urlFor = name => `http://localhost/_capacitor_file_/assets/${name}`;

function setup(items, { failed = [], unreadable = [], owners = new Map(), existing = new Map() } = {}) {
    const written = new Map(existing);
    const attempts = [];
    const verifications = [];
    let completed = 0;
    const run = downloadRemoteAssets(items, {
        masterPath,
        owners,
        collisions: getRemoteAssetCollisions(items),
        isCurrent: () => true,
        download: async (item, fileName) => {
            attempts.push(item.path);
            if (failed.includes(fileName)) throw new Error('Failed to fetch');
            written.set(fileName, 1024);
            return 1024;
        },
        verify: async (name, expectedSize) => {
            verifications.push([name, expectedSize]);
            if (!written.has(name) || unreadable.includes(name)) return;
            if (expectedSize !== undefined && written.get(name) !== expectedSize) return;
            return urlFor(name);
        },
        onItem: () => {},
        onProgress: () => { completed++; },
    });
    return { run, owners, written, attempts, verifications, completed: () => completed };
}

test('complete success verifies written sizes and updates only local URLs on songs and SFX', async () => {
    const batch = setup([song, applause]);
    const result = await batch.run;
    assert.deepEqual(result.errors, []);
    assert.deepEqual(batch.verifications, [['apertura.mp3', 1024], ['applause.mp3', 1024]]);
    assert.deepEqual(applyRemoteAssetUrls([song], masterPath, result.urls), [{ ...song, url: urlFor('apertura.mp3') }]);
    assert.deepEqual(applyRemoteAssetUrls([undefined, applause], masterPath, result.urls), [undefined, { ...applause, url: urlFor('applause.mp3') }]);
    assert.equal(batch.owners.size, 2);
    assert.equal(batch.completed(), 2);
});

test('partial success applies verified files before and after a failure and keeps the failed slot unchanged', async () => {
    const batch = setup([song, radio, applause], { failed: ['radio.mp3'] });
    const result = await batch.run;
    assert.deepEqual(result.errors.map(entry => entry.fileName), ['radio.mp3']);
    const [available, unavailable] = applyRemoteAssetUrls([applause, radio], masterPath, result.urls);
    assert.equal(available.url, urlFor('applause.mp3'));
    assert.equal(unavailable, radio);
    assert.equal(result.urls.get(remoteAssetKey(song, masterPath)), urlFor('apertura.mp3'));
    assert.equal(batch.owners.size, 2);
    assert.equal(batch.completed(), 3);

    const retry = setup([song, radio, applause], {
        failed: ['radio.mp3'], owners: batch.owners, existing: batch.written,
    });
    const reused = await retry.run;
    assert.deepEqual(retry.attempts, [radio.path]);
    assert.deepEqual(reused.urls, result.urls);
});

test('complete failure reports every error and leaves existing playlist arrays intact', async () => {
    const playlist = [song];
    const batch = setup([song, radio], { failed: ['apertura.mp3', 'radio.mp3'] });
    const result = await batch.run;
    assert.equal(result.errors.length, 2);
    assert.equal(result.urls.size, 0);
    assert.equal(batch.owners.size, 0);
    assert.equal(applyRemoteAssetUrls(playlist, masterPath, result.urls), playlist);
});

test('a written but unreadable file is reported and never registered as available', async () => {
    const batch = setup([applause], { unreadable: ['applause.mp3'] });
    const result = await batch.run;
    assert.equal(batch.written.get('applause.mp3'), 1024);
    assert.match(result.errors[0].error.message, /non leggibile/);
    assert.equal(result.urls.size, 0);
    assert.equal(batch.owners.size, 0);
});

test('a formerly available cache entry is cleared if it can no longer be verified or downloaded', async () => {
    const owners = new Map([['applause.mp3', remoteAssetKey(applause, masterPath)]]);
    const batch = setup([applause], { owners, failed: ['applause.mp3'] });
    const result = await batch.run;
    assert.equal(applyRemoteAssetUrls([{ ...applause, url: urlFor('applause.mp3') }], masterPath, result.urls)[0].url, '');
    assert.equal(owners.size, 0);
});

test('same names from different paths remain ambiguous and cannot inherit an unrelated verified URL', async () => {
    const homonym = { ...applause, path: 'C:/Spettacoli/Altro/APPLAUSE.MP3', originalFileName: 'APPLAUSE.MP3' };
    const batch = setup([applause, homonym, song]);
    const result = await batch.run;
    assert.deepEqual(batch.attempts, [song.path]);
    assert.equal(result.errors.length, 2);
    assert.ok(result.errors.every(entry => /ambiguo/.test(entry.error.message)));
    const single = await setup([applause]).run;
    assert.equal(applyRemoteAssetUrls([homonym], masterPath, single.urls)[0], homonym);
    assert.equal(applyRemoteAssetUrls([applause], 'C:/Altro/Scaletta.ATZ', single.urls)[0], applause);
});
