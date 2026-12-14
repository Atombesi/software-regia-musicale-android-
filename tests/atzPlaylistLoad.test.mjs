import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAtz, serializeAtz } from '../utils/atzFormat.ts';
import { atzFileUrl } from '../utils/atzPathResolver.ts';
import { beginAtzOpen, finishAtzRelink, resolvedAtzFile, resolvePlaylistForLoad } from '../utils/atzPlaylistLoad.ts';
import { mergeSavedAtzMedia, prepareAtzSave } from '../utils/atzPlaylistSave.ts';

const root = 'C:/Sala/';
const context = { atzPath: root + 'Show.ATZ', legacyRoots: [root] };
const media = { markInSeconds: 0, markOutSeconds: 0, gain: 1, fadeOut: { enabled: false, durationSeconds: 5 } };
const ref = (path, kind = 'atz-relative') => ({ path, kind });
const track = file => ({ ...media, type: 'audio', title: 'Riga', note: '', file });
const sfx = file => ({ ...media, label: 'SFX', file });
const slots = (...items) => [...items, ...Array(9 - items.length).fill(null)];
const playlist = (tracks, effects, script) => parseAtz(JSON.stringify({
    format: 'ATZ', version: 1, tracks, sfx: effects, script
}), false);

function fake(entries, platform = 'windows') {
    return {
        platform,
        async inspectFile(path) {
            const state = entries[path];
            return state ? { status: 'found', canonicalPath: path } : { status: 'missing' };
        },
        async canonicalDirectory(path) { return path; },
        async checkReadability(path) { return entries[path]; },
        toPlaybackUrl(path) { return atzFileUrl(path, platform); }
    };
}

test('opening checks every track, occupied SFX and script while preserving persistent ATZ data', async () => {
    const parsed = playlist([
        { type: 'separator', title: 'Atto I' },
        track(ref('Audio/Atto I/porta.wav')), track(ref('Audio/Atto II/porta.wav'))
    ], slots(sfx(ref('D:/External/porta.wav', 'absolute')), null, sfx(ref('Effetti/non-legge.wav'))),
    { file: ref('Testi/Copione.html'), window: { x: 1, y: 2, width: 800, height: 600 } });
    const resolved = await resolvePlaylistForLoad(parsed, context, fake({
        [root + 'Audio/Atto I/porta.wav']: 'verified',
        [root + 'Effetti/non-legge.wav']: 'unreadable',
        [root + 'Testi/Copione.html']: 'verified',
        'D:/External/porta.wav': 'verified'
    }));
    assert.deepEqual(resolved.issues.map(({ target, result }) => [target.type, target.index, result.status]), [
        ['song', 2, 'missing'], ['sfx', 2, 'unreadable']
    ]);
    assert.equal(resolved.songs[2].url, '');
    assert.equal(resolved.songs[1].url, 'file:///C:/Sala/Audio/Atto%20I/porta.wav');
    assert.equal(resolved.sfx[0].url, 'file:///D:/External/porta.wav');
    assert.equal(resolved.sfx.length, 9);
    assert.equal(resolvedAtzFile(resolved.script).physicalPath, root + 'Testi/Copione.html');
    assert.equal(serializeAtz(resolved.songs, resolved.sfx, resolved.script, false), serializeAtz(parsed.songs, parsed.sfx, parsed.script, false));
});

const originalRoot = 'J:/Archivio/Spettacolo';
const legacyCsv = [
    `SCRIPT_PATH;${originalRoot}/Testi/Copione.html;800;600;20;40`,
    `Intro;${originalRoot}/Musiche/Atto I/Porta.wav;0;0;0;1`,
    `Finale;${originalRoot}/Musiche/Atto II/Porta.wav;0;0;0;1`,
    `Esterno;D:/Libreria/Porta.wav;0;0;0;1`,
    `SFX;3;Applauso;${originalRoot}/Applauso.wav;0;0;0;1`
].join('\n');
const showFiles = ['Musiche/Atto I/Porta.wav', 'Musiche/Atto II/Porta.wav', 'Applauso.wav', 'Testi/Copione.html'];
const showEntries = (base, files = showFiles) => Object.fromEntries(files.map(file => [base + '/' + file, 'verified']));

