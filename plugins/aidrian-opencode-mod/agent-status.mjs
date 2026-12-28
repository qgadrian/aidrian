const frames = ['◐', '◓', '◑', '◒'];

// A row's state in the parts the row places: the `glyph` that marks it, the `word` that names it, and the `reason` it is
// in that state where there is one to give. The word goes on the row's second line, with the duration, so the first line
// spends its width on what the agent is rather than on how it is: a narrow sidebar wraps the title, and `Waiting · shell`
// ahead of it took twenty columns of the line being wrapped.
export function agentStatus(state, frame = 0) {
  if (state === 'running') return { glyph: frames[frame % frames.length], word: 'running', tone: 'info' };
  if (state === 'waiting') return { glyph: '◷', word: 'waiting', reason: 'shell', tone: 'warning' };
  if (state === 'idle') return { glyph: '○', word: 'idle', tone: 'muted' };
  return { glyph: '?', word: 'status unknown', tone: 'muted' };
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
