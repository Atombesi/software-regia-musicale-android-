import test from 'node:test';
import assert from 'node:assert/strict';
import { canReadPadScript, canReadPlaylistMedia, canSendRemoteCommand, isRemotePad, pendingRemotePermissions, togglePadPermission } from '../electron/remotePadPermissions.mjs';

test('PAD grants script, SFX and playlist control separately', () => {
    for (const mode of [undefined, 'chat', 'full', 'pad']) assert.equal(canReadPadScript(mode), false);
    for (const mode of ['pad-script', 'pad-both']) assert.equal(canReadPadScript(mode), true);
    for (const mode of [undefined, 'pad-script']) assert.equal(canReadPlaylistMedia(mode), false);
    for (const mode of ['full', 'chat', 'pad', 'pad-both']) assert.equal(canReadPlaylistMedia(mode), true);

    for (const mode of ['pad', 'pad-both']) {
        assert.equal(canSendRemoteCommand(mode, 'SFX'), true);
        assert.equal(canSendRemoteCommand(mode, 'SET_SFX_VOLUME'), true);
        assert.equal(canSendRemoteCommand(mode, 'PLAY'), false);
        assert.equal(canSendRemoteCommand(mode, 'SAVE_PLAYLIST'), false);
    }
    for (const mode of ['chat', 'pad-script']) {
        assert.equal(canSendRemoteCommand(mode, 'SFX'), false);
        assert.equal(canSendRemoteCommand(mode, 'CHAT_CHAT_MSG'), true);
    }
    assert.equal(canSendRemoteCommand('full', 'PLAY'), true);
    assert.equal(canSendRemoteCommand('full', 'SET_PERMISSION'), false);
    assert.equal(canSendRemoteCommand('full', 'SYNC_PAD_SCRIPT'), false);
});

test('PAD checkboxes preserve at least one function and map to the existing wire permissions', () => {
    assert.equal(isRemotePad('full'), false);
    assert.equal(isRemotePad('chat'), false);
    for (const mode of ['pad', 'pad-script', 'pad-both']) assert.equal(isRemotePad(mode), true);
    assert.equal(togglePadPermission('pad', 'sfx'), 'pad');
    assert.equal(togglePadPermission('pad', 'script'), 'pad-both');
    assert.equal(togglePadPermission('pad-both', 'sfx'), 'pad-script');
    assert.equal(togglePadPermission('pad-both', 'script'), 'pad');
    assert.equal(togglePadPermission('pad-script', 'script'), 'pad-script');
    assert.equal(togglePadPermission('pad-script', 'sfx'), 'pad-both');
});

test('confirmation includes new devices and only changed permissions for authorized devices', () => {
    const clients = [
        { id: 'a', locked: true, permissionMode: 'chat', permissionConfirmed: false },
        { id: 'b', permissionMode: 'pad', permissionConfirmed: true },
        { id: 'c', permissionMode: 'full', permissionConfirmed: true },
    ];
    const drafts = { a: 'pad-script', b: 'pad-both', c: 'full', disconnected: 'pad' };
    assert.deepEqual(pendingRemotePermissions(clients, drafts), [
        { id: 'a', mode: 'pad-script' }, { id: 'b', mode: 'pad-both' },
    ]);
    assert.deepEqual(pendingRemotePermissions(clients, {}), [{ id: 'a', mode: 'chat' }]);
    assert.deepEqual(pendingRemotePermissions(clients.map(client => ({
        ...client, permissionConfirmed: true, permissionMode: drafts[client.id],
    })), drafts), []);
    assert.equal(clients[1].permissionMode, 'pad');
});
