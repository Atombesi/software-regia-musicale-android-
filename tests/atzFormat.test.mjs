import test from 'node:test';
import assert from 'node:assert/strict';
import {
    ATZ_PATH_KIND, assertSupportedAtzPaths, atzCurrentSavePath, atzSaveName, atzSavePath, isPlaylistFileName, parseAtz, serializeAtz
} from '../utils/atzFormat.ts';

const encode = ({ songs, sfx, script }, android = false) => serializeAtz(songs, sfx, script, android);

test('CSV legacy UTF-8/BOM e CRLF conserva ordine, nove slot, note, gain e geometria', () => {
    const csv = [
        '\uFEFFSCRIPT_PATH;C:\\Sala;Uno\\copione.html;900;640;-30;90',
        'SEPARATOR;Atto I',
        'È buio;C:\\Sala\\ingresso.wav;0.25;18.50;1;0.00;[NOTE_1]',
        'SEPARATOR;Pausa',
        'Finale;C:\\Sala\\finale.wav;0;0;1.0;1;',
        'SFX;0;Campana;C:\\Sala\\campana.wav;0;1.20;0;0.90',
        'SFX;8;Tuono;C:\\Sala\\tuono.wav;0;0;2.5;0',
        '', '[NOTE_1]', '  attendere; il buio', '', '  poi partire', ''
    ].join('\r\n');
    const legacy = parseAtz(csv, false);
    assert.deepEqual(legacy.songs.map(song => song.title), ['Atto I', 'È buio', 'Pausa', 'Finale']);
    assert.equal(legacy.songs[1].trimStart, 0.25);
    assert.equal(legacy.songs[1].trimEnd, 18.5);
    assert.equal(legacy.songs[1].customGain, 0);
    assert.equal(legacy.songs[1].fadeOutDuration, 5);
    assert.equal(legacy.songs[3].fadeOutDuration, 1);
    assert.equal(legacy.songs[1].note, '  attendere; il buio\n\n  poi partire');
    assert.equal(legacy.sfx.length, 9);
    assert.equal(legacy.sfx[1], undefined);
    assert.equal(legacy.sfx[0].hasFadeOut, false);
    assert.equal(legacy.sfx[8].customGain, 0);
    assert.equal(legacy.sfx[8].fadeOutDuration, 2.5);
    assert.deepEqual(legacy.script, {
        file: { kind: 'absolute', path: 'C:\\Sala;Uno\\copione.html' },
        window: { x: -30, y: 90, width: 900, height: 640 }
    });
    const json = encode(legacy);
    assert.equal(encode(parseAtz(json, false)), json);
});

test('CSV Android conserva percorsi di storage e copione senza geometria', () => {
    const data = parseAtz('SCRIPT_PATH;Download/copione.html\nIngresso;Download/audio.wav\n', true);
    const json = JSON.parse(encode(data, true));
    assert.deepEqual(json.script, { file: { kind: 'android-storage-relative', path: 'Download/copione.html' } });
    assert.equal(json.tracks[0].file.kind, 'android-storage-relative');
    assert.equal(json.tracks[0].gain, 1);
    const windows = parseAtz('Ingresso;audio.wav\n', false);
    assert.equal(JSON.parse(encode(windows)).tracks[0].file.kind, 'legacy');
});

test('JSON conserva precisione, testo letterale e percorso ATZ relativo riservato', () => {
    const songs = [{
        id: 'temporary', type: 'audio', title: 'Ingresso; "tema"', url: 'blob:temporary',
        path: 'Audio/Ingresso.wav', [ATZ_PATH_KIND]: 'atz-relative', artist: 'Compagnia',
        trimStart: 0.123456, trimEnd: 0, customGain: 0, hasFadeOut: false, fadeOutDuration: 2.345,
        note: '  parola; parola\n\n[NOTE_9]\n'
    }];
    const sfx = [];
    sfx[8] = { id: 'sfx', label: 'SFX', path: 'C:\\Suoni\\sfx.wav', url: 'file:///resolved.wav', color: '#000000' };
    const json = encode({ songs, sfx, script: null });
    const document = JSON.parse(json);
    assert.deepEqual(document.tracks[0].file, { kind: 'atz-relative', path: 'Audio/Ingresso.wav' });
    assert.deepEqual(document.tracks[0].fadeOut, { enabled: false, durationSeconds: 2.345 });
    assert.equal(document.tracks[0].note, songs[0].note);
    assert.equal(document.tracks[0].markInSeconds, 0.123456);
    assert.equal(document.sfx[8].color, '#000000');
    assert.deepEqual(document.sfx.slice(0, 8), Array(8).fill(null));
    assert.ok(!json.includes('temporary') && !json.includes('resolved.wav'));
    const parsed = parseAtz('\uFEFF ' + json, true);
    assert.equal(encode(parsed, true), json);
    assert.throws(() => assertSupportedAtzPaths(parsed), /non sono ancora supportati/);
    assert.ok(!JSON.stringify(parseAtz(json, false).songs).includes('atz-relative'));
});

