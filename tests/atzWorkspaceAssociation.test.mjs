import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { updateAtzWorkspace, writeAtzWorkspace } from '../electron/atzWorkspaceAssociation.mjs';
import { parseAtz, serializeAtz } from '../utils/atzFormat.ts';
import { prepareAtzSave } from '../utils/atzPlaylistSave.ts';

const raw = '\uFEFF{\r\n  "format":"ATZ", "version":1, "workspace":"Prima",\r\n'
    + '  "extra":[{"workspace":"interno", "text":"a,b}"}], "numero":9223372036854775807\r\n}\r\n';

test('workspace-only update preserves other JSON bytes, including nested fields and large numbers', () => {
    const next = updateAtzWorkspace(raw, 'Dopo');
    assert.equal(next, raw.replace('"Prima"', '"Dopo"'));
    const removed = updateAtzWorkspace(next);
    assert.equal(removed, raw.replace(' "workspace":"Prima",', ''));
    assert.equal(JSON.parse(removed.slice(1)).extra[0].workspace, 'interno');
    assert.equal(updateAtzWorkspace(removed), removed);
    assert.equal(JSON.parse(updateAtzWorkspace(removed, 'Luci "A"').slice(1)).workspace, 'Luci "A"');
});

test('workspace-only disk write excludes unsaved tracks and preserves a later association on a regular write', async t => {
    const folder = await mkdtemp(join(tmpdir(), 'atz-association-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const file = join(folder, 'Spettacolo.ATZ');
    const onDisk = { id: 'one', type: 'separator', title: 'Atto I', url: '' };
    const pending = { id: 'two', type: 'separator', title: 'Atto II (da salvare)', url: '' };
    await writeFile(file, serializeAtz([onDisk], [], null, false, 'Prima'));
    await writeAtzWorkspace(file, 'Dopo');
    const patched = parseAtz(await readFile(file, 'utf8'), false);
    assert.deepEqual(patched.songs.map(song => song.title), [onDisk.title]);
    const snapshot = { songs: [onDisk, pending], sfx: [], script: null, workspace: patched.workspace };
    const saved = await prepareAtzSave(snapshot, {}, {}, undefined, false);
    assert.equal(parseAtz(saved.content, false).workspace, 'Dopo');
    assert.equal(parseAtz(saved.content, false).songs[1].title, pending.title);
    await writeAtzWorkspace(file);
    assert.equal(parseAtz(await readFile(file, 'utf8'), false).workspace, undefined);
});

test('TXT and ATZ containing legacy CSV are left untouched', async t => {
    const folder = await mkdtemp(join(tmpdir(), 'atz-legacy-association-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    for (const ext of ['txt', 'ATZ']) {
        const file = join(folder, 'Vecchia.' + ext);
        const csv = 'Brano;C:/Musica/Brano.mp3;0;0;0;1\r\n';
        await writeFile(file, csv);
        await assert.rejects(writeAtzWorkspace(file, 'Teatro'), /Salva prima/);
        assert.equal(await readFile(file, 'utf8'), csv);
    }
});