test('CSV TXT and ATZ: moved and renamed show preserves subfolders, root SFX and script', async () => {
    const newRoot = 'C:/Tour/Nuovo nome';
    for (const [fileName, originalAvailable] of [['Show.TXT', false], ['Show.ATZ', true]]) {
        const parsed = parseAtz(legacyCsv, false);
        const resolved = await resolvePlaylistForLoad(parsed, { atzPath: newRoot + '/' + fileName }, fake({
            ...showEntries(newRoot),
            ...(originalAvailable ? showEntries(originalRoot) : {}),
            'D:/Libreria/Porta.wav': 'verified',
            [newRoot + '/Porta.wav']: 'verified'
        }));
        assert.deepEqual(resolved.issues, []);
        assert.equal(resolvedAtzFile(resolved.songs[0]).physicalPath, newRoot + '/' + showFiles[0]);
        assert.equal(resolvedAtzFile(resolved.songs[1]).physicalPath, newRoot + '/' + showFiles[1]);
        assert.equal(resolvedAtzFile(resolved.songs[2]).physicalPath, 'D:/Libreria/Porta.wav');
        assert.equal(resolvedAtzFile(resolved.sfx[3]).physicalPath, newRoot + '/Applauso.wav');
        assert.equal(resolvedAtzFile(resolved.script).physicalPath, newRoot + '/Testi/Copione.html');
        assert.deepEqual(resolved.script.window, parsed.script.window);
        assert.equal(serializeAtz(resolved.songs, resolved.sfx, resolved.script, false), serializeAtz(parsed.songs, parsed.sfx, parsed.script, false));
    }
});

test('an established move never borrows a missing track from the original directory', async () => {
    const newRoot = 'C:/Tour/Spettacolo';
    const parsed = parseAtz(legacyCsv, false);
    const resolved = await resolvePlaylistForLoad(parsed, { atzPath: newRoot + '/Show.TXT' }, fake({
        ...showEntries(originalRoot),
        ...showEntries(newRoot, showFiles.slice(1)),
        'D:/Libreria/Porta.wav': 'verified',
        [newRoot + '/Porta.wav']: 'verified'
    }));
    assert.deepEqual(resolved.issues.map(({ target, result }) => [target.type, target.index, result.status]), [['song', 0, 'missing']]);
    assert.equal(resolved.songs[0].url, '');
    assert.equal(resolvedAtzFile(resolved.songs[1]).physicalPath, newRoot + '/' + showFiles[1]);
});

test('opening a Windows legacy show on Android resolves the copied tree and leaves missing external refs unresolved', async () => {
    const newRoot = '/storage/emulated/0/Download/Spettacolo rinominato';
    const parsed = parseAtz(legacyCsv.replaceAll('/', '\\'), true);
    const resolved = await resolvePlaylistForLoad(parsed, {
        atzPath: atzFileUrl(newRoot + '/Show.TXT', 'android'), androidStorageRoot: '/storage/emulated/0'
    }, fake({ ...showEntries(newRoot), [newRoot + '/Porta.wav']: 'verified' }, 'android'));
    assert.deepEqual(resolved.issues.map(({ target, result }) => [target.type, target.index, result.status]), [['song', 2, 'unsupported']]);
    assert.equal(resolvedAtzFile(resolved.songs[1]).physicalPath, newRoot + '/' + showFiles[1]);
    assert.equal(resolvedAtzFile(resolved.sfx[3]).physicalPath, newRoot + '/Applauso.wav');
    assert.equal(resolvedAtzFile(resolved.script).physicalPath, newRoot + '/Testi/Copione.html');
});

