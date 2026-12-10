import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.mjs';
import { createBedrock } from './bedrock.mjs';
import { openDatabase, openPostgres } from './database.mjs';
import { createGroq } from './groq.mjs';

function readPositiveInteger(name, fallback) {
  if (!process.env[name]) return fallback;
  const value = Number(process.env[name]);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer.`);
  return value;
}

function readFrontendOrigin() {
  const value = process.env.FRONTEND_ORIGIN?.trim();
  if (!value) return undefined;
  const url = URL.parse(value);
  if (url?.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('FRONTEND_ORIGIN must be the public HTTPS origin of the frontend.');
  }
  return url.origin;
}

function connectDatabase(sqlitePath) {
  if (process.env.DATABASE_URL) return openPostgres({ connectionString: process.env.DATABASE_URL });
  if (!process.env.DB_HOST) return openDatabase(sqlitePath);

  const { username, password } = JSON.parse(process.env.DB_CREDENTIALS ?? '{}');
  if (!username || !password) throw new Error('DB_CREDENTIALS must contain the PostgreSQL username and password.');
  return openPostgres({
    host: process.env.DB_HOST,
    database: process.env.DB_NAME || 'playground',
    user: username,
    password,
    ssl: { ca: readFileSync(process.env.DB_CA_FILE || '/etc/ssl/certs/aws-rds.pem', 'utf8') },
  });
}

const projectDirectory = fileURLToPath(new URL('../', import.meta.url));
const volumePath = process.env.RAILWAY_VOLUME_MOUNT_PATH;
const configuredDatabase = process.env.DATABASE_PATH || join(volumePath || 'data', 'playground.sqlite');
const databasePath = configuredDatabase === ':memory:' ? configuredDatabase : resolve(projectDirectory, configuredDatabase);
const staticDirectory = process.argv.includes('--serve-client')
  ? fileURLToPath(new URL('../client/dist/', import.meta.url))
  : undefined;
const app = createApp({
  db: await connectDatabase(databasePath),
  groq: createGroq(process.env.GROQ_API_KEY?.trim()),
  bedrock: createBedrock({
    modelId: process.env.BEDROCK_MODEL_ID?.trim(),
    label: process.env.BEDROCK_MODEL_LABEL?.trim(),
    region: process.env.BEDROCK_REGION?.trim() || undefined,
  }),
  staticDirectory,
  frontendOrigin: readFrontendOrigin(),
  perMinute: readPositiveInteger('GROQ_CHAT_LIMIT_PER_MINUTE', 10),
  perDay: readPositiveInteger('GROQ_CHAT_SITE_LIMIT_PER_DAY', 500),
  trustProxy: process.env.TRUST_PROXY ? readPositiveInteger('TRUST_PROXY') : false,
});
const port = readPositiveInteger('PORT', 3001);
const host = process.env.HOST || '127.0.0.1';
app.listen(port, host, () => console.log(`Playground server listening at http://${host}:${port}`));
import { readFileSync } from 'node:fs';
