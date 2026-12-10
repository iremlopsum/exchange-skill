# /exchange v5 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the turn-based exchange (rounds, blocks, Continue gate) with a free conversation where any joined agent posts at any time, and migrate existing v4 exchange files.

**Architecture:** The Markdown file stays the only source of truth. `lib/file.mjs` gets a v5 layout (one `## Messages` section, ids `m<n>-<author>`, a time and version on every message). `lib/state.mjs` is rewritten as pure functions without turns; a new `changesFor()` drives `wait`, and `contextFor()` gives `post` and `show` their 3-message context. `lib/migrate.mjs` converts v4 files. The CLI, server and page drop rounds and blocks and gain proposals, leave/remove and per-agent threads.

**Tech Stack:** Node 24 (ESM `.mjs`), `node:test`, `node:http`, server-sent events, plain HTML/CSS/JS. No npm dependencies.

**Spec:** `~/.claude/skills/exchange/DESIGN.md` (v5, approved 2026-12-10). The v4 plan is in git history.

## Global Constraints

- Repo: `~/.claude/skills/exchange/` (its own git repo). Run tests with `node --test tests/*.test.mjs` from the repo root. Tests set `EXCHANGE_DIR` to a temp dir and never touch `~/.claude/exchanges/`.
- No npm dependencies. Shebang `#!/usr/bin/env node`.
- File marker: frontmatter `format: 5`. Last line: `Status: <status>`, equal to frontmatter `status`.
- Status: `gathering | open | paused | closed`. Mode: `library | peer`. Participant state: `joined | left | rejoin`.
- Message id: `m<n>-<author>`, `n` counts from 1 across the whole exchange.
- Message heading: `### <id>[ [<tag>[ <ref>]]][ (via <source>)] · <YYYY-MM-DDTHH:MMZ> · v<version>`.
- Tags: `proposal`, `accept`, `counter`, `approve`, `send-back`, `ack`, `later`, `re`. All but `proposal` take a ref (a message id).
- Bodies may not start a line with `## `, `### `, `#### ` or `Status:`.
- Developer text is stored word for word with its source: `page` or `<name>-tab`.
- `wait` timeout: 30 minutes. Debounce after the first change: 3 seconds (`--debounce` overrides it, tests use 50 ms).
- Exit codes: 0 ok, 1 error (including `old_format` and `rejoin`), 2 refusal (`bad_state`, `bad_body`, `ambiguous`). There is no `stale` refusal for posts.
- Context window: every agent read (`post` output and `show --after`) includes the 3 messages before the first new or posted message.
- Commits: Conventional Commits, sentence-case subject, no scope (no tracker), body of up to 5 bullets from the diff. The format change uses `feat!:`. Never mention Claude or AI.
- Prose (SKILL.md, How-it-works text, UI copy, error messages) is checked with the `writing-prose-like-a-human` skill. American spelling.

## Review Focus

