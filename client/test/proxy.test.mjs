import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createServer as createViteServer } from 'vite';
import { createApp } from '../../server/app.mjs';
import { openDatabase } from '../../server/database.mjs';
import { createGroq } from '../../server/groq.mjs';

test('the React dev proxy accepts same-origin browser sign-up and rejects a different origin', async t => {
  const db = openDatabase(':memory:');
  const server = createApp({ db, groq: createGroq(null) }).listen(0, '127.0.0.1');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    db.close();
  });
  await once(server, 'listening');

  const clientDirectory = fileURLToPath(new URL('../', import.meta.url));
  const cacheDir = mkdtempSync(join(tmpdir(), 'groq-preview-test-'));
  const originalTarget = process.env.API_PROXY_TARGET;
  process.env.API_PROXY_TARGET = `http://127.0.0.1:${server.address().port}`;
  let vite;
  t.after(async () => {
    await vite?.close();
    rmSync(cacheDir, { recursive: true, force: true });
  });
  try {
    vite = await createViteServer({ root: clientDirectory, cacheDir, logLevel: 'silent', server: { host: '127.0.0.1', port: 0, hmr: false } });
  } finally {
    if (originalTarget === undefined) delete process.env.API_PROXY_TARGET;
    else process.env.API_PROXY_TARGET = originalTarget;
  }
  await vite.listen();
  const preview = `http://127.0.0.1:${vite.httpServer.address().port}`;

  const signup = origin => fetch(`${preview}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email: 'react-preview@example.test', password: 'Test-password-only' }),
  });
  assert.equal((await signup('https://example.test')).status, 403);
  const registration = await signup(preview);
  assert.equal(registration.status, 201);
  const { user } = await registration.json();
  const cookie = registration.headers.get('set-cookie').split(';')[0];
  const session = await fetch(`${preview}/api/auth/session`, { headers: { Cookie: cookie } });
  assert.equal((await session.json()).user.id, user.id);
});
