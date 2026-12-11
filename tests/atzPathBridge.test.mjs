import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchWindowsAtzProbe } from '../electron/atzPathProbe.mjs';
import { createAndroidAtzPathAdapter, createAndroidAtzProbe } from '../utils/atzAndroidPathAdapter.ts';
import { resolveAtzPath } from '../utils/atzPathResolver.ts';

test('Windows native dispatcher exposes only the three probe operations on normalized paths', async () => {
    assert.throws(() => dispatchWindowsAtzProbe('readFile', 'C:/show.wav'), /Unsupported/);
    for (const path of ['relative.wav', 'file:///C:/show.wav', 'C:/../show.wav', 'C:/AUX.wav', 'C:/show.wav:stream', '//./COM1']) {
        assert.deepEqual(await dispatchWindowsAtzProbe('inspectFile', path), { status: 'unsupported' });
        assert.equal(await dispatchWindowsAtzProbe('canonicalDirectory', path), null);
        assert.equal(await dispatchWindowsAtzProbe('checkReadability', path), 'unreadable');
    }
});

test('Android adapter sends native physical paths and verifies readability after canonical containment', async () => {
    const calls = [];
    const probe = createAndroidAtzProbe({
        async inspectFile({ path }) {
            calls.push(['inspectFile', path]);
            return { status: 'found', canonicalPath: '/storage/ABCD/Sala/Audio/È 100%.wav' };
        },
        async canonicalDirectory({ path }) {
            calls.push(['canonicalDirectory', path]);
            return { canonicalPath: '/storage/ABCD/Sala' };
        },
        async checkReadability({ path }) {
            calls.push(['checkReadability', path]);
            return { readability: 'verified' };
        }
    });
    const result = await resolveAtzPath(
        { kind: 'atz-relative', path: 'Audio/È 100%.wav' },
        { atzPath: 'file:///storage/ABCD/Sala/Show.ATZ' },
        createAndroidAtzPathAdapter(probe)
    );
    assert.equal(result.status, 'found');
    assert.equal(result.readability, 'verified');
    assert.match(result.playbackUrl, /%C3%88%20100%25\.wav$/);
    assert.deepEqual(calls, [
        ['inspectFile', '/storage/ABCD/Sala/Audio/È 100%.wav'],
        ['canonicalDirectory', '/storage/ABCD/Sala'],
        ['checkReadability', '/storage/ABCD/Sala/Audio/È 100%.wav']
    ]);
});

test('Android adapter never upgrades a failed or unavailable open check to verified', async () => {
    const reference = { kind: 'absolute', path: '/storage/emulated/0/Download/È 100%.wav' };
    for (const readability of ['missing', 'unreadable', 'unknown']) {
        const probe = createAndroidAtzProbe({
            async inspectFile({ path }) { return { status: 'found', canonicalPath: path }; },
            async canonicalDirectory() { return { canonicalPath: null }; },
            async checkReadability() { return { readability }; }
        });
        const result = await resolveAtzPath(reference, {}, createAndroidAtzPathAdapter(probe));
        if (readability === 'unknown') {
            assert.equal(result.status, 'found');
            assert.equal(result.readability, 'unknown');
        } else {
            assert.equal(result.status, readability);
            assert.equal('playbackUrl' in result, false);
        }
    }
});
