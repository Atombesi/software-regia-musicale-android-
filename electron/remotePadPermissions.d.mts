export type RemotePermission = 'full' | 'chat' | 'pad' | 'pad-script' | 'pad-both';
export function canReadPadScript(mode: RemotePermission): boolean;
export function canReadPlaylistMedia(mode: RemotePermission): boolean;
export function canSendRemoteCommand(mode: RemotePermission, type: unknown): boolean;
export function isRemotePad(mode: RemotePermission): boolean;
export function togglePadPermission(mode: RemotePermission, option: 'sfx' | 'script'): RemotePermission;

export function pendingRemotePermissions(clients: readonly {
    id: string; permissionMode?: RemotePermission; locked?: boolean; permissionConfirmed?: boolean;
}[], drafts: Partial<Record<string, RemotePermission>>): { id: string; mode: RemotePermission }[];
