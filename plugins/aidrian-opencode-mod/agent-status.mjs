const frames = ['◐', '◓', '◑', '◒'];

export function agentStatus(state, frame = 0) {
  if (state === 'running') return { text: `${frames[frame % frames.length]} Running ·`, tone: 'info' };
  if (state === 'waiting') return { text: '◷ Waiting · shell ·', tone: 'warning' };
  if (state === 'idle') return { text: '○ Idle ·', tone: 'muted' };
  return { text: '? Status unknown ·', tone: 'muted' };
}

// One clock per mounted list, not per agent. No server reads happen on a tick.
export function agentAnimation(publish) {
  let timer;
  let frame = 0;
  let disposed = false;
  function stop() {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  }
  return {
    update(running) {
      if (disposed) return;
      if (!running) {
        stop();
        frame = 0;
        publish(frame);
        return;
      }
      if (timer !== undefined) return;
      timer = setInterval(() => {
        frame = (frame + 1) % frames.length;
        publish(frame);
      }, 160);
    },
    dispose() {
      disposed = true;
      stop();
    },
  };
}