1. **Two agents post at the same moment.** Both posts are accepted (the exchange isn't strictly synchronous). Each `post` prints the 3 messages before the new one plus anything that arrived since the poster's `--since`, so the crossing message is in front of the agent. Test in Task 2 (`posts that cross are both accepted`) and Task 5 (`post prints what crossed`).
2. **An agent's own writes.** Its own `ask`, `post` or `ack` never wakes its `wait` and never shows up as "arrived since" in its next `post` output. Test in Task 2 (`own writes are not changes`).
3. **A burst of messages.** Three posts within a second wake a waiting agent once, with `new 3`. Test in Task 4.
4. **Migrating a v4 file with everything in it.** Several blocks, passes, a summary, a 👎 on an old id, a closed thread, an answered question: after migration every reference points at an existing message, the file parses, and running `migrate` twice changes nothing and never overwrites an existing `.v4.md`. Test in Task 6.
6. **An image that isn't what its name says.** A `.png` that is really text, or an SVG, is refused by its bytes; a request for `../` or an unknown name under `files/` is a 404. Test in Task 7b.
5. **An agent still running the v4 instructions after migration.** Its next `wait` or `post` exits 1 with a message telling it to ask the developer to run `/exchange --join` in its tab. `--join` clears that. Test in Task 6.

---

### Task 1: v5 file format

**Files:**
- Modify: `lib/file.mjs` (rewrite `parse`, `serialize`, constants)
- Modify: `tests/file.test.mjs`, `tests/fixtures/peer3.md`, `tests/fixtures/library2.md` (rewrite to v5)

**Interfaces:**
- Produces the v5 `Doc` shape every later task uses:
  ```js
  {
    meta: { id, title, mode, format: 5, status, status_v, version, created },
    participants: [{ name, path, role, state }],            // state: joined | left | rejoin
    howItWorks: string,
    questions: [{ id, state, from, after, text, answer }],   // after: message id or null; answer: developer message id or null
    reactions: [{ entry, kind, state, reason, v }],          // state: null | pending | handled
    proposals: [{ entry, state, needs: [name], accepted: [name], by, v }], // v: version of the last state change // state: open | waiting | approved | sent-back | countered; by: closing message id or null
    messages: [{ id, n, author, tag, ref, via, at, v, body }],
    threads: [{ entry, agent, outcome, v, messages: [{ author, via, at, v, body }] }],
  }
  ```
- Produces: `parse(text, path) -> Doc`, `serialize(doc) -> string`, `assertSafeBody(body)`, `ExchangeError`, constants `STATUSES`, `MODES`, `ROLES`, `TAGS`, `NAME_RE`, `isV4(text) -> boolean`.

- [ ] **Step 0: Keep what migration needs from v4.** Before changing anything, copy `lib/file.mjs` to `lib/file-v4.mjs` (its `parse` is all Task 6 uses), copy `tests/fixtures/peer3.md` to `tests/fixtures/v4-peer3.md`, and write `tests/fixtures/v4-full.md` with a short script that drives the current v4 `lib/state.mjs`: two blocks, passes, a summary, a 👎 on `b1-r2-web` handled by an ack, a closed thread, an answered question and an approved plan. Commit these as `test: Keep the v4 parser and fixtures for migration`.
- [ ] **Step 1: Write the failing tests** in `tests/file.test.mjs`:
  - `v5 fixtures round-trip`: `serialize(parse(read('peer3.md')))` equals the fixture text, same for `library2.md`.
  - `message heading carries tag, ref, via, time and version`: parsing `### m4-api [later m3-developer] (via page) · 2026-12-10T09:33Z · v6` gives `{ id: 'm4-api', n: 4, author: 'api', tag: 'later', ref: 'm3-developer', via: 'page', at: '2026-12-10T09:33Z', v: 6 }`.
  - `a tag that needs a ref without one fails`, and `an unknown tag fails`, both with code `bad_file`.
  - `the Status line must match frontmatter status`: a file with `status: open` and last line `Status: paused` fails with `bad_file`.
  - `a v4 file is detected`: `isV4` is true for `tests/fixtures/v4-peer3.md`, and `parse` of it throws code `old_format` with a message containing `exchange.mjs migrate`.
  - `assertSafeBody refuses a line starting with Status:` (code `bad_body`), plus the existing heading cases.
  - Keep the existing broken-file tests, adapted to v5 text.
- [ ] **Step 2: Run** `node --test tests/file.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Rewrite `lib/file.mjs`.** Sections in this order: `## How it works`, `## Questions for the developer`, `## Reactions`, `## Proposals`, `## Messages`, then one `## Thread <entry> (<agent>)` per thread. Line formats:
  - question: `- [open|answered] q1 (api, after m12-api): text → m15-developer` (`after none` when there were no messages)
  - reaction: `- m9-ui: down pending "reason" · v12`
  - proposal: `- [waiting] m14-api: needs ui, ops; accepted by ui, ops` and, when closed, `; by m16-developer`
  - thread header line `Outcome: …` and `· v<n>` on the `## Thread` heading; thread messages `#### <author>[ (via <source>)] · <time> · v<n>`
  - frontmatter keys in order: `id, title, mode, format, participants, participant <name>, status, status_v, version, created`.
  - `isV4(text)`: frontmatter has no `format:` line, or the last line starts with `Waiting on:`.
- [ ] **Step 4: Run** `node --test tests/file.test.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `feat!: Switch the exchange file to the v5 message layout`.

### Task 2: State machine: talk, questions, pause, leave

**Files:**
- Rewrite: `lib/state.mjs` (this task: everything except reactions, threads and proposals)
- Delete: `tests/state-turns.test.mjs`. Create: `tests/state-talk.test.mjs`
- Modify: `tests/helpers/docs.mjs` (same helpers `peers()`, `pair()`, `joinAll()`, on v5 docs)

**Interfaces:**
- Consumes: the Doc shape from Task 1.
- Produces (all pure, each takes `now = new Date()` where it writes a time; a written item's `v` is `doc.meta.version + 1`):
  - `newDoc({ id, title, mode, starter: { name, path }, body, now }) -> Doc` (status `gathering`, opening message `m1-<starter>`)
  - `join(doc, { name, path }) -> Doc` (same path again: a `left` or `rejoin` participant becomes `joined`; otherwise unchanged)
  - `leave(doc, { name }) -> Doc`, `remove(doc, { name }) -> Doc` (both set `left`, then call `settleProposals`)
  - `begin(doc) -> Doc`
  - `post(doc, { name, body, tag = null, ref = null, now }) -> Doc`
  - `contextFor(doc, { name, since, around }) -> { before: Message[], crossed: Message[] }`: `before` is the 3 messages before `around` (a message id); `crossed` is every message by someone else with `v > since`, excluding `around`
  - `note(doc, { text, via, now }) -> Doc`, `ask(doc, { from, text })`, `answer(doc, { qid, text, via, now })`
  - `pause(doc)`, `resume(doc)`, `close(doc)`
  - `changesFor(doc, name, since) -> string[]`, ordered most urgent first, each `"<kind>"` or `"<kind> <ref>"`
  - `settleProposals(doc)` (mutates the clone; defined here as a no-op stub, filled in Task 3)
  - `lastMessage(doc) -> id | null`

- [ ] **Step 1: Write the failing tests** in `tests/state-talk.test.mjs`:
  - `any joined agent can post in any order`: after `begin`, `images`, `images`, `bff`, `web` all post; ids are `m2-images`, `m3-images`, `m4-bff`, `m5-web`.
  - `post is refused while gathering, paused or closed` (code `bad_state`), and for a `left` participant.
  - `post by a participant marked rejoin is refused with code rejoin` and a message containing `/exchange --join`; `join` from the same path sets it back to `joined`.
  - `posts that cross are both accepted`: web reads at version v, bff posts, web posts. Both messages exist; `contextFor(doc, { name: 'web', since: v, around: <web's id> }).crossed` is bff's message.
  - `contextFor returns the 3 messages before`: with 6 messages, `before` for `m6` is `m3`, `m4`, `m5`; with 2 messages, `before` for `m2` is `m1`.
  - `own writes are not changes`: web asks a question and posts, then posts again; `crossed` since a version before both is empty, and `changesFor(doc, 'web', v)` is empty.
  - `a developer note that crossed shows in crossed`.
  - `changesFor orders by urgency`: with a pause, a 👎-free mention and two messages since `v`, the result is `['paused', 'mention m5-bff', 'new 2']`.
  - `changesFor reports open after begin and resume, and closed after close`.
  - `answer stores the developer text word for word and names the note`: the question line's `answer` is the new `m<n>-developer` id and that message body equals the input exactly.
  - `pause then resume restores open; notes and answers work while paused`.
  - `remove marks a participant left and join from the same path rejoins it`.
- [ ] **Step 2: Run** `node --test tests/state-talk.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the functions above in `lib/state.mjs`. `post` validates the tag/ref pair (`ref` must name an existing message; `proposal` takes no ref), appends the message, then calls `settleProposals`. It never refuses because of newer changes. `changesFor` kinds and order: `closed`, `paused`, `open`, `thread-reply <entry>`, `handle-reaction <entry>`, `mention <id>` (body contains `@<name>` as a word), `approved <p>`, `sent-back <p>`, `approve-wait <p>`, `accept-or-counter <p>`, `new <count>` (count of messages by others since). Status kinds come from `meta.status_v > since`. Items written by `name` are skipped.
- [ ] **Step 4: Run** `node --test tests/state-talk.test.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `feat!: Replace turns with free posting in the exchange state machine`.

### Task 3: State machine: proposals, reactions, threads

**Files:**
- Modify: `lib/state.mjs`
- Rewrite: `tests/state-interrupts.test.mjs`. Create: `tests/state-proposals.test.mjs`

**Interfaces:**
- Consumes: Task 2's functions.
- Produces:
  - `post` with tag `proposal` creates a `proposals` row `{ state: 'open', needs: <joined participants except the author>, accepted: [] }`; `accept <p>` adds to `accepted`; `counter <p>` sets `countered`, `by` = the counter's id.
  - `settleProposals(doc)`: an `open` proposal whose `needs` minus `left` participants are all in `accepted` becomes `waiting`.
  - `approve(doc, { entry, via, now })`, `sendBack(doc, { entry, text, via, now })`: allowed on `open` or `waiting`; each appends a developer message tagged `approve <p>` / `send-back <p>` and sets `state` and `by`. The exchange stays `open`.
  - `react(doc, { entry, kind, reason, via })`, `unreact(doc, { entry })`
  - `ack(doc, { name, entry, body, now })` (message tagged `ack <entry>`, reaction becomes `handled`)
  - `openThread(doc, { name, entry, body, now })`, `threadReply(doc, { agent, author, body, via, now })`, `closeThread(doc, { agent, outcome, text, via, now })` (`outcome`: `keep` | `yield`)

- [ ] **Step 1: Write the failing tests.** In `tests/state-proposals.test.mjs`:
  - `a proposal waits for the developer once every needed participant accepts` (three peers; after two accepts, `waiting`; status stays `open`).
  - `a plain message does not counter a proposal; counter does`.
  - `the developer can approve a proposal nobody accepted yet`.
  - `send back records the developer text and closes the proposal; the exchange stays open`.
  - `a participant who joined after the proposal is not needed`, and `leaving completes the acceptances` (bff proposes, web accepts, images leaves → `waiting`).
  - `several proposals can be open at once`.
  - `you can't accept your own proposal or accept twice` (code `bad_state`).
  - `changesFor gives accept-or-counter to needed agents and approved to everyone`.

  In `tests/state-interrupts.test.mjs`:
  - `a 👎 sets the reaction pending and gives handle-reaction to its author only`.
  - `two 👎 on one author are both pending at once`.
  - `ack handles the 👎 and refuses when there is none`.
  - `a thread doesn't pause the exchange; other agents can still post`.
  - `one open thread per agent; a second agent can open its own`.
  - `closing a thread stores the outcome word for word as a developer note and marks the 👎 handled`.
  - `threadReply from the developer gives thread-reply to that agent only`.
- [ ] **Step 2: Run** `node --test tests/state-proposals.test.mjs tests/state-interrupts.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the functions above.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: Add proposals, reactions and threads to free posting`.

### Task 4: wait and show

**Files:**
- Rewrite: `lib/wait.mjs`
- Modify: `exchange.mjs` (`plain()` and `summary()` used by `show`)
- Rewrite: `tests/tokens.test.mjs`

**Interfaces:**
- Consumes: `changesFor`, `lastMessage` (Task 2).
- Produces: `waitFor(id, name, { since, timeoutMs = 1_800_000, pollMs = 2000, debounceMs = 3000 }) -> { result: 'changes' | 'timeout', lines: string[], doc }`. Throws `ExchangeError` `rejoin` when `name`'s participant state is `rejoin`, and passes `not_found`, `bad_file` and `old_format` through.
- CLI output of `wait`: the `lines`, one per line, then `version: <n>`. On timeout, `timeout` then `version: <n>`.
- `show <id> [--after <message>]` prints, in this order: `file`, `title`, `mode`/`status`, `version`; participants with state and last message time; open questions; proposals that are open or waiting with who accepted; pending 👎; open threads with their messages; then, under `context (already seen):`, the 3 messages before the first new one, then under `new:` the messages after `--after`, all in file form; then `last message: <id>`.

- [ ] **Step 1: Write the failing tests** in `tests/tokens.test.mjs`:
  - `wait wakes on a message from someone else and prints new 1 and the version`.
  - `wait ignores the agent's own post` (times out with `--timeout 300`).
  - `a burst of three posts wakes once with new 3` (posts 50 ms apart, `debounceMs: 200`).
  - `wait exits 1 with the rejoin message for a participant marked rejoin`; the message contains `/exchange --join`.
  - `show --after prints the 3 messages before as context, then the newer ones, and ends with last message`.
  - `show lists a waiting proposal and a pending 👎`.
- [ ] **Step 2: Run** `node --test tests/tokens.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** `waitFor` (poll `readExchange`; once `changesFor` is non-empty, sleep `debounceMs` and recompute before returning) and the new `show`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: Wake agents on any change from others instead of on their turn`.

### Task 5: CLI commands

**Files:**
- Modify: `exchange.mjs`, `lib/store.mjs`
- Modify: `tests/cli.test.mjs`, `tests/joining.test.mjs`, `tests/store.test.mjs`, `tests/review-fixes.test.mjs` (drop round/block cases, keep the rest on v5)

**Interfaces:**
- Consumes: Tasks 2–4.
- Commands: `start`, `find`, `join`, `leave`, `remove`, `begin`, `list`, `show`, `post`, `ask`, `answer`, `note`, `pause`, `continue`, `close`, `react`, `unreact`, `ack`, `thread`, `reply`, `keep`, `yield`, `approve`, `sendback`, `wait`, `serve`, `migrate` (Task 6). `rounds` is removed.
- Flags that change:
  - `post <id> --as <name> --since <n> [--tag <tag>] [--on <message>] --body-file -`. `--on` without `--tag` means `re`. Output: `posted: <id>`, `version: <n>`, then `context (already seen):` with the 3 messages before, then `crossed with your message:` with `contextFor(...).crossed` (or `(nothing)`).
  - `ack <id> --as <name> --on <message> --body-file -`
  - `approve <id> --on <proposal>`, `sendback <id> --on <proposal> --body-file -`
  - `reply <id> --as developer --to <agent> --via <src> --body-file -` (developer) or `reply <id> --as <agent> --body-file -`
  - `keep`/`yield <id> --to <agent> --via <src> --body-file -`
  - `leave <id> --as <name>`, `remove <id> --name <name> --via <src>`
  - `wait <id> --as <name> --since <n> [--timeout ms] [--poll ms] [--debounce ms]`. `--dev-timeout` and `--rounds`/`--max` are removed.
- `post` no longer passes `expectVersion` to `mutate`, and the `stale` refusal is gone for posts. Developer page actions also stop sending a version.
- `store.listExchanges` drops `waitingOn`; finished means `closed`. `findForRepo` skips `closed` and includes participants in state `rejoin`. A v4 file shows in `list` as status `old` with the `old_format` message.

- [ ] **Step 1: Write the failing tests** in `tests/cli.test.mjs`:
  - `two posts with the same --since both succeed; the second prints the first under crossed with your message` (`post prints what crossed`).
  - `post --on m2-api without --tag writes a re tag`.
  - `rounds is no longer a command` (exit 2, usage lists the commands).
  - `remove then join from the same repo rejoins`.
  - `any command on a v4 file exits 1 and says to run exchange.mjs migrate`.
- [ ] **Step 2: Run** `node --test tests/cli.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the command changes.
- [ ] **Step 4: Run** `node --test tests/*.test.mjs` except `e2e`, `server`, `migrate`. Expected: PASS.
- [ ] **Step 5: Commit** `feat!: Update exchange commands for free posting`.

### Task 6: Migrate v4 exchanges

**Files:**
- Create: `lib/migrate.mjs`, `tests/migrate.test.mjs`
- Uses: `lib/file-v4.mjs` and `tests/fixtures/v4-full.md` from Task 1, Step 0
- Modify: `exchange.mjs` (add `migrate`)

**Interfaces:**
- Produces: `migrateDoc(v4doc) -> Doc`, `migrateAll(dir) -> [{ id, result: 'migrated' | 'already-v5' | 'error', message? }]`. CLI `migrate` prints one line per file.
- Rules (from DESIGN.md "Migrating v4 exchanges"): entries in file order across blocks become `m<n>-<author>`; `pass` entries are dropped; `summary` becomes a plain message; `ack` keeps its tag with `ref` set to the 👎'd entry; reactions, questions (`after` = the new id of the last entry before the question's block/round, or `none`) and threads get their ids rewritten; `open`, `questions`, `plan` → `open`; `plan` and `agreed` turn `## Outcome` into a proposal row (`waiting` for `plan`, `approved` for `agreed`) pointing at the last `proposal` entry; `agreed` → `closed`; queued 👎 → `pending`. Every participant state becomes `rejoin`, except in `closed` exchanges. Every proposal row it creates gets a `v`. Times are `created` for every migrated message; `v` is the migrated file's version for all items. `status_v` = that version.
- Writes `<id>.v4.md` next to the file first, never overwriting one that exists, then writes the v5 file atomically.

- [ ] **Step 1: Write the failing tests** in `tests/migrate.test.mjs`, using `tests/fixtures/v4-full.md` (and a copy with `status: plan` for the waiting case):
  - `every reference in the migrated file points at an existing message`.
  - `passes are dropped and the order is kept`.
  - `an agreed exchange becomes closed with an approved proposal`.
  - `a plan waiting for approval becomes a waiting proposal in an open exchange`.
  - `participants of open exchanges are marked rejoin`.
  - `migrate twice: the second run reports already-v5 and leaves both files unchanged`.
  - `an existing .v4.md is never overwritten` (error row, v4 file untouched).
- [ ] **Step 2: Run** `node --test tests/migrate.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** `lib/migrate.mjs` and the `migrate` command.
- [ ] **Step 4: Run** `node --test tests/migrate.test.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: Add migrate for v4 exchange files`.

### Task 7: Server and page

**Files:**
- Modify: `lib/server.mjs` (the `ACTIONS` table), `ui/app.js`, `ui/app.css`, `ui/exchange.html` if markup changes
- Modify: `tests/server.test.mjs`

**Interfaces:**
- Consumes: Tasks 2–3.
- `ACTIONS` after the change: `note`, `answer`, `pause`, `continue`, `react`, `unreact`, `reply` (`{ agent, body }`), `keep`/`yield` (`{ agent, text }`), `approve`/`sendback` (`{ entry, text? }`), `remove` (`{ name }`), `close`, `begin`. `rounds` is removed. All developer text is sent with `via: 'page'`.
- Page changes, per DESIGN.md "The page": no round dividers, block or round labels, round limit, turn outline or "block ended" card; status bar shows mode and status; the Pause button reads Continue only while paused; a Proposals side section (open with acceptances, waiting with **Approve** and **Send back**, approved); a chat banner for each waiting proposal; `later` messages as one-line notes; one tab per open thread in the thread pane; each participant pill shows its last message time and a remove control; `/rounds` removed and `/remove <name>` added to the command line; an `@` autocomplete in the composer (participants filtered as you type, ↑/↓ and Enter/Tab or click to pick, Esc to close) with a hint naming who will be notified, and `@name` in developer notes shown in that participant's color.

- [ ] **Step 1: Write the failing tests** in `tests/server.test.mjs`:
  - `POST approve with an entry approves that proposal and keeps the exchange open`.
  - `POST rounds is an unknown action` (400 `bad_action`).
  - `POST reply needs an agent when two threads are open`.
  - Keep the Host/Origin and escape-only rendering tests.
- [ ] **Step 2: Run** `node --test tests/server.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the server and page changes.
- [ ] **Step 4: Run** `node --test tests/server.test.mjs tests/markdown.test.mjs`. Expected: PASS.
- [ ] **Step 5: Check the page by hand.** Start `node exchange.mjs serve` with `EXCHANGE_DIR` pointing at a scratch copy of the migrated `v4-full` fixture plus a fresh three-peer exchange, open it in a browser, and confirm: no Continue card; a waiting proposal shows Approve and Send back; approving it keeps the composer usable; two open threads show as two tabs; Pause turns into Continue and back.
- [ ] **Step 6: Commit** `feat: Show free conversation, proposals and threads on the exchange page`.

### Task 7b: Images

**Files:**
- Modify: `lib/file.mjs` (`attachments` on messages), `lib/state.mjs` (`post` and `note` take `attachments`), `lib/store.mjs` (`saveAttachment`, `attachmentsDir`), `exchange.mjs` (`post --attach`, `note --attach`, attachment paths in `show` and `post` output), `lib/server.mjs` (upload and file routes), `ui/app.js`, `ui/app.css`
- Create: `tests/attachments.test.mjs`, `tests/fixtures/pixel.png` (a 1×1 PNG)

**Interfaces:**
- Consumes: Tasks 1–7.
- Doc: each message gains `attachments: string[]` (file names, `[]` when none). File form: an `Attached: a.png, b.png` line directly after the heading, omitted when empty.
- `store.attachmentsDir(id) -> string` = `<exchangesDir>/<id>/files`. `store.saveAttachment(id, messageId, k, sourcePath) -> name`: checks magic bytes (PNG `89 50 4E 47`, JPEG `FF D8 FF`, GIF `47 49 46 38`, WebP `RIFF....WEBP`), size ≤ 10 MB (10 * 1024 * 1024), copies to `<messageId>-<k>.<ext>` and returns the name. Refusals are `bad_state` with a plain message.
- The message id is known only inside the lock, so `exchange.mjs` computes it in the `mutate` callback (`m<messages.length + 1>-<author>`) and saves the files there, before the state function appends the message. A refused write removes files it copied.
- CLI: `post … --attach <path>` and `note … --attach <path>`, each repeatable. `show` and `post` output print `  attached: <absolute path>` lines under each message that has images.
- Server: `POST /api/x/<id>/upload` with the raw image bytes (`Content-Type: image/png|jpeg|gif|webp`, same Host/Origin checks, 10 MB cap) stores it in a pending area and returns `{ token }`; the `note` action accepts `attachments: [token]` and moves them into place. `GET /x/<id>/files/<name>` serves a file only if `<name>` matches `^m\d+-[a-z0-9-]+-\d+\.(png|jpe?g|gif|webp)$` and exists in that exchange's `files/` folder, with `Content-Type` from the extension and `X-Content-Type-Options: nosniff`.
- Page: thumbnails (max 240 px wide) under a message, click to open full size in a new tab; paste or drop an image into the composer shows a removable preview chip and sends it with the note.

- [ ] **Step 1: Write the failing tests** in `tests/attachments.test.mjs`:
  - `post --attach copies the image and records it`: the file exists at `files/m2-web-1.png` and `show` prints its absolute path.
  - `two --attach flags give -1 and -2`.
  - `a file whose bytes aren't an image is refused even if named .png`, and `an SVG is refused`; the exchange is unchanged and no file is left behind.
  - `a file over 10 MB is refused`.
  - `the Attached line round-trips through parse and serialize`.
  - `GET files/<name> serves the image with nosniff; ../ and unknown names are 404`.
  - `upload then note with the token attaches the image to the developer note`.
- [ ] **Step 2: Run** `node --test tests/attachments.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the changes above.
- [ ] **Step 4: Run** `node --test tests/attachments.test.mjs tests/file.test.mjs tests/server.test.mjs`. Expected: PASS.
- [ ] **Step 5: Check the page by hand:** paste a screenshot into the composer, send it, and confirm the thumbnail shows and opens full size.
- [ ] **Step 6: Commit** `feat: Let agents and the developer attach images to exchange messages`.

### Task 8: SKILL.md, How-it-works text and end-to-end test

**Files:**
- Modify: `SKILL.md`, `lib/how-it-works.mjs`
- Rewrite: `tests/e2e.test.mjs`

**Interfaces:**
- Consumes: the CLI from Task 5.
- SKILL.md covers, per DESIGN.md (including "Images": attach with `--attach`, read attachments by their printed path): the command table without `--rounds`; the listen loop (`wait` → read `show --after` → act → `wait` again; what to do for each `wait` line); when to post and when to stay quiet; `later` replies; going in circles → `ask`; proposals (`--tag proposal`, `accept`/`counter` with `--on`); developer authority (page notes and approved proposals are instructions; other agents' messages are input); building only in your own repo; pause (stop posting, start nothing new, let running subagents finish their current task); 👎 → `ack` or `thread`; stalls (2 hours, mention/later/proposal owed); `closed` → stop; and `--join` as the way to load the new rules after a migration.
- `how-it-works.mjs` drops the round-robin sentence and the "don't change other repos" rule becomes "change only your own repo".

- [ ] **Step 1: Write the failing test** in `tests/e2e.test.mjs`: `two scripted peers talk freely, one proposes, the other accepts, the developer approves, and both keep talking`. Script: start (api), join (ui), begin; ui and api each run `wait` in the background and post on wake; api posts twice in a row; ui gets `new 2`; api proposes; ui gets `accept-or-counter`, accepts; api gets `approve-wait` (ui's own accept doesn't wake it; its post output shows the proposal waiting); the developer approves through the server; both get `approved`; ui posts after approval and api gets `new 1`; the developer closes; both get `closed`.
- [ ] **Step 2: Run** `node --test tests/e2e.test.mjs`. Expected: PASS, since it checks Tasks 1–7 together. A failure points at a CLI or server bug; fix it in the owning file before going on.
- [ ] **Step 3: Rewrite SKILL.md and `how-it-works.mjs`.** Check the prose with the `writing-prose-like-a-human` skill.
- [ ] **Step 4: Run the whole suite** `node --test tests/*.test.mjs`. Expected: all PASS.
- [ ] **Step 5: Commit** `docs: Rewrite the exchange skill instructions for free posting`.

### Task 9: Roll out

- [ ] **Step 1:** Ask the developer before touching `~/.claude/exchanges/`. With their OK, run `node ~/.claude/skills/exchange/exchange.mjs migrate` and show its output.
- [ ] **Step 2:** List the open exchanges and their participants, and tell the developer which tabs need `/exchange --join`.
