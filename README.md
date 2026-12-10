# Groq Chat Playground

**Live frontend:** [groq-chat-playground.vercel.app](https://groq-chat-playground.vercel.app)

`client/` is the React and Vite frontend. It sends `/api` requests to the Node server. `server/` owns account sessions, SQLite conversation history, and the Groq SDK. Its API key stays in the server environment.

## Local development

Use Node.js 22.13 or newer.

```sh
npm ci
npm run dev
```

Open [the playground](http://127.0.0.1:5173/). Vite proxies `/api` to `http://127.0.0.1:3001`. To run the two processes in separate terminals, use `npm run dev -w server` and `npm run dev -w client` from the project root.

Use `server/.env.example` as a template for `server/.env` and set `GROQ_API_KEY` there. The server also loads an existing root `.env`. Values in `server/.env` take precedence over the root file. If you change `PORT`, set `API_PROXY_TARGET` in `client/.env` to match. Restart the affected process after changing its environment.

The server stores accounts and conversations in `data/playground.sqlite` by default. `DATABASE_PATH` can point to a different file. The server resolves relative paths from the project root.

Set `DATABASE_URL` to run against PostgreSQL locally. On ECS, set `DB_HOST` and `DB_NAME`, and inject the RDS username and password JSON as `DB_CREDENTIALS` from Secrets Manager. The server verifies the RDS certificate using the CA bundle at `DB_CA_FILE` and creates its schema on an empty database at startup.

Every inference request includes recent turns and up to three relevant older exchanges from the same conversation. The server looks for keyword matches in saved turns and fits them into the existing context budget before calling Groq.

Set `BEDROCK_MODEL_ID` and `BEDROCK_REGION` to enable a backup when Groq returns HTTP 429 before emitting reply text. The backend passes the same conversation context to Bedrock once, records the model that answered, and applies the existing app quota to the turn. Use an AWS CLI profile locally or an IAM task role on ECS. Amazon Ergo 1.0 uses `BEDROCK_MODEL_ID=us.amazon.ergo-1.0` and `BEDROCK_REGION=us-east-1` with US cross-Region streaming access.

## Build and run

`npm run build` outputs the frontend to `client/dist`. `npm start` serves that build and the API from one origin. To serve the frontend separately, run `npm run start -w server` for the API process and route `/api` to it through the frontend host's reverse proxy. Keep the browser-facing frontend and API on the same origin for session cookies.

Run `npm test` for the server tests with simulated Groq and Bedrock services, plus the client proxy sign-up regression test.

## Vercel frontend

Create a Vercel project with `client` as its Root Directory. Keep access to files outside that directory enabled so Vercel can use the workspace lockfile. The project uses Vite and builds to `dist`.

Set `BACKEND_ORIGIN` in the Vercel project to the public HTTPS origin of the Node server, without an `/api` path. Vercel forwards `/api/*` to that server through the rewrite in `client/vercel.mjs`. Keep `GROQ_API_KEY` and the SQLite database on the backend host.

Set `FRONTEND_ORIGIN` on the Node server to the exact HTTPS origin visitors use for the Vercel frontend. Run the API with `npm run start -w server` and give its database a persistent disk. If the backend host terminates HTTPS at a reverse proxy, configure `TRUST_PROXY` for that host's proxy chain so session cookies are marked secure.
