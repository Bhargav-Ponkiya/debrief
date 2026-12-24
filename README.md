# Debrief

**Call an AI support agent in your browser. When you hang up, it grades its own call and, if it fell short, teaches itself one guideline for the next caller.**

[Live demo](https://voice-agent-bhargavp.vercel.app) · MIT licensed · a personal project by Bhargav Ponkiya

![Debrief home page](docs/img/home.png)

## What happens

1. **Call.** You talk to Sarah, a support agent for NovaTel, a fictional phone company. Ask about a double charge, a cheaper plan or a late fee. You can interrupt her at any time.
2. **Review.** A reviewer model scores the call against a fixed five-point rubric and quotes evidence for every verdict. Two criteria are measured from timing data, and the score is computed in code.
3. **Improve.** If the score is below 90 because of how she spoke, the reviewer may propose one short guideline. It is validated, versioned and applied to the shared agent, and rolled back automatically if later calls get worse.

| Live call                       | Review                             |
| ------------------------------- | ---------------------------------- |
| ![Live call](docs/img/call.png) | ![Call review](docs/img/review.png) |

## Measured results

The numbers below come from **15 replies in 5 real calls** on 2026-12-12. A headless caller (`server/scripts/call-bot.ts`) played recorded customer lines over LiveKit against a local server, using the same cloud providers as production.

| Metric                                                                               | Median  | p90     |
| ------------------------------------------------------------------------------------ | ------- | ------- |
| Reply latency, server-measured (end of the caller's last word → first agent audio)   | 2.24 s  | 3.58 s  |
| · turn detection (Deepgram Flux)                                                     | 1.14 s  | 1.47 s  |
| · language model first token (Gemini Flash-Lite)                                     | 0.83 s  | 1.11 s  |
| · speech synthesis first audio (Deepgram Aura-2)                                     | 0.36 s  | 1.50 s  |
| Reply latency, caller-side (last voiced audio frame sent → agent audio received)     | 3.50 s  | 5.01 s  |

- The parts don't add up to the total because the reply often starts before the turn is confirmed (speculative start).
- The caller-side figure adds the WebRTC round trip, jitter buffering and the bot's silence detection.
- The slowest reply was 5.8 s; two of the five calls had one reply over 3 s.
- **Learning in practice:** in the same run, a call on v1 scored 75 for not acknowledging the customer first. The reviewer added one guideline (v2), and all three later calls on v2 passed that criterion.

Every call's review page shows its own per-reply numbers.

## How it works

```
Browser mic ──WebRTC──▶ LiveKit ──▶ API (Node) ──▶ Deepgram Flux (speech → text, turn detection)
                                        │──────▶ Gemini Flash-Lite (streamed reply)
                                        │──────▶ Deepgram Aura-2 (text → speech, first clause first)
Browser speaker ◀─WebRTC── LiveKit ◀────┘
After hang-up: Gemini reviewer → rubric score (computed in code) → guarded guideline change → MongoDB
```

- **Low latency:** the reply starts on Flux's early end-of-turn signal and is held until the turn is confirmed. TTS begins with the first clause, and the greeting is pre-synthesized.
- **Natural interruptions:** the agent pauses within a fraction of a second when you speak. "Mm-hmm" lets her continue; a real interruption cancels the reply, and the transcript keeps only what you heard.
- **Safe self-improvement:** policies, the core prompt and the rubric live in code. Learning can only add, replace or remove one short guideline per call. Each change passes deterministic checks (no money or policy words, no injected instructions, no copying the caller, no near-duplicates), then a cooldown, versioning and auto-rollback.
- **Honest failure:** every error has a specific message and a next step. Free-tier problems (quota, retired model, sleeping server) say so plainly.

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · operations and deploy: [docs/OPERATIONS.md](docs/OPERATIONS.md)

## Stack

React 18, Vite, Tailwind CSS 4, TypeScript · Node 22, Express, Socket.IO · LiveKit (WebRTC; `@livekit/rtc-node` on the server) · Deepgram Flux STT and Aura-2 TTS · Google Gemini (Interactions API) · MongoDB Atlas · Vitest, Playwright · Render and Vercel

## Run it

```bash
cp .env.example .env     # add LiveKit, Deepgram, Gemini and MongoDB credentials
npm install
npm run dev              # http://localhost:5173
npm run check            # lint, format, typecheck, unit tests, build
npm run test:e2e         # browser test with a fake microphone (makes one real call)
```

## Limits

- **Live calls depend on your country.** Google’s [terms](https://ai.google.dev/gemini-api/terms) don’t allow Gemini’s free tier for users in the EEA, UK or Switzerland, or outside its [available regions](https://ai.google.dev/gemini-api/docs/available-regions). Visitors there, or whose country is unknown, get a [recorded call](https://voice-agent-bhargavp.vercel.app/recorded-call) with its real review. The server enforces it; see [how](docs/ARCHITECTURE.md#region-gate).
- It runs on free tiers. The API sleeps when idle and takes up to a minute to wake, and AI quotas can run out. The app tells you when either happens.
- Calls are capped at 3 minutes, with per-visitor and daily limits.
- Audio is never stored. Transcripts and reviews are deleted after 30 days. Speech is processed by Deepgram and Google, so please don't share real personal details.
- English only. A cascaded STT → LLM → TTS pipeline is slower than speech-to-speech models; the numbers above are what it does today.

## License

[MIT](LICENSE)
