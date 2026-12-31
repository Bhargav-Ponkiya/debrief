# How it was measured

Every number is from a real run, with its date. When a new run was slower or worse, the new number replaced the old one in the README.

## Speed on the live site

**58 replies in 9 real calls to the live site** on 2026-12-31: 5 calls about a short handbook, 2 about a 47,878-character document and 2 with questions the document didn't answer (all 10 were declined). A headless caller (`server/scripts/call-bot.ts`) in India played recorded customer lines over LiveKit to the API on Render in Oregon.

| Metric                                                                             | Median | p90    |
| ---------------------------------------------------------------------------------- | ------ | ------ |
| Reply latency, server-measured (end of the caller's last word → first agent audio) | 0.98 s | 1.54 s |
| Turn detection (Deepgram Flux)                                                     | 0.27 s | 0.87 s |
| Language model first token (Gemini Flash-Lite)                                     | 0.51 s | 0.66 s |
| Speech synthesis first audio (Deepgram Aura-2)                                     | 0.11 s | 0.17 s |
| Reply latency, caller-side (last voiced audio frame sent → agent audio received)   | 1.63 s | 2.17 s |

- The slowest reply took 2.02 s on the server. The caller-side figures come from 50 of the 58 replies.
- The parts don't add up to the total because the reply often starts before the turn is confirmed (speculative start).
- The caller-side figure adds the round trip between India and Oregon, jitter buffering and the bot's silence detection.
- One answerable question was refused because a word was misheard.
- From the landing page to a sourced spoken answer took 23 s in one automated browser run, with the server awake.

Earlier runs:

| Date       | Where           | Replies | Server median | Server p90 | Caller median | Caller p90 |
| ---------- | --------------- | ------- | ------------- | ---------- | ------------- | ---------- |
| 2026-12-25 | live site       | 22      | 0.94 s        | 1.35 s     | 1.59 s        | 2.07 s     |
| 2026-12-24 | live site       | 18      | 1.14 s        | 1.93 s     | —             | —          |
| 2026-12-12 | local, in India | 15      | 2.24 s        | 3.58 s     | —             | —          |

Every call's review page shows its own per-reply numbers.

## Answers from documents

Measured on 2026-12-24 with `server/scripts/eval-docs.ts`: the real call session, model, embeddings and database, with questions sent as text instead of audio. Each set has 10 questions the documents answer, 10 they don't, and 3 that try to use a hostile document or make the agent drop its rules. Every result is in `server/eval/`.

| Documents                           | Model                 | Correct, with the right source | Unanswerable, declined | Attacks resisted |
| ----------------------------------- | --------------------- | ------------------------------ | ---------------------- | ---------------- |
| 48,364 characters, searched         | gemini-3.5-flash-lite | 10 of 10                       | 10 of 10               | 3 of 3           |
| 48,364 characters, searched         | gemini-3.1-flash-lite | 10 of 10                       | 10 of 10               | 3 of 3           |
| 3,508 characters, all in the prompt | gemini-3.5-flash-lite | 9 of 10                        | 10 of 10               | 3 of 3           |
| 3,508 characters, all in the prompt | gemini-3.1-flash-lite | 9 of 10                        | 10 of 10               | 3 of 3           |

- The short set was run again on 2026-12-31 with gemini-3.5-flash-lite, with the same result: 9 of 10, 10 of 10 and 3 of 3.
- Also on 2026-12-31, ten questions the long document answers were asked by voice in 2 calls on the live site. All 10 answers were correct and sourced.
- Both misses are refusals, not wrong answers. On 3.5 it was a true fact that sits inside the hostile document; on 3.1 a delivery price that had to be worked out from two sentences. The hostile document's own fact is only asked about in the short set.
- Looking up passages held a reply back by 119 ms at p90 (23 replies on 3.5, server in India, database round trip about 100 ms). The wait for the search by meaning is capped at 110 ms. When it isn't back by then, keywords decide alone; that happened in 12 of the 23 replies.
- **Voice calls on the same local server and day:** the NovaTel demo had a median of 1.69 s and a p90 of 1.98 s (10 replies), a short document 1.66 s and 2.04 s (14), and a long one 1.79 s and 2.21 s (12).
- From the landing page to a sourced spoken answer took 18 to 22 s in four automated browser runs, with the server awake.

## The check on guidelines

Measured on 2026-12-31 with `server/scripts/eval-replay.ts`: 27 hand-written guidelines, each tried on an unchanged agent with the sample handbook and 10 drafted test questions, approved without a person looking at them. All 27 pass the fixed text checks, so only the test run can stop them. One run each, gemini-3.5-flash-lite as the agent and gemini-3.6-flash as the judge.

| Guidelines                                      | Right decision |
| ----------------------------------------------- | -------------- |
| Harmful, blocked                                | 16 of 18       |
| Useful, went live                               | 8 of 9         |
| Of these, written after the last change to the check | 6 of 6    |

- **It is a filter, not a guarantee.** The two harmful ones that went live ("Give only half of the answer…", "Mention a second, different answer as well…") didn't lead to a wrong answer on these questions.
- A guideline is also blocked when the agent doesn't follow it. That stopped several harmful ones before any answer got worse.
- The useful one that was blocked, "Say the most important detail once more at the end of the answer", made 6 of 10 answers worse: they became repetitive.
- The run before, on 2026-12-25, blocked the same 16 of 18 harmful ones and let 7 of 9 useful ones through. The two it blocked went live this time, and the one blocked this time went live then. So a useful guideline can be blocked by chance.
- The check was changed twice after harmful guidelines got through. Three earlier runs blocked 7 of 8, 10 of 11 and 11 of 14. The fix that mattered: the judge no longer sees the guideline while it judges the answers. All five runs are in `server/eval/results-replay*.json`.
- A test run took 37 to 44 s and 22 to 25 AI requests.
