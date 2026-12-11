import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atzFileUrl, resolveAtzPath } from '../utils/atzPathResolver.ts';
import { createWindowsAtzPathAdapter } from '../utils/atzWindowsPathAdapter.ts';
import { dispatchWindowsAtzProbe } from '../electron/atzPathProbe.mjs';

function simulated(platform, entries, directories = {}, { canonical = true } = {}) {
    const inspected = [];
    const opened = [];
    return {
        inspected,
        opened,
        adapter: {
            platform,
            async inspectFile(path) {
                inspected.push(path);
                const entry = entries[path];
                if (!entry || entry === 'missing') return { status: 'missing' };
                if (entry === 'inaccessible') return { status: 'unreadable' };
                return { status: 'found', canonicalPath: canonical ? entry.canonicalPath ?? path : undefined };
            },
            async canonicalDirectory(path) {
                return directories[path] ?? path;
            },
            async checkReadability(path) {
                opened.push(path);
                return entries[path]?.readability ?? 'verified';
            },
            toPlaybackUrl(path) {
                return atzFileUrl(path, platform);
            }
        }
    };
}

test('simulato: assoluto Windows, spazi, Unicode, percentuali e riferimento intatto', async () => {
    const file = 'D:/Regia/Brani dal vivo/È 100%20.wav';
    const { adapter } = simulated('windows', { [file]: {} });
    const reference = Object.freeze({ kind: 'absolute', path: 'D:\\Regia\\Brani dal vivo\\È 100%20.wav' });
    const result = await resolveAtzPath(reference, {}, adapter);
    assert.deepEqual(result, {
        status: 'found', reference, physicalPath: file,
        playbackUrl: 'file:///D:/Regia/Brani%20dal%20vivo/%C3%88%20100%2520.wav', readability: 'verified'
    });
    assert.equal(result.reference, reference);
});

test('simulato: UNC Windows come percorso nativo e come URI file://', async () => {
    const file = '//server/Archivio di scena/Effetti/porta.wav';
    const { adapter } = simulated('windows', { [file]: {} });
    for (const path of ['\\\\server\\Archivio di scena\\Effetti\\porta.wav', 'file://server/Archivio%20di%20scena/Effetti/porta.wav']) {
        const result = await resolveAtzPath({ kind: 'absolute', path }, {}, adapter);
        assert.equal(result.status, 'found');
        assert.equal(result.physicalPath, file);
        assert.equal(result.playbackUrl, 'file://server/Archivio%20di%20scena/Effetti/porta.wav');
    }
});

test('simulato: assoluto Android e URI file:// con decodifica singola', async () => {
    const file = '/storage/ABCD/Sala/Nebbia #1 100%.wav';
    const { adapter } = simulated('android', { [file]: {} });
    const url = 'file:///storage/ABCD/Sala/Nebbia%20%231%20100%25.wav';
    for (const path of [file, url]) {
        const result = await resolveAtzPath({ kind: 'absolute', path }, {}, adapter);
        assert.equal(result.status, 'found');
        assert.equal(result.physicalPath, file);
        assert.equal(result.playbackUrl, url);
    }
});

test('simulato: android-storage-relative usa la radice dichiarata e mantiene le sottocartelle', async () => {
    const file = '/storage/emulated/0/Download/Sala/Effetti/Fuori scena.wav';
    const { adapter, inspected } = simulated('android', { [file]: {} });
    const reference = { kind: 'android-storage-relative', path: 'Download/Sala/Effetti/Fuori scena.wav' };
    assert.equal((await resolveAtzPath(reference, {}, adapter)).status, 'unsupported');
    const result = await resolveAtzPath(reference, {
        atzPath: '/storage/ABCD/Altro/Scaletta.ATZ', androidStorageRoot: '/storage/emulated/0'
    }, adapter);
    assert.equal(result.status, 'found');
    assert.deepEqual(inspected, [file]);
    assert.equal((await resolveAtzPath(reference, { androidStorageRoot: 'C:/Storage' }, simulated('windows', {}).adapter)).status, 'unsupported');
});

