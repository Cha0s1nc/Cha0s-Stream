'use strict';
// The Mixer page's view of OBS's own audio. Takes the OBS connection as an
// argument, so a test can require it without starting servers.

const { sourceKind } = require('./obs-stats');
const { clampDb, dbText } = require('./public/mixer-db');

const MIC_KINDS = ['wasapi_input_capture', 'coreaudio_input_capture', 'pulse_input_capture', 'alsa_input_capture'];
const CAMERA_KINDS = ['dshow_input', 'av_capture_input', 'macos-avcapture', 'v4l2_input'];
const MONITOR = 'OBS_MONITORING_TYPE_';
const bare = (kind) => String(kind || '').replace(/_v\d+$/, '');

/** The track that goes out: the chosen one in Advanced mode, track 1 otherwise or when unreadable. */
function streamTrack(mode, index) {
  const n = Number(index);
  return mode === 'Advanced' && Number.isInteger(n) && n >= 1 && n <= 6 ? String(n) : '1';
}

/** Whether a source ends up in the stream. "Monitor only" keeps it out no matter the track. */
function reachesStream(tracks, track, monitorType) {
  return !!tracks?.[track] && monitorType !== `${MONITOR}MONITOR_ONLY`;
}

function countOnStream(inputs) {
  const live = inputs.filter(i => i.live);
  return { on: live.filter(i => i.stream && !i.muted).length, of: live.length };
}

/** The saved mic if it is still there, then OBS's Mic/Aux 1 to 4, then the first audio input device. */
function pickMic(saved, special, inputs) {
  const names = inputs.map(i => i.name);
  const globals = [special.mic1, special.mic2, special.mic3, special.mic4].filter(n => names.includes(n));
  const devices = inputs.filter(i => MIC_KINDS.includes(bare(i.kind))).map(i => i.name);
  const cameras = inputs.filter(i => CAMERA_KINDS.includes(bare(i.kind))).map(i => i.name);
  const name = names.includes(saved) ? saved : globals[0] ?? devices[0] ?? null;
  // A webcam's mic can be picked, but is never guessed.
  return { name, candidates: [...new Set([...globals, ...devices, ...cameras, ...(name ? [name] : [])])] };
}

// One round trip. A failed request answers null, so one bad source cannot take the page down.
async function batch(obs, requests) {
  if (!requests.length) return [];
  const results = await obs.callBatch(requests.map(([requestType, requestData]) => ({ requestType, requestData })));
  return results.map(r => (r.requestStatus.result ? r.responseData : null));
}

const param = (parameterCategory, parameterName) => ['GetProfileParameter', { parameterCategory, parameterName }];
const paramValue = (r) => r?.parameterValue ?? r?.defaultParameterValue;

async function readTrack(obs) {
  const [mode, index] = await batch(obs, [param('Output', 'Mode'), param('AdvOut', 'TrackIndex')]);
  return streamTrack(paramValue(mode), paramValue(index));
}

// obs-websocket 5.8 replaced the monitor types with a plain on or off.
async function hasMonitorSwitch(obs) {
  const { availableRequests } = await obs.call('GetVersion');
  return availableRequests.includes('SetInputAudioMonitorEnabled');
}

/** Scene name -> names of every source in it, looking inside groups and nested scenes. */
async function sceneContents(obs, scenes) {
  const lists = await batch(obs, scenes.map(sceneName => ['GetSceneItemList', { sceneName }]));
  const items = new Map(scenes.map((s, i) => [s, lists[i]?.sceneItems || []]));
  const groups = [...new Set([...items.values()].flat().filter(i => i.isGroup).map(i => i.sourceName))];
  const inside = await batch(obs, groups.map(sceneName => ['GetGroupSceneItemList', { sceneName }]));
  const nested = new Map([...items, ...groups.map((g, i) => [g, inside[i]?.sceneItems || []])]);
  const walk = (name, seen) => {
    for (const item of nested.get(name) || []) {
      if (seen.has(item.sourceName)) continue;
      seen.add(item.sourceName);
      walk(item.sourceName, seen);
    }
    return seen;
  };
  return new Map(scenes.map(s => [s, walk(s, new Set())]));
}

