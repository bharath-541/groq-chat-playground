import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { RequestError } from './database.mjs';

const deriveKey = promisify(scrypt);
const sessionCookie = 'playground_session';
const sessionDuration = 14 * 24 * 60 * 60 * 1000;
const dummyPassword = `unregistered:${Buffer.alloc(64).toString('hex')}`;

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = await deriveKey(password, salt, 64);
  return `${salt}:${hash.toString('hex')}`;
}

async function passwordMatches(password, stored) {
  const [salt, hash] = stored.split(':');
  const derived = await deriveKey(password, salt, 64);
  return timingSafeEqual(derived, Buffer.from(hash, 'hex'));
}

function parseCredentials(body) {
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = body?.password;
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new RequestError(400, 'Enter a valid email address.');
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new RequestError(400, 'Use a password between 8 and 128 characters.');
  }
  return { email, password };
}

function readSessionToken(req) {
  const match = req.get('cookie')?.match(/(?:^|;\s*)playground_session=([a-f0-9]{64})(?:;|$)/);
  return match?.[1];
}

export function installAuth(app, db) {
  const attempts = new Map();
  let sweepAfter = 0;
  function rateLimit(req, _res, next) {
    const now = Date.now();
    if (now >= sweepAfter) {
      for (const [key, entry] of attempts) {
        if (entry.expires <= now) attempts.delete(key);
      }
      sweepAfter = now + 60_000;
    }
    const key = req.ip;
    const previous = attempts.get(key);
    const entry = previous && previous.expires > now ? previous : { count: 0, expires: now + 60_000 };
    if ((entry.count >= 12) || (!attempts.has(key) && attempts.size >= 10_000)) {
      return next(new RequestError(429, 'Too many account attempts. Try again shortly.', 60));
    }
    entry.count++;
    attempts.set(key, entry);
    next();
  }

  async function authenticate(req, _res, next) {
    const token = readSessionToken(req);
    if (token) {
      req.sessionHash = tokenHash(token);
      req.user = await db.get(`SELECT users.id, users.email FROM sessions JOIN users ON users.id = sessions.user_id
        WHERE token_hash = $1 AND expires_at > $2`, req.sessionHash, Date.now());
    }
    next();
  }

  async function issueSession(req, res, user) {
    const token = randomBytes(32).toString('hex');
    const now = Date.now();
    await db.transaction(async tx => {
      await tx.run('DELETE FROM sessions WHERE expires_at <= $1 OR token_hash = $2', now, req.sessionHash ?? '');
      await tx.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)',
        tokenHash(token), user.id, now + sessionDuration);
    });
    res.cookie(sessionCookie, token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: sessionDuration, path: '/' });
  }

  app.use('/api', authenticate);

  app.get('/api/auth/session', (req, res) => res.json({ user: req.user ?? null }));

  app.post('/api/auth/signup', rateLimit, async (req, res) => {
    const { email, password } = parseCredentials(req.body);
    if (!/\p{Ll}/u.test(password) || !/\p{Lu}/u.test(password)) {
      throw new RequestError(400, 'Use at least one uppercase and one lowercase letter in your password.');
    }
    const user = { id: randomUUID(), email };
    const passwordHash = await hashPassword(password);
    const created = await db.run('INSERT INTO users (id, email, password_hash) VALUES ($1, $2, $3) ON CONFLICT(email) DO NOTHING',
      user.id, user.email, passwordHash);
    if (!created.changes) throw new RequestError(409, 'An account with this email already exists. Sign in to continue.');
    await issueSession(req, res, user);
    res.status(201).json({ user });
  });

  app.post('/api/auth/signin', rateLimit, async (req, res) => {
    const { email, password } = parseCredentials(req.body);
    const record = await db.get('SELECT id, email, password_hash FROM users WHERE email = $1', email);
    const valid = await passwordMatches(password, record?.password_hash ?? dummyPassword);
    if (!record || !valid) throw new RequestError(401, 'Email or password is incorrect.');
    const user = { id: record.id, email: record.email };
    await issueSession(req, res, user);
    res.json({ user });
  });

  app.post('/api/auth/signout', async (req, res) => {
    if (req.sessionHash) await db.run('DELETE FROM sessions WHERE token_hash = $1', req.sessionHash);
    res.clearCookie(sessionCookie, { httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/' });
    res.status(204).end();
  });
}
