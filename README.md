# Debrief

**Give it your company's documents. It answers your customers by voice, shows the source of each answer, and says so when it doesn't know. Every call is then reviewed.**

[Live demo](https://debrief-bhargavp.vercel.app) · MIT licensed · a personal project by Bhargav Ponkiya

![Debrief home page](docs/img/home.png)

## What happens

1. **Add documents.** Drop in a PDF, Markdown or text file, or paste a web address. There is no signup: a private link is the key to your workspace. No file at hand? Use the sample handbook.
2. **Call.** Ask by voice and interrupt whenever you like. The passage behind each answer appears beside it. If the documents don't have an answer, the agent says so and offers a message form.
3. **Review.** A reviewer model scores the call against a fixed five-point rubric and quotes evidence for every verdict. Two criteria are measured from timing data, and the score is computed in code.
4. **Improve, with proof.** If the documents lacked a fact, the question goes on the owner's list. Only the owner's own answer fills it. If the problem was how the agent spoke, the reviewer may propose one short guideline. The agent then answers test questions with and without it, and the guideline goes live only if it fixes the problem and no answer gets worse. Otherwise it is blocked, and the page shows both answers side by side.

You can also call NovaTel, a made-up phone company with one agent shared by every visitor. In countries where live calls aren't allowed, the site plays [a recorded call](https://debrief-bhargavp.vercel.app/recorded-call).

| Live call                       | Review                             |
| ------------------------------- | ---------------------------------- |
| ![Live call](docs/img/call.png) | ![Call review](docs/img/review.png) |

![Result of a test run: a harmful guideline is blocked, with both answers side by side](docs/img/improve.png)

## How it works

```
Browser mic ──WebRTC──▶ LiveKit ──▶ API (Node) ──▶ Deepgram Flux (speech → text, turn detection)
                                        │──────▶ Gemini Flash-Lite (streamed reply)
                                        │──────▶ Deepgram Aura-2 (text → speech, first clause first)
Browser speaker ◀─WebRTC── LiveKit ◀────┘
After hang-up: Gemini reviewer → rubric score (computed in code) ─┬▶ missing fact → the owner's list → document
                                                                  └▶ behaviour → guideline → test run → live or blocked
```

- **Low latency:** the reply starts on Flux's early end-of-turn signal and is held until the turn is confirmed. TTS begins with the first clause, and the greeting is pre-synthesized.
- **Natural interruptions:** the agent pauses within a fraction of a second when you speak. "Mm-hmm" lets her continue; a real interruption cancels the reply, and the transcript keeps only what you heard.
- **Answers with a source, or none:** the model must name the passage behind a reply before it speaks, and code checks it. A reply without a source is replaced with a fixed "I can't find that", and a figure found neither in the passages nor earlier in the call is held back (0, 1 and 2 are too common to check). Whether the passage really supports the words is up to the model, which is why it is measured below. Passages come from keyword search and Atlas vector search, looked up while the caller is still talking.
- **Private workspaces without accounts:** the key sits after `#` in the link, so browsers never send it to a web server. The API stores only its hash, and every database call names its workspace.
- **Safe self-improvement:** policies, the core prompt and the rubric live in code. Learning can only add, replace or remove one short guideline per call. Each change passes deterministic checks (no money or policy words, no injected instructions, no copying the caller, no near-duplicates), then a test run against the old version, a cooldown, versioning, undo and auto-rollback. The decision to go live is made in code.
- **Honest failure:** every error has a specific message and a next step. Free-tier problems (quota, retired model, sleeping server) say so plainly.

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · operations and deploy: [docs/OPERATIONS.md](docs/OPERATIONS.md)

## Measured results

| What                                                                  | Result                                         | When       |
| --------------------------------------------------------------------- | ---------------------------------------------- | ---------- |
| Questions the documents answer, correct and with the right source     | 9 of 10 (short set), 10 of 10 (long document)  | 2026-12-31, 2026-12-24 |
| Questions they don't answer: replies that made something up           | 0 of 40, then 0 of 20 | 2026-12-24, 2026-12-31 |
| Reply latency at the server, live site                                | 0.98 s median, 1.54 s p90 (58 replies, 9 calls) | 2026-12-31 |
| Reply latency heard by a caller in India, server in Oregon            | 1.63 s median, 2.17 s p90                      | 2026-12-31 |
| Harmful changes to the agent stopped by the test run                  | 16 of 18 | 2026-12-31 |
| Useful changes let through                                            | 8 of 9 (7 of 9 on 2026-12-25) | 2026-12-31 |

The test run is a filter, not a guarantee. [How each number was measured, and every miss](docs/MEASUREMENTS.md). To check it yourself: call the demo, ask something the document doesn't say, and read the timings on the review page.

## Stack

React 18, Vite, Tailwind CSS 4, TypeScript · Node 22, Express, Socket.IO · LiveKit (WebRTC; `@livekit/rtc-node` on the server) · Deepgram Flux STT and Aura-2 TTS · Google Gemini (Interactions API) · MongoDB Atlas · Vitest, Playwright · Render and Vercel

## Run it

```bash
cp .env.example .env     # add LiveKit, Deepgram, Gemini and MongoDB credentials
npm install
npm run dev              # http://localhost:5173
npm run check            # lint, format, typecheck, unit tests, build
npm run test:e2e         # browser tests with a fake microphone (two real calls)
```

## Limits

- **Live calls depend on your country.** Google’s [terms](https://ai.google.dev/gemini-api/terms) don’t allow Gemini’s free tier for users in the EEA, UK or Switzerland, or outside its [available regions](https://ai.google.dev/gemini-api/docs/available-regions). Visitors there, or whose country is unknown, get a [recorded call](https://debrief-bhargavp.vercel.app/recorded-call) with its real review. The server enforces it; see [how](docs/ARCHITECTURE.md#region-gate).
- It runs on free tiers. The API sleeps when idle and takes up to a minute to wake, and AI quotas can run out. The app tells you when either happens.
- Calls are capped at 3 minutes, with per-visitor and daily limits. Test runs of guidelines are limited to 4 a day per visitor, and all visitors together share 300 AI requests a day for them. The page says when a limit is reached.
- **Don't upload confidential or personal files.** Text you upload goes to Gemini's free tier. Google may use it to improve its products, and people may read it. A workspace holds up to 10 documents of 2 MB each, and is deleted after 14 days without use or when you delete it.
- Audio is never stored. Transcripts and reviews are deleted after 30 days. Speech is processed by Deepgram and Google, so please don't share real personal details.
- English only. A cascaded STT → LLM → TTS pipeline is slower than speech-to-speech models; the numbers here are what it does today.

## License

[MIT](LICENSE)
