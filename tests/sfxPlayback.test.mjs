import test from 'node:test';
import assert from 'node:assert/strict';
import { getSfxRemaining, getSfxSegment, SfxPlayback, startPlaybackStateBroadcast } from '../utils/sfxPlayback.ts';

class FakeAudio extends EventTarget {
    src = '';
    currentTime = 0;
    duration = NaN;
    volume = 1;
    seeking = false;
    playCalls = 0;
    pauseCalls = 0;
    loadCalls = 0;
    error = null;
    listeners = new Set();

    addEventListener(type, handler) {
        this.listeners.add(handler);
        super.addEventListener(type, handler);
    }

    removeEventListener(type, handler) {
        this.listeners.delete(handler);
        super.removeEventListener(type, handler);
    }

    play() {
        this.playCalls++;
        return new Promise((resolve, reject) => {
            this.resolvePlay = resolve;
            this.rejectPlay = reject;
        });
    }

    pause() { this.pauseCalls++; }
    load() { this.loadCalls++; }
    removeAttribute(key) { assert.equal(key, 'src'); this.src = ''; }
    emit(type) { this.dispatchEvent(new Event(type)); }
    metadata(duration = 10) { this.duration = duration; this.emit('loadedmetadata'); }
    playing() { this.emit('playing'); this.resolvePlay(); }
}

function harness(t) {
    const audios = [];
    const active = new Set();
    const durations = new Map();
    const errors = [];
    const playback = new SfxPlayback({
        createAudio: () => {
            const audio = new FakeAudio();
            audios.push(audio);
            return audio;
        },
        onActive: (index, value) => value ? active.add(index) : active.delete(index),
        onDuration: (index, duration) => durations.set(index, duration),
        onError: (index, error) => errors.push({ index, error }),
    });
    t.after(() => playback.stopAll());
    const start = (index = 0, settings = {}) => {
        playback.start(index, { id: String(index), label: 'SFX', url: 'file:///sfx.wav', ...settings });
        return audios.at(-1);
    };
    return { playback, audios, active, durations, errors, start };
}

function assertReleased(audio) {
    assert.equal(audio.pauseCalls, 1);
    assert.equal(audio.loadCalls, 1);
    assert.equal(audio.src, '');
    assert.equal(audio.listeners.size, 0);
}

test('Mark-In waits for seek and Mark-Out checks the media clock between timeupdate events', (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const { start, playback, active, durations } = harness(t);
    const audio = start(0, { trimStart: 2, trimEnd: 2.035 });
    audio.seeking = true;
    audio.metadata();
    assert.equal(audio.currentTime, 2);
    assert.equal(audio.playCalls, 0);
    audio.seeking = false;
    audio.emit('seeked');
    audio.playing();
    assert.equal(durations.get(0), 10);
    assert.equal(playback.getRemaining(0).percent, 100);
    audio.currentTime = 2.03;
    t.mock.timers.tick(8);
    assert.equal(active.has(0), true);
    audio.currentTime = 2.035;
    t.mock.timers.tick(8);
    assert.equal(active.has(0), false);
    assert.equal(playback.getRemaining(0), undefined);
    assertReleased(audio);
});

test('zero Mark-Out uses the natural end, and an ended event releases the slot', (t) => {
    const { start, active, playback } = harness(t);
    const audio = start(0, { trimStart: 3, trimEnd: 0 });
    audio.metadata(8);
    audio.playing();
    assert.deepEqual(playback.getRemaining(0), { seconds: 5, percent: 100 });
    audio.currentTime = 7.5;
    audio.emit('timeupdate');
    assert.equal(active.has(0), true);
    audio.emit('ended');
    assert.equal(active.has(0), false);
    assertReleased(audio);
});

test('invalid intervals never start and a Mark-Out past EOF is clamped', (t) => {
    const { start, errors } = harness(t);
    for (const settings of [{ trimStart: -1 }, { trimEnd: -1 }, { trimStart: 10 }, { trimStart: 5, trimEnd: 4 }, { trimEnd: Infinity }]) {
        const audio = start(0, settings);
        audio.metadata(10);
        assert.equal(audio.playCalls, 0);
        assertReleased(audio);
    }
    assert.equal(errors.length, 5);
    assert.deepEqual(getSfxSegment({ trimStart: 3, trimEnd: 50 }, 10), { start: 3, end: 10 });
    assert.equal(getSfxSegment({}, Infinity), undefined);
});

test('a zero gain and a zero master gain mute ordinary SFX', (t) => {
    const { start, playback } = harness(t);
    const mutedSlot = start(0, { customGain: 0 });
    const normalSlot = start(1);
    for (const audio of [mutedSlot, normalSlot]) {
        audio.metadata();
        audio.playing();
    }
    assert.equal(mutedSlot.volume, 0);
    assert.equal(normalSlot.volume, 1);
    playback.setMasterGain(0);
    assert.equal(normalSlot.volume, 0);
    playback.setMasterGain(0.5);
    assert.equal(normalSlot.volume, 0.5);
    assert.equal(mutedSlot.volume, 0);
});

