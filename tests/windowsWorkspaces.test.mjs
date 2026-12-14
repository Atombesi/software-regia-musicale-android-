import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadConfiguration, reloadConfiguration } from '../electron/attozeroConfig.mjs';
import { fitWindowBounds, hasWorkspaceSection, parseWorkspaces, saveWorkspaceFile, serializeWorkspace, workspaceName } from '../electron/windowsWorkspaces.mjs';

const workspace = {
    columns: { two: 38, three: { left: 28.5, right: 24 } },
    notesPinned: true,
    mainWindow: { x: 25, y: 30, width: 1200, height: 750 },
    pdfWindow: { x: -1450, y: 45, width: 760, height: 700 },
};

test('workspace round trip preserves other sections and comments, including comments on changed fields', () => {
    const original = '\uFEFF; commento\r\n[INTERFACCIA]\r\nMinWidthScaletta = 23\r\n[COPIONE]\r\nLuminosita=80\r\n';
    const appended = serializeWorkspace(original, 'Teatro', workspace);
    assert.ok(appended.startsWith(original));
    assert.deepEqual(parseWorkspaces(appended), [{ name: 'Teatro', ...workspace }]);
    assert.ok(hasWorkspaceSection(appended, 'teatro'));
    const external = appended.replace('NoteAncorate = 1', 'NoteAncorate = 1 ; lasciare il commento\r\nExtra = personale') + '[ALTRO]\r\nA=B';
    const updated = serializeWorkspace(external, 'teatro', { ...workspace, notesPinned: false });
    assert.ok(updated.includes('NoteAncorate = 0 ; lasciare il commento\r\nExtra = personale'));
    assert.ok(updated.endsWith('[ALTRO]\r\nA=B'));
    assert.equal(parseWorkspaces(updated)[0].notesPinned, false);
    assert.equal(parseWorkspaces(updated)[0].name, 'Teatro');
    assert.doesNotMatch(updated, /Zoom|VelocitaGobbo|PaginaCorrente/);
});

test('missing or malformed workspace data is skipped and invalid names cannot create a section', () => {
    assert.throws(() => workspaceName('X]\n[COPIONE]'));
    assert.throws(() => workspaceName('   '));
    assert.throws(() => serializeWorkspace('', 'Teatro', { ...workspace, columns: { two: -5 } }));
    const malformed = serializeWorkspace('', 'Teatro', workspace).replace('FinestraCopione = -1450', 'FinestraCopione = 99999999999');
    assert.deepEqual(parseWorkspaces(malformed), []);
    assert.ok(hasWorkspaceSection(malformed, 'Teatro'));
});

test('reload replaces the workspace list and saving refuses to discard external edits', async t => {
    const folder = await mkdtemp(join(tmpdir(), 'atz-workspaces-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const file = join(folder, 'Attozero.ini');
    const config = await loadConfiguration(file);
    const original = await readFile(file, 'utf8');
    assert.deepEqual(config.values.workspaces, []);
    const updated = serializeWorkspace(original, 'Teatro', workspace);
    await writeFile(file, original + '; modifica esterna');
    await assert.rejects(saveWorkspaceFile(file, original, updated), /è cambiato/);
    const current = await readFile(file, 'utf8');
    assert.ok(current.endsWith('; modifica esterna'));
    await saveWorkspaceFile(file, current, serializeWorkspace(current, 'Teatro', workspace));
    const reloaded = await reloadConfiguration(file, config.values);
    assert.deepEqual(reloaded.values.workspaces, [{ name: 'Teatro', ...workspace }]);
    assert.deepEqual(reloaded.values.script, config.values.script);
});

test('fits a window from a removed monitor onto the available work area', () => {
    assert.deepEqual(fitWindowBounds(workspace.pdfWindow, { x: 0, y: 20, width: 710, height: 550 }),
        { x: 0, y: 20, width: 710, height: 550 });
    assert.deepEqual(fitWindowBounds({ x: -20, y: 1000, width: 5, height: 5 }, { x: -1280, y: 0, width: 1280, height: 800 }, [420, 300]),
        { x: -420, y: 500, width: 420, height: 300 });
});

test('workspace keeps normal bounds and window state independent, with legacy sections still valid', () => {
    const legacy = serializeWorkspace('', 'Precedente', workspace);
    assert.deepEqual(parseWorkspaces(legacy), [{ name: 'Precedente', ...workspace }]);
    for (const [mainWindowState, pdfWindowState] of [
        ['normal', 'closed'], ['maximized', 'minimized'], ['fullscreen', 'visible'],
    ]) {
        const updated = { ...workspace, mainWindowState, pdfWindowState };
        assert.deepEqual(parseWorkspaces(serializeWorkspace(legacy, 'Precedente', updated)), [{ name: 'Precedente', ...updated }]);
    }
    const invalid = serializeWorkspace(legacy, 'Precedente', { ...workspace, mainWindowState: 'normal', pdfWindowState: 'closed' })
        .replace('StatoFinestraPrincipale = normal', 'StatoFinestraPrincipale = altro')
        .replace('StatoFinestraCopione = closed', 'StatoFinestraCopione = altro');
    assert.deepEqual(parseWorkspaces(invalid), [{ name: 'Precedente', ...workspace }]);
});
