import { once } from 'node:events';
import { createServer } from 'node:http2';
import { EventStreamCodec } from '@smithy/core/event-streams';

export const ergo = 'us.amazon.ergo-1.0';

export function makeBedrockFixture() {
  const calls = [];
  const codec = new EventStreamCodec(bytes => Buffer.from(bytes).toString(), value => Buffer.from(value));
  const event = (name, payload) => codec.encode({
    headers: {
      ':message-type': { type: 'string', value: 'event' },
      ':event-type': { type: 'string', value: name },
      ':content-type': { type: 'string', value: 'application/json' },
    },
    body: Buffer.from(JSON.stringify(payload)),
  });

  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || decodeURIComponent(request.url) !== `/model/${ergo}/converse-stream`) {
      response.writeHead(501).end();
      return;
    }
    const buffers = [];
    for await (const chunk of request) buffers.push(chunk);
    calls.push(JSON.parse(Buffer.concat(buffers)));
    response.writeHead(200, { 'Content-Type': 'application/vnd.amazon.eventstream' });
    response.write(event('messageStart', { role: 'assistant' }));
    response.write(event('contentBlockDelta', { contentBlockIndex: 0, delta: { reasoningContent: { text: 'Hidden reasoning.' } } }));
    response.write(event('contentBlockDelta', { contentBlockIndex: 0, delta: { text: 'Ergo ' } }));
    response.write(event('contentBlockDelta', { contentBlockIndex: 0, delta: { text: 'answered.' } }));
    response.write(event('contentBlockStop', { contentBlockIndex: 0 }));
    response.end(event('messageStop', { stopReason: 'end_turn' }));
  });
  const sessions = new Set();
  server.on('session', session => {
    sessions.add(session);
    session.once('close', () => sessions.delete(session));
  });
  async function close() {
    const closed = once(server, 'close');
    server.close();
    for (const session of sessions) session.destroy();
    await closed;
  }
  return { server, calls, close };
}
