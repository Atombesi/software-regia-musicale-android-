import { Capacitor } from '@capacitor/core';
import type { AtzFile } from './atzFormat';
import { createAndroidAtzPathAdapter } from './atzAndroidPathAdapter';
import { createWindowsAtzPathAdapter } from './atzWindowsPathAdapter';
import { resolveAtzPath, type AtzResolutionContext } from './atzPathResolver';

function installAtzPathDiagnostics() {
    const android = Capacitor.getPlatform() === 'android';
    const adapter = android ? createAndroidAtzPathAdapter()
        : window.electronAPI?.atzPathProbe ? createWindowsAtzPathAdapter(window.electronAPI.atzPathProbe) : undefined;
    if (!adapter) return;

    const resolve = (reference: AtzFile, context: AtzResolutionContext = {}) => resolveAtzPath(reference, context, adapter);
    const diagnostics = {
        platform: adapter.platform,
        nativeBridge: android ? Capacitor.isPluginAvailable('AtzPathProbe') : true,
        resolve,
        async checkWebView(reference: AtzFile, expectedPrefix: string, context: AtzResolutionContext = {}) {
            const expected = new TextEncoder().encode(expectedPrefix);
            if (!android || expected.length < 1 || expected.length > 64) throw new Error('Expected an Android fixture prefix of 1–64 bytes');
            const result = await resolve(reference, context);
            if (result.status !== 'found' || result.readability !== 'verified') return { result, matches: false };
            const url = new URL(result.playbackUrl);
            if (url.origin !== location.origin || !url.pathname.startsWith('/_capacitor_file_/')) {
                throw new Error('Expected a local Capacitor playback URL');
            }
            const controller = new AbortController();
            const timeout = window.setTimeout(() => controller.abort(), 5000);
            try {
                const response = await fetch(url, {
                    headers: { Range: `bytes=0-${expected.length - 1}` },
                    signal: controller.signal,
                    redirect: 'error'
                });
                const reader = response.ok ? response.body?.getReader() : undefined;
                let offset = 0;
                try {
                    while (reader && offset < expected.length) {
                        const { value, done } = await reader.read();
                        if (done) break;
                        for (const byte of value.subarray(0, expected.length - offset)) {
                            if (byte !== expected[offset++]) return { result, matches: false, httpStatus: response.status };
                        }
                    }
                    return { result, matches: offset === expected.length, httpStatus: response.status };
                } finally {
                    await reader?.cancel();
                }
            } finally {
                window.clearTimeout(timeout);
                controller.abort();
            }
        }
    };
    Object.defineProperty(window, 'atzPathDiagnostics', { value: diagnostics, configurable: true });
    console.info('ATZ: diagnostics ready (window.atzPathDiagnostics)');
}

installAtzPathDiagnostics();
