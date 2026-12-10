import assert from 'node:assert/strict';
import { randomUUID, scryptSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../app.mjs';
import { createBedrock } from '../bedrock.mjs';
import { openDatabase } from '../database.mjs';
import { createGroq } from '../groq.mjs';
import { defaultModel, makeGroqFixture, secondModel } from './groq-fixture.mjs';
import { ergo, makeBedrockFixture } from './bedrock-fixture.mjs';

async function address(server) {
  if (!server.listening) await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

async function stop(server) {
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}

function browser(base) {
  let cookie = '';
  return async (path, body) => {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (body) Object.assign(headers, { 'Content-Type': 'application/json', Origin: base });
    const result = await fetch(`${base}/api${path}`, {
      headers,
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
    });
    const setCookie = result.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    return result;
  };
}

const credentials = (account) => ({ email: `${account}@example.test`, password: 'Test-password-only' });
const message = (prompt, optional = {}) => ({ turnId: randomUUID(), model: defaultModel, prompt, ...optional });

async function streamEvents(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  return (await response.text()).trim().split('\n\n').map(frame => {
    const [event, data] = frame.split('\n');
    return { event: event.slice(7), ...JSON.parse(data.slice(6)) };
  });
}

async function fixture(t, settings = {}) {
  const { server: mock, calls } = makeGroqFixture();
  mock.listen(0, '127.0.0.1');
  const origin = await address(mock);
  const groq = createGroq(settings.noKey ? null : 'fixture-key', origin);
  const directory = mkdtempSync(join(tmpdir(), 'groq-chat-test-'));
  const pathname = join(directory, 'test.sqlite');
  const db = openDatabase(pathname);
  const app = createApp({ db, groq, ...settings });
  const server = app.listen(0, '127.0.0.1');
  const base = await address(server);
  t.after(async () => {
    await Promise.all([stop(server), stop(mock)]);
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { base, calls, pathname };
}

async function signup(visitor, account) {
  const response = await visitor('/auth/signup', credentials(account));
  assert.equal(response.status, 201);
  assert.match(response.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  return (await response.json()).user;
}

test('new passwords require both letter cases and existing passwords can still sign in', async t => {
  const { base, pathname } = await fixture(t, { noKey: true });
  const visitor = browser(base);
  for (const password of ['lowercase-only', 'UPPERCASE-ONLY']) {
    const rejected = await visitor('/auth/signup', { ...credentials('password-rule'), password });
    assert.equal(rejected.status, 400);
    assert.match((await rejected.json()).error, /uppercase and one lowercase/);
  }
  await signup(visitor, 'password-rule');

  const legacy = { email: 'legacy@example.test', password: 'lowercase-only' };
  const salt = 'legacy-test-salt';
  const hash = scryptSync(legacy.password, salt, 64).toString('hex');
  const db = openDatabase(pathname);
  try {
    db.prepare('INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)')
      .run(randomUUID(), legacy.email, `${salt}:${hash}`);
  } finally { db.close(); }
  assert.equal((await visitor('/auth/signin', legacy)).status, 200);
});

test('auth, live-shaped streaming, model switching, isolation and persisted history', async t => {
  const { base, calls, pathname } = await fixture(t);
  const guest = browser(base);
  assert.equal((await guest('/chat/models')).status, 401);
  assert.equal((await guest('/chat/turns', message('anonymous'))).status, 401);
  const alice = await signup(guest, 'alice');
  assert.equal((await (await guest('/auth/session')).json()).user.id, alice.id);
  assert.equal((await guest('/auth/signup', credentials('alice'))).status, 409);
  const catalog = await (await guest('/chat/models')).json();
  assert.equal(catalog.defaultModel, defaultModel);
  assert.deepEqual(catalog.models.map(model => model.id), [defaultModel, secondModel]);
  assert.equal((await guest('/chat/turns', message('invalid model', { model: 'whisper-large-v3' }))).status, 400);

  const first = message('hold the stream');
  const running = await guest('/chat/turns', first);
  const list = await (await guest('/chat/conversations')).json();
  const [chat] = list.conversations;
  assert.equal(chat.title, first.prompt);
  assert.equal((await guest('/chat/turns', first)).status, 409);
  assert.equal((await guest('/chat/turns', message('another pending turn', { conversationId: chat.id }))).status, 409);
  const firstEvents = await streamEvents(running);
  assert.deepEqual(firstEvents.map(event => event.event), ['start', 'delta', 'delta', 'done']);
  assert.equal(firstEvents[0].conversationId, chat.id);
  assert.equal(calls[0].stream, true);
  assert.equal(calls[0].max_completion_tokens, 2048);
  const initialReply = firstEvents.filter(event => event.event === 'delta').map(event => event.text).join('');
  const replay = await streamEvents(await guest('/chat/turns', first));
  assert.equal(replay[1].text, initialReply);
  assert.equal(calls.length, 1);
  assert.equal((await guest('/chat/turns', { ...first, prompt: 'conflicting duplicate' })).status, 409);

  const followup = message('Which model are you?', { conversationId: chat.id, model: secondModel });
  const followupEvents = await streamEvents(await guest('/chat/turns', followup));
  assert.equal(followupEvents.at(-1).event, 'done');
  assert.deepEqual(calls[1].messages, [
    { role: 'user', content: first.prompt }, { role: 'assistant', content: initialReply }, { role: 'user', content: followup.prompt },
  ]);
  assert.equal(calls[1].model, secondModel);

  const bob = browser(base);
  await signup(bob, 'bob');
  assert.deepEqual((await (await bob('/chat/conversations')).json()).conversations, []);
  assert.equal((await bob(`/chat/conversations/${chat.id}`)).status, 404);
  assert.equal((await bob('/chat/turns', message('cross-account write', { conversationId: chat.id }))).status, 404);
  assert.equal((await guest('/auth/signout', {})).status, 204);
  assert.equal((await guest(`/chat/conversations/${chat.id}`)).status, 401);
  assert.equal((await guest('/auth/signin', { ...credentials('alice'), password: 'incorrect-password' })).status, 401);
  assert.equal((await guest('/auth/signin', credentials('alice'))).status, 200);
  const history = await (await guest(`/chat/conversations/${chat.id}`)).json();
  assert.deepEqual(history.turns.map(turn => turn.state), ['complete', 'complete']);
  assert.deepEqual(history.turns.map(turn => turn.model), [defaultModel, secondModel]);
  const disk = openDatabase(pathname);
  try {
    assert.equal(disk.prepare('SELECT count(*) AS count FROM turns WHERE user_id = ?').get(alice.id).count, 2);
  } finally { disk.close(); }
});

test('inference recalls relevant older turns from the active conversation within the context budget', async t => {
  const { base, calls, pathname } = await fixture(t);
  const visitor = browser(base);
  const user = await signup(visitor, 'memory');
  const conversationId = randomUUID();
  const first = ['Pick a launch phrase for the Observatory.', 'The launch phrase is VIOLET-ORBIT.'];
  const recent = Array.from({ length: 12 }, (_, index) => [
    `Progress update ${index + 1}: description ${'x'.repeat(1750)}`,
    `Acknowledged update ${index + 1}.`,
  ]);
  const db = openDatabase(pathname);
  try {
    const insertConversation = db.prepare('INSERT INTO conversations (id, user_id, title, updated_at) VALUES (?, ?, ?, ?)');
    const insertTurn = db.prepare(`INSERT INTO turns (id, conversation_id, user_id, model, prompt, reply, state, attempt, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const save = (chatId, [prompt, reply], state = 'complete') => {
      insertTurn.run(randomUUID(), chatId, user.id, defaultModel, prompt, reply, state, randomUUID(), Date.now());
    };
    insertConversation.run(conversationId, user.id, 'Observatory project', Date.now());
    save(conversationId, first);
    save(conversationId, ['Where should I buy groceries?', 'Try the market.']);
    save(conversationId, ['Observatory launch phrase from a failed turn', null], 'failed');
    save(conversationId, ['Observatory launch phrase in an oversized turn', 'y'.repeat(4_000)]);
    for (const turn of recent) save(conversationId, turn);
    const otherConversation = randomUUID();
    insertConversation.run(otherConversation, user.id, 'Another project', Date.now());
    save(otherConversation, ['Pick the Observatory launch phrase.', 'Different conversation: YELLOW-STAR.']);
  } finally { db.close(); }

  const prompt = 'What launch phrase did we pick for the Observatory?';
  const reply = await streamEvents(await visitor('/chat/turns', message(prompt, { conversationId, model: secondModel })));
  assert.equal(reply.at(-1).event, 'done');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, secondModel);
  assert.deepEqual(calls[0].messages, [
    ...[first, ...recent].flatMap(([userPrompt, assistantReply]) => [
      { role: 'user', content: userPrompt }, { role: 'assistant', content: assistantReply },
    ]),
    { role: 'user', content: prompt },
  ]);
  assert.ok(calls[0].messages.reduce((length, item) => length + item.content.length, 0) <= 24_000);
});

test('timeout preserves the prompt, retry replaces the failed attempt, and upstream 429 is surfaced', async t => {
  const { base, calls } = await fixture(t, { timeout: 350 });
  const visitor = browser(base);
  await signup(visitor, 'retry');
  const input = message('time out once');
  const events = await streamEvents(await visitor('/chat/turns', input));
  assert.ok(events.some(event => event.event === 'delta'));
  assert.match(events.at(-1).message, /timed out/);
  const { conversationId } = events[0];
  const path = `/chat/conversations/${conversationId}`;
  const failed = await (await visitor(path)).json();
  assert.equal(failed.turns[0].prompt, input.prompt);
  assert.equal(failed.turns[0].state, 'failed');
  assert.equal(failed.turns[0].reply, null);
  const retried = await streamEvents(await visitor('/chat/turns', { ...input, conversationId, retry: true }));
  assert.equal(retried.at(-1).event, 'done');
  const finished = await (await visitor(path)).json();
  assert.equal(finished.turns.length, 1);
  assert.equal(finished.turns[0].state, 'complete');
  const limiting = await streamEvents(await visitor('/chat/turns', message('provider limit', { conversationId })));
  assert.match(limiting.at(-1).message, /Groq is rate limiting/);
  assert.equal(calls.length, 3);
});

test('a Groq 429 streams Bedrock with the same context and saves the actual reply model', async t => {
  const { server, calls: backupCalls, close } = makeBedrockFixture();
  server.listen(0, '127.0.0.1');
  t.after(close);
  const bedrock = createBedrock({
    modelId: ergo,
    endpoint: await address(server),
    credentials: { accessKeyId: 'fixture-access-key', secretAccessKey: 'fixture-secret-key' },
  });
  const { base, calls } = await fixture(t, { bedrock, perMinute: 2 });
  const visitor = browser(base);
  await signup(visitor, 'backup');
  const catalog = await (await visitor('/chat/models')).json();
  assert.deepEqual(catalog.backupModel, { id: ergo, label: 'Amazon Ergo 1.0' });

  const first = message('Remember the launch phrase.');
  const firstEvents = await streamEvents(await visitor('/chat/turns', first));
  const { conversationId } = firstEvents[0];
  const throttled = message('provider limit', { conversationId });
  const events = await streamEvents(await visitor('/chat/turns', throttled));
  assert.deepEqual(events.map(event => event.event), ['start', 'model', 'delta', 'delta', 'done']);
  assert.equal(events[1].model, ergo);
  assert.equal(backupCalls[0].inferenceConfig.maxTokens, 8192);
  assert.deepEqual(backupCalls[0].messages, calls[1].messages.map(({ role, content }) => ({ role, content: [{ text: content }] })));

  const history = await (await visitor(`/chat/conversations/${conversationId}`)).json();
  assert.equal(history.turns[0].replyModel, null);
  assert.equal(history.turns[1].model, defaultModel);
  assert.equal(history.turns[1].replyModel, ergo);
  assert.equal(history.turns[1].reply, 'Ergo answered.');
  const replay = await streamEvents(await visitor('/chat/turns', throttled));
  assert.equal(replay[1].model, ergo);
  assert.equal(replay[2].text, 'Ergo answered.');
  assert.equal((await visitor('/chat/turns', message('account limit'))).status, 429);
  assert.equal(calls.length, 2);
  assert.equal(backupCalls.length, 1);
});

test('a rate-limit error after Groq emits text does not switch providers mid-reply', async t => {
  let backupCalls = 0;
  const { base } = await fixture(t, {
    groq: {
      models: async () => [{ id: defaultModel, label: 'Groq test model' }],
      async *streamText() {
        yield 'The first part of a Groq reply.';
        throw Object.assign(new Error('Rate limit'), { status: 429 });
      },
    },
    bedrock: {
      model: { id: ergo, label: 'Amazon Ergo 1.0' },
      async *streamText() {
        backupCalls++;
        yield 'Unexpected backup reply.';
      },
    },
  });
  const visitor = browser(base);
  await signup(visitor, 'partial');
  const events = await streamEvents(await visitor('/chat/turns', message('Test a partial reply.')));
  assert.deepEqual(events.map(event => event.event), ['start', 'delta', 'error']);
  assert.equal(backupCalls, 0);
});

test('per-account and shared quotas are enforced before another Groq request', async t => {
  const { base, calls } = await fixture(t, { perMinute: 1, perDay: 2 });
  const alice = browser(base);
  const bob = browser(base);
  const chao = browser(base);
  await signup(alice, 'account-a');
  await signup(bob, 'account-b');
  await signup(chao, 'account-c');
  await streamEvents(await alice('/chat/turns', message('within quota')));
  const limited = await alice('/chat/turns', message('account limit'));
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  await streamEvents(await bob('/chat/turns', message('within site quota')));
  const siteLimited = await chao('/chat/turns', message('site limit'));
  assert.equal(siteLimited.status, 429);
  assert.match((await siteLimited.json()).error, /daily chat limit/);
  assert.equal(calls.length, 2);
});

test('missing Groq key leaves accounts and history available', async t => {
  const { base } = await fixture(t, { noKey: true });
  const visitor = browser(base);
  await signup(visitor, 'offline');
  assert.equal((await visitor('/chat/conversations')).status, 200);
  const models = await visitor('/chat/models');
  assert.equal(models.status, 503);
  assert.match((await models.json()).error, /API key is configured/);
  assert.equal((await visitor('/chat/turns', message('no model'))).status, 503);
});

test('sign-up through a production rewrite accepts the configured frontend origin', async t => {
  const frontendOrigin = 'https://playground.example.test';
  const { base } = await fixture(t, { noKey: true, frontendOrigin, trustProxy: 1 });
  const signup = origin => fetch(`${base}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Forwarded-Proto': 'https' },
    body: JSON.stringify(credentials('rewrite')),
  });

  assert.equal((await signup('https://different.example.test')).status, 403);
  const registration = await signup(frontendOrigin);
  assert.equal(registration.status, 201);
  const setCookie = registration.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly; Secure; SameSite=Lax/);
  assert.doesNotMatch(setCookie, /\bDomain=/i);
  const session = await fetch(`${base}/api/auth/session`, { headers: { Cookie: setCookie.split(';')[0] } });
  assert.equal((await session.json()).user.id, (await registration.json()).user.id);
});
