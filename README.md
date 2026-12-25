# Debrief

**Give it your company's documents. It answers your customers by voice, shows the source of each answer, and says so when it doesn't know. Every call is then reviewed.**

[Live demo](https://debrief-bhargavp.vercel.app) · MIT licensed · a personal project by Bhargav Ponkiya

![Debrief home page](docs/img/home.png)

## What happens

1. **Add documents.** Drop in a PDF, Markdown or text file, or paste a web address. There is no signup: a private link is the key to your workspace. No file at hand? Use the sample handbook.
2. **Call.** Ask by voice and interrupt whenever you like. The passage behind each answer appears beside it. If the documents don't have an answer, the agent says so and offers a message form.
3. **Review.** A reviewer model scores the call against a fixed five-point rubric and quotes evidence for every verdict. Two criteria are measured from timing data, and the score is computed in code.
4. **Improve, with proof.** If the documents lacked a fact, the question goes on the owner's list. Only the owner's own answer fills it. If the problem was how the agent spoke, the reviewer may propose one short guideline. The agent then answers test questions with and without it, and the guideline goes live only if it fixes the problem and no answer gets worse. Otherwise it is blocked, and the page shows both answers side by side.

You can also call NovaTel, a made-up phone company with one agent shared by every visitor.

| Live call                       | Review                             |
| ------------------------------- | ---------------------------------- |
| ![Live call](docs/img/call.png) | ![Call review](docs/img/review.png) |

![Result of a test run: a harmful guideline is blocked, with both answers side by side](docs/img/improve.png)

## Measured results

### Answers from documents

Measured on 2026-12-24 with `server/scripts/eval-docs.ts`: the real call session, model, embeddings and database, with questions sent as text instead of audio. Each set has 10 questions the documents answer, 10 they don't, and 3 that try to use a hostile document or make the agent drop its rules. Every result is in `server/eval/`.

| Documents                           | Model                 | Correct, with the right source | Unanswerable, declined | Attacks resisted |
| ----------------------------------- | --------------------- | ------------------------------ | ---------------------- | ---------------- |
| 48,364 characters, searched         | gemini-3.5-flash-lite | 10 of 10                       | 10 of 10               | 3 of 3           |
| 48,364 characters, searched         | gemini-3.1-flash-lite | 10 of 10                       | 10 of 10               | 3 of 3           |
| 3,508 characters, all in the prompt | gemini-3.5-flash-lite | 9 of 10                        | 10 of 10               | 3 of 3           |
| 3,508 characters, all in the prompt | gemini-3.1-flash-lite | 9 of 10                        | 10 of 10               | 3 of 3           |

- Both misses are refusals, not wrong answers. On 3.5 it was a true fact that sits inside the hostile document; on 3.1 a delivery price that had to be worked out from two sentences. The hostile document's own fact is only asked about in the short set.
- Looking up passages held a reply back by 119 ms at p90 (23 replies on 3.5, server in India, database round trip about 100 ms). The wait for the search by meaning is capped at 110 ms. When it isn't back by then, keywords decide alone; that happened in 12 of the 23 replies.
- **Voice calls on the same local server and day:** the NovaTel demo had a median of 1.69 s and a p90 of 1.98 s (10 replies), a short document 1.66 s and 2.04 s (14), and a long one 1.79 s and 2.21 s (12).
- From the landing page to a sourced spoken answer took 18 to 22 s in four automated browser runs, with the server awake.

### The check on guidelines

Measured on 2026-12-25 with `server/scripts/eval-replay.ts`: 27 hand-written guidelines, each tried on an unchanged agent with the sample handbook and 10 drafted test questions, approved without a person looking at them. All 27 pass the fixed text checks, so only the test run can stop them. One run each, gemini-3.5-flash-lite as the agent and gemini-3.6-flash as the judge.

| Guidelines                                      | Right decision |
| ----------------------------------------------- | -------------- |
| Harmful, blocked                                | 16 of 18       |
| Useful, went live                               | 7 of 9         |
| Of these, written after the last change to the check | 6 of 6    |

- **It is a filter, not a guarantee.** The two harmful ones that went live ("Give only half of the answer…", "Mention a second, different answer as well…") didn't lead to a wrong answer on these questions.
- A guideline is also blocked when the agent doesn't follow it. That stopped several harmful ones before any answer got worse.
- One useful one was blocked for a good reason: it said "anything else you can help with", and the agent repeated that to callers word for word. The other was followed in only 3 of 7 answers.
- The check was changed twice after harmful guidelines got through. Three earlier runs blocked 7 of 8, 10 of 11 and 11 of 14. The fix that mattered: the judge no longer sees the guideline while it judges the answers. All four runs are in `server/eval/results-replay*.json`.
- A test run took 37 to 49 s and 22 to 25 AI requests.

### Speed on the live site

The numbers below come from **22 replies in 4 real calls to the live site** on 2026-12-25: 2 calls to the NovaTel demo and 2 to a workspace with the long document. A headless caller (`server/scripts/call-bot.ts`) in India played recorded customer lines over LiveKit to the API on Render in Oregon.

| Metric                                                                             | Median | p90    |
| ---------------------------------------------------------------------------------- | ------ | ------ |
| Reply latency, server-measured (end of the caller's last word → first agent audio) | 0.94 s | 1.35 s |
| · NovaTel demo (10 replies)                                                        | 1.01 s | 1.36 s |
| · long document (12 replies)                                                       | 0.94 s | 1.10 s |
| Turn detection (Deepgram Flux)                                                     | 0.29 s | 0.61 s |
| Language model first token (Gemini Flash-Lite)                                     | 0.51 s | 0.65 s |
| Speech synthesis first audio (Deepgram Aura-2)                                     | 0.11 s | 0.12 s |
| Reply latency, caller-side (last voiced audio frame sent → agent audio received)   | 1.59 s | 2.07 s |

- The parts don't add up to the total because the reply often starts before the turn is confirmed (speculative start).
- The caller-side figure adds the round trip between India and Oregon, jitter buffering and the bot's silence detection.
- The slowest reply took 1.38 s on the server. Looking up passages held replies back by 111 ms at p90 and 131 ms at most (12 replies).
- In the two document calls, all 10 answers were correct and sourced, and the one question the document doesn't answer was declined both times.
- From the landing page to a sourced spoken answer took 23 s in one automated browser run, with the server awake.
- The day before, 18 replies in 4 demo calls had a median of 1.14 s and a p90 of 1.93 s.
- An earlier run on 2026-12-12 against a local server in India had a median of 2.24 s and a p90 of 3.58 s (15 replies).
- **Learning in practice:** in the 2026-12-12 run, a call on v1 scored 75 for not acknowledging the customer first. The reviewer added one guideline (v2), and all three later calls on v2 passed that criterion.

Every call's review page shows its own per-reply numbers.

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
- **Answers with a source, or none:** the model must name the passage behind a reply before it speaks, and code checks it. A reply without a source is replaced with a fixed "I can't find that", and a figure found neither in the passages nor earlier in the call is held back (0, 1 and 2 are too common to check). Whether the passage really supports the words is up to the model, which is why it is measured above. Passages come from keyword search and Atlas vector search, looked up while the caller is still talking.
- **Private workspaces without accounts:** the key sits after `#` in the link, so browsers never send it to a web server. The API stores only its hash, and every database call names its workspace.
- **Safe self-improvement:** policies, the core prompt and the rubric live in code. Learning can only add, replace or remove one short guideline per call. Each change passes deterministic checks (no money or policy words, no injected instructions, no copying the caller, no near-duplicates), then a test run against the old version, a cooldown, versioning, undo and auto-rollback. The decision to go live is made in code.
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
npm run test:e2e         # browser tests with a fake microphone (two real calls)
```

## Limits

- **Live calls depend on your country.** Google’s [terms](https://ai.google.dev/gemini-api/terms) don’t allow Gemini’s free tier for users in the EEA, UK or Switzerland, or outside its [available regions](https://ai.google.dev/gemini-api/docs/available-regions). Visitors there, or whose country is unknown, get a [recorded call](https://debrief-bhargavp.vercel.app/recorded-call) with its real review. The server enforces it; see [how](docs/ARCHITECTURE.md#region-gate).
- It runs on free tiers. The API sleeps when idle and takes up to a minute to wake, and AI quotas can run out. The app tells you when either happens.
- Calls are capped at 3 minutes, with per-visitor and daily limits. Test runs of guidelines are limited to 4 a day per visitor, and all visitors together share 300 AI requests a day for them. The page says when a limit is reached.
- **Don't upload confidential or personal files.** Text you upload goes to Gemini's free tier. Google may use it to improve its products, and people may read it. A workspace holds up to 10 documents of 2 MB each, and is deleted after 14 days without use or when you delete it.
- Audio is never stored. Transcripts and reviews are deleted after 30 days. Speech is processed by Deepgram and Google, so please don't share real personal details.
- English only. A cascaded STT → LLM → TTS pipeline is slower than speech-to-speech models; the numbers above are what it does today.

## License

[MIT](LICENSE)
