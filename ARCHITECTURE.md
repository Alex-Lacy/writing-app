# Architecture

Single-page React + TypeScript app built with Vite. No backend: the browser calls the provider
directly (Featherless sends CORS headers), and all data lives in IndexedDB on the device.

```
src/
  types.ts               data model: Chat, Message (with swipes), Codex, Suggestion, Style modules, settings
  db/db.ts               IndexedDB (idb) with numbered MIGRATIONS; export/import (keys excluded), with one-step import undo
  providers/openai.ts    OpenAI-compatible client: listModels, streamChat (SSE), friendly errors; a stream
                         that closes with no finish reason and no [DONE] is reported as cut short
  providers/billing.ts   flat plan or pay per token (Featherless): plan lookup, prices, request costs, out-of-credit check
  providers/thinkSplitter.ts   splits inline <think> blocks out of streamed text
  context/build.ts       context pipeline: ContextBlocks + history -> messages within the token budget
  context/codex.ts       Codex triggers, and the blocks for Global notes, Style modules, Story tags, summary
  context/roleplay.ts    Roleplay mode: what the model is told, reading its status and action blocks back, stats, endings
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
                         filter/ (Cliché Filter rules, scanning, fixes), roleplay (missing blocks, game and character setup) and
                         roleplayStarters (ready-made games), starters (built-in Helpers, Style modules)
  sync/                  device sync: units and manifests (what changed), link (WebRTC, with a relay as the
                         fallback), session (pairing, "Sync now", merge, one-step Undo), storyFile (one story
                         as a file)
  lib/                   markdown (marked + DOMPurify), attachments, diff, zip, background (replies that
                         survive a phone switching apps), oneTab (the app runs in one tab at a time)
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
  `tail` (Length). Paying per token, Codex entries that come up use `near` instead of the top: repeated text
  is only cheaper when everything before it is the same, and those entries change from reply to reply. So they
  go beside the newest message as background notes. Style modules marked "remind" also send a short reminder at Steering's depth.
  History is fitted newest-first; the builder reports what it dropped.
- **Every AI change is a card.** The Helper, suggested updates, auto-summary, Proofread, Rewrite and the
  Cliché Filter all produce `Suggestion`s with before/after. Nothing changes the story or notes until the
  person accepts (Cliché Filter Auto mode and later summary parts accept themselves, and stay undoable).
  Passage cards store offsets; accepting one shifts the others in the same message, and a card whose text
  was edited meanwhile says so instead of guessing. Codex cards do the same: they don't apply to an entry
  that no longer reads as it did, and Undo only takes back what the card changed. The Codex editor keeps the
  fields you changed and says when the entry changed underneath them.
- **One Story helper instead of three.** Story setup, Plot ideas and Codex editor became one Helper; their ids stay in
  `BUILTIN_HELPERS` as `place: 'old'`, listed only where a story has a chat with one or you had edited it. It answers
  without thinking first (`quick`), because its instructions make it go through the notes entry by entry instead, which
  found the same mistakes in a fraction of the time. Its tap-to-fill requests are in `features/helperStarters`.
- **The Helper speaks a text protocol**, not native tool calls: its reply ends with a ```changes JSON block.
  Works with any model, has no step limit, and every change is reviewable.
- **Roleplay state lives in the replies.** A reply ends with ```INFO and ```CHOICES blocks, asked for at the very end
  of the context. When it finishes they move out of the text into `Swipe.status` and `Swipe.choices`, so Export,
  Proofread, summaries and word counts only see story. Turn, stats and endings are read back from the messages, so
  swiping, deleting, branching and syncing need no bookkeeping. The app counts turns and checks turn and stat
  limits; the model only judges conditions in words, by adding an `[Ending]` line. A reply cut at the length limit
  keeps its blocks in the text so Continue can go on mid-block; one that came without them gets them from a side job.
- **Side jobs never block the story.** Background jobs (updates, summary, filter) are stopped when a reply
  starts; Helper/Proofread/Rewrite are allowed to finish first ("Waiting for…" in the composer). This matters
  on Featherless's flat plan, where one large model uses the whole concurrency allowance. Paying per token
  (`isPayg`) there is room for many requests, so each kind of job has its own queue and runs alongside the
  story; only a whole-message or passage Rewrite still takes turns, because it streams into the story itself.
- **Costs come from the server.** `usage.cost` is used when present; otherwise the cost is worked out from the
  list price and marked as an estimate (`~`). Featherless refuses a `max_tokens` over 32,768, so replies are
  capped there however big the context is. Jobs that read a whole story or file (Proofread the whole story,
  Codex extraction, Import story, Retcon) put a rough price on the button (`jobsCost`). A reply that drops is
  picked up again by itself up to five times on a flat plan but only once when paying per token, and the
  message shows what all its tries cost together.
- **Unfinished AI text never stands in for yours.** `incomplete()` says when a job's text is empty or stops
  partway. A summary is tried once more with double the room, then not used; a cut-off rewrite is kept as a
  version beside the original, which stays showing.
- **Thinking is only split off when it's there.** Whether a model thinks on "Model default" is learned from
  its replies; text held back on a guess comes back into the reply if it's stopped before the thinking closes.
- **Rewrites see the story around the passage** (before/after text, setup, triggered Codex, summary of
  earlier parts), even for parts already summarised: originals are never deleted.
- **After-reply hooks** (`replyHooks`): suggested updates (every ~1,500 new words by default), auto-summary
  (at 85% of the context), Cliché Filter (Suggest/Auto modes).
- **One tab at a time.** Two tabs would each save their own copy of a message over the other's. The tab in use
  holds a Web Lock; another tab says the app is open elsewhere and offers "Use it here", which lets the first
  finish saving before it takes over.
- **Restoring a backup asks first and can be undone.** The Data tab lists what would go back or go away, then
  replaces exactly those stories; what was replaced is kept for one Undo. Opening a story also puts back into
  the context any message marked as summarised that no summary covers.
- **A whole-story Proofread sends few requests.** Every request carries the notes and the story before it, so
  short messages are checked together with the ones after them (`proofBatches`), up to about 1,500 words.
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
