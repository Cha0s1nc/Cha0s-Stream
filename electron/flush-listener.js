/**
 * Resolves once every message the listener has already sent has been handled.
 * Messages arrive in order, so its answer to 'flush' comes after all of them.
 * Also resolves when the listener is gone or does not answer.
 */
function flushListener(child) {
  if (!child?.connected) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('exit', done);
      resolve();
    };
    const onMessage = (msg) => { if (msg?.type === 'flushed') done(); };
    // A hung listener must not hold up the save.
    const timer = setTimeout(done, 2000);
    child.on('message', onMessage);
    child.on('exit', done);
    child.send({ type: 'flush' }, (err) => { if (err) done(); });
  });
}

/**
 * Hands changed settings to the running listener. Resolves true once it has taken
 * them, and false when it is gone or does not answer, so the caller can start it
 * again instead.
 */
let applySeq = 0;
function applyToListener(child, patch, timeoutMs = 5000) {
  if (!child?.connected) return Promise.resolve(false);
  const id = ++applySeq;
  return new Promise((resolve) => {
    const done = (ok) => {
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('exit', onExit);
      resolve(ok);
    };
    const onMessage = (msg) => { if (msg?.type === 'settings-applied' && msg.id === id) done(msg.ok); };
    const onExit = () => done(false);
    const timer = setTimeout(onExit, timeoutMs);
    child.on('message', onMessage);
    child.on('exit', onExit);
    child.send({ type: 'settings', id, patch }, (err) => { if (err) done(false); });
  });
}

/**
 * Whether going from one config to the other takes a new listener. The port is
 * what every page is connected to, and another Twitch channel leaves the last
 * one's chat, events and held messages behind in memory. All else applies live.
 */
function needsRestart(before, after) {
  const port = c => String(c.LISTENER_PORT || 3000);
  const channel = c => String(c.TWITCH_CHANNEL || '').replace(/^#/, '').toLowerCase();
  return port(before) !== port(after) || channel(before) !== channel(after);
}

module.exports = { flushListener, applyToListener, needsRestart };
