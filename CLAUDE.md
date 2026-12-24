# Debrief — notes for AI assistants

Read `docs/ARCHITECTURE.md` first, then `docs/OPERATIONS.md`.

- **Layout.** npm workspaces: `shared` holds types, events, errors and the rubric, and is the single source of truth for both sides. The API is in `server`, the React app in `client`.
- **Checks.** Before handing work back, run `npm run check`: lint (zero warnings), format, typecheck, unit tests and build.
- **Core prompt.** It lives in `server/src/agent/prompt.ts`. Learning may only change the short guideline list. Never let model output edit policies or the rubric.
- **Scores.** They are computed in code (`shared/src/rubric.ts`). Do not let a model produce the number.
- **Metrics.** Every number in the UI or README must be measured. `server/scripts/call-bot.ts` measures latency and barge-in against a running server.
- **Errors.** Every user-facing error is a code in `shared/src/errors.ts`, with a title, an explanation and a next step.
- **Secrets.** They stay in the gitignored `.env`. Never print them.
- **Data.** Use `MONGODB_DB_NAME=debrief-dev` locally; production uses `debrief`.