test('competing legacy structures are ambiguous and a lone basename does not establish a move', async () => {
    const newRoot = 'C:/Tour/Spettacolo';
    const context = { atzPath: newRoot + '/Show.TXT' };
    const parsed = parseAtz(legacyCsv, false);
    const both = await resolvePlaylistForLoad(parsed, context, fake({
        ...showEntries(newRoot), ...showEntries(newRoot + '/Spettacolo'), 'D:/Libreria/Porta.wav': 'verified'
    }));
    assert.equal(both.issues.length, 4);
    assert.ok(both.issues.every(issue => issue.result.status === 'ambiguous'));
    assert.equal(both.songs[2].url, 'file:///D:/Libreria/Porta.wav');

    const lone = await resolvePlaylistForLoad(parsed, context, fake({ [newRoot + '/Applauso.wav']: 'verified' }));
    assert.equal(lone.sfx[3].url, '');
    assert.equal(resolvedAtzFile(lone.sfx[3]).status, 'missing');
});

test('explicit JSON absolute references retain their declared meaning', async () => {
    const newRoot = 'C:/Tour/Spettacolo';
    const parsed = playlist(showFiles.slice(0, 2).map(file => track(ref(originalRoot + '/' + file, 'absolute'))), slots(), null);
    const resolved = await resolvePlaylistForLoad(parsed, { atzPath: newRoot + '/Show.ATZ' },
        fake({ ...showEntries(newRoot), ...showEntries(originalRoot) }));
    assert.equal(resolvedAtzFile(resolved.songs[0]).physicalPath, originalRoot + '/' + showFiles[0]);
});

async function openWithOneSelection(parsed, context, adapter, select) {
    const events = [];
    let request;
    let loaded;
    const finish = result => { events.push('open'); loaded = result; };
    await beginAtzOpen(parsed, context, adapter, finish, pending => {
        events.push('dialog');
        request = pending;
    });
    assert.deepEqual(events, ['dialog']);
    await finishAtzRelink(request, select(request), context, adapter, finish);
    assert.deepEqual(events, ['dialog', 'open']);
    return loaded;
}

test('opening skips the relink dialog when the first audio track plays and two SFX are missing', async () => {
    const parsed = playlist([
        { type: 'separator', title: 'Prologo' }, track(ref('Audio/Uno.wav'))
    ], slots(sfx(ref('Presente.wav')), sfx(ref('Manca 1.wav')), sfx(ref('Manca 2.wav'))), null);
    const adapter = fake({
        [root + 'Audio/Uno.wav']: 'verified',
        [root + 'Presente.wav']: 'verified'
    });
    let opens = 0;
    await beginAtzOpen(parsed, context, adapter, result => {
        opens++;
        assert.equal(result.songs[1].url, 'file:///C:/Sala/Audio/Uno.wav');
        assert.deepEqual(result.sfx.slice(0, 3).map(item => item.url), ['file:///C:/Sala/Presente.wav', '', '']);
        assert.deepEqual(result.issues.map(({ target, result }) => [target.type, target.index, result.status]), [
            ['sfx', 1, 'missing'], ['sfx', 2, 'missing']
        ]);
    }, () => assert.fail('Unexpected relink dialog'));
    assert.equal(opens, 1);
});

