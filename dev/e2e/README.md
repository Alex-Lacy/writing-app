# End-to-end checks

Playwright scripts that drive the app in Chrome against the mock server. Run from a folder where
`playwright-core` is installed, with `npm run dev` (port 5173) and `node dev/mock-server.mjs` running.
Set `CHROME` to your Chrome or Chromium binary if it isn't `/usr/bin/google-chrome`.

- `p2.mjs`: New story Helper, cards, Codex, suggested updates, Library, context view
- `p3.mjs`: Cliché Filter, selection Rewrite, whole-message Rewrite, Proofread, Auto mode, Export
- `proofhair.mjs`: Proofread catches a hair colour that contradicts a Codex entry, and offers a Style module fix
- `proofprogress.mjs`: Proofread shows its progress and thinking, keeps the thinking after, and checks what you type in the box
- `folders.mjs`: Codex folders from an imported lorebook, new / drag / rename / delete, a Helper move card with Undo
- `billing.mjs`: Featherless flat plan or pay per token: follows the account, prices, costs, out of credits (needs no mock server)
- `prices.mjs`: paying per token, the big jobs show about what they cost before they start, and Proofread checks short messages with the reply after them (needs no mock server)
- `restore.mjs`: restoring a backup asks first and can be undone; a Codex entry changed while you were editing it says so (needs no mock server)
- `twotabs.mjs`: the app open in a second tab says so instead of overwriting the first, and "Use it here" hands over with nothing lost
- `storyhelper.mjs`: the Story helper's requests to tap, earlier chats with the Helpers it replaced, and the Style editor from the Library (needs no mock server)
- `roleplay.mjs`: Roleplay mode: set up a game and character, play from suggested actions, missing blocks written after, correct the status, reach and play an ending
- `attach.mjs`: image and text-file attachments
- `thinkout.mjs`: a Helper that runs out of room while thinking keeps its thinking and can answer from it; Stop keeps it too
- `sync-audit.mjs`: a synced story keeps a model on the other device; Undo then sync keeps the newer work; "Sync now" through the relay with 3,000, 40,000 and 90,000-word stories
- `catchup-resume.mjs`: a catch-up cut short by a reload comes back with what was done, keeps the Codex entries found so far, and Continue reads only the rest
- `knockstale.mjs`: "Sync now" still works when an earlier sync request is left waiting at the relay
- `mobile.mjs`: phone layout screenshots
- `phonebox.mjs`: the phone message box goes full width in use and still works at 200% zoom; ⋯ opens in view; ▤ reopens the last tab; 44px buttons; Setup contrast in every theme
- `storyroom.mjs`: the story list folds away beside an open panel and comes back; title, model and the nearly-full warning in the top bar; jobs on their own line on phones; the Helper's answer readable at 200% zoom and sideways
- `stall.mjs`: a reply that goes silent with the app in front is picked up after two minutes (takes about two and a half)
- `background.mjs`: a reply whose connection is cut or left hanging (phone switching apps) picks up where it stopped; folding the message box on phones
- `cutshort.mjs`: windows stay open when a text selection ends outside them, Escape closes them; a reply whose stream closes early is marked and Continue picks it up
- `readfold.mjs`: on a phone, scrolling through the story folds the message box away, the end of the story or ✎ brings it back, and a box with words in it stays
- `offline.mjs`: first launch offline (needs `npx vite preview --port 4173 --host localhost` on a build)
- `update.mjs`: the "new version available" banner appears after a rebuild, and tapping it reloads into the new version with drafts kept (needs `vite preview` like `offline.mjs`)
- `capture.mjs`: records the exact requests each side job sends (start the mock with `STORY_FILE=<a story>.txt`
  and type `LIVESTORY` to get that story back), for replaying against a real provider
