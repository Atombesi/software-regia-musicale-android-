import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { configurationPath, initialIni, loadConfiguration, openConfiguration, parseConfiguration, reloadConfiguration } from '../electron/attozeroConfig.mjs';
import { resolvePdfScriptPreferences } from '../utils/pdfAnnotations.ts';

test('configuration stays alongside the original Portable or installed executable, or in the development root', () => {
    const root = tmpdir();
    const appPath = join(root, 'project');
    const executable = join(root, 'installed', 'Attozero.exe');
    const portableDirectory = join(root, 'portable');
    assert.equal(configurationPath({ packaged: false, appPath, executable, portableDirectory }), join(appPath, 'Attozero.ini'));
    assert.equal(configurationPath({ packaged: true, appPath, executable, portableDirectory }), join(portableDirectory, 'Attozero.ini'));
    assert.equal(configurationPath({ packaged: true, appPath, executable }), join(root, 'installed', 'Attozero.ini'));
});

test('parsing accepts comments, case and decimal commas and validates ranges and column compatibility', () => {
    const config = parseConfiguration('\uFEFF [interfaccia]\n MinWidthSFX=90\nMaxWidthScaletta=10\n[COPIONE]\nModalita=Light ; commento\nLuminosita=101\nVelocitaGobbo = 2,7 # commento');
    assert.deepEqual(config.columns, parseConfiguration(initialIni).columns);
    assert.deepEqual(config.script, { mode: 'light', brightness: 55, gobboSpeed: 2.7 });
    assert.equal(parseConfiguration('[INTERFACCIA]\nMinWidthSFX=42').columns.minWidthSfx, 42);
    assert.deepEqual(parseConfiguration('[INTERFACCIA]\nMinWidthSFX=90').columns, config.columns);
});

test('creation, subsequent startup and Notepad preserve the configuration', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'atz-config-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const file = join(directory, 'Attozero.ini');
    assert.deepEqual(await loadConfiguration(file), { values: parseConfiguration(initialIni) });
    assert.equal(await readFile(file, 'utf8'), initialIni);
    const edited = '[COPIONE]\nLuminosita=75\n';
    await writeFile(file, edited);
    assert.equal((await loadConfiguration(file)).values.script.brightness, 75);
    let detached = false;
    await openConfiguration(file, (command, args, options) => {
        assert.equal(basename(command), 'notepad.exe');
        assert.deepEqual(args, [file]);
        assert.equal(options.detached, true);
        const child = new EventEmitter();
        child.unref = () => { detached = true; };
        queueMicrotask(() => child.emit('spawn'));
        return child;
    });
    assert.equal(detached, true);
    assert.equal(await readFile(file, 'utf8'), edited);
    const unavailable = await loadConfiguration(join(file, 'Attozero.ini'));
    assert.ok(unavailable.error);
    assert.deepEqual(unavailable.values, parseConfiguration(initialIni));
});

test('PDF preferences override defaults independently', () => {
    const defaults = parseConfiguration(initialIni).script;
    assert.deepEqual(resolvePdfScriptPreferences(undefined, defaults), { mode: 'night', brightness: 55, gobboSpeed: 1.3 });
    assert.deepEqual(resolvePdfScriptPreferences({ mode: 'light', teleprompter: { speed: 2 } }, defaults),
        { mode: 'light', brightness: 55, gobboSpeed: 2 });
    assert.deepEqual(resolvePdfScriptPreferences({ brightness: 80 }, defaults),
        { mode: 'night', brightness: 80, gobboSpeed: 1.3 });
});

test('reload reads the same INI, validates edits and keeps the previous values if reading fails', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'atz-config-reload-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const file = join(directory, 'Attozero.ini');
    const { values: previous } = await loadConfiguration(file);
    const edited = '[INTERFACCIA]\nMaxWidthScaletta=30\n[COPIONE]\nModalita=Light\nLuminosita=1000\nVelocitaGobbo=2.5';
    await writeFile(file, edited);
    const next = await reloadConfiguration(file, previous);
    assert.equal(next.values.columns.maxWidthScaletta, 30);
    assert.deepEqual(next.values.script, { mode: 'light', brightness: 55, gobboSpeed: 2.5 });
    assert.equal(await readFile(file, 'utf8'), edited);
    assert.equal(previous.columns.maxWidthScaletta, 50);
    assert.equal(resolvePdfScriptPreferences({ mode: 'night', brightness: 72 }, next.values.script).brightness, 72);
    await rm(file);
    const failed = await reloadConfiguration(file, next.values);
    assert.equal(failed.error.code, 'ENOENT');
    assert.equal(failed.values, next.values);
    await assert.rejects(readFile(file), { code: 'ENOENT' });
});
