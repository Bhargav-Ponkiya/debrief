# Architecture

Debrief is a browser voice agent with a feedback loop. A visitor calls "Sarah", a support agent for the fictional telecom NovaTel. When the call ends, a reviewer model grades it against a fixed rubric, and the agent's shared prompt may gain one validated guideline. A visitor can also create a private workspace whose agent answers only from uploaded documents.

## Repository

```
shared/   @debrief/shared  — types, socket events, error catalogue, rubric, demo scenarios (TS source)
server/   @debrief/server  — Express + Socket.IO API; joins each call as a LiveKit participant
client/   @debrief/client  — React 18 + Vite + Tailwind 4 single-page app
e2e/      Playwright tests: region gate, workspaces, and full calls with a fake microphone (e2e/fixtures)
scripts/  screenshots.mts — captures the UI at 375/768/1440 px, light and dark
server/scripts/call-bot.ts — headless caller used to measure latency and barge-in
server/scripts/eval-docs.ts — measures answers from documents (questions in server/eval)
```

## A call, end to end

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API (Render)
  participant L as LiveKit Cloud
  participant D as Deepgram
  participant G as Gemini
  B->>A: POST /api/calls (x-debrief-session)
  A-->>B: callId, LiveKit token (mic-only, 10 min)
  B->>A: socket call:join (ack)
  A->>L: agent joins room
  B->>L: publish microphone
  B->>A: call:media-ready
  A->>L: greeting audio (cached PCM)
  loop each turn
    L->>A: caller audio 16 kHz
    A->>D: Flux STT (turn detection)
    D-->>A: EagerEndOfTurn → start reply early
    A->>G: Interactions API, streamed
    G-->>A: text deltas
    A->>D: Aura-2 TTS (first clause first)
    D-->>A: PCM 24 kHz
    A->>L: audio (held until EndOfTurn confirms)
  end
  B->>A: call:hangup
  A->>G: review (JSON schema)
  A-->>B: review:done → /calls/:id
```

### Latency

- **Early start.** Flux emits `EagerEndOfTurn` before it is sure the caller has finished. The server starts the LLM and TTS then, but holds the audio. On `EndOfTurn` with the same transcript the held audio plays at once; on `TurnResumed` or a different transcript it is discarded (`tts.clear()`).
- **First clause first.** The chunker sends the first clause (≥ 6 words) to TTS as soon as it exists, then whole sentences.
- **Cached greeting.** The greeting PCM is synthesized once per process.
- **Measured, not estimated.** Each reply records end-of-turn, LLM first-token, TTS first-audio and total (end of the caller's last word → first agent audio frame). Word end times come from Flux and are mapped to arrival time on the server.

### Barge-in

- Agent audio pauses when the caller's mic energy stays above about −33 dBFS for 180 ms (ignored during the first 250 ms of agent audio, to avoid echo), or when Flux reports `StartOfTurn`.
- If the caller says something substantive, the reply is cancelled and the transcript records only what was actually heard, marked "cut off".
- If it was a backchannel ("mm-hmm", "okay") or nothing intelligible within 1.3 s, playback resumes from where it paused.

## Review and learning

1. **Rubric** (`shared/src/rubric.ts`): greeting within 5 s (10, measured), acknowledged before solving (25, judged), accurate policy (25, judged), clear resolution (20, judged), no reply slower than 3 s (20, measured). The score is computed in code. A criterion the call never reached (for example, the caller hung up after one line) is marked n/a and left out of the total.
2. **Reviewer** (`server/src/learning/reviewer.ts`): Gemini with a JSON schema. The transcript is passed as data, and customer text is sanitized first.
3. **Proposal**: at most one of add, replace, remove or none. It is applied only if every check passes:
   - score < 90 with at least one judged failure, and at least 2 customer turns
   - the prompt version is unchanged since the call started, and the cooldown has passed
   - the guideline is ≤ 240 characters, there are at most 8 in total, and it has no money, numbers, links or policy words
   - it doesn't match injection patterns, isn't a near-duplicate of an existing guideline (Jaccard ≥ 0.6), and doesn't copy 6 or more consecutive words from the customer
4. **Versions** are append-only (`seed`, `learned`, `rollback`). If a learned version averages at least 10 points below its parent over 3 or more calls, it is rolled back automatically. `POST /api/admin/rollback` (Bearer `ADMIN_TOKEN`) rolls back by hand.

The core prompt (`server/src/agent/prompt.ts`) — role, policies, plans and boundaries — lives in code and is never edited by learning.

## Workspaces and documents

**Access.** A workspace is a random id plus an owner key, sent as `x-debrief-workspace: <id>.<key>`. The server stores only the key's SHA-256. The browser keeps the key in local storage, and the private link carries it after `#`, which is never sent to a server. A request without the header is about the read-only NovaTel demo; a wrong one gets 404, never the demo. A workspace expires after 14 days without use, and an hourly sweep deletes it with everything in it.

**Isolation.** Every tenant method of the store takes the workspace id first and puts it in the query (`server/src/db/store.ts`). The few methods that look across workspaces return only counts or ids. `server/test/isolation.test.ts` runs the same checks against the in-memory store and a real MongoDB.

**Intake.** The server decides the file type from the content. It accepts PDF, Markdown and text up to 2 MB, or a public web page. PDFs are read in a worker thread with a time limit, so a slow file can't hold up a call. Documents of one workspace are read in order, and at most three at once overall. Fetching a page (`documents/fetchUrl.ts`) allows only public addresses, checks them at connection time and again after each redirect, and caps size and time.