test('Windows opens after one dialog when the user chooses the second track, with a missing file still pending', async () => {
    const newRoot = 'C:/Tour/Rinominato';
    const parsed = parseAtz([
        'SEPARATOR;Atto I',
        'SCRIPT_PATH;J:/Archivio/Spettacolo/Copione.html',
        'Intro;J:/Archivio/Spettacolo/Intro.wav;0;0;0;1',
        'Finale;J:/Archivio/Spettacolo/Finale.wav;0;0;0;1',
        'Assente;J:/Archivio/Spettacolo/Assente.wav;0;0;0;1',
        'SFX;3;Porta;J:/Archivio/Spettacolo/Porta.wav;0;0;0;1',
        'Esterno;J:/Archivio/Esterni/Porta.wav;0;0;0;1'
    ].join('\n'), false);
    const context = { atzPath: newRoot + '/Show.TXT' };
    const adapter = fake({
        ...showEntries(newRoot, ['Intro.wav', 'Finale.wav', 'Porta.wav', 'Copione.html', 'Esterni/Porta.wav']),
        'J:/Archivio/Spettacolo/Assente.wav': 'verified',
        'J:/Archivio/Esterni/Porta.wav': 'verified'
    });
    const final = await openWithOneSelection(parsed, context, adapter, request => {
        assert.equal(request.displayName, 'Intro.wav');
        return newRoot + '/Finale.wav';
    });
    assert.deepEqual(final.issues.map(({ target, result }) => [target.index, result.status]), [[3, 'missing']]);
    assert.equal(resolvedAtzFile(final.songs[1]).physicalPath, newRoot + '/Intro.wav');
    assert.equal(resolvedAtzFile(final.songs[2]).physicalPath, newRoot + '/Finale.wav');
    assert.equal(resolvedAtzFile(final.songs[4]).physicalPath, 'J:/Archivio/Esterni/Porta.wav');
    assert.equal(resolvedAtzFile(final.sfx[3]).physicalPath, newRoot + '/Porta.wav');
    assert.equal(resolvedAtzFile(final.script).physicalPath, newRoot + '/Copione.html');
    assert.equal(serializeAtz(final.songs, final.sfx, final.script, false), serializeAtz(parsed.songs, parsed.sfx, parsed.script, false));
});

test('one Android selection distinguishes an alternate track with the same basename by its subfolder', async () => {
    const newRoot = '/storage/emulated/0/Download/Rinominato';
    const context = { atzPath: atzFileUrl(newRoot + '/Show.ATZ', 'android') };
    const parsed = parseAtz(legacyCsv.replaceAll('/', '\\'), true);
    const adapter = fake({
        ...showEntries(newRoot, showFiles.filter((_, index) => index !== 0)),
        ...showEntries(newRoot + '/Spettacolo')
    }, 'android');
    const final = await openWithOneSelection(parsed, context, adapter, request => {
        assert.equal(request.displayName, 'Porta.wav');
        assert.equal(request.resolved.issues[0].result.status, 'ambiguous');
        return atzFileUrl(newRoot + '/' + showFiles[1], 'android');
    });
    assert.deepEqual(final.issues.map(({ target, result }) => [target.index, result.status]), [[0, 'missing'], [2, 'unsupported']]);
    assert.equal(final.songs[0].url, '');
    assert.equal(resolvedAtzFile(final.songs[1]).physicalPath, newRoot + '/' + showFiles[1]);
    assert.equal(resolvedAtzFile(final.sfx[3]).physicalPath, newRoot + '/Applauso.wav');
    assert.equal(resolvedAtzFile(final.script).physicalPath, newRoot + '/Testi/Copione.html');
});

test('a selection without a matching reference still opens and never substitutes the first track', async () => {
    const parsed = parseAtz('Intro;J:/Archivio/Spettacolo/Intro.wav;0;0;0;1', false);
    const context = { atzPath: 'C:/Tour/Show.TXT' };
    const final = await openWithOneSelection(parsed, context, fake({ 'C:/Tour/Altro.wav': 'verified' }),
        () => 'C:/Tour/Altro.wav');
    assert.equal(final.songs[0].path, 'J:/Archivio/Spettacolo/Intro.wav');
    assert.equal(final.songs[0].url, '');
    assert.equal(final.issues[0].result.status, 'missing');
});

