# Architecture

Single-page React + TypeScript app built with Vite. No backend: the browser calls the provider
directly (Featherless sends CORS headers), and all data lives in IndexedDB on the device.

```
src/
  types.ts               data model: Chat, Message (with swipes), Codex, Suggestion, Style modules, settings
  db/db.ts               IndexedDB (idb) with numbered MIGRATIONS; export/import (keys excluded)
  providers/openai.ts    OpenAI-compatible client: listModels, streamChat (SSE), friendly errors; a stream
                         that closes with no finish reason and no [DONE] is reported as cut short
  providers/billing.ts   flat plan or pay per token (Featherless): plan lookup, prices, request costs, out-of-credit check
  providers/thinkSplitter.ts   splits inline <think> blocks out of streamed text
  context/build.ts       context pipeline: ContextBlocks + history -> messages within the token budget
  context/codex.ts       Codex triggers, and the blocks for Global notes, Style modules, Story tags, summary
  context/folders.ts     Codex folders: paths on entries ("Characters/Minor"), rename / delete / list as a tree
  context/tokens.ts      token estimate, calibrated from the provider's real usage numbers
  ai/jobs.ts             side jobs (Helper, updates, summary, Proofread, rewrites, Cliché Filter):
                         one at a time, per-job models, retries on 429, always yield to the story reply
  store/store.ts         zustand store and core actions (send, generate, swipe, edit, delete), reply hooks
  store/suggestions.ts   suggestion cards: accept / edit / reject / undo for every kind of change
  store/codexStore.ts    Codex books: each story's own book, shared books in the Library
  features/              helper, updates, summary, rewrite, proofread, compile (Export), retcon, outline,
                         research (wiki and web lookups for the Helper), importStory / extract (bring in a story and
                         read it into the Codex), lorebook (NovelAI / SillyTavern import),
                         filter/ (Cliché Filter rules, scanning, fixes), starters (built-in Helpers, Style modules)
  sync/                  device sync: units and manifests (what changed), link (WebRTC, with a relay as the
                         fallback), session (pairing, "Sync now", merge, one-step Undo), storyFile (one story
                         as a file)
  lib/                   markdown (marked + DOMPurify), attachments, diff, zip, background (replies that
                         survive a phone switching apps)
  components/            UI; components/panel/ is the Story panel (Setup, Codex, Helper, Cliché Filter, Suggestions)
  components/Scrim.tsx   the backdrop every window uses: closes on a click that starts outside, or Escape
  components/ErrorBoundary.tsx   a screen with Reload and "Save a backup" instead of a blank page
public/sw.js             service worker: the app shell works offline, new versions are offered in a banner
```

## Key decisions

- **Messages hold swipes.** Each message has `swipes[]` + `activeSwipe`; only the active one is sent.
- **Context is a pipeline of blocks.** Everything injected is a `ContextBlock` with a placement: `top`
  (one leading system message, ordered: Global notes 5, Background 10, Style modules 12, Story tags 15,
  Codex 20, Story so far 30), `depth` (Steering, N messages from the end, as a system message or inline) or
  `tail` (Length). Style modules marked "remind" also send a short reminder at Steering's depth.
  History is fitted newest-first; the builder reports what it dropped.
- **Every AI change is a card.** The Helper, suggested updates, auto-summary, Proofread, Rewrite and the
  Cliché Filter all produce `Suggestion`s with before/after. Nothing changes the story or notes until the
  person accepts (Cliché Filter Auto mode and later summary parts accept themselves, and stay undoable).
  Passage cards store offsets; accepting one shifts the others in the same message, and a card whose text
  was edited meanwhile says so instead of guessing.
- **The Helper speaks a text protocol**, not native tool calls: its reply ends with a ```changes JSON block.
  Works with any model, has no step limit, and every change is reviewable.
- **Side jobs never block the story.** Background jobs (updates, summary, filter) are stopped when a reply
  starts; Helper/Proofread/Rewrite are allowed to finish first ("Waiting for…" in the composer). This matters
  on Featherless's flat plan, where one large model uses the whole concurrency allowance. Paying per token
  (`isPayg`) there is room for many requests, so each kind of job has its own queue and runs alongside the
  story; only a whole-message or passage Rewrite still takes turns, because it streams into the story itself.
- **Costs come from the server.** `usage.cost` is used when present; otherwise the cost is worked out from the
  list price and marked as an estimate (`~`). Featherless refuses a `max_tokens` over 32,768, so replies are
  capped there however big the context is.
- **Rewrites see the story around the passage** (before/after text, setup, triggered Codex, summary of
  earlier parts), even for parts already summarised: originals are never deleted.
- **After-reply hooks** (`replyHooks`): suggested updates (every ~1,500 new words by default), auto-summary
  (at 85% of the context), Cliché Filter (Suggest/Auto modes).

- **A reload keeps your place.** Sync, Undo and restoring a backup reload the store from IndexedDB
  (`init(true)`). The open story stays open, and a reply that is being written keeps going.
- **Undo delete puts things back where they were.** A deleted version returns to its place in the message
  as it is now, so versions written since are kept; writing a new message clears the Undo.
- **Storage failures are shown.** If IndexedDB can't be opened the app says so and offers Try again, and a
  crash while drawing the page shows the error with a way to save a backup first.

## Checks

`npm test` (vitest, with fake-indexeddb), `npx oxlint src`, and `npm run build` (which type-checks) run on
every pull request and again before each deploy. `dev/e2e/` has Playwright scripts that drive the
app in a real browser against `dev/mock-server.mjs`; see its README.
