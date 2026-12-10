import express from 'express';
import { installAuth } from './auth.mjs';
import { beginTurn, checkExistingTurn, expirePendingTurns, RequestError, settleTurn } from './database.mjs';
import { replyError } from './groq.mjs';
import { conversationContext } from './inference-memory.mjs';
import { createStorage } from './storage.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function parseTurn(body) {
  const { conversationId, turnId, model, prompt, retry = false } = body ?? {};
  if (typeof turnId !== 'string' || !uuid.test(turnId) ||
      (conversationId != null && (typeof conversationId !== 'string' || !uuid.test(conversationId))) ||
      typeof retry !== 'boolean') {
    throw new RequestError(400, 'Invalid message or conversation ID.');
  }
  if (typeof model !== 'string' || !model || model.length > 120) throw new RequestError(400, 'Choose a model to chat with.');
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000) {
    throw new RequestError(400, 'Enter a message between 1 and 4,000 characters.');
  }
  return { conversationId, turnId, model, prompt: prompt.trim(), retry };
}

function beginStream(res, conversationId, turnId) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-store, no-transform', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const emit = (event, payload) => {
    if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  };
  emit('start', { conversationId, turnId });
  return emit;
}

function replayTurn(res, turn) {
  const emit = beginStream(res, turn.conversationId, turn.id);
  if (turn.replyModel) emit('model', { model: turn.replyModel });
  emit('delta', { text: turn.reply });
  emit('done', {});
  res.end();
}

export function createApp({ db: database, groq, bedrock, staticDirectory, frontendOrigin, perMinute = 10, perDay = 500, timeout = 45_000, trustProxy = false }) {
  const app = express();
  const db = createStorage(database);
  const admission = { perMinute, perDay, staleAfter: timeout + 10_000 };
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);
  app.use((_req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' });
    next();
  });
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('origin');
    const sameOrigin = origin === `${req.protocol}://${req.get('host')}`;
    if (req.method === 'POST' && origin && !sameOrigin && origin !== frontendOrigin) {
      return next(new RequestError(403, 'This request must come from the playground.'));
    }
    next();
  }, express.json({ limit: '32kb' }));

  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  installAuth(app, db);
  app.use('/api/chat', (req, _res, next) => {
    if (!req.user) return next(new RequestError(401, 'Sign in to open the playground.'));
    next();
  });

  app.get('/api/chat/models', async (_req, res) => {
    const models = await groq.models();
    res.json({ models, defaultModel: models[0].id, backupModel: bedrock?.model });
  });

  app.get('/api/chat/conversations', async (req, res) => {
    const conversations = await db.all(`SELECT id, title, updated_at AS "updatedAt" FROM conversations
      WHERE user_id = $1 ORDER BY updated_at DESC, id`, req.user.id);
    res.json({ conversations });
  });

  app.get('/api/chat/conversations/:id', async (req, res) => {
    const userId = req.user.id;
    const conversation = await db.get(`SELECT id, title, updated_at AS "updatedAt" FROM conversations
      WHERE id = $1 AND user_id = $2`, req.params.id, userId);
    if (!conversation) throw new RequestError(404, 'Conversation not found.');
    await expirePendingTurns(db, userId, Date.now() - admission.staleAfter);
    const turns = await db.all(`SELECT id, model, prompt, reply, reply_model AS "replyModel", state, error FROM turns
      WHERE conversation_id = $1 AND user_id = $2 ORDER BY sequence`, conversation.id, userId);
    res.json({ conversation, turns });
  });

  app.post('/api/chat/turns', async (req, res) => {
    const input = parseTurn(req.body);
    const userId = req.user.id;
    const existing = await checkExistingTurn(db, userId, input, admission.staleAfter);
    if (existing?.state === 'complete') return replayTurn(res, existing);
    const models = await groq.models();
    if (!models.some(model => model.id === input.model)) throw new RequestError(400, 'That model is unavailable. Choose another model.');
    const turn = await beginTurn(db, userId, input, admission);
    if (turn.replay) return replayTurn(res, turn.replay);

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeout);
    const onClose = () => controller.abort();
    res.once('close', onClose);
    const emit = beginStream(res, turn.conversationId, input.turnId);
    let reply = '';
    let replyModel;
    async function appendText(chunks) {
      for await (const text of chunks) {
        reply += text;
        emit('delta', { text });
      }
    }
    try {
      const messages = await conversationContext(db, userId, turn.conversationId, input.prompt);
      try {
        await appendText(groq.streamText(input.model, messages, controller.signal));
      } catch (error) {
        if (!bedrock || error?.status !== 429 || reply.length || controller.signal.aborted) throw error;
        replyModel = bedrock.model.id;
        emit('model', { model: replyModel });
        await appendText(bedrock.streamText(messages, controller.signal));
      }
      if (!reply.trim() || controller.signal.aborted) throw new Error('Incomplete reply');
      if (!await settleTurn(db, userId, input.turnId, turn.attempt, { state: 'complete', reply, replyModel })) {
        throw new Error('Reply expired before it could be saved');
      }
      emit('done', {});
    } catch (error) {
      const message = replyError(error, timedOut, Boolean(replyModel));
      await settleTurn(db, userId, input.turnId, turn.attempt, { state: 'failed', error: message });
      emit('error', { message });
    } finally {
      clearTimeout(timer);
      res.off('close', onClose);
      res.end();
    }
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint not found.' }));
  if (staticDirectory) app.use(express.static(staticDirectory));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
    if (error instanceof RequestError) return res.status(error.status).json({ error: error.message });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Send valid JSON.' });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'This request is too large.' });
    console.error(error);
    res.status(500).json({ error: 'The playground encountered a problem. Try again.' });
  });
  return app;
}
