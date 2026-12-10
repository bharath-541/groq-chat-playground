import { createServer } from 'node:http';

export const defaultModel = 'openai/gpt-oss-20b';
export const secondModel = 'llama-3.1-8b-instant';

export function makeGroqFixture() {
  const calls = [];
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== 'Bearer fixture-key') {
      response.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'Bad fixture key' } }));
      return;
    }
    if (request.method === 'GET' && request.url === '/openai/v1/models') {
      const data = [defaultModel, secondModel, 'whisper-large-v3'].map(id => ({ id, active: true }));
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ object: 'list', data }));
      return;
    }
    if (request.method !== 'POST' || request.url !== '/openai/v1/chat/completions') {
      response.writeHead(501).end();
      return;
    }
    const buffers = [];
    for await (const chunk of request) buffers.push(chunk);
    const body = JSON.parse(Buffer.concat(buffers));
    calls.push(body);
    const prompt = body.messages.at(-1).content;
    if (prompt === 'provider limit' || prompt.startsWith('provider limit:')) {
      response.writeHead(429, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'fixture provider limit' } }));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunk = (delta, finishReason = null) => response.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\n`);
    chunk({ role: 'assistant' });
    chunk({ content: 'Fixture ' });
    const firstTimeout = prompt === 'time out once' && calls.filter(call => call.messages.at(-1).content === prompt).length === 1;
    const delay = firstTimeout ? 1200 : prompt === 'hold the stream' ? 160 : 15;
    const finish = setTimeout(() => {
      chunk({ content: `reply from ${body.model}.` });
      chunk({}, 'stop');
      response.end('data: [DONE]\n\n');
    }, delay);
    response.once('close', () => clearTimeout(finish));
  });
  return { server, calls };
}
