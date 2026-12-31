# Operations

## Run locally

```bash
cp .env.example .env        # fill in the required values
npm install
npm run dev                 # API on :3001, app on :5173 (proxied)
npm run check               # lint, format, typecheck, unit tests, build
npm run test:e2e            # Playwright with a fake microphone; needs a running server, spends real calls and test runs (raise the daily limits in the shell to repeat it)
```

Use `MONGODB_DB_NAME=debrief-dev` locally so that test calls never reach production data.

## Deploy

| Part   | Host   | Config                                     | Notes |
| ------ | ------ | ------------------------------------------ | ----- |
| API    | Render | `render.yaml` (service `debrief-api`) | Health check `/api/health`; auto-deploys on push to `main` |
| Client | Vercel | `client/vercel.json`, root directory `client` | Set `VITE_API_URL` to the Render URL; SPA rewrites are in the file |

Set `CLIENT_URL` on Render to the Vercel origin(s), comma-separated.

Set `REGION_PRIVATE_KEY` on Vercel. It signs the visitor's country, and `shared/src/region-keys.ts` holds its public half. Without it, every visitor gets the recorded call. To replace the key, make a new Ed25519 pair, set the private half (PKCS#8 DER, base64) on Vercel and commit the public half (SPKI DER, base64).

To check the region gate after a deploy, send a forged country: `curl -H "x-vercel-ip-country: DE" https://<app>/api/region` must still answer with your real country. The start of a call from an allowed country, and `/recorded-call` through a European VPN, cover the rest. Locally, set `REGION_DEV_COUNTRY=DE`.

## Keep-alive

`.github/workflows/keep-alive.yml` runs every day at 06:17 UTC:

- **Every day:** `GET /api/health` wakes the API.
- **On Mondays and Thursdays (and on manual runs):** `GET /api/health/deep` also uses MongoDB Atlas, LiveKit, Deepgram and Gemini. This keeps Atlas from pausing after 30 days without connections, and the run fails if any provider is broken.
- **Every run** also checks that the Cloudflare job below still works.

It needs the repository secret `HEALTH_TOKEN`, with the same value as on Render, and fails without it. GitHub emails you about a failed run.

GitHub stops scheduled workflows after 60 days without repository activity. So a small cron job on Cloudflare Workers, outside this repository, makes the same deep check on Tuesdays and Fridays, and shows its last result at https://keepalive.bhargavp.workers.dev. When GitHub emails you that it stopped the workflow, re-enable it from the Actions tab, because only the workflow sends emails about failures.

## Kill switch and limits

- To pause the demo, set `DEMO_ENABLED=false` on Render. Visitors then see a "demo paused" screen, with `DEMO_PAUSED_REASON` if you set it.
- `CALLS_PER_DAY`, `CALLS_PER_IP_HOUR`, `CALLS_PER_IP_DAY`, `MAX_CONCURRENT_CALLS` and `CALL_MAX_SECONDS` control spend.
- `REPLAY_REQUESTS_PER_DAY`, `REPLAYS_PER_OWNER_DAY` and `REPLAYS_PER_DEMO_DAY` limit the test runs of guidelines. `REPLAY_GAP_MS` spaces out their requests, to leave room for calls under the per-minute limit.
- `WORKSPACES_PER_IP_DAY` and `MAX_WORKSPACES` limit how many workspaces exist.

## Documents

- **Search index.** The server creates one Atlas vector index, `passage_vectors`, at startup in production and on first need locally. A free cluster allows three search and vector indexes across all databases, so drop the one in `debrief-dev` when local work is done. Without the index, answers use keyword search.
- **Measure the check on guidelines** with `server/scripts/eval-replay.ts`. It takes about 20 minutes and 600 model requests. It ignores the daily limits, but its requests count towards the shared limit of the database it runs on.
- **Measure answers** with `server/scripts/eval-docs.ts`; its header shows the command. Set `GEMINI_MODEL` to compare models.
- **Measure speed:** make caller lines with `server/scripts/make-lines.ts`, then run `server/scripts/call-bot.ts`. Its `--document file.md` option calls a fresh workspace. For a deployed site, add `--api` and `--origin`; it counts against the call and workspace limits.
- **Going back a release is safe.** The first start copies the demo's prompt versions to a new collection and leaves the old one alone.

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
| Everyone sees "we couldn’t tell your country" | `REGION_RESTRICTED` (`unknown`) | `REGION_PRIVATE_KEY` missing on Vercel, or not the pair of the public key in the code | Set it on Vercel, then redeploy |
| Server waking banner > 2 min | —                        | Render suspended or build failed                    | Render dashboard → Events |

`GET /api/health/deep` (Bearer `HEALTH_TOKEN`) reports which provider fails.
