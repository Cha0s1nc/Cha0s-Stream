'use strict';
// Turns what obs-websocket answers into what the dashboard shows. Kept out of
// listener.js so a test can require it without starting servers.

/**
 * OBS has no bitrate, only a running byte count, so it is the change between two
 * reads of GetStreamStatus. Null until there are two reads of the same stream.
 */
function makeBitrateMeter() {
  let prev = null, kbps = null;
  return function (stream, now) {
    if (!stream.outputActive) { prev = null; return (kbps = null); }
    const s = { bytes: stream.outputBytes, duration: stream.outputDuration, at: now };
    // Counters going backwards means a new stream. After a long gap (nobody was
    // looking) the average would cover time that is no longer interesting.
    if (!prev || s.bytes < prev.bytes || s.duration < prev.duration || s.at - prev.at > 15000) {
      prev = s;
      return (kbps = null);
    }
    // Two dashboards polling together would otherwise measure a few milliseconds.
    if (s.at - prev.at < 1000) return kbps;
    kbps = Math.round((s.bytes - prev.bytes) * 8 / (s.at - prev.at)); // bytes per ms * 8 = kbit per s
    prev = s;
    return kbps;
  };
}

const KINDS = {
  browser_source: 'Browser', image_source: 'Image', slideshow: 'Image slideshow', ffmpeg_source: 'Media',
  vlc_source: 'VLC video', text_gdiplus: 'Text', text_ft2_source: 'Text', color_source: 'Color',
  game_capture: 'Game capture', window_capture: 'Window capture', xcomposite_input: 'Window capture',
  monitor_capture: 'Screen capture', display_capture: 'Screen capture', screen_capture: 'Screen capture',
  xshm_input: 'Screen capture', 'pipewire-desktop-capture-source': 'Screen capture',
  dshow_input: 'Video capture device', av_capture_input: 'Video capture device', 'macos-avcapture': 'Video capture device',
  v4l2_input: 'Video capture device', wasapi_input_capture: 'Audio input', coreaudio_input_capture: 'Audio input',
  pulse_input_capture: 'Audio input', wasapi_output_capture: 'Audio output', coreaudio_output_capture: 'Audio output',
  pulse_output_capture: 'Audio output', wasapi_process_output_capture: 'Application audio', sck_audio_capture: 'Application audio',
};

/** A GetSceneItemList entry in plain words. */
function sourceKind(item) {
  if (item.isGroup) return 'Group';
  if (item.sourceType === 'OBS_SOURCE_TYPE_SCENE') return 'Scene';
  const kind = String(item.inputKind || '').replace(/_v\d+$/, '');
  return Object.hasOwn(KINDS, kind) ? KINDS[kind] : 'Other';
}

module.exports = { makeBitrateMeter, sourceKind };
