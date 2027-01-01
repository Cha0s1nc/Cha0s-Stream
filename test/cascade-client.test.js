'use strict';

// Run: npm test

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { cascadeFetch, cascadeTokenFiles } = require('../cascade-client.js');

test('cascadeFetch uses whichever Cascade token the server accepts', async (t) => {
  // A throwaway home, so the real token files are never read.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-client-'));
  t.mock.method(os, 'homedir', () => home);
  const env = { APPDATA: process.env.APPDATA, XDG_DATA_HOME: process.env.XDG_DATA_HOME };
  for (const k of Object.keys(env)) delete process.env[k];

  let accepts;
  let seen = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    seen.push({ token: req.headers['x-cascade-token'], type: req.headers['content-type'], body });
    res.writeHead(req.headers['x-cascade-token'] === accepts ? 200 : 401).end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
    fs.rmSync(home, { recursive: true, force: true });
    for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v;
  });

  const [nextFile, newFile, oldFile] = cascadeTokenFiles();
  assert.ok([nextFile, newFile, oldFile].every(f => f.startsWith(home)));
  assert.ok(nextFile.includes('dev.fallwater') && newFile.includes('xyz.chaosinc'));
  for (const f of [nextFile, newFile]) fs.mkdirSync(path.dirname(f), { recursive: true });

  const run = async (files, accepted) => {
    for (const [file, token] of [[nextFile, files.next], [newFile, files.new], [oldFile, files.old]]) {
      fs.rmSync(file, { force: true });
      if (token) fs.writeFileSync(file, `${token}\n`);
    }
    accepts = accepted;
    seen = [];
    const res = await cascadeFetch('/cascade/control', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"action":"next"}',
    }, `http://127.0.0.1:${server.address().port}`);
    // Every attempt has to carry the whole request, not only the first.
    for (const s of seen) assert.deepEqual([s.type, s.body], ['application/json', '{"action":"next"}']);
    return [res.status, seen.map((s) => s.token)];
  };

  assert.deepEqual(await run({ new: 'n' }, 'n'), [200, ['n']], 'new file only');
  assert.deepEqual(await run({ old: 'o' }, 'o'), [200, ['o']], 'old file only');
  assert.deepEqual(await run({ new: 'n', old: 'o' }, 'n'), [200, ['n']], 'both, first accepted');
  assert.deepEqual(await run({ new: 'n', old: 'o' }, 'o'), [200, ['n', 'o']], 'both, first refused');
  assert.deepEqual(await run({ next: 'x' }, 'x'), [200, ['x']], 'a Cascade with its next ID');
  assert.deepEqual(await run({ next: 'x', new: 'n' }, 'n'), [200, ['x', 'n']], 'what it left behind is refused');
  assert.deepEqual(await run({}, 'n'), [401, [undefined]], 'neither');
});
