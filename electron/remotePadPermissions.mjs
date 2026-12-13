export function isRemotePad(mode) {
    return mode === 'pad' || mode === 'pad-script' || mode === 'pad-both';
}

export function togglePadPermission(mode, option) {
    if (mode === 'pad-both') return option === 'sfx' ? 'pad-script' : 'pad';
    if ((mode === 'pad' && option === 'script') || (mode === 'pad-script' && option === 'sfx')) return 'pad-both';
    return mode;
}

export function canReadPadScript(mode) {
    return mode === 'pad-script' || mode === 'pad-both';
}

export function canReadPlaylistMedia(mode) {
    return mode === 'full' || mode === 'chat' || mode === 'pad' || mode === 'pad-both';
}

export function canSendRemoteCommand(mode, type) {
    if (typeof type !== 'string') return false;
    if (['CHAT_CALL_REQ', 'CHAT_CALL_ACC', 'CHAT_CALL_END', 'CHAT_CHAT_MSG'].includes(type)) return true;
    if (mode === 'full') return [
        'PLAY', 'PAUSE', 'STOP', 'NEXT', 'PREV', 'FADE', 'SET_VOLUME', 'SET_SFX_VOLUME',
        'SFX', 'SELECT_SONG', 'SAVE_PLAYLIST', 'UPDATE_SONG', 'SET_MODE', 'RESET', 'EXECUTE_SHOW',
    ].includes(type);
    return (mode === 'pad' || mode === 'pad-both') && (type === 'SFX' || type === 'SET_SFX_VOLUME');
}

export function pendingRemotePermissions(clients, drafts) {
    return clients.flatMap(client => {
        const effective = client.permissionMode ?? (client.locked ? 'chat' : 'full');
        const mode = Object.hasOwn(drafts, client.id) ? drafts[client.id] : effective;
        return client.permissionConfirmed && mode === effective ? [] : [{ id: client.id, mode }];
    });
}