async function readMixer(obs, { savedMic, overlayNames = new Set() } = {}) {
  const [list, special, all, track, monitorSwitch] = await Promise.all([
    obs.call('GetSceneList'), obs.call('GetSpecialInputs'), obs.call('GetInputList', {}),
    readTrack(obs), hasMonitorSwitch(obs),
  ]);
  const scenes = list.scenes.map(s => s.sceneName).reverse();
  const contents = await sceneContents(obs, scenes);
  const globals = new Set(Object.values(special).filter(Boolean));
  const monitorRequest = monitorSwitch ? 'GetInputAudioMonitorEnabled' : 'GetInputAudioMonitorType';
  const facts = await batch(obs, all.inputs.flatMap(({ inputName }) => [
    ['GetInputVolume', { inputName }], ['GetInputMute', { inputName }], ['GetInputAudioTracks', { inputName }],
    [monitorRequest, { inputName }], ['GetSourceActive', { sourceName: inputName }],
  ]));

  const inputs = [];
  all.inputs.forEach(({ inputName: name, inputKind: kind }, n) => {
    const [volume, mute, tracks, monitor, active] = facts.slice(n * 5, n * 5 + 5);
    if (!volume) return; // no audio
    const words = overlayNames.has(name) ? 'Crosscurrent overlay' : sourceKind({ inputKind: kind });
    inputs.push({
      name, rawKind: kind,
      kind: words === 'Other' ? 'Audio' : words,
      live: globals.has(name) || !!active?.videoActive,
      scenes: scenes.filter(s => contents.get(s).has(name)),
      db: volume.inputVolumeDb ?? -100, // silent comes back as null over JSON
      muted: !!mute?.inputMuted,
      stream: reachesStream(tracks?.inputAudioTracks, track, monitor?.monitorType),
      monitor: monitorSwitch ? !!monitor?.monitorEnabled : !!monitor && monitor.monitorType !== `${MONITOR}NONE`,
    });
  });

  const mic = pickMic(savedMic, special, inputs.map(i => ({ name: i.name, kind: i.rawKind })));
  const source = inputs.find(i => i.name === mic.name);
  mic.muted = !!source?.muted;
  // Unmuted is not enough for viewers to hear it: it also has to be playing now, and sent to the stream.
  mic.onStream = !!source && source.live && source.stream;
  inputs.sort((a, b) => (b.name === mic.name) - (a.name === mic.name));
  for (const i of inputs) delete i.rawKind;
  return { scene: list.currentProgramSceneName, track, mic, onStream: countOnStream(inputs), inputs };
}

// OBS can answer yes and do nothing, and a button must never show what did not happen.
const refused = () => new Error('OBS did not change it');

async function setMute(obs, inputName, inputMuted) {
  await obs.call('SetInputMute', { inputName, inputMuted });
  if ((await obs.call('GetInputMute', { inputName })).inputMuted !== inputMuted) throw refused();
}

const monitorType = async (obs, inputName) => (await obs.call('GetInputAudioMonitorType', { inputName })).monitorType;
const setMonitorType = (obs, inputName, type) => obs.call('SetInputAudioMonitorType', { inputName, monitorType: MONITOR + type });

async function setTrack(obs, inputName, track, on) {
  // Only the named track is sent, so OBS leaves the other five alone.
  await obs.call('SetInputAudioTracks', { inputName, inputAudioTracks: { [track]: on } });
  if (!!(await obs.call('GetInputAudioTracks', { inputName })).inputAudioTracks[track] !== on) throw refused();
}

async function setStream(obs, name, on) {
  await setTrack(obs, name, await readTrack(obs), on);
  // Old "monitor only" keeps a source off the stream whatever its tracks say.
  if (on && !(await hasMonitorSwitch(obs)) && await monitorType(obs, name) === `${MONITOR}MONITOR_ONLY`) {
    await setMonitorType(obs, name, 'MONITOR_AND_OUTPUT');
    if (await monitorType(obs, name) !== `${MONITOR}MONITOR_AND_OUTPUT`) throw refused();
  }
}

async function setMonitor(obs, inputName, on) {
  if (await hasMonitorSwitch(obs)) {
    await obs.call('SetInputAudioMonitorEnabled', { inputName, monitorEnabled: on });
    if ((await obs.call('GetInputAudioMonitorEnabled', { inputName })).monitorEnabled !== on) throw refused();
    return;
  }
  const now = await monitorType(obs, inputName);
  if (on === (now !== `${MONITOR}NONE`)) return;
  // Leaving "monitor only" must not quietly put the source on air.
  if (now === `${MONITOR}MONITOR_ONLY`) await setTrack(obs, inputName, await readTrack(obs), false);
  await setMonitorType(obs, inputName, on ? 'MONITOR_AND_OUTPUT' : 'NONE');
  if ((await monitorType(obs, inputName) !== `${MONITOR}NONE`) !== on) throw refused();
}

/** InputVolumeMeters -> [name, peak in dB] pairs. */
function meterLevels(inputs) {
  return inputs.map(i => {
    const peak = Math.max(0, ...(i.inputLevelsMul || []).map(channel => channel[1]));
    return [i.inputName, peak > 0 ? Math.max(-100, Math.round(200 * Math.log10(peak)) / 10) : -100];
  });
}

module.exports = {
  clampDb, dbText, streamTrack, reachesStream, countOnStream, pickMic, meterLevels,
  readMixer, setMute, setStream, setMonitor,
};