test('fade is limited to the segment, retains its factor on master changes, and uses the launch settings', (t) => {
    const { playback, audios } = harness(t);
    const item = { url: 'file:///sfx.wav', trimStart: 2, trimEnd: 4, customGain: 0.8, hasFadeOut: true, fadeOutDuration: 10 };
    playback.start(0, item);
    const audio = audios[0];
    Object.assign(item, { trimEnd: 8, customGain: 0, hasFadeOut: false });
    audio.metadata();
    audio.playing();
    assert.equal(audio.volume, 0.8);
    audio.currentTime = 3;
    audio.emit('timeupdate');
    assert.equal(audio.volume, 0.4);
    playback.setMasterGain(0.5);
    assert.equal(audio.volume, 0.2);
    audio.currentTime = 4;
    audio.emit('timeupdate');
    assertReleased(audio);
});

test('a short fade starts at the configured point and a zero-length fade leaves gain constant', (t) => {
    const { start } = harness(t);
    const fade = start(0, { trimEnd: 5, hasFadeOut: true, fadeOutDuration: 1 });
    const zero = start(1, { trimEnd: 5, hasFadeOut: true, fadeOutDuration: 0 });
    for (const audio of [fade, zero]) {
        audio.metadata();
        audio.playing();
        audio.currentTime = 3;
        audio.emit('timeupdate');
        assert.equal(audio.volume, 1);
        audio.currentTime = 4.5;
        audio.emit('timeupdate');
    }
    assert.equal(fade.volume, 0.5);
    assert.equal(zero.volume, 1);
});

test('all nine slots play independently and stopping one leaves the others active', (t) => {
    const { start, playback, active, audios } = harness(t);
    for (let index = 0; index < 9; index++) {
        const audio = start(index, { trimStart: index, trimEnd: index + 1 });
        audio.metadata();
        audio.playing();
        assert.equal(playback.getPosition(index), index);
    }
    assert.equal(active.size, 9);
    playback.stop(4);
    assert.equal(active.size, 8);
    assertReleased(audios[4]);
    assert.equal(audios[5].pauseCalls, 0);
    assert.equal(playback.getRemaining(5).percent, 100);
});

test('rapid clicks cancel metadata and pending play without duplicating a slot or stopping its replacement', async (t) => {
    const { start, playback, active, audios, errors } = harness(t);
    const first = start();
    start();
    assert.equal(audios.length, 1);
    assert.equal(playback.stop(0), true);
    first.metadata();
    assert.equal(first.playCalls, 0);
    assertReleased(first);

    const pending = start();
    pending.metadata();
    assert.equal(pending.playCalls, 1);
    assert.equal(playback.stop(0), true);
    const next = start(0, { trimStart: 1 });
    next.metadata();
    next.playing();
    pending.rejectPlay(new Error('aborted old playback'));
    pending.emit('ended');
    await Promise.resolve();
    assert.equal(playback.getPosition(0), 1);
    assert.equal(active.has(0), true);
    assert.equal(errors.length, 0);
    assertReleased(pending);
    playback.stop(0);
    const restarted = start(0, { trimStart: 1 });
    restarted.metadata();
    assert.equal(restarted.currentTime, 1);
});

test('play rejection, media error and playlist cleanup release pending and active elements', async (t) => {
    const { start, playback, errors, active } = harness(t);
    const rejected = start(0);
    rejected.metadata();
    rejected.rejectPlay(new Error('decode failed'));
    await Promise.resolve();
    assertReleased(rejected);
    const failed = start(1);
    failed.metadata();
    failed.playing();
    failed.emit('error');
    assert.equal(errors.length, 2);
    assert.equal(active.size, 0);
    assertReleased(failed);
    const pending = start(2);
    const playing = start(3);
    playing.metadata();
    playing.playing();
    playback.stopAll();
    playback.stopAll();
    assert.equal(active.size, 0);
    assertReleased(pending);
    assertReleased(playing);
});

test('remaining time and percent use the trimmed region and are bounded at both ends', () => {
    const segment = getSfxSegment({ trimStart: 2, trimEnd: 6 }, 7);
    assert.deepEqual(getSfxRemaining(segment, 0), { seconds: 4, percent: 100 });
    assert.deepEqual(getSfxRemaining(segment, 4), { seconds: 2, percent: 50 });
    assert.equal(Math.ceil(getSfxRemaining(segment, 5.9).seconds), 1);
    assert.deepEqual(getSfxRemaining(segment, 8), { seconds: 0, percent: 0 });
});

test('state broadcast keeps its 200 ms cadence while both playback positions change', (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const { start, playback } = harness(t);
    const audio = start(0, { trimStart: 2 });
    audio.metadata();
    audio.playing();
    const packets = [];
    let currentTime = 0;
    const stop = startPlaybackStateBroadcast(() => packets.push({ currentTime, sfxProgress: { 0: playback.getPosition(0) } }));
    t.after(stop);
    for (let step = 1; step <= 40; step++) {
        currentTime = step / 40;
        audio.currentTime = 2 + currentTime;
        t.mock.timers.tick(25);
        assert.equal(packets.length, Math.floor(step / 8));
    }
    assert.deepEqual(packets[0], { currentTime: 0.2, sfxProgress: { 0: 2.2 } });
    assert.deepEqual(packets.at(-1), { currentTime: 1, sfxProgress: { 0: 3 } });
    stop();
    t.mock.timers.tick(200);
    assert.equal(packets.length, 5);
});
