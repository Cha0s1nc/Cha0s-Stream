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

module.exports = { flushListener };