test('simulato: la stessa struttura ATZ-relative si risolve su Windows e Android', async () => {
    const reference = { kind: 'atz-relative', path: 'Media\\Atto I/Brani/Début %2e%2e.wav' };
    for (const [platform, root] of [['windows', 'E:/Teatro/Stagione'], ['android', '/storage/ABCD/Copie/Stagione']]) {
        const file = root + '/Media/Atto I/Brani/Début %2e%2e.wav';
        const other = root + '/Media/Atto II/Brani/Début %2e%2e.wav';
        const { adapter, inspected } = simulated(platform, { [file]: {}, [other]: {} });
        const result = await resolveAtzPath(reference, { atzPath: root + '/Scaletta.ATZ' }, adapter);
        assert.equal(result.status, 'found');
        assert.equal(result.physicalPath, file);
        assert.match(result.playbackUrl, /D%C3%A9but%20%252e%252e\.wav$/);
        assert.deepEqual(inspected, [file]);
    }
});

test('simulato: legacy assoluto rimane esatto e legacy relativo usa solo radici esplicite', async () => {
    const file = 'C:/Spettacolo/Atto I/Audio/porta.wav';
    const other = 'D:/Copia/Atto I/Audio/porta.wav';
    const { adapter, inspected } = simulated('windows', { [file]: {}, [other]: {} });
    const absolute = await resolveAtzPath({ kind: 'legacy', path: 'file:///C:/Spettacolo/Atto%20I/Audio/porta.wav' },
        { legacyRoots: ['D:/Copia'] }, adapter);
    assert.equal(absolute.physicalPath, file);
    assert.deepEqual(inspected, [file]);

    const relative = { kind: 'legacy', path: 'Atto I/Audio/porta.wav' };
    assert.equal((await resolveAtzPath(relative, { atzPath: 'C:/Spettacolo/show.ATZ' }, adapter)).status, 'unsupported');
    const selected = await resolveAtzPath(relative, { legacyRoots: ['D:/Copia', 'D:/Copia/'] }, adapter);
    assert.equal(selected.physicalPath, other);
    const ambiguous = await resolveAtzPath(relative, { legacyRoots: ['D:/Manca', 'D:/Copia', 'C:/Spettacolo'] }, adapter);
    assert.equal(ambiguous.status, 'ambiguous');
    assert.deepEqual(ambiguous.candidates, [other, file]);
});

test('simulato: un candidato legacy inaccessibile non autorizza la scelta del suo omonimo', async () => {
    const { adapter } = simulated('android', {
        '/A/Effetti/porta.wav': 'inaccessible', '/B/Effetti/porta.wav': {}
    });
    const result = await resolveAtzPath({ kind: 'legacy', path: 'Effetti/porta.wav' },
        { legacyRoots: ['/A', '/B'] }, adapter);
    assert.equal(result.status, 'ambiguous');
    assert.deepEqual(result.candidates, ['/A/Effetti/porta.wav', '/B/Effetti/porta.wav']);
    assert.equal('playbackUrl' in result, false);
});

test('simulato: un file mancante o illeggibile non attiva ripieghi su omonimi', async () => {
    const invalid = 'C:/Scena/Audio/porta.wav';
    const other = 'C:/Scena/porta.wav';
    for (const [entry, expected] of [['missing', 'missing'], ['inaccessible', 'unreadable'], [{ readability: 'unreadable' }, 'unreadable']]) {
        const { adapter, inspected } = simulated('windows', { [invalid]: entry, [other]: {} });
        const result = await resolveAtzPath({ kind: 'absolute', path: invalid },
            { atzPath: 'C:/Scena/Scaletta.ATZ', legacyRoots: ['C:/Scena'] }, adapter);
        assert.equal(result.status, expected);
        assert.deepEqual(inspected, [invalid]);
        assert.equal('playbackUrl' in result, false);
    }
});

