# Operations

## Run locally

```bash
cp .env.example .env        # fill in the required values
npm install
npm run dev                 # API on :3001, app on :5173 (proxied)
npm run check               # lint, format, typecheck, unit tests, build
npm run test:e2e            # Playwright with a fake microphone; spends one real call
```

Use `MONGODB_DB_NAME=debrief-dev` locally so that test calls never reach production data.

## Deploy

| Part   | Host   | Config                                     | Notes |
| ------ | ------ | ------------------------------------------ | ----- |
| API    | Render | `render.yaml` (service `novatel-voice-agent-backend`)      | Health check `/api/health`; auto-deploys on push to `main` |
| Client | Vercel | `client/vercel.json`, root directory `client` | Set `VITE_API_URL` to the Render URL; SPA rewrites are in the file |

Set `CLIENT_URL` on Render to the Vercel origin(s), comma-separated.

Set `REGION_SECRET` to the same random string (32+ characters) on **both** hosts. Without it on Render, the API refuses to start; without it on Vercel, every visitor gets the recorded call.

To check the region gate after a deploy, send a forged country: `curl -H "x-vercel-ip-country: DE" https://<app>/api/region` must still answer with your real country. The start of a call from an allowed country, and `/recorded-call` through a European VPN, cover the rest. Locally, set `REGION_DEV_COUNTRY=DE`.

## Keep-alive

`.github/workflows/keep-alive.yml` runs every day at 06:17 UTC:

- **Every day:** `GET /api/health` wakes the API.
- **On Mondays (and on manual runs):** `GET /api/health/deep` also connects to MongoDB Atlas, LiveKit, Deepgram and Gemini. This keeps Atlas from pausing after 30 days with no connections, and the run fails if any provider is broken.

It needs two repository secrets: `API_URL` and `HEALTH_TOKEN`. GitHub disables scheduled workflows after 60 days without repository activity and emails you; re-enable it from the Actions tab.

## Kill switch and limits

- To pause the demo, set `DEMO_ENABLED=false` on Render. Visitors then see a "demo paused" screen, with `DEMO_PAUSED_REASON` if you set it.
- `CALLS_PER_DAY`, `CALLS_PER_IP_HOUR`, `CALLS_PER_IP_DAY`, `MAX_CONCURRENT_CALLS` and `CALL_MAX_SECONDS` control spend.

## Roll back the agent's prompt

```bash
curl -X POST "$API_URL/api/admin/rollback" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"toVersion": 1}'
```

A rollback creates a new version that copies the target's guidelines, so the history is never rewritten.

## When a provider breaks

| Visitor sees                | Code                      | Likely cause                                        | Fix |
| --------------------------- | ------------------------- | --------------------------------------------------- | --- |
| "The AI model is out of free quota" | `LLM_QUOTA`               | Gemini free-tier daily limit                        | Wait for the reset (midnight Pacific) |
| "The AI model was retired" | `LLM_MODEL_RETIRED`       | Google retired `GEMINI_MODEL`                       | Set a current model on Render |
| AI key error | `LLM_AUTH`                | Key revoked or expired                              | New key in AI Studio, then update Render |
| "The voice service is out of free credit" | `VOICE_QUOTA`             | Deepgram credit used up                             | Check the Deepgram console balance |
| Voice key error | `VOICE_AUTH`              | Deepgram key revoked                                | New key, then update Render |
| "The audio connection failed" | `RTC_FAILED`              | LiveKit project paused or over its limit, or a network block | LiveKit dashboard |
| Everyone sees "we couldn’t tell your country" | `REGION_RESTRICTED` (`unknown`) | `REGION_SECRET` missing on Vercel, or different from Render | Set the same value on both, then redeploy both |
| Server waking banner > 2 min | —                        | Render suspended or build failed                    | Render dashboard → Events |

`GET /api/health/deep` (Bearer `HEALTH_TOKEN`) reports which provider fails.
