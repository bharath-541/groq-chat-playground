export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function checkedFetch(path, options = {}) {
  const response = await fetch(path, {
    method: options.body ? 'POST' : 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new HttpError(response.status, payload.error ?? 'The playground could not complete this request.');
  }
  return response;
}

export async function api(path, options) {
  const response = await checkedFetch(path, options);
  return response.status === 204 ? null : response.json();
}

export async function sendTurn(message, onEvent) {
  const response = await checkedFetch('/api/chat/turns', { body: message });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let finished = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const frames = buffer.split('\n\n');
      buffer = frames.pop();
      for (const frame of frames) {
        const [eventLine, dataLine] = frame.split('\n');
        if (!eventLine?.startsWith('event: ') || !dataLine?.startsWith('data: ')) continue;
        const event = eventLine.slice(7);
        const data = JSON.parse(dataLine.slice(6));
        onEvent(event, data);
        if (event === 'done' || event === 'error') finished = true;
      }
    }
    if (!finished) throw new Error('The connection was interrupted. Try again.');
  } finally {
    reader.releaseLock();
  }
}
