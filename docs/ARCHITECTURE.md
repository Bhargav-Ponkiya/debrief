# Architecture

Debrief is a browser voice agent with a feedback loop. A visitor calls "Sarah", a support agent for the fictional telecom NovaTel. When the call ends, a reviewer model grades it against a fixed rubric, and the agent's shared prompt may gain one validated guideline.

## Repository

```
shared/   @debrief/shared  — types, socket events, error catalogue, rubric, demo scenarios (TS source)
server/   @debrief/server  — Express + Socket.IO API; joins each call as a LiveKit participant
client/   @debrief/client  — React 18 + Vite + Tailwind 4 single-page app
e2e/      Playwright tests with a fake microphone (e2e/fixtures/caller.wav)
scripts/  screenshots.mts — captures the UI at 375/768/1440 px, light and dark
server/scripts/call-bot.ts — headless caller used to measure latency and barge-in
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

## Abuse and cost limits

All of these are environment-configurable:

- calls are capped at 3 minutes and end after 40 s idle
- at most 3 concurrent calls, 6 per IP per hour, 20 per IP per day and 200 per day in total
- unclaimed reservations expire after 60 s
- `DEMO_ENABLED=false` is a kill switch
- LiveKit tokens can publish the microphone only
- IPs are stored only as salted hashes
- call records expire after 30 days (TTL index); audio is never stored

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
| GET    | `/api/status`            | models, limits, active prompt version                                 |
| POST   | `/api/calls`             | needs `x-debrief-session` (uuid); rate-limited                        |
| GET    | `/api/calls`, `/api/calls/:id` | only the calls of the same browser session                      |
| GET    | `/api/prompt/versions`   | public version history                                                |
| POST   | `/api/admin/rollback`    | Bearer `ADMIN_TOKEN`                                                  |
