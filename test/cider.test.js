'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { webLink, catalogId } = require('../cider');
const { trackMatchesEntry } = require('../queue-lifecycle');

test('only http(s) links are kept', () => {
  assert.equal(webLink('https://music.apple.com/us/album/x/1?i=2'), 'https://music.apple.com/us/album/x/1?i=2');
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'music.apple.com/x', '', undefined]) assert.equal(webLink(bad), null);
});

test('a library id is never passed off as a catalog id', () => {
  assert.equal(catalogId({ id: 'i.abc', catalogId: '123' }), '123');
  assert.equal(catalogId({ id: '456' }), '456');
  assert.equal(catalogId({ id: 'i.abc' }), null);
  assert.equal(catalogId(undefined), null);
  // so an uploaded library track still matches its request by name
  const entry = { resolvedItem: { id: '123', name: 'Kerala', artist: 'Bonobo' } };
  assert.ok(trackMatchesEntry({ id: catalogId({ id: 'i.abc' }), title: 'Kerala', artist: 'Bonobo' }, entry));
});

test('{link} leaves no stray space or separator when there is no link', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'listener.js'), 'utf8');
  const fill = new Function(`${src.match(/function fillTemplate[\s\S]*?\n}\n/)[0]} return fillTemplate;`)();
  const song = 'Bonobo \u2014 Kerala';
  for (const t of ['Now playing: {song} {link}', 'Now playing: {song} | {link}', 'Now playing: {song} - {link}', 'Now playing: {song}']) {
    assert.equal(fill(t, { song }), `Now playing: ${song}`);
  }
  assert.equal(fill('Now playing: {song} {link}', { song, link: 'https://x.test/?a=$&' }), `Now playing: ${song} https://x.test/?a=$&`);
  assert.equal(fill('{song}', { song: 'the {link} song' }), 'the {link} song');
});
