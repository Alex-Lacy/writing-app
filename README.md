# Writing Studio

AI chat plus creative-writing tools, as an installable web app. Works with any OpenAI-compatible API
(defaults to Featherless, https://api.featherless.ai/v1, on its flat Chat plan or Pay-As-You-Go).

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests
npm run build      # static site in dist/, host anywhere (Netlify, Cloudflare Pages, GitHub Pages…)
```

First launch opens Settings: paste your Featherless key, press **Test connection**, then **Pick models**,
search (e.g. `nemo 12b`), add a few, and give them nicknames.

`node dev/mock-server.mjs` starts a fake OpenAI-compatible server on http://localhost:8787/v1 for
testing without spending credits.

## Features

**Writing and chat**
- Any OpenAI-compatible provider; model picker with nicknames; per-chat system prompt, presets and sampling settings
- Streaming with Stop; reasoning shown in a collapsible block; thinking on/off/light/deep where the model allows
- Copy / Edit / Retry / Delete, versions (swipes ‹ 1/3 ›), Continue, Length control per reply, Branch from any message
- Attach images (for models marked Vision) and text files; works offline once installed
- Featherless billing: flat plan (32K context) or pay per token, with a context size you choose, model prices, the cost
  of each reply, a running total and an estimate on jobs that read a whole story; **Test connection** reads which one
  the account is on
- Token meter, a warning when the context is nearly full, and a Context view showing exactly what is sent, coloured by source
- The story list folds away when the window is too narrow for it beside the Story panel; ☰ opens it over the story

**Story panel (▤)**
- **Setup**: Background (always sent), Steering (sent near the end, pulls hardest), Style modules, Story tags,
  Global notes switch, Auto-summary, generation settings
- **Codex**: entries sent only when their names come up; each story has its own book, shared books live in the Library;
  entries can be sorted into folders (and sub-folders), and the Story helper can suggest moving them between folders
- **Helper**: built-in assistants (Story helper, New story, Research, Canon update; the Style editor opens from the Library) and your own; research ones read Wikipedia, Fandom and any other MediaWiki wiki you name; they propose
  changes as cards you accept
- **Cliché Filter**: highlights stock AI phrases (100 rules, free), or rewrites the sentences they're in
  (Suggest / Auto); your own rules and word lists
- **Suggestions**: every proposed change with before/after, Accept / Edit / Reject / Undo; suggested updates to
  the notes every ~1,500 words of new story

**Roleplay mode** (sidebar, **New roleplay**; for a story you already have, turn it on at the top of its Setup): play the story as a game. Make your
character (with a picture, saved for other games), start from a ready-made world or describe your own, and set stats and
endings. Each reply ends with a status block in a layout you can change, stat gauges, and suggested actions to tap, or
to edit first (Alt+1, Alt+2… play them from the keyboard). You can steer the game towards one ending; when an ending's conditions are met you choose whether to play it or keep going.

**Import story** (sidebar): bring in a story of any length (txt, md, docx, epub, html, or a SillyTavern .jsonl chat).
It's split into messages at scene breaks and chapter headings, then optionally caught up: the older parts are summarised
until the rest fits the context, Background, tags and title are suggested as cards, and Codex entries are found part by part.

**Canon updates** (Setup): what's true now where newer canon or a change of plan differs from the older story. Sent after
the summary and wins over older text, so an old story can follow new canon without rewriting it. The **Canon update**
Helper works through it with you (and can look things up on the series' wiki), proposing the note and Codex changes;
Retcon can use the note to fix just the recent scenes the model still reads word for word.

**Per message**: Rewrite with your feedback (whole message as a new version, or a highlighted passage),
Proofread (continuity with your Codex, notes and earlier story, fixes to match your Style modules; grammar too on your own messages). Highlight text to get the toolbar.

**Library**: shared Codex books (grouped by series, archive), Style modules, Global notes, Helpers.

**Export**: the story as Word, Markdown or text, with notes stripped and optional chapters at scene breaks.

**Look**: dark, black, light, sepia or system theme; story font, size, spacing and width; focus mode and
hideable sidebars. Everything is stored on the device (IndexedDB), with JSON backup and restore.

Side jobs use their own models (Settings → Models → Advanced): by default DeepSeek V4 Pro for the Helper and Proofread,
DeepSeek V4.1 Flash for updates, summaries and the Cliché Filter, and the story model for rewrites.
