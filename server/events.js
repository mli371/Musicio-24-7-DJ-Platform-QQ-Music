let handler = null;

export function setBroadcastHandler(fn) {
  handler = typeof fn === 'function' ? fn : null;
}

export function broadcast(data) {
  if (!handler) return;
  handler(data);
}