test('an SFX-only playlist reports ambiguity and an unsupported script independently', async () => {
    const parsed = playlist([], slots(sfx(ref('Audio/porta.wav', 'legacy'))), { file: ref('../Copione.html') });
    const resolved = await resolvePlaylistForLoad(parsed, { ...context, legacyRoots: [root, 'D:/Altro'] }, fake({
        [root + 'Audio/porta.wav']: 'verified', 'D:/Altro/Audio/porta.wav': 'verified'
    }));
    assert.deepEqual(resolved.issues.map(issue => issue.result.status), ['ambiguous', 'unsupported']);
    assert.equal(resolved.sfx[0].url, '');
});

test('a legacy relative CSV opens without a dialog when its complete paths resolve', async () => {
    const parsed = parseAtz('Uno;Audio/Atto I/porta.wav;0;0;0;1\nDue;Audio/Atto II/porta.wav;0;0;0;1', false);
    const adapter = fake({
        [root + 'Audio/Atto I/porta.wav']: 'verified', [root + 'Audio/Atto II/porta.wav']: 'verified'
    });
    let opened = false;
    await beginAtzOpen(parsed, context, adapter, result => {
        opened = true;
        assert.deepEqual(result.issues, []);
        assert.equal(result.songs[1].url, 'file:///C:/Sala/Audio/Atto%20II/porta.wav');
    }, () => assert.fail('Unexpected relink dialog'));
    assert.ok(opened);
    assert.equal(parsed.songs[1].path, 'Audio/Atto II/porta.wav');
});

test('save persists the verified relocated media and script and reopening works after another move', async () => {
    const newRoot = 'C:/Tour/Copia';
    const context = { atzPath: newRoot + '/Show.TXT' };
    const parsed = parseAtz(legacyCsv, false);
    const external = { 'D:/Libreria/Porta.wav': 'verified' };
    const adapter = fake({ ...showEntries(newRoot), ...external });
    const loaded = await resolvePlaylistForLoad(parsed, context, adapter);
    assert.ok(resolvedAtzFile(loaded.songs[0]).relocated);
    assert.ok(resolvedAtzFile(loaded.sfx[3]).relocated);
    assert.ok(resolvedAtzFile(loaded.script).relocated);
    const saved = await prepareAtzSave(loaded, context, { atzPath: newRoot + '/Show.ATZ' }, adapter, false);
    const document = JSON.parse(saved.content);
    assert.deepEqual(document.tracks[0].file, ref(showFiles[0]));
    assert.deepEqual(document.tracks[2].file, ref('D:/Libreria/Porta.wav', 'absolute'));
    assert.deepEqual(document.sfx[3].file, ref('Applauso.wav'));
    assert.deepEqual(document.script.file, ref('Testi/Copione.html'));
    assert.deepEqual(document.script.window, parsed.script.window);

    const movedRoot = 'E:/Teatro/Spostato';
    await beginAtzOpen(parseAtz(saved.content, false), { atzPath: movedRoot + '/Show.ATZ' },
        fake({ ...showEntries(movedRoot), ...external }), result => assert.deepEqual(result.issues, []),
        () => assert.fail('Unexpected relink dialog after save and move'));

    const edited = loaded.songs.map((item, index) => index ? item : { ...item, title: 'Edited while saving' });
    const merged = mergeSavedAtzMedia(edited, loaded.songs, saved.snapshot.songs);
    assert.equal(merged[0].title, edited[0].title);
    assert.equal(merged[0].path, showFiles[0]);
    assert.equal(resolvedAtzFile(merged[0]).relocated, false);
});

