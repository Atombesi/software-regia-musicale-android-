import test from 'node:test';
import assert from 'node:assert/strict';
import { windowsAudioSelection } from '../utils/windowsAudioSelection.ts';

const alpha = { name: 'Alba.wav', path: 'D:\\Musiche\\Alba.wav' };
const beta = { name: 'Buio.mp3', path: 'E:\\Altro\\Buio.mp3' };

test('adding tracks sorts an array-like picker selection without changing the files or paths', () => {
    const selection = { 0: beta, 1: alpha, length: 2 };
    const files = windowsAudioSelection(selection, 'track');
    assert.deepEqual(files, [alpha, beta]);
    assert.equal(files[0], alpha);
    assert.equal(selection[0], beta);
});

test('adding one track and the SFX and relink pickers keep their single selection behavior', () => {
    assert.deepEqual(windowsAudioSelection([beta], 'track'), [beta]);
    assert.deepEqual(windowsAudioSelection([beta, alpha], 'sfx'), [beta]);
    assert.deepEqual(windowsAudioSelection([beta, alpha], 'relink'), [beta]);
    assert.deepEqual(windowsAudioSelection([], 'track'), []);
});
