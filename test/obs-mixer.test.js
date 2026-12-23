'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { clampDb, dbText, streamTrack, reachesStream, countOnStream, pickMic, meterLevels, setMute, setMonitor } = require('../obs-mixer');
const { sliderDb } = require('../public/mixer-db');

const input = (name, kind = 'wasapi_input_capture') => ({ name, kind });

test('mic: the saved one, then Mic/Aux 1 to 4, then the first input device', () => {
  const inputs = [input('Game', 'wasapi_process_output_capture'), input('Cam', 'dshow_input'), input('USB'), input('Mic/Aux')];
  const special = { mic1: 'Gone', mic2: 'Mic/Aux' };
  assert.equal(pickMic('Cam', special, inputs).name, 'Cam');
  assert.equal(pickMic('Unplugged', special, inputs).name, 'Mic/Aux');
  assert.equal(pickMic('', {}, inputs).name, 'USB');
  assert.deepEqual(pickMic('', special, inputs).candidates, ['Mic/Aux', 'USB', 'Cam']);
  assert.equal(pickMic('', {}, [input('Cam', 'dshow_input')]).name, null);
  // A saved choice of any audio source stays listed.
  assert.ok(pickMic('Game', {}, inputs).candidates.includes('Game'));
});

test('stream track: 1 in Simple mode and when unreadable, the chosen one in Advanced', () => {
  assert.equal(streamTrack('Simple', '3'), '1');
  assert.equal(streamTrack('Advanced', '3'), '3');
  assert.equal(streamTrack('Advanced', null), '1');
  assert.equal(streamTrack('Advanced', '9'), '1');
  assert.equal(streamTrack(undefined, undefined), '1');
});

test('on stream: live, on the track, not muted, and not old monitor only', () => {
  const only = 'OBS_MONITORING_TYPE_MONITOR_ONLY';
  assert.equal(reachesStream({ 1: true }, '1', only), false);
  assert.equal(reachesStream({ 1: true }, '1', 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT'), true);
  assert.equal(reachesStream({ 1: true }, '2'), false);
  const i = (live, stream, muted) => ({ live, stream, muted });
  assert.deepEqual(countOnStream([i(true, true, false), i(true, true, true), i(true, reachesStream({ 1: true }, '1', only), false), i(false, true, false)]), { on: 1, of: 3 });
});

test('levels are clamped and worded', () => {
  assert.equal(clampDb(12), 0);
  assert.equal(clampDb(-400), -100);
  assert.equal(clampDb(-6.5), -6.5);
  for (const bad of ['-6', null, undefined, NaN, Infinity]) assert.equal(clampDb(bad), null);
  assert.equal(dbText(-100), 'Silent');
  assert.equal(dbText(-2), '-2.0 dB');
  assert.equal(dbText(0), '0.0 dB');
  assert.equal(dbText(3.5), '+3.5 dB');
  assert.equal(sliderDb(-60), -100);
  assert.equal(sliderDb(-59.5), -59.5);
});

test('meters take the loudest channel, and silence is the floor', () => {
  assert.deepEqual(meterLevels([{ inputName: 'a', inputLevelsMul: [[0, 0.1, 1], [0, 1, 1]] }, { inputName: 'b', inputLevelsMul: [] }]), [['a', 0], ['b', -100]]);
});

test('a mute OBS accepts but ignores is an error', async () => {
  const obs = { call: async (type) => (type === 'GetInputMute' ? { inputMuted: false } : {}) };
  await assert.rejects(setMute(obs, 'Mic', true), /did not change/);
});

test('old OBS: turning headphones off a monitor only source takes it off the stream track first', async () => {
  let type = 'OBS_MONITORING_TYPE_MONITOR_ONLY', track = true;
  const sets = [];
  const obs = {
    callBatch: async () => [{ requestStatus: { result: false } }, { requestStatus: { result: false } }],
    call: async (request, data) => {
      if (request.startsWith('Set')) sets.push(request);
      if (request === 'GetVersion') return { availableRequests: [] };
      if (request === 'SetInputAudioTracks') track = data.inputAudioTracks[1];
      if (request === 'SetInputAudioMonitorType') type = data.monitorType;
      return { monitorType: type, inputAudioTracks: { 1: track } };
    },
  };
  await setMonitor(obs, 'Music', false);
  assert.deepEqual(sets, ['SetInputAudioTracks', 'SetInputAudioMonitorType']);
  assert.equal(track, false);
});