test('Save As keeps available and unresolved relative targets anchored to the old show', async () => {
    const parsed = playlist([track(ref('Audio/Trovato.wav')), track(ref('Audio/Manca.wav'))],
        slots(sfx(ref('Audio/Manca SFX.wav'))), { file: ref('Testi/Manca.html') });
    const adapter = fake({
        [root + 'Audio/Trovato.wav']: 'verified',
        'C:/Altro/Audio/Manca.wav': 'verified'
    });
    const loaded = await resolvePlaylistForLoad(parsed, context, adapter);
    const inPlace = JSON.parse((await prepareAtzSave(loaded, context, context, adapter, false)).content);
    assert.deepEqual(inPlace.tracks[1].file, ref('Audio/Manca.wav'));
    const destination = { atzPath: 'C:/Altro/Saved.ATZ' };
    const saved = await prepareAtzSave(loaded, context, destination, adapter, false);
    const json = JSON.parse(saved.content);
    assert.deepEqual(json.tracks[0].file, ref(root + 'Audio/Trovato.wav', 'absolute'));
    assert.deepEqual(json.tracks[1].file, ref(root + 'Audio/Manca.wav', 'absolute'));
    assert.deepEqual(json.sfx[0].file, ref(root + 'Audio/Manca SFX.wav', 'absolute'));
    assert.deepEqual(json.script.file, ref(root + 'Testi/Manca.html', 'absolute'));
    const reopened = await resolvePlaylistForLoad(parseAtz(saved.content, false), destination, adapter);
    assert.equal(resolvedAtzFile(reopened.songs[0]).physicalPath, root + 'Audio/Trovato.wav');
    assert.equal(reopened.songs[1].url, '');
    assert.equal(reopened.issues.length, 3);
});

test('Android save uses ATZ-relative inside the show, storage-relative outside it, and absolute for a different volume', async () => {
    const shared = '/storage/emulated/0';
    const current = { atzPath: shared + '/Shows/Scaletta.ATZ', androidStorageRoot: 'file:///storage/emulated/0' };
    const paths = [shared + '/Shows/Audio/Uno.wav', shared + '/Other/Esterno.wav', '/storage/A1B2/Disco.wav'];
    const parsed = playlist(paths.map(path => track(ref(path, 'absolute'))), slots(), null);
    const adapter = fake(Object.fromEntries(paths.map(path => [path, 'verified'])), 'android');
    const json = JSON.parse((await prepareAtzSave(parsed, current, current, adapter, true)).content);
    assert.deepEqual(json.tracks.map(item => item.file), [
        ref('Audio/Uno.wav'), ref('Other/Esterno.wav', 'android-storage-relative'), ref('/storage/A1B2/Disco.wav', 'absolute')
    ]);
});

test('PDF association uses the ATZ v1 script field and keeps the same target across Save As', async () => {
    const pdf = root + 'Copioni/Atto 1.pdf';
    const adapter = fake({ [pdf]: 'verified' });
    const data = playlist([], slots(), { file: ref(pdf, 'absolute') });
    const saved = await prepareAtzSave(data, context, context, adapter, false);
    assert.deepEqual(JSON.parse(saved.content).script, { file: ref('Copioni/Atto 1.pdf') });
    const elsewhere = await prepareAtzSave(saved.snapshot, context, { atzPath: 'C:/Altra/Prova.ATZ' }, adapter, false);
    assert.deepEqual(JSON.parse(elsewhere.content).script, { file: ref(pdf, 'absolute') });
    assert.equal(JSON.parse(saved.content).version, 1);
});

test('ATZ opening awaits the application handoff even if there is only an associated PDF', async () => {
    let release;
    let entered;
    const pending = new Promise(resolve => { release = resolve; });
    const arrived = new Promise(resolve => { entered = resolve; });
    const data = playlist([], slots(), { file: ref('copione.pdf') });
    let completed = false;
    const open = beginAtzOpen(data, context, fake({}), async result => {
        assert.equal(resolvedAtzFile(result.script).status, 'missing');
        entered();
        await pending;
    }, () => assert.fail('Unexpected relink')).then(() => { completed = true; });
    await arrived;
    assert.equal(completed, false);
    release();
    await open;
    assert.equal(completed, true);
});

