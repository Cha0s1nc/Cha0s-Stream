// Links like fallwater-crosscurrent://music/next (url-actions.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { URL_SCHEME, parseAppUrl: p, urlsInArgv, oldestPending } = require('../url-actions');

test('the scheme is the one package.json and the Flatpak register', () => {
  const pkg = require('../package.json');
  assert.deepEqual(pkg.build.protocols[0].schemes, [URL_SCHEME]);
  const desktop = require('fs').readFileSync(require('path').join(__dirname, '../packaging/flatpak/dev.fallwater.crosscurrent.desktop'), 'utf8');
  assert.match(desktop, new RegExp(`^MimeType=x-scheme-handler/${URL_SCHEME};$`, 'm'));
});

test('music, in either form and any letter case', () => {
  assert.deepEqual(p('fallwater-crosscurrent://music/next'), { kind: 'music', action: 'next' });
  assert.deepEqual(p('fallwater-crosscurrent:music/next'), { kind: 'music', action: 'next' });
  assert.deepEqual(p('FALLWATER-CROSSCURRENT://Music/Previous/'), { kind: 'music', action: 'prev' });
  assert.deepEqual(p('fallwater-crosscurrent://music/play'), { kind: 'music', action: 'play' });
  assert.deepEqual(p('fallwater-crosscurrent://music/pause'), { kind: 'music', action: 'pause' });
  assert.equal(p('fallwater-crosscurrent://music/stop'), null);
  assert.equal(p('fallwater-crosscurrent://music'), null);
});

test('scenes, sources and sounds by name', () => {
  assert.deepEqual(p('fallwater-crosscurrent://scene?name=Just%20Chatting'), { kind: 'scene', name: 'Just Chatting' });
  assert.deepEqual(p('fallwater-crosscurrent://source?name=Cam&visible=off'), { kind: 'source', name: 'Cam', visible: false });
  assert.deepEqual(p('fallwater-crosscurrent://source?name=Cam&visible=ON'), { kind: 'source', name: 'Cam', visible: true });
  assert.equal(p('fallwater-crosscurrent://source?name=Cam'), null);
  assert.equal(p('fallwater-crosscurrent://scene'), null);
  assert.equal(p(`fallwater-crosscurrent://scene?name=${'x'.repeat(101)}`), null);
  assert.equal(p('fallwater-crosscurrent://scene?name=a%0Ab'), null);
  assert.deepEqual(p('fallwater-crosscurrent://sound?name=airhorn'), { kind: 'sound', name: 'airhorn' });
});

test('a sound is never an address or a path', () => {
  for (const bad of ['https%3A%2F%2Fexample.com%2Fx.mp3', '%2Fetc%2Fpasswd', '..%2Fsecret', 'C%3A%5Cx', '.hidden', 'a%5Cb']) {
    assert.equal(p(`fallwater-crosscurrent://sound?name=${bad}`), null, bad);
  }
});

test('the queue, show and chat', () => {
  assert.deepEqual(p('fallwater-crosscurrent://queue/approve-next'), { kind: 'queue', action: 'approve-next' });
  assert.deepEqual(p('fallwater-crosscurrent://queue/skip-next'), { kind: 'queue', action: 'skip-next' });
  assert.equal(p('fallwater-crosscurrent://queue/approve-all'), null);
  assert.deepEqual(p('fallwater-crosscurrent://show'), { kind: 'show' });
  assert.deepEqual(p('fallwater-crosscurrent://chat'), { kind: 'chat' });
});

test('nothing that stops the stream, sends chat or runs a command', () => {
  for (const a of ['killswitch', 'run?script=x', 'stream/stop', 'stream/start', 'recording/stop', 'chat/send?text=hi', 'command?cmd=run']) {
    assert.equal(p(`fallwater-crosscurrent://${a}`), null, a);
  }
  assert.equal(p('crosscurrent://music/next'), null);
  assert.equal(p('https://example.com/music/next'), null);
  assert.equal(p(`fallwater-crosscurrent://music/next?${'x'.repeat(600)}`), null);
  assert.equal(p(42), null);
});

test('a launch passes on only its links', () => {
  assert.deepEqual(urlsInArgv(['/app/stream', '--ozone-platform=x11', 'fallwater-crosscurrent://show']), ['fallwater-crosscurrent://show']);
  assert.deepEqual(urlsInArgv(undefined), []);
});

test('approve-next and skip-next take the request that has waited longest', () => {
  const queue = [
    { id: 'b', status: 'pending', addedAt: '2026-12-30T06:02:00Z' },
    { id: 'a', status: 'approved', addedAt: '2026-12-30T06:00:00Z' },
    { id: 'c', status: 'pending', addedAt: '2026-12-30T06:01:00Z' },
  ];
  assert.equal(oldestPending(queue).id, 'c');
  assert.equal(oldestPending([]), null);
});