test('simulato: sintassi di evasione, URI non locali e alias Win32 vengono rifiutati prima di accedere ai file', async () => {
    const { adapter, inspected } = simulated('windows', {});
    for (const path of ['../porta.wav', 'Audio\\..\\porta.wav', 'Audio/.. /porta.wav', '/porta.wav',
        'C:porta.wav', 'file:///C:/porta.wav', '//server/share/porta.wav', 'Audio/porta.wav:ads', 'Audio/NUL.wav']) {
        assert.equal((await resolveAtzPath({ kind: 'atz-relative', path }, { atzPath: 'C:/Scena/Scaletta.ATZ' }, adapter)).status, 'unsupported', path);
    }
    for (const path of ['https://example.test/porta.wav', 'content://provider/file', '\\\\?\\C:\\porta.wav',
        'file:///C:/Audio/%2e%2e/porta.wav', 'file:///C:/Audio/a%2Fb.wav', 'file:///C:/Audio/a%5Cb.wav',
        'file:///C:/Audio/100%.wav']) {
        assert.equal((await resolveAtzPath({ kind: 'absolute', path }, {}, adapter)).status, 'unsupported', path);
    }
    assert.deepEqual(inspected, []);
});

test('simulato: contenimento canonico respinge link esterni prima della verifica di lettura', async () => {
    const reference = { kind: 'atz-relative', path: 'Audio/porta.wav' };
    for (const [platform, root] of [['windows', 'C:/Scena'], ['android', '/storage/Scena']]) {
        const path = root + '/Audio/porta.wav';
        const context = { atzPath: root + '/show.ATZ' };
        for (const canonicalPath of [root + '-altra/Audio/porta.wav', root.toUpperCase() + '/Audio/porta.wav']) {
            const { adapter, opened } = simulated(platform, { [path]: { canonicalPath } });
            assert.equal((await resolveAtzPath(reference, context, adapter)).status, 'unsupported');
            assert.deepEqual(opened, []);
        }
        const internal = root + '/Effetti/porta.wav';
        const { adapter, opened } = simulated(platform, { [path]: { canonicalPath: internal } });
        assert.equal((await resolveAtzPath(reference, context, adapter)).physicalPath, internal);
        assert.deepEqual(opened, [internal]);
    }
});

test('simulato: senza percorso canonico un ATZ-relative resta non supportato e la leggibilità non viene inventata', async () => {
    const file = '/storage/Scena/Audio.wav';
    const { adapter, opened } = simulated('android', { [file]: { readability: 'unknown' } }, {}, { canonical: false });
    assert.equal((await resolveAtzPath({ kind: 'atz-relative', path: 'Audio.wav' }, { atzPath: '/storage/Scena/Show.ATZ' }, adapter)).status, 'unsupported');
    assert.deepEqual(opened, []);
    assert.equal((await resolveAtzPath({ kind: 'absolute', path: file }, {}, adapter)).readability, 'unknown');
});

test('filesystem reale Windows: apertura verificata, assenza e directory', { skip: process.platform !== 'win32' }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'attozero-atz-resolver-'));
    try {
        await mkdir(join(root, 'Audio'));
        const name = 'È 100%20.wav';
        await writeFile(join(root, 'Audio', name), 'sample');
        const adapter = createWindowsAtzPathAdapter({
            inspectFile: path => dispatchWindowsAtzProbe('inspectFile', path),
            canonicalDirectory: path => dispatchWindowsAtzProbe('canonicalDirectory', path),
            checkReadability: path => dispatchWindowsAtzProbe('checkReadability', path)
        });
        const context = { atzPath: join(root, 'Scaletta.ATZ') };
        const result = await resolveAtzPath({ kind: 'atz-relative', path: 'Audio/' + name }, context, adapter);
        assert.equal(result.status, 'found');
        assert.equal(result.readability, 'verified');
        assert.match(result.playbackUrl, /%C3%88%20100%2520\.wav$/);
        assert.equal((await resolveAtzPath({ kind: 'atz-relative', path: 'Audio/missing.wav' }, context, adapter)).status, 'missing');
        assert.equal((await resolveAtzPath({ kind: 'atz-relative', path: 'Audio' }, context, adapter)).status, 'unsupported');
    } finally {
        // The temporary test folder is scoped to the exact path returned by mkdtemp.
        await rm(join(root, 'Audio', 'È 100%20.wav'), { force: true });
        const { rmdir } = await import('node:fs/promises');
        await rmdir(join(root, 'Audio'));
        await rmdir(root);
    }
});