test('Workspace association survives an Android open, Save and Save As without affecting media rebasing', async () => {
    const shared = '/storage/emulated/0';
    const current = { atzPath: shared + '/Show/Scaletta.ATZ', androidStorageRoot: shared };
    const destination = { ...current, atzPath: shared + '/Altra/Copia.ATZ' };
    const physical = shared + '/Show/Audio/Uno.wav';
    const adapter = fake({ [physical]: 'verified' }, 'android');
    const original = playlist([track(ref('Audio/Uno.wav'))], slots(), null);
    const input = serializeAtz(original.songs, original.sfx, original.script, false, 'Teatro – Sera');
    const parsed = parseAtz(input, true);
    assert.equal(parsed.workspace, 'Teatro – Sera');
    let loaded;
    await beginAtzOpen(parsed, current, adapter, result => { loaded = result; }, () => assert.fail('Unexpected relink'));
    assert.equal(loaded.workspace, 'Teatro – Sera');
    const saved = await prepareAtzSave(loaded, current, current, adapter, true);
    assert.equal(JSON.parse(saved.content).workspace, 'Teatro – Sera');
    const copied = await prepareAtzSave(saved.snapshot, current, destination, adapter, true);
    assert.equal(parseAtz(copied.content, true).workspace, 'Teatro – Sera');
    assert.deepEqual(JSON.parse(copied.content).tracks[0].file, ref('Show/Audio/Uno.wav', 'android-storage-relative'));
    const removed = await prepareAtzSave({ ...loaded, workspace: undefined }, current, current, adapter, true);
    assert.equal(Object.hasOwn(JSON.parse(removed.content), 'workspace'), false);
    assert.equal(parseAtz(legacyCsv, true).workspace, undefined);
});

test('workspace stays optional and validates its JSON type', () => {
    const content = serializeAtz([], [], null, false);
    assert.equal(Object.hasOwn(JSON.parse(content), 'workspace'), false);
    for (const workspace of [null, 8, [], {}, '', '  ']) {
        assert.throws(() => parseAtz(JSON.stringify({ ...JSON.parse(content), workspace }), false), /workspace/);
    }
});

test('Android local open and save keep HTML and PDF references without probing the script', async () => {
    const shared = '/storage/emulated/0';
    const current = { atzPath: shared + '/Show/Scaletta.ATZ', androidStorageRoot: shared };
    const destination = { ...current, atzPath: shared + '/Altra/Copia.ATZ' };
    const music = shared + '/Show/Audio/Uno.wav';
    const checked = [];
    const base = fake({ [music]: 'verified' }, 'android');
    const adapter = { ...base, inspectFile(path) { checked.push(path); return base.inspectFile(path); } };
    const window = { x: 30, y: 40, width: 800, height: 640 };
    for (const extension of ['html', 'pdf']) {
        const name = 'Testi/Copione.' + extension;
        const script = { file: ref(name), window };
        const content = serializeAtz(playlist([track(ref('Audio/Uno.wav'))], slots(), null).songs, [], script, true, 'Teatro');
        let loaded;
        await beginAtzOpen(parseAtz(content, true), current, adapter,
            result => { loaded = result; }, () => assert.fail('Unexpected relink'), { skipScript: true });
        assert.deepEqual(loaded.script, script);
        assert.equal(loaded.workspace, 'Teatro');
        assert.equal(resolvedAtzFile(loaded.songs[0]).physicalPath, music);
        const saved = await prepareAtzSave(loaded, current, current, adapter, true);
        assert.deepEqual(parseAtz(saved.content, true).script, script);
        const copied = await prepareAtzSave(saved.snapshot, current, destination, adapter, true);
        const reopened = parseAtz(copied.content, true);
        assert.deepEqual(reopened.script, { file: ref(shared + '/Show/' + name, 'absolute'), window });
        assert.equal(reopened.workspace, 'Teatro');
    }
    assert.ok(checked.length > 0);
    assert.ok(checked.every(path => path === music));
});
