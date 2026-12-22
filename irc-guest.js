'use strict';

// Read-only fallback for guest channels EventSub refuses. It signs in as
// "justinfan" plus digits, which is widely used but not documented by Twitch, so
// treat it as something that could stop working. It can never send, and nothing
// it receives goes anywhere but the dashboard: no commands, TTS or plugins.
// Never used for our own channel.

const { parseIrcMessage, parseIrcModeration } = require('./irc-parse');

const IRC_URL = 'wss://irc-ws.chat.twitch.tv:443';

function createIrcReader({ WebSocket, onChat, onRemove, log = () => {} }) {
  const logins = new Set();
  let ws = null;
  let timer = null;
  let attempts = 0;

  const send = line => { if (ws?.readyState === 1) ws.send(line); };

  function handleLine(line) {
    if (line.startsWith('PING')) return send(`PONG ${line.slice(5)}`);
    if (/^(@\S+ )?:tmi\.twitch\.tv RECONNECT/.test(line)) return ws?.close();
    const chat = parseIrcMessage(line);
    if (chat) {
      if (!logins.has(chat.channel)) return;
      delete chat.historical;
      return onChat(chat);
    }
    const removal = parseIrcModeration(line);
    if (removal && logins.has(removal.channel)) onRemove(removal);
  }

  function open() {
    if (ws || !logins.size) return;
    const socket = ws = new WebSocket(IRC_URL);
    socket.on('open', () => {
      attempts = 0;
      send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      send(`NICK justinfan${10000 + Math.floor(Math.random() * 80000)}`);
      send(`JOIN ${[...logins].map(l => `#${l}`).join(',')}`);
    });
    socket.on('message', raw => {
      for (const line of String(raw).split('\r\n')) if (line) handleLine(line);
    });
    socket.on('error', err => log(`IRC fallback: ${err.message}`, false));
    socket.on('close', () => {
      if (socket !== ws) return;
      ws = null;
      if (!logins.size) return;
      timer = setTimeout(open, Math.min(2000 * 2 ** attempts++, 60000));
      timer.unref?.();
    });
  }

  return {
    join(login) {
      if (logins.has(login)) return;
      logins.add(login);
      if (ws) send(`JOIN #${login}`);   // not open yet: the open handler joins everything
      else { clearTimeout(timer); open(); }
    },
    leave(login) {
      if (!logins.delete(login)) return;
      send(`PART #${login}`);
      if (logins.size) return;
      clearTimeout(timer);
      const socket = ws;
      ws = null;
      if (!socket) return;
      socket.on('error', () => {});   // closing mid-handshake emits one
      socket.close();
    },
  };
}

module.exports = { createIrcReader, IRC_URL };
