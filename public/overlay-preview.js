'use strict';

// Test samples from the dashboard's Overlay editor. Accepted only in ?preview=1
// and only from the page framing us, on our own origin, so nothing OBS loads
// can be fed fake events.
//
// Returns sampled(event): true once a sample of that kind has arrived, so the
// page can stop mixing live events of that kind into the preview.
function previewSamples(onSample, win = window) {
  const seen = new Set();
  if (new URLSearchParams(win.location.search).get('preview') === '1') {
    win.addEventListener('message', e => {
      if (e.source !== win.parent || e.origin !== win.location.origin) return;
      if (typeof e.data?.event !== 'string') return;
      seen.add(e.data.event);
      onSample(e.data);
    });
  }
  return event => seen.has(event);
}

if (typeof module !== 'undefined' && module.exports) module.exports = { previewSamples };
