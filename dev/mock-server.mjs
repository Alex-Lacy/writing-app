// Minimal OpenAI-compatible mock for local testing: node dev/mock-server.mjs  (port 8787)
// Streams a reply with a <think> block, and echoes the last message + context size.
import http from 'node:http';
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' };
let busyTries = 0;
let lastBody = null;
const ntfy = {};
const listeners = [];
const pipes = {};
http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
  // A tiny ntfy stand-in for sync pairing tests: POST /ntfy/<topic>, GET /ntfy/<topic>/sse.
  if (req.url.startsWith('/ntfy/')) {
    const [path] = req.url.split('?');
    const topic = path.split('/')[2];
    const list = (ntfy[topic] ??= []);
    if (req.method === 'POST') {
      let body = '';
      for await (const c of req) body += c;
      const m = { id: Math.random().toString(36).slice(2), time: Date.now() / 1000, event: 'message', topic, message: body };
      list.push(m);
      for (const l of listeners.filter((x) => x.topic === topic)) l.res.write(`data: ${JSON.stringify(m)}\n\n`);
      return res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }).end(JSON.stringify(m));
    }
    res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    res.write(`data: ${JSON.stringify({ event: 'open', topic })}\n\n`);
    for (const m of list) res.write(`data: ${JSON.stringify(m)}\n\n`);
    const l = { topic, res };
    listeners.push(l);
    req.on('close', () => listeners.splice(listeners.indexOf(l), 1));
    return;
  }
  // Piping-server stand-in: a POST body goes to whoever GETs the same path (either may come first).
  if (req.url.startsWith('/pipe/')) {
    if (process.env.PIPELOG) console.log(req.method, req.url);
    const path = req.url.split('?')[0];
    if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
    const w = (pipes[path] ??= {});
    if (req.method === 'POST') {
      // Like the real piping server: one sender per path. A sender whose client gave up can linger
      // (proxies in front of the relay don't always pass the hang-up on), which this mock mimics.
      if (w.post) return res.writeHead(400, cors).end(`[ERROR] Another sender has been connected on '${path}'.\n`);
      let body = '';
      for await (const c of req) body += c;
      const deliver = (r) => { r.writeHead(200, cors).end(body); res.writeHead(200, cors).end('sent'); delete pipes[path]; };
      if (w.get) return deliver(w.get);
      w.post = deliver;
      return;
    }
    if (w.post) return w.post(res);
    w.get = res;
    req.on('close', () => w.get === res && !res.writableEnded && delete w.get);
    return;
  }
  if (req.url.endsWith('/last')) return res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }).end(JSON.stringify(lastBody, null, 2));
  if (req.url.split('?')[0].endsWith('/models'))
    return res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [
      { id: 'mock/story-writer-12b', context_length: 16384, model_class: 'mistral-nemo' },
      { id: 'mock/reasoner-32b', context_length: 32768, model_class: 'qwen2' },
    ] }));
  let body = '';
  for await (const c of req) body += c;
  const j = JSON.parse(body);
  lastBody = j;
  const last = j.messages.at(-1);
  const sys = String(j.messages[0]?.content ?? '');
  // TINYCTX: a plan with a 9,000-token window, refusing anything bigger the way Featherless does.
  if (JSON.stringify(j.messages).includes('TINYCTX')) {
    const prompt = Math.round(JSON.stringify(j.messages).length / 4);
    if (prompt + (j.max_tokens ?? 0) > 9000) {
      res.writeHead(400, { ...cors, 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: `Maximum context length for model '${j.model}' allowed on your plan is 9000 tokens. Your prompt has ${prompt} tokens plus max_tokens=${j.max_tokens} = ${prompt + j.max_tokens} total.` } }));
    }
  }
  // BUSYPLAN: the first try is refused the way Featherless does while another request holds the plan's slots.
  if (String(last.content).includes('BUSYPLAN') && (busyTries = (busyTries + 1) % 2)) {
    res.writeHead(429, { ...cors, 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: { message: "Your plan's concurrency limit is reached. Wait for in-flight requests to finish, or upgrade for more concurrency.", code: 'concurrency_limit_exceeded' } }));
  }
  // OVERTHINK: with thinking on, reasons on and on; with it off, answers at once.
  if (String(last.content).includes('OVERTHINK')) {
    res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' });
    if (j.chat_template_kwargs?.enable_thinking) {
      for (let i = 0; i < 400 && !res.destroyed; i++) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'Hmm, let me reconsider that once more. '.repeat(3) } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, 10));
      }
    } else res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Quick answer without thinking.' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    return res.end('data: [DONE]\n\n');
  }
  // THINKOUT: with thinking on, thinks until it hits max_tokens and never answers; with it off
  // (answering from its notes), answers and says whether it was handed them.
  if (JSON.stringify(j.messages).includes('THINKOUT')) {
    res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' });
    if (j.chat_template_kwargs?.enable_thinking) {
      for (let i = 0; i < 40; i++) res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: `Step ${i}: weighing which characters need entries. ` } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}\n\n`);
    } else {
      const notes = sys.includes('# Your thinking so far') && sys.includes('Step 39');
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `Answer from notes: ${notes}. max_tokens=${j.max_tokens}` } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    }
    return res.end('data: [DONE]\n\n');
  }
  // SLOWHELP in the last message streams slowly, to test closing the panel mid-reply.
  const slow = String(last.content).includes('SLOWHELP');
  const reply = async (text) => {
    res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' });
    for (const c of text.match(/[\s\S]{1,20}/g)) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`);
      await new Promise((r) => setTimeout(r, slow ? 120 : 5));
    }
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: Math.round(body.length / 3.6), completion_tokens: 50 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  };
  // Side jobs, recognised by their system prompts.
  if (String(last.content).includes('SUMMARYFIX')) {
    const part1 = sys.match(/\[Part 1\] ([^\n]+)/)?.[1] ?? '';
    return reply(`Part 1 still calls her hair silver.\n\`\`\`changes\n${JSON.stringify([{ type: 'summary-edit', part: 1, text: part1.replace('Mara', 'Mara (pink-haired)'), reason: 'New canon hair colour' }])}\n\`\`\``);
  }
  if (sys.includes('# Looking things up') && JSON.stringify(j.messages.slice(1)).includes('Lilith')) {
    if (String(last.content).startsWith('# Lookup results')) return reply(`Read it. ${sys.includes("This story's wikis") ? 'WIKIS-LISTED' : ''}\n\`\`\`changes\n[{"type":"codex-add","name":"Lilith","keys":["Lilith"],"text":"A student at the academy."}]\n\`\`\``);
    return reply('Checking the LiL wiki.\n```lookup\n[{"tool":"search","wiki":"https://lessonsinlove.wiki/index.php?title=Main_Page","query":"Lilith"},{"tool":"read","wiki":"lessonsinlove.wiki","page":"Lilith"}]\n```');
  }
  if (sys.includes('# Looking things up') && JSON.stringify(j.messages.slice(1)).includes('Yennefer')) {
    if (String(last.content).startsWith('# Lookup results')) return reply('From the wiki, Yennefer is a sorceress from Vengerberg.\n```changes\n[{"type":"codex-add","name":"Yennefer","keys":["Yennefer"],"text":"A sorceress from Vengerberg."}]\n```');
    return reply('Checking the wiki.\n```lookup\n[{"tool":"search","wiki":"witcher","query":"Yennefer"},{"tool":"read","wiki":"witcher","page":"Yennefer of Vengerberg"}]\n```');
  }
  if (sys.includes('You build Codex entries')) {
    const part = String(last.content);
    // SLOWEXTRACT in the text: each part takes a second, so a run can be cut short partway.
    if (part.includes('SLOWEXTRACT')) await new Promise((r) => setTimeout(r, 1000));
    const known = { Mara: ['character', 'A detective with a scar.'], Rell: ['character', 'A smuggler who owes Mara money.'], Harrowgate: ['place', 'A rain-soaked port city.'] };
    return reply(JSON.stringify(Object.entries(known).filter(([n]) => part.split('# Part')[1]?.includes(n)).map(([name, [category, text]]) => ({ name, category, keys: [name], text }))));
  }
  if (sys.includes('You plan the scenes of one chapter')) {
    // SLOWPLAN in a chapter title holds the reply for 20 seconds, to test stopping it.
    if (String(last.content).includes('SLOWPLAN')) await new Promise((r) => { const t = setTimeout(r, 20000); req.on('close', () => clearTimeout(t)); res.on('close', () => { clearTimeout(t); r(); }); });
    if (res.destroyed || res.writableEnded) return;
    const pins = [...String(last.content).split('# Must-have moments in it')[1].matchAll(/^- (.+)$/gm)].map((m) => m[1]);
    return reply(JSON.stringify(['An opening scene.', ...pins.map((p) => p.replace('her', 'Mara')), 'A closing scene.']));
  }
  if (sys.includes("You track a story's progress against its outline")) return reply(JSON.stringify({ reached: /BEATDONE|scene goal/.test(String(last.content)), reason: 'the offer was made' }));
  if (sys.includes('You tidy Codex entries')) {
    const first = String(last.content).match(/^## (.+)$/m)?.[1];
    return reply(first ? JSON.stringify([{ type: 'codex-edit', entry: first, text: `${first}, tidied.`, keys: [first], reason: 'removed leftover brackets' }]) : '[]');
  }
  // Roleplay mode: the panel job, setting up a game, and the story's own turns. NOBLOCKS in the
  // player's move leaves the blocks off; WINNOW marks the ending "Dragon's Fall".
  if (sys.includes('role-playing game') || sys.includes('You set up role-playing games')) {
    const all = JSON.stringify(j.messages);
    if (sys.includes('You set up role-playing games'))
      return reply('```json\n' + JSON.stringify({ title: 'Second Bell', background: 'A floating academy for grown-up mages.', opening: 'A bell rings underwater.', tags: ['isekai'], player: { name: 'Wrong Name', role: 'late transfer' }, stats: [{ name: 'HP', icon: '❤️', min: 0, max: 100, start: 100, rule: 'Falls when hurt.' }, { name: 'Fame', icon: '🏅', min: 0, max: 100, start: 10 }], endings: [{ name: "Dragon's Fall", rarity: 'SSR', when: 'the dragon falls', stats: [{ stat: 'HP', op: '>=', value: 1 }], epilogue: 'Snow falls on the hall.' }] }) + '\n```');
    if (String(last.content).includes('The game ends here')) return reply('The dragon falls at last. Years later, the bell still rings.');
    const turn = Number(/⌛(\d+)\]/.exec(String(last.content))?.[1] ?? 1);
    const hp = Number(/HP(?: |: )(\d+)/.exec(String(last.content))?.[1] ?? 100) - 10;
    const win = String(last.content).includes('WINNOW') ? "\n[Ending]: Dragon's Fall" : '';
    const info = `\`\`\`INFO\n[⌛${turn}][🟡][ Origin Era March 2, 1247 ｜ Mon ｜ 11:14 AM ｜ Training Grounds ｜ ☀️ ]\n—\n[Chad Magnum]: Male ｜ 43 ｜ undecided ｜ 1st-yr freshman\n[Holy Sword]: crownslayer longsword\n[Effect] Powerful anti-structure burst of magic.\n[Arms]: none\n—\n[Stats]: ❤️ HP ${hp}/100 ｜ 🏅 Fame 15/100\n—\n[Relations]:\n▸Elena · Y1 homeroom · 〈assigned student · disapproval · 😒〉\n▸Cassel · classmate · 〈wary glance · 😐〉\n—\n[Goals]: Survive Elena's scrutiny; settle into dorms.${win}\n\`\`\``;
    const acts = '```CHOICES\n1. "Sorry I\'m late, Instructor." I bow a little too deeply.\n2. I draw the holy sword to show I belong here.\n3. I ask Cassel, quietly, what I have walked into.\n```';
    if (!sys.includes('You keep the status panel')) return reply(`Elena lowers her clipboard. "You're late," she says, and the yard goes quiet.${last.content.includes('NOBLOCKS') ? '' : `\n\n${info}\n\n${acts}`}`);
    return reply(all.includes('Status now') ? '```CHOICES\n1. I leave.\n2. I sing.\n```' : `${info}\n${acts}`);
  }
  if (sys.includes('maintain the notes for a piece of fiction'))
    return reply(JSON.stringify({ suggestions: [{ type: 'codex-add', name: 'Captain Rell', keys: ['Rell', 'captain'], text: 'Harbour captain; owes Mara a favour.', reason: 'New recurring character.' }] }));
  if (sys.includes('You set up a story that was just imported'))
    return reply(JSON.stringify({ suggestions: [{ type: 'background', text: 'Mara Voss, a detective, on a weekend at the beach with her friends. Third person, past tense.', reason: 'From the story.' }, { type: 'tags', tags: ['slice of life', 'beach episode', 'romance'] }, { type: 'title', text: 'Beach Weekend' }] }));
  if (sys.includes('You write recaps of a story'))
    return reply('Mara arrived at the harbour and met Captain Rell, who agreed to help her find the ship.');
  if (sys.includes('```changes') && String(last.content).includes('FOLDERS')) {
    // The Helper must see the folders and each entry's folder to file them.
    const sees = sys.includes('Folders: Characters, Items, World') && sys.includes('folder: Characters');
    return reply(`${sees ? 'I can see your folders.' : 'I cannot see folders.'} Mara belongs with the people.\n\n\`\`\`changes\n[{"type":"codex-move","entries":["Old docks"],"folder":"World/Places","reason":"group places"},{"type":"codex-add","name":"Pip","keys":["Pip"],"text":"A dock boy.","folder":"Characters/Minor"}]\n\`\`\``);
  }
  if (sys.includes('```changes'))
    return reply('Here is a setup for your story.\n\n```changes\n[{"type":"title","text":"Harbour Lights"},{"type":"background","text":"Mara Voss, a detective, hunts a smuggler in a rain-soaked port city."},{"type":"steering","text":"[Tone: noir, tense. Third person, past tense.]"},{"type":"codex-add","name":"Captain Rell","keys":["Rell"],"text":"Harbour captain."},{"type":"length","value":"scene"},{"type":"tags","tags":["noir","tense","mystery"]}]\n```');
  if (sys.includes('You condense writing-style instructions')) return reply('Short version.');
  if (sys.includes('remove stock phrases')) return reply('{"fixes":[{"n":1,"text":"Cold went through her."}]}');
  if (sys.includes('continuity editor and proofreader')) {
    const q = String(last.content).match(/<passage>\n([\s\S]*?)\n<\/passage>/)?.[1] ?? '';
    const issues = [];
    // HAIRCHECK: a passage that gives Mara red hair against a Codex entry that says black.
    const hair = q.match(/red hair/);
    if (hair && /hair is (jet )?black/.test(sys)) issues.push({ type: 'continuity', quote: hair[0], problem: 'Codex (Mara): her hair is black.', fix: 'black hair' });
    const sudden = q.match(/[^.!?]*\bsuddenly\b[^.!?]*[.!?]/);
    if (sudden && sys.includes('Style modules switched on') && sys.includes('Style. The Style modules')) issues.push({ type: 'style', quote: sudden[0].trim(), problem: 'Style (No "suddenly"): cut the word.', fix: sudden[0].trim().replace(/\s*\bsuddenly\b/, '') });
    if (!issues.length) {
      const w = q.match(/\b[A-Z][a-z]+\b/)?.[0];
      if (w) issues.push({ type: 'continuity', quote: w, problem: 'Name differs from the notes.', fix: w.toUpperCase() });
    }
    // The author's note from the Rewrite box: "her eyes are green" against "blue eyes".
    const note = String(last.content).match(/# The author's note: also check this\n([^\n]*)/)?.[1] ?? '';
    const eyes = q.match(/blue eyes/);
    if (eyes && /eyes are green/.test(note)) issues.unshift({ type: 'continuity', quote: eyes[0], problem: "Your note: her eyes are green.", fix: 'green eyes' });
    // THINKSLOW: reasons for a few seconds first, so the progress line can be seen.
    if (q.includes('THINKSLOW')) {
      res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' });
      for (let i = 0; i < 30 && !res.destroyed; i++) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: `Checking detail ${i} against the Codex. ` } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, 150));
      }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify({ issues }) } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
      return res.end('data: [DONE]\n\n');
    }
    // Wrapped in chatter and a fence, like thinking models often answer.
    return reply('Here is what I found:\n```json\n' + JSON.stringify({ issues }) + '\n```');
  }
  // SLOWREWRITE in the instruction streams a rewrite slowly, to test stopping it.
  if (sys.includes('revising one') && String(last.content).includes('SLOWREWRITE')) {
    res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' });
    for (let i = 0; i < 100 && !res.destroyed; i++) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `slow ${i} ` } }] })}\n\n`);
      await new Promise((r) => setTimeout(r, 100));
    }
    return res.end('data: [DONE]\n\n');
  }
  if (sys.includes('retcon note')) {
    const edits = [];
    for (const [, n, body] of String(last.content).matchAll(/## Message (\d+)\n([\s\S]*?)(?=\n\n## Message|$)/g)) {
      const sentence = body.split(/(?<=[.!?"])\s+/).find((x) => x.includes('Sanctuary'));
      if (sentence) edits.push({ m: Number(n), quote: sentence, text: sentence.replace('Sanctuary', 'Pristella') });
    }
    return reply(JSON.stringify({ edits, background: 'Subaru came back from Pristella.' }));
  }
  if (sys.includes('revising one passage')) return reply('A cleaner passage.');
  if (sys.includes('revising one message')) return reply('The whole message, rewritten as asked.');
  if (j.continue_final_message) {
    res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: ' and then it continued.' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    return res.end('data: [DONE]\n\n');
  }
  if (String(last.content).includes('RAMBLE')) {
    res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'thinking '.repeat(400) } }] })}\n\n`);
    for (let i = 0; i < 120; i++) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `Sentence number ${i} has some words in it. ` } }] })}\n\n`);
      await new Promise((r) => setTimeout(r, 3));
    }
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    return res.end('data: [DONE]\n\n');
  }
  // DROPTHINK: the first time, the connection is cut while the model is still thinking (a phone
  // switching apps); asked again, it answers.
  if (String(last.content).includes('DROPTHINK') && !globalThis.droppedThink) {
    globalThis.droppedThink = true;
    res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'Weighing where Mara goes next. ' } }] })}\n\n`);
    await new Promise((r) => setTimeout(r, 2500));
    return res.socket.destroy();
  }
  // DROPME: the connection is cut mid-reply (a phone switching apps); HANGME: it goes silent and stays open.
  if (/DROPME|HANGME/.test(String(last.content))) {
    res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' });
    for (const c of ['The first half ', 'of the reply arrived']) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`);
      await new Promise((r) => setTimeout(r, 50));
    }
    if (String(last.content).includes('DROPME')) return res.socket.destroy();
    return;
  }
  // CUTSHORT in the last message: the connection closes cleanly partway, with no finish reason and
  // no [DONE], the way a proxy or a restarting server ends a stream.
  if (String(last.content).includes('CUTSHORT') && last.role === 'user') {
    res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'The rain kept falling on the' } }] })}\n\n`);
    return res.end();
  }
  if (String(last.content).includes('LONG')) {
    res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'A story that was cut' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}\n\n`);
    return res.end('data: [DONE]\n\n');
  }
  if (process.env.STORY_FILE && String(last.content).includes('LIVESTORY')) return reply((await import('node:fs')).readFileSync(process.env.STORY_FILE, 'utf8'));
  const text = `You said: "${String(typeof last.content === 'string' ? last.content : '').slice(0, 80)}". The prompt had ${j.messages.length} messages. **Bold** and a second paragraph.\n\n${String(last.content).includes('SLOP') ? 'A shiver ran down her spine. ' : ''}The end.`;
  res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' });
  // LONECLOSE: the template opened the think block, so only the closing tag is streamed.
  const chunks = j.model.includes('reasoner') && JSON.stringify(last).includes('LONECLOSE') ? ['Let me think about', ' this carefully.</th', 'ink>\n\n', ...text.match(/.{1,6}/gs)]
    : j.model.includes('reasoner') ? ['<thi', 'nk>Let me think about', ' this carefully.</think>\n\n', ...text.match(/.{1,6}/gs)] : text.match(/.{1,6}/gs);
  for (const c of chunks) {
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`);
    await new Promise((r) => setTimeout(r, 15));
  }
  res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
  res.end('data: [DONE]\n\n');
}).listen(8787, () => console.log('mock on http://localhost:8787/v1'));
