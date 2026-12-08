# /exchange Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A global Claude Code skill, `/exchange`, that lets agents in two or more repos negotiate a change or a shared feature through one Markdown file, with a local web page the developer uses to follow along and step in.

**Architecture:** One Markdown file per exchange is the only source of truth. A Node CLI (`exchange.mjs`) holds all file logic: parse/serialize, a pure state machine, and a locked, version-checked writer. Agents and the local web server both go through it. `SKILL.md` tells agents how to use the CLI, and its rules shape what they write.

**Tech Stack:** Node 24 (ESM `.mjs`), `node:test`, `node:http`, server-sent events, plain HTML/CSS/JS. **No npm dependencies.**

**Spec:** `~/.claude/skills/exchange/DESIGN.md`. UI reference: `~/.claude/skills/exchange/prototypes/c3-group.html`.

## Global Constraints

- Skill root: `~/.claude/skills/exchange/`. Exchanges dir: `~/.claude/exchanges/`, overridable with env `EXCHANGE_DIR` (tests always set it to a temp dir).
- No npm dependencies. Shebang `#!/usr/bin/env node`.
- Exchange id: `YYYY-MM-DD-<starter-name>-<topic-slug>`.
- Participant names: `^[a-z0-9][a-z0-9-]*$`, unique, never `developer`.
- Last line of every file: `Waiting on: <participant name> | developer | done`.
- Status: `open | paused | thread | questions | plan | agreed | closed`. Phase: `talk | summary`. Mode: `library | peer`.
- `max_rounds`: a positive integer or `unlimited`, default `5`.
- Developer text is stored word for word with its source: `page` or `<name>-tab`.
- Server binds `127.0.0.1` only, port `4747` (env `EXCHANGE_PORT`).
- UI tokens: bg `#0E1618`, surface `#142023`, raised `#1B292C`, line `#243438`, text `#D6DBD4`, muted `#90A09D`, faint `#5A6D6A`, developer `#F2E28B`, up `#9ED9B5`, down `#F2A08F`. Participant colors by turn order: `#9CCBEA` / bubble `#13232D`, `#CDB9F2` / `#1D1C2D`, `#F0A8C8` / `#261A23`, then builder-chosen hues. Fonts: Figtree for messages and headings, Lexend for the interface.
- Commits in this folder use Conventional Commits with a sentence-case subject and no scope (there's no tracker), for example `feat: Add exchange file parser`. The body is up to 5 bullets written from the diff. Never mention Claude or AI.
- Prose (SKILL.md, How-it-works text, UI copy) is checked with the `writing-prose-like-a-human` skill.

## Review Focus

1. **Entry body that looks like file structure.** A reply containing a line that starts with `## `, `### `, `#### ` or `Waiting on:` must not corrupt parsing. Writes refuse such bodies with a message that says to use bold text instead. Tests in Task 1 and Task 3.
2. **Page click and agent post at the same moment.** The lock serializes writes, and a stale `version` is refused, never merged. Test in Task 2.
3. **Hand-edited or broken file.** Reads fail with an error naming the file and the problem, and nothing gets written back. Test in Task 1.
4. **Agent text with HTML or script.** It renders as text, and only `http(s)` links survive. Test in Task 7.
5. **`--join` from a subfolder or through a symlink.** It matches by the realpath of the repo root. Test in Task 2.

---

### Task 1: File format, parse and serialize

**Files:**
- Create: `lib/file.mjs`, `tests/file.test.mjs`, `tests/fixtures/peer3.md`, `tests/fixtures/library2.md`, `.gitignore` (`node_modules`, `*.lock`)
- Run once: `git init` in the skill root

**Interfaces:**
- Produces:
  - `parse(text: string, path?: string) => Doc`, throws `ExchangeError('bad_file', msg)` with `path` in the message
  - `serialize(doc: Doc) => string`
  - `class ExchangeError extends Error { code: string }`. Codes used across tasks: `bad_file`, `bad_body`, `not_your_turn`, `stale`, `bad_state`, `not_found`, `ambiguous`.
  - `assertSafeBody(body: string) => void`, throws `bad_body`
  - `Doc` shape:
    ```js
    { meta: { id, title, mode, status, phase, block, round, max_rounds /* number|'unlimited' */,
              resume_to, handling, version, created },
      participants: [{ name, path, role: 'requester'|'library'|'peer', joined: boolean }], // turn order
      howItWorks: string,
      questions: [{ id, state: 'open'|'answered', from, block, round, text, answer }],
      reactions: [{ entry, kind: 'up'|'down', reason, state: 'pending'|'queued'|'handled'|null }],
      blocks: [{ n, entries: [{ id, author /* name|'developer' */, tag: null|'pass'|'proposal'|'accept'|'summary'|'ack', via, body }] }],
      threads: [{ entry, agent, messages: [{ author, via, body }], outcome }],
      outcome: string|null,
      waitingOn: string /* name | 'developer' | 'done' */ }
    ```
- The file layout is exactly "Exchange file format" in DESIGN.md. Frontmatter is flat `key: value`, except `participant <name>: <path> | <role> | joined|invited`.

- [ ] **Step 1: Write the failing tests**, using `peer3.md` (3 peers, 3 rounds, a pass, a developer note, an open proposal with one accept, one up and one down reaction, a closed thread) and `library2.md` (requester plus one library, `max_rounds: 5`):
  - `parse then serialize round-trips both fixtures byte for byte`
  - `parse keeps participant turn order and roles` → `['bff','web','images']`, all `peer`
  - `parse reads max_rounds unlimited as the string 'unlimited' and 5 as a number`
  - `parse throws bad_file naming the path when the Waiting on line is missing`
  - `parse throws bad_file on an unknown status or a participant name "developer"`
  - `assertSafeBody rejects lines "### x", "## Outcome", "#### x" and "Waiting on: done", and accepts "**bold**" and "a ### b"`
- [ ] **Step 2: Run** `node --test tests/file.test.mjs`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `lib/file.mjs` as a line-based parser: `## ` sections, `### ` and `#### ` headings, entry heading `### <id>[ [<tag>]][ (via <source>)]`.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat: Add exchange file parser and serializer`.

### Task 2: Store (paths, lock, versioned writes, find)

**Files:**
- Create: `lib/store.mjs`, `tests/store.test.mjs`

**Interfaces:**
- Consumes: Task 1
- Produces:
  - `exchangesDir() => string` (env `EXCHANGE_DIR` or `~/.claude/exchanges`, created if missing)
  - `filePath(id) => string`
  - `makeId({ starter: string, title: string, now: Date }) => string`
  - `nameFor(repoPath: string, taken: string[]) => string`: folder basename, lowercased, non-matching characters turned into `-`, `-2` appended on collision
  - `readExchange(id) => Doc`, throws `not_found`
  - `createExchange(doc) => string` (path), throws `bad_state` if the id exists
  - `mutate(id, fn: (doc) => Doc, { expectVersion?: number }) => Doc`: lock, read, throw `stale` if `expectVersion !== meta.version`, apply `fn`, `version += 1`, write to a temp file and rename, unlock
  - `listExchanges() => [{ id, title, mode, status, waitingOn, participants, mtime }]`, open first, then by mtime descending
  - `findForRepo(dir: string) => { doc, name }[]`: repo root of `dir` (`git rev-parse --show-toplevel`, else `dir`). Matches participants by realpath, skipping `agreed` and `closed` exchanges.
- Lock: `mkdir <id>.lock`. Retry every 50 ms for up to 5 s, then throw `bad_state('locked')`. A lock older than 30 s is removed.

- [ ] **Step 1: Write the failing tests** (each sets `EXCHANGE_DIR` to a fresh temp dir):
  - `makeId gives 2026-12-08-bff-cover-images for starter bff, title "Cover images" on 2026-12-08`
  - `nameFor gives shelf-web, and shelf-web-2 when taken`
  - `mutate bumps version by 1`
  - `mutate with a stale expectVersion throws stale and leaves the file unchanged`
  - `two concurrent mutate calls from separate processes both apply, version +2`
  - `findForRepo matches the second participant from a subfolder and through a symlink`
  - `findForRepo ignores closed and agreed exchanges`
  - `mutate on a broken file throws bad_file and does not overwrite it`
- [ ] **Step 2: Run** `node --test tests/store.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** `lib/store.mjs`.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat: Add locked versioned exchange store`.

### Task 3: State machine, turns, proposals, blocks

**Files:**
- Create: `lib/state.mjs`, `lib/how-it-works.mjs`, `tests/state-turns.test.mjs`

**Interfaces:**
- Consumes: Task 1
- Produces pure functions `(doc, args) => newDoc`. None of them touch the disk.
  - `newDoc({ id, title, mode, starter: { name, path }, others: [{ name, path }], body, maxRounds = 5, now })`: roles from the mode (library mode: the starter is `requester` and the others are `library`; peer mode: all `peer`). The starter is joined and the others invited. First entry `b1-r1-<starter>`, turn to the next participant, `version: 0`, `howItWorks` = `HOW_IT_WORKS[mode]` from `lib/how-it-works.mjs`.
  - `join(doc, { name })`: sets `joined: true`. Allowed in any status.
  - `post(doc, { name, body, tag = null })`, tag one of `null|'pass'|'proposal'|'accept'|'summary'`
  - `setRounds(doc, { maxRounds })`
  - `ask(doc, { from, text })`, `answer(doc, { qid, text, via })`, `close(doc)`
  - `openQuestions(doc)`, `openProposal(doc) => { entry, accepted: string[] } | null`, `nextName(doc, name) => string`
- Rules `post` enforces (throws `not_your_turn`, `bad_state` or `bad_body`):
  - `status === 'open'`, `waitingOn === name`, `handling === null`, participant joined.
  - **talk phase:**
    - Append `b{block}-r{round}-{name}`, then pass the turn with `nextName`. After the last participant in order, the round ends.
    - When a round ends: if every entry of that round is a `pass`, or `max_rounds` is a number and `round >= max_rounds`, set phase `summary` and give the turn to the first participant. Otherwise `round += 1`.
    - tag `summary` in the talk phase ends the block early: phase `summary`, and this entry counts as that participant's summary. The turn goes to the next participant who still needs a summary.
    - tag `proposal`: opens a proposal and replaces any open one.
    - tag `accept`: only while a proposal from someone else is open. Once every participant other than the proposer has accepted, `outcome` = the proposal body, then: no open questions → `status: 'plan'`; otherwise `status: 'questions'`. Either way, `waitingOn: 'developer'`.
    - tag `null` (a reply) while a proposal is open: the proposal closes as countered.
    - tag `pass`: the body may be empty.
  - **summary phase:** the tag must be `summary`. Each participant writes one, in turn order. After the last one: `status: 'questions'`, `waitingOn: 'developer'`.
- `setRounds`: if the new number is at or below the current round, the block ends when the current round ends.

- [ ] **Step 1: Write the failing tests**:
  - `three peers: turn goes bff, web, images, then round 2 starts with bff`
  - `a block of 5 rounds with two participants ends in summary, then questions waiting on developer`
  - `max_rounds unlimited: round 6 starts normally`
  - `a full round of passes ends the block`
  - `summary tag in talk phase ends the block early and counts as that summary`
  - `proposal accepted by both others gives status plan with outcome = proposal body`
  - `a reply instead of accept closes the proposal; a later accept throws bad_state`
  - `accept with an open question gives status questions`
  - `post out of turn throws not_your_turn; post by an invited participant throws bad_state`
  - `post with a body containing "### x" throws bad_body`
  - `setRounds to 2 during round 3 ends the block after round 3`
  - `library mode: starter is requester, others are library`
- [ ] **Step 2: Run** `node --test tests/state-turns.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** `lib/state.mjs`. Write `HOW_IT_WORKS.library` and `HOW_IT_WORKS.peer` from the DESIGN.md "Participants and modes" table and "Rules for agents", at most 12 lines each.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat: Add turn-taking state machine`.

### Task 4: State machine, interruptions

**Files:**
- Modify: `lib/state.mjs`
- Create: `tests/state-interrupts.test.mjs`

**Interfaces:**
- Consumes: Task 3
- Produces:
  - `note(doc, { text, via })`: appends `b{block}-n{k}-developer`. Allowed in every status except `agreed` and `closed`. The turn doesn't change.
  - `pause(doc)`: only from `open`. Sets `resume_to = waitingOn`, `status: 'paused'`, waits on the developer.
  - `resume(doc)`. From `paused`: restore the turn, then `drainQueue`. From `questions`: start a new block (`block += 1`, `round = 1`, phase `talk`, `status: 'open'`, turn to the starter, `outcome = null`).
  - `react(doc, { entry, kind, reason, via })`. Refuses developer entries and unknown ids. `up` is recorded with state null. `down`:
    - if `status === 'open'` and `handling === null`: set `resume_to` (if null) to `waitingOn`, set `handling = entry`, state `pending`, and wait on the entry's author
    - otherwise: state `queued`
  - `unreact(doc, { entry })`: removes an `up`, or a `down` that is still queued
  - `ack(doc, { name, body })`: requires `handling` to be an entry by `name` and `waitingOn === name`. Appends `b{block}-a{k}-{name}` tagged `ack`, marks the reaction handled, then `drainQueue`.
  - `openThread(doc, { name, entry, body })`. Two cases:
    - answering the pending 👎 on `name`'s entry: mark it handled
    - agent-started: requires `status: 'open'` and `waitingOn === name`, and sets `resume_to = name`

    Either way: add a thread `{ entry, agent: name }` whose first message is the body, `status: 'thread'`, wait on the developer.
  - `threadReply(doc, { author, body, via })`: on the open thread, the developer passes the turn to the agent and the agent passes it back to the developer
  - `closeThread(doc, { outcome: 'keep'|'yield', text, via })`: thread outcome `"Kept the developer's call."` or `"The agent was right."`, plus the text in quotes if given. Appends a developer note with the same text, `status: 'open'`, `handling = null`, then `drainQueue`.
  - `approve(doc)`: from `plan` to `status: 'agreed'`, `waitingOn: 'done'`
  - `sendBack(doc, { text, via })`: from `plan`. Adds a note, then starts a new block as `resume` does from `questions`.
  - internal `drainQueue(doc)`: if a queued `down` exists, make the first one pending, set `handling`, and wait on its author. Otherwise wait on `resume_to` and set `resume_to = null`.

- [ ] **Step 1: Write the failing tests**:
  - `pause then resume returns the turn to who had it`
  - `down on images's entry while waiting on bff hands the turn to images; ack returns it to bff`
  - `post by bff while a down is pending throws`
  - `downs on entries by web and images back to back: the second is queued and handled after the first ack, then the turn returns to the original resume_to`
  - `a down while paused is queued and becomes pending on resume`
  - `a down on an entry from an earlier block is handled the same way`
  - `openThread on a pending down gives status thread; threadReply alternates; closeThread keep appends a developer note and restores the turn`
  - `an agent-started thread on its own turn returns the turn to that agent when closed`
  - `react on a developer note throws bad_state`
  - `approve from plan gives agreed and done; sendBack starts block 2 with the note as b2-n1-developer and the turn on the starter`
  - `resume from questions starts a new block with the starter`
  - `note while open does not change waitingOn`
- [ ] **Step 2: Run** `node --test tests/state-interrupts.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** in `lib/state.mjs`.
- [ ] **Step 4: Run** `node --test`. Expected: all PASS.
- [ ] **Step 5: Commit** `feat: Add pause, reactions, threads and plan approval`.

### Task 5: CLI and wait

**Files:**
- Create: `exchange.mjs` (executable), `lib/wait.mjs`, `tests/cli.test.mjs`

**Interfaces:**
- Consumes: Tasks 2–4
- Exit codes: 0 = ok, 2 = refused (`not_your_turn`, `stale`, `bad_state`, `bad_body`; stderr says what to do next, for example "re-read with show and write again"), 1 = other error. Bodies come from `--body-file <path>` or stdin. Argument parsing uses `node:util` `parseArgs`.

  | Subcommand | Does |
  |---|---|
  | `start --title T --mode M --starter P [--name N] --with P[=name] … [--rounds R]` (body) | `nameFor`, `makeId`, `newDoc`, `createExchange`, then `ensureServer` unless `EXCHANGE_NO_SERVE=1`. Prints `id`, `file`, `url`, and one `join <name>: /exchange --join[ <id>]` line per other participant. |
  | `find [--dir D]` | `findForRepo`. Prints `<id> <name>` per line, or `none`. |
  | `join <id> --as N` | `join` |
  | `list` / `show <id> [--json]` | `show` prints file, mode, status, waitingOn, version, round and limit, open questions, open proposal, pending 👎 |
  | `post <id> --as N --version V [--tag pass\|proposal\|accept\|summary]` (body) | `mutate(… post …, { expectVersion: V })` |
  | `ask <id> --from N\|developer --text T` / `answer <id> --qid Q --text T --via S` | |
  | `note <id> --text T --via S` / `pause <id>` / `continue <id>` / `rounds <id> --max R` / `close <id>` | `continue` maps to `resume` |
  | `react <id> --entry E --kind up\|down [--reason T] --via S` | |
  | `ack <id> --as N --version V` (body) / `thread <id> --as N --entry E --version V` (body) | |
  | `reply <id> --as N\|developer [--via S]` (body) / `keep <id> [--text T] --via S` / `yield <id> [--text T] --via S` | |
  | `approve <id>` / `sendback <id> --text T --via S` | |
  | `wait <id> --as N [--timeout S=1800]` | `waitFor` |
  | `serve [--foreground]` | Task 6 |

- `waitFor(id, name, { timeoutMs, pollMs = 2000 }) => Promise<'turn'|'done'|'timeout'>`. On `turn`, it prints what is expected: `reply`, `summary`, `accept-or-counter <entry>`, `handle-reaction <entry>`, or `thread-reply <entry>`.

- [ ] **Step 1: Write the failing tests** (spawn `node exchange.mjs` with a temp `EXCHANGE_DIR` and `EXCHANGE_NO_SERVE=1`):
  - `start with two --with prints the id, file and two join lines, and creates the file`
  - `find from a subfolder of a participant repo prints "<id> <name>"`
  - `post with the wrong --as exits 2 with "not your turn"`
  - `post with a stale --version exits 2 with "re-read"`
  - `wait exits with "turn reply" once the previous participant posts`
  - `wait --timeout 1 exits with timeout`
  - `wait prints "handle-reaction b1-r1-web" after a react down on web's entry`
  - `wait prints "accept-or-counter b1-r3-bff" when a proposal from bff is open`
- [ ] **Step 2: Run** `node --test tests/cli.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** `exchange.mjs` and `lib/wait.mjs`.
- [ ] **Step 4: Run** `node --test`. Expected: all PASS.
- [ ] **Step 5: Commit** `feat: Add exchange CLI and wait command`.

### Task 6: Local server

**Files:**
- Create: `lib/server.mjs`, `tests/server.test.mjs`

**Interfaces:**
- Consumes: Tasks 2–4
- Produces:
  - `startServer({ port, host = '127.0.0.1', uiDir }) => Promise<http.Server>`
  - `ensureServer() => Promise<'started'|'running'>`: `GET /health` first. If nothing answers, spawn `exchange.mjs serve --foreground` detached. If the port answers but not with `{ app: 'exchange' }`, throw `bad_state('port 4747 is used by another program; set EXCHANGE_PORT')`.
- Routes:
  - `GET /health` returns `{ app: 'exchange' }`
  - `GET /` serves `ui/index.html`, `GET /x/:id` serves `ui/exchange.html`, `GET /ui/*` serves static files from `uiDir` with no path traversal
  - `GET /api/exchanges` returns `listExchanges()`
  - `GET /api/x/:id` returns the `Doc` as JSON
  - `GET /api/x/:id/events` is an SSE stream that sends `event: change` with `{ version }` whenever the version changes (1 s poll)
  - `POST /api/x/:id/action` takes JSON `{ action, ...args }`. `action` is one of `note, pause, continue, rounds, answer, react, unreact, reply, keep, yield, approve, sendback, close`, with `via: 'page'` forced and `author: 'developer'` for `reply`. Response: `{ ok: true, doc }`, or `{ ok: false, code, message }` with status 409 for refusals.
- Security: refuse with 403 any request whose `Host` isn't `127.0.0.1:<port>` or `localhost:<port>`. Refuse POSTs unless `Content-Type: application/json` and `Origin` is absent or the same origin.

- [ ] **Step 1: Write the failing tests** (server on port 0):
  - `GET /health returns app exchange`
  - `POST note appends a developer note via page`
  - `POST react down returns a doc with handling set`
  - `POST rounds with max "unlimited" sets max_rounds`
  - `POST approve while open returns 409 bad_state`
  - `POST with Origin http://evil.example returns 403`
  - `a request with Host evil.example:4747 returns 403`
  - `GET /ui/../lib/store.mjs returns 404`
  - `the events stream emits change after a CLI post`
- [ ] **Step 2: Run** `node --test tests/server.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** `lib/server.mjs` and wire `serve` and `ensureServer` into `exchange.mjs`.
- [ ] **Step 4: Run** `node --test`. Expected: all PASS.
- [ ] **Step 5: Commit** `feat: Add local exchange server`.

### Task 7: The page

**Files:**
- Create: `ui/markdown.js`, `ui/exchange.html`, `ui/index.html`, `ui/app.css`, `ui/app.js`, `ui/list.js`, `tests/markdown.test.mjs`

**Interfaces:**
- Consumes: Task 6 routes
- Produces: `ui/markdown.js` exports `render(md: string, participants: string[]) => string`, an ES module imported by both the browser and the node tests. It escapes everything first, then adds back paragraphs, `**bold**`, `*italic*`, inline code, fenced code, `-`/`1.` lists, `[text](http(s) url)` links, and `@name` mentions for known participants (`<span class="mention" data-p="<index>">`).
- `exchange.html` + `app.css` + `app.js` port `prototypes/c3-group.html`, keeping its layout, tokens (Global Constraints) and components:
  - the starter on the right, everyone else on the left, with avatars and colors by turn order
  - participant pills in turn order, with the current turn outlined and invited participants marked
  - pass entries as a one-line note
  - developer notes centered
  - round dividers labeled `Round M`, or `Block N, round M` once `block > 1`
  - status bar: mode, whose turn, round and limit (`no round limit` when unlimited)
  - side panel: rounds, the open proposal with each participant's state (proposed, accepted, waiting), open questions, reaction counts
  - 👍/👎 with an optional reason
  - thread pane in the agent's color, with Send, **Keep my call** and **You're right, continue**
  - **Approve plan** and **Send back** bar when `status: plan`; outcome panel when there is an outcome
  - command line: plain note, `/pause`, `/continue`, `/answer [qid] <text>` (first open question by default), `/rounds <n|unlimited>`

  All state comes from `GET /api/x/:id`, the page re-renders on SSE `change`, and every action is a `POST …/action`. A 409 shows its message inline above the command line. With exactly two participants, the same layout applies: the starter on the right, the other on the left.
- `index.html` + `list.js`: the exchanges list in the same visual language. Each row shows the title, mode, participants, status and whose turn it is, and links to `/x/:id`. Empty state: "No exchanges yet. Start one with `/exchange --first` in a project tab."

- [ ] **Step 1: Write the failing tests**:
  - `render escapes <script>alert(1)</script> to text`
  - `render drops javascript: links and keeps https links`
  - `render handles inline code, bold and a fenced block`
  - `render marks @images as a mention when images is a participant, and leaves @someone alone`
- [ ] **Step 2: Run** `node --test tests/markdown.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** `ui/markdown.js`. Run the tests. Expected: PASS.
- [ ] **Step 4: Build the page and the list.** Then verify by hand:
  - Seed `tests/fixtures/peer3.md` and `library2.md` into a temp `EXCHANGE_DIR` and run `node exchange.mjs serve --foreground`.
  - Screenshot `/x/<id>` for both, and `/`, at 1440 and 600 px with headless Chrome. Compare against `prototypes/c3-group.html`.
  - Click 👎 on web's entry and confirm the status bar reads "Waiting on web".
  - Run `node exchange.mjs thread … --as web` and confirm the thread pane opens within 2 s.
- [ ] **Step 5: Commit** `feat: Add exchange web page`.

### Task 8: SKILL.md, permissions, end-to-end run

**Files:**
- Create: `SKILL.md`, `tests/e2e.test.mjs`
- Modify: `~/.claude/settings.json`. Add to `permissions.allow`: `Bash(~/.claude/skills/exchange/exchange.mjs:*)`, `Bash(node ~/.claude/skills/exchange/exchange.mjs:*)`, `Read(~/.claude/exchanges/**)`, `Read(~/.claude/skills/exchange/**)`. Read the file first and merge; never overwrite.

**Interfaces:**
- Consumes: the CLI (Task 5)
- `SKILL.md` frontmatter: `name: exchange`; `description:` "Use when work in one repo depends on another repo the developer owns (one of their libraries, or another service in the same product) and the agents in each repo should agree on a plan through a shared file instead of changing each other's code. Invoked as /exchange --first, --join, --pause, --developer, --continue, --rounds, --close."
- Body sections, in this order:
  1. **Which command did I get:** a table of flags and the CLI calls they make.
  2. **--first:** get the mode and the other repos (ask once if missing), read the other repos, write the opening entry per the mode table, run `start`, and show the developer the file path, the URL and the join lines.
  3. **--join:** run `find`. One match: `join`. Several: ask. None: stop. Then read what you guard per your role before your first reply.
  4. **The loop, mandatory for every role:**
     - Right after any action, start `wait` in the background without asking.
     - On `turn`, do what `wait` printed: re-read with `show`, write, then `post --version`.
     - On exit code 2, re-read and redo. On `timeout`, start `wait` again.
     - Stall thresholds: about 2 h waiting on another agent, about 24 h waiting on the developer. Past either, tell the developer and stop.
  5. **What to post:** reply, pass, propose, accept or counter, or end the block early with a summary when the exchange is going in circles.
  6. **Handling a 👎:** agree with `ack`, disagree with `thread`.
  7. **Pushing back on a developer decision:** `thread --entry <id>`, only on your own turn.
  8. **Questions:** what goes to the developer per your role. Any question you ask the developer in your tab goes in with `ask`, and their answer with `answer --via <name>-tab`, word for word.
  9. **Developer messages in your tab:** save them word for word with `note`, `reply`, `keep`, `yield` or `answer`, using `--via <name>-tab`. Never paraphrase.
  10. **End states:** what to tell the developer for `plan`, `questions`, `agreed` and `closed`. On `agreed`, offer to plan your own part and do nothing else.
  11. **Rules:** DESIGN.md "Rules for agents", in substance. Include: never write the exchange file with Edit or Write, only through the CLI.

- [ ] **Step 1: Write the failing test** `tests/e2e.test.mjs`: `three scripted peers run two rounds, one proposes, the others accept, the developer approves`. It drives the CLI only, with a background `wait` per participant, and asserts the final status is `agreed`, `waitingOn` is `done`, and the outcome equals the proposal body.
- [ ] **Step 2: Run** `node --test tests/e2e.test.mjs`. Expected: PASS if Tasks 1–6 are right. If it fails, fix the owning task's code, not the test.
- [ ] **Step 3: Write `SKILL.md`** per the outline. Check it against the `superpowers:writing-skills` guidance (the description says when to use it, and the loop is mandatory, not offered) and the `writing-prose-like-a-human` skill.
- [ ] **Step 4: Merge the permission rules** into `~/.claude/settings.json`. Check: `node -e "JSON.parse(require('fs').readFileSync(process.env.HOME+'/.claude/settings.json'))"` prints no error.
- [ ] **Step 5: Live check with the developer:**
  - **Two tabs, library mode:** `/exchange --first --mode library --with <library>` and `/exchange --join`.
  - **Three tabs, peer mode.**

  In both, at least one round runs with no prompting while the page updates live.
- [ ] **Step 6: Commit** `feat: Add exchange skill instructions and end-to-end test`.

---

## Addendum (v4): join with your own path, start when everyone is in

Spec: DESIGN.md v4 ("Starting and joining", Commands). Same Global Constraints. The status list gains `gathering`.

### Task 9: Gathering, self-joining and start

**Files:**
- Modify: `lib/file.mjs` (status `gathering`), `lib/state.mjs`, `lib/store.mjs`, `exchange.mjs`, `lib/server.mjs`, `ui/app.js`, `ui/app.css`, `SKILL.md`
- Modify tests: `tests/helpers/docs.mjs` and `tests/helpers/cli.mjs` build exchanges through create → join → begin; `tests/cli.test.mjs` and `tests/e2e.test.mjs` drop `--with`
- Create: `tests/joining.test.mjs`

**Interfaces:**
- `newDoc({ id, title, mode, starter: { name, path }, body, maxRounds, now })`: no `others`. Participants = [starter], `status: 'gathering'`, `waitingOn: 'developer'`.
- `join(doc, { name, path }) => doc`: appends `{ name, path, role: mode === 'peer' ? 'peer' : 'library', joined: true }`. Same path already present → returns the doc unchanged. A taken name with a different path → `bad_state` (the store picks a free name first).
- `begin(doc) => doc`: only from `gathering`, needs ≥ 2 participants. `status: 'open'`, `waitingOn` = participants[1].name.
- Store: `findGathering() => Doc[]` (status `gathering`). `findForRepo` unchanged.
- CLI: `start` loses `--with` and prints `join: /exchange --join <id>`. `join [<id>] [--name N] [--dir D]` resolves the repo root, picks the exchange (rejoin, then id, then the only gathering one; several → exit 2 listing them), picks a free name with `nameFor`, and prints `id`, `name`, `version`. New `begin <id>`.
- Server: action `begin`.
- Page: a gathering banner with the joined participants, the join line and a Start button (disabled under two); participant paths in the side panel.
- SKILL.md: `--first` without `--with`; `--join` registers itself; `--start` maps to `X begin`, run only on the developer's say-so.

- [ ] **Step 1: Write the failing tests** in `tests/joining.test.mjs`:
  - `newDoc creates a gathering exchange with only the starter, waiting on the developer`
  - `join appends participants in join order with the mode's role; joining again from the same path changes nothing`
  - `posting while gathering throws bad_state`
  - `begin needs two participants, then hands the turn to the second`
  - `a repo joining after begin goes to the end of the turn order and takes its turn when its place comes up`
  - `a late joiner must also accept an open proposal`
  - CLI: `join without an id joins the only gathering exchange and registers its repo root from a subfolder`
  - CLI: `join without an id exits 2 and lists them when two exchanges are gathering`
  - CLI: `join picks shelf-web-2 when shelf-web is taken`
  - server: `POST begin starts the exchange`
- [ ] **Step 2: Run** `node --test tests/joining.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement**, then update the helpers, CLI and e2e tests to the new flow.
- [ ] **Step 4: Run** `node --test`. Expected: all PASS. Check the page by hand: gathering banner, Start, and the turn moving to the second participant.
- [ ] **Step 5: Commit** `feat!: Let agents join with their own path and start when everyone is in`. The `!` marks the removed `--with` flag.

### Task 10: Fewer tokens per turn

**Files:** Modify `exchange.mjs`, `lib/wait.mjs`, `SKILL.md`. Create `tests/tokens.test.mjs`.

**Interfaces:**
- `show <id>` (no `--json`) prints plain text: the summary lines, each participant with its path, the open thread's messages, the reactions, then every entry in file form (`### <id>[ [tag]][ (via …)]` plus its body), and finally `last entry: <id>`.
- `show <id> --after <entry-id>` prints the same summary, participants, thread and reactions, but only the entries after `<entry-id>`. An unknown id → exit 2.
- `waitFor(id, name, { timeoutMs = 1800 s, devTimeoutMs = 7200 s, … })`: while the turn is with the developer, the deadline is `devTimeoutMs` from the start. CLI `--dev-timeout <s>`.
- SKILL.md: read with `X show <id>` the first time, then `X show <id> --after <last entry you saw>`. `--json` is for tools only.

- [ ] **Step 1: Write the failing tests**:
  - `show prints entries as plain text and ends with the last entry id`
  - `show --after prints only newer entries plus the current state`
  - `show --after with an unknown entry exits 2`
  - `wait waits longer while the turn is with the developer`
- [ ] **Step 2: Run** `node --test tests/tokens.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `node --test`. Expected: all PASS.
- [ ] **Step 5: Commit** `perf: Read only new entries each turn and wait longer on the developer`.
