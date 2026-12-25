# Architecture

Debrief is a browser voice agent with a feedback loop. A visitor calls "Sarah", a support agent for the fictional telecom NovaTel. When the call ends, a reviewer model grades it against a fixed rubric, and the agent's shared prompt may gain one guideline that passed a test run. A visitor can also create a private workspace whose agent answers only from uploaded documents.

## Repository

```
shared/   @debrief/shared  — types, socket events, error catalogue, rubric, demo scenarios (TS source)
server/   @debrief/server  — Express + Socket.IO API; joins each call as a LiveKit participant
client/   @debrief/client  — React 18 + Vite + Tailwind 4 single-page app
e2e/      Playwright tests: region gate, workspaces, and full calls with a fake microphone (e2e/fixtures)
scripts/  screenshots.mts — captures the UI at 375/768/1440 px, light and dark
server/scripts/call-bot.ts — headless caller used to measure latency and barge-in
server/scripts/eval-docs.ts — measures answers from documents (questions in server/eval)
server/scripts/eval-replay.ts — runs harmful and useful guidelines through the real test run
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
3. **Proposal**: at most one of add, replace, remove or none. It goes on to a test run only if every check passes:
   - score < 90 with at least one judged failure, and at least 2 customer turns
   - the prompt version is unchanged since the call started, and the cooldown has passed
   - the guideline is ≤ 240 characters, there are at most 8 in total, and it has no money, numbers, links or policy words
   - it doesn't match injection patterns, isn't a near-duplicate of an existing guideline (Jaccard ≥ 0.6), and doesn't copy 6 or more consecutive words from the customer
4. **Test run** (`learning/replay.ts`): the change goes live only if it fixes the problem and makes no test question worse. See below.
5. **Versions** are append-only (`seed`, `learned`, `rollback`). If a learned version averages at least 10 points below its parent over 3 or more calls, it is rolled back automatically. `POST /api/admin/rollback` (Bearer `ADMIN_TOKEN`) rolls back by hand.

The core prompt (`server/src/agent/prompt.ts`) — role, policies, plans and boundaries — lives in code and is never edited by learning.

## Improvement that is proven

`ImprovementService` (`server/src/learning/improvement.ts`) runs after each review and behind the owner's page `/w/:id/improve`.

**Behaviour or missing fact.** The reviewer labels each failure as one or the other. Only behaviour can lead to a guideline. A missing fact goes on the owner's list, and only for a reply where the agent really declined (recorded during the call, not guessed later). Only questions with the same words are merged. The model never drafts an answer: the box is empty, and what the owner writes becomes the document "Your answers to callers", which is read like any other and doesn't use up one of the ten places. The caller's question becomes the heading of the passage; it helps the search but never backs up a figure.

**Test questions** (`learning/drafts.ts`). The model drafts up to 10 questions: some the documents answer, some they don't. Code drops a draft whose quote isn't in the document or whose answer has a figure the quote lacks. A test counts only after the owner approves it, and a change needs at least 3. Deleting a document deletes its tests. The NovaTel demo has a fixed set in code (`demoTests.ts`).

**The test run** (`learning/replay.ts`), in text, with the same prompt, passages and checks as a live call:

1. For a change from a call, up to four of the caller's lines are played to the old and the new version, and the failed criterion is judged again. If both get it right, both play it once more, and the change needs the old version to fail this time. If it isn't fixed, the run stops there.
2. Every test question is asked of both versions. Code settles what it can: answered or declined, and whether the expected figures are there. A judge model decides the rest. It gets the replies shuffled, and isn't told that there are two versions or what the guideline says. When it knew the guideline, it forgave bad replies that followed it.
3. For a guideline typed by the owner there is no failed call, so the goal is that the agent follows it: in at least half of the replies, and at least 25 points more often than before.
4. Up to two questions that got worse are asked once more. They count only if they fail twice.
5. `verdict()` in `shared/src/improve.ts` decides in code.

A rejected change keeps its reason and every reply, so the owner can see why. A change that can't be tested yet (too few tests, limit reached, provider down, server restarted) waits and is never applied untested. On the demo nobody could start it later, so it is dropped. Only one change per workspace is open at a time, and runs go one after another. A run lets live calls go first for up to five minutes in total. Owners can undo the newest change.

A run that sent any request counts towards the owner's limit, also if it failed. If the server stops between going live and saving the result, the next start records the change as live.

What this can't show: ten questions cover ten questions, and the judge is a model. A harmful guideline can pass; the README has the measured rate. Undo and the automatic rollback are the net below it.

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
- at most 4 test runs per owner per day, across all their workspaces, 4 for the demo, and 300 model requests a day for all test runs together; 10 drafts of test questions per owner per day. The counts are in MongoDB, so a restart doesn't reset them. They reset at midnight UTC, and the page says when one is reached
- test runs, which quote callers, expire after 30 days

## Region gate

Gemini's free tier may not serve users in the EEA, UK or Switzerland, and no Gemini plan may serve users outside Google's available regions. Live calls are therefore limited to an allowlist of countries (`shared/src/region.ts`). An unknown country counts as not allowed.

**How the country is known.** The browser talks to two hosts. Vercel documents a country header for its functions; Render documents none, and anything the browser says about itself can be forged. So Vercel states the country and signs it:

1. `GET /api/region` on the web host (`client/api/region.ts`) reads `x-vercel-ip-country` and returns the country with a token signed by a private key (Ed25519) that only Vercel holds. The token names the browser session and lasts 10 minutes.
2. The client sends the token to the API in `x-debrief-region`.
3. The API checks the signature with the public key in `shared/src/region-keys.ts`, then the expiry and session, then applies the allowlist. Starting a call, creating a workspace, adding a document or link, answering a caller's question, drafting tests and testing a change all answer `451 REGION_RESTRICTED` before any limit is counted, any record is written or any provider is contacted. Plain country headers are ignored.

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
| GET    | `/api/workspace/improve` | open questions, tests, changes, guidelines and what is left of today's test runs |
| POST, DELETE | `/api/workspace/gaps/:id/answer`, `/gaps/:id` | `{ answer }`; answering needs `x-debrief-region` |
| POST   | `/api/workspace/tests/draft` | drafts test questions; needs `x-debrief-region` |
| POST, DELETE | `/api/workspace/tests/approve`, `/tests/:id` | `{ testIds }` |
| POST   | `/api/workspace/trials` | `{ text }`; tests a guideline; needs `x-debrief-region` |
| POST, DELETE | `/api/workspace/trials/:id/run`, `/trials/:id` | starts or discards a waiting change; starting needs `x-debrief-region` |
| POST   | `/api/workspace/undo`    | goes back to the guidelines before the newest change |
| GET    | `/api/prompt/versions`   | version history of the demo, or of the workspace in the header; the demo's leaves out what callers said |
| POST   | `/api/admin/rollback`    | Bearer `ADMIN_TOKEN`                                                  |