**Reading.** Up to 32,000 characters go into the prompt whole. Beyond that, text is cut into passages, and each question is answered from the best ones: BM25 keyword search in memory, joined with `$vectorSearch` on `gemini-embedding-2` vectors (768 dimensions). The lookup starts on partial speech, and a reply waits at most 110 ms for the vector half. If embeddings are out of quota, keywords work alone.

**Grounding** (`agent/grounding.ts`). A reply starts with a tag: the passages it uses, "none", or "chat" for small talk. Code removes the tag before speech, speaks a fixed line when there is no source, and holds back a figure found neither in the passages nor earlier in the call (0, 1 and 2 are exempt). It can't tell whether a cited passage truly supports the words, or whether small talk hides a claim; that rests on the model and is measured by the evaluation. Passages are marked as data, and tag-like text inside them is defused.

**Voice orb.** `client/src/call/orbShader.ts` is one WebGL shader. It moves with the loudness measured from the microphone and the agent's audio track. Devices that can't keep up get a coarser picture, those without WebGL a CSS sphere, and reduced motion a still one.

## Abuse and cost limits

All of these are environment-configurable:

- calls are capped at 3 minutes and end after 40 s idle
- at most 3 concurrent calls, 6 per IP per hour, 20 per IP per day and 200 per day in total
- unclaimed reservations expire after 60 s
- `DEMO_ENABLED=false` is a kill switch
- LiveKit tokens can publish the microphone only
- IPs are stored only as salted hashes
- call records expire after 30 days (TTL index); audio is never stored
- at most 5 new workspaces per IP per day and 150 in total; 10 documents and 400,000 characters each; 40 uploads per IP per hour

## Region gate

Gemini's free tier may not serve users in the EEA, UK or Switzerland, and no Gemini plan may serve users outside Google's available regions. Live calls are therefore limited to an allowlist of countries (`shared/src/region.ts`). An unknown country counts as not allowed.

**How the country is known.** The browser talks to two hosts. Vercel documents a country header for its functions; Render documents none, and anything the browser says about itself can be forged. So Vercel states the country and signs it:

1. `GET /api/region` on the web host (`client/api/region.ts`) reads `x-vercel-ip-country` and returns the country with a token signed by a private key (Ed25519) that only Vercel holds. The token names the browser session and lasts 10 minutes.
2. The client sends the token to the API in `x-debrief-region`.
3. The API checks the signature with the public key in `shared/src/region-keys.ts`, then the expiry and session, then applies the allowlist. Starting a call, creating a workspace and adding a document or link all answer `451 REGION_RESTRICTED` before any limit is counted, any record is written or any provider is contacted. Plain country headers are ignored.

A missing token, a wrong key or a failing function all mean "unknown", so mistakes close the gate rather than open it. A visitor using a VPN is seen where the VPN exits; IP-based location can't do better.

**What restricted visitors get.** One line saying why, and `/recorded-call`: a real call with its audio, transcript, score and learned guideline, bundled with the client so that it works while the API sleeps. To make a new one, run `server/scripts/make-lines.ts`, `server/scripts/call-bot.ts --record` and `scripts/build-recording.mjs`.

`REGION_GATE=false` opens live calls to everyone. Use it only with a paid Gemini plan.

## Errors

Every failure maps to one code in `shared/src/errors.ts`, and the client shows its title, explanation and next step. Provider failures are classified by HTTP status and body:

- `LLM_QUOTA`, `LLM_AUTH`, `LLM_MODEL_RETIRED`, `LLM_UNAVAILABLE`
- `VOICE_QUOTA`, `VOICE_AUTH`, `VOICE_UNAVAILABLE`
- `RTC_FAILED`

Free-tier failures tell the visitor that this is a free-tier demo.

## HTTP API

| Method | Path                     | Notes                                                                 |
| ------ | ------------------------ | --------------------------------------------------------------------- |
| GET    | `/api/health`            | `{ ok, ready, demoEnabled, version, uptimeSec }`; 503 until Mongo is ready |
| GET    | `/api/health/deep`       | Bearer `HEALTH_TOKEN`; pings Mongo, LiveKit, Deepgram, Gemini         |
| GET    | `/api/status`            | models, limits, active prompt version, whether this visitor may call   |
| POST   | `/api/calls`             | needs `x-debrief-session` (uuid) and `x-debrief-region`; rate-limited |
| GET    | `/api/calls`, `/api/calls/:id` | only the calls of the same browser session                      |
| POST   | `/api/workspaces`        | `{ name }`; returns the owner key once; needs `x-debrief-region`       |
| GET, DELETE | `/api/workspace`    | the workspace named by `x-debrief-workspace`, with documents and messages |
| POST   | `/api/workspace/documents` | raw file, name in `x-debrief-filename`; needs `x-debrief-region`  |
| POST   | `/api/workspace/links`   | `{ url }`; needs `x-debrief-region`                                  |
| DELETE | `/api/workspace/documents/:id` | deletes a document and its passages                            |
| POST, DELETE | `/api/workspace/messages`, `/:id` | questions left for the team                           |
| GET    | `/api/prompt/versions`   | version history of the demo, or of the workspace in the header        |
| POST   | `/api/admin/rollback`    | Bearer `ADMIN_TOKEN`                                                  |