test('CSV con titolo tra parentesi quadre e riferimenti correnti rimane caricabile', () => {
    const data = parseAtz('[Atto I] Ingresso;C:/Audio.wav\n', false);
    assert.equal(data.songs[0].title, '[Atto I] Ingresso');
    assert.doesNotThrow(() => assertSupportedAtzPaths(data));
});

test('valida il documento JSON prima di restituire la scaletta', () => {
    const valid = JSON.parse(encode(parseAtz('Ingresso;C:/Audio.wav\n', false)));
    const invalid = [
        '{ "format": "ATZ",', '[]', '{}',
        { ...valid, version: 2 },
        { ...valid, sfx: [null] },
        { ...valid, sfx: [...valid.sfx.slice(1), {}] },
        { ...valid, script: { file: { kind: 'absolute', path: 'copione.html' }, window: { x: 0, y: 0, width: 0, height: 500 } } },
        { ...valid, tracks: [{ ...valid.tracks[0], gain: 1.1 }] },
        { ...valid, tracks: [{ ...valid.tracks[0], markInSeconds: '0' }] },
        { ...valid, tracks: [{ ...valid.tracks[0], file: { kind: 'unknown', path: '' } }] },
        { ...valid, tracks: [{ ...valid.tracks[0], fadeOut: { enabled: 'true', durationSeconds: 2 } }] }
    ];
    for (const value of invalid) {
        assert.throws(() => parseAtz(typeof value === 'string' ? value : JSON.stringify(value), false));
    }
});

test('scaletta vuota e convenzioni di estensione Windows e Android', () => {
    const document = JSON.parse(encode(parseAtz('', false)));
    assert.deepEqual(document, { format: 'ATZ', version: 1, tracks: [], sfx: Array(9).fill(null), script: null });
    assert.equal(atzSaveName(''), 'playlist.ATZ');
    assert.equal(atzSaveName('Atto.Txt'), 'Atto.ATZ');
    assert.equal(atzSaveName('Atto.atz'), 'Atto.atz');
    assert.equal(atzSavePath('C:\\Sala\\Atto.txt'), 'C:\\Sala\\Atto.ATZ');
    assert.equal(atzSavePath('Download/Atto.txt'), 'Download/Atto.ATZ');
    assert.ok(isPlaylistFileName('Atto.TXT') && isPlaylistFileName('Atto.atz'));
    assert.ok(!isPlaylistFileName('Atto.json'));
});

test('Save conserva il file ATZ corrente e crea un percorso affiancato per il TXT', () => {
    assert.equal(atzCurrentSavePath('C:\\Sala\\Spettacolo.atz'), 'C:\\Sala\\Spettacolo.atz');
    assert.equal(atzCurrentSavePath('Download/Prova.TXT'), 'Download/Prova.ATZ');
    assert.equal(atzCurrentSavePath('file:///storage/ABCD/Sala/Prova.txt'), 'file:///storage/ABCD/Sala/Prova.ATZ');
});

test('Save As usa una sola estensione ATZ e conserva i punti nel nome dello spettacolo', () => {
    assert.equal(atzSaveName('Prova.TXT.ATZ'), 'Prova.ATZ');
    assert.equal(atzSaveName('Prova.ATZ.atz'), 'Prova.ATZ');
    assert.equal(atzSaveName('Titolo.v2.json'), 'Titolo.v2.ATZ');
    assert.equal(atzSaveName('.ATZ'), 'playlist.ATZ');
    assert.equal(atzSavePath('C:\\Sala.nord\\Spettacolo.CSV.ATZ'), 'C:\\Sala.nord\\Spettacolo.ATZ');
});
