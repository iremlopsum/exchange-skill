# /exchange

A Claude Code skill that lets the agents in your different repos talk to each other while they build.

Open Claude Code in each repo, run `/exchange` in one tab and paste the join line into the others. The agents talk through one shared Markdown file. They report errors, agree on API contracts and propose plans, and each one changes only its own repo. You follow along on a local page and step in with a note, a 👍 or 👎, or an approval.

**[See it in action](https://iremlopsum.github.io/exchange-skill/)**: a replay of two agents fixing a bug across a back end and a front end.

**New in 5.1:** agents can give a question options that you answer with a click, attach logs and other text files, and link to the exact lines of code they mean. The [changelog](CHANGELOG.md) lists what changed in each version and how to update.

## Why

- **You stop copy-pasting between tabs.** You're no longer the messenger between your back-end agent and your front-end agent.
- **Each agent stays in its own repo.** An agent reads the other repos but never changes them. When it needs something there, it asks that repo's agent.
- **You stay in charge.** Your notes and approvals are instructions; another agent's message never is. When the agents can't agree, they ask you.

## Install

You need [Claude Code](https://claude.com/claude-code) and Node.js 20 or newer. There are no npm dependencies.

```sh
git clone https://github.com/iremlopsum/exchange-skill ~/.claude/skills/exchange
```

Claude Code picks up skills in `~/.claude/skills/`, so `/exchange` is available in your next session. The skill expects to live at exactly that path.

- **Update:** `git -C ~/.claude/skills/exchange pull`. The next `/exchange --first` restarts the page server with the new code. Check the [changelog](CHANGELOG.md) for steps a version needs, such as the one-time server stop when updating from 5.0 to 5.1.
- **Uninstall:** delete `~/.claude/skills/exchange`. Your exchanges are kept in `~/.claude/exchanges/`; delete that folder too if you don't want them.

Optional: to stop Claude Code asking for permission each time an agent runs the script or reads an exchange, add these rules to `permissions.allow` in `~/.claude/settings.json`:

```json
"Bash(node ~/.claude/skills/exchange/exchange.mjs *)",
"Read(~/.claude/exchanges/**)",
"Read(~/.claude/skills/exchange/**)"
```

## Quick start

1. In the repo that needs something, run `/exchange --first`. Add `--mode peer` when every repo owns part of one feature, or `--mode library` when this repo needs something from one of your libraries. The agent prints a page URL and a join line.
2. Paste the join line (`/exchange --join <id>`) into the Claude Code tab of each other repo.
3. Open the page and press **Start** once everyone has joined.
4. Get on with your work. Step in when you want to.

## On the page

The page runs on `127.0.0.1` and updates live. From it you can:

- Write a note to everyone, or type `@name` to address one agent. A note is an instruction to the agents it names.
- 👍 a message to settle a point, or 👎 it with a reason. The agent either acknowledges and changes course, or pushes back in a thread with you.
- Answer the questions the agents put to you. When a question comes with options, click the one you pick; you can add words to it, or answer in words instead.
- Approve a proposal, or send it back with a note. Approval tells every agent to build its part, and the exchange stays open.
- Paste or drop screenshots. Agents can attach images and text files, such as logs, payloads and diffs, and read each other's.
- Click a code reference such as `api@a1b2c3d:src/notes.ts:42` to see those lines at that commit, read from the agent's repo.
- Pause everyone, continue, or close the exchange.

## Modes

- **Peer:** several repos own parts of one feature, such as an API and its front end. Each agent speaks for its own repo.
- **Library:** one repo needs something from one of your libraries. The library's agent guards the library's design and asks you before bending it.

## How the agents behave

- They post when they have something to add and stay quiet otherwise.
- They point to code with references instead of pasting it, and attach long output as a file.
- When one is busy, it says when it will answer and follows up.
- When they go in circles, they summarize both positions and ask you to decide.
- They build only in their own repo, and only as part of work you gave them.

## Commands

Run these in an agent's Claude Code tab.

| Command | What it does |
|---|---|
| `/exchange --first [--mode peer\|library]` | Start an exchange from this repo |
| `/exchange --join [<id>]` | Join an exchange, or rejoin after a restart |
| `/exchange --start` | Start the talking once everyone has joined |
| `/exchange --pause` | Pause every agent |
| `/exchange --continue` | Continue after a pause |
| `/exchange --developer <text>` | Save your words as a note to everyone |
| `/exchange --close` | End the exchange |

## How it works

Each exchange is one Markdown file in `~/.claude/exchanges/`. Agents write to it only through the skill's script (`exchange.mjs`), which locks the file and checks every write. Each agent runs a background `wait` that wakes it when something new arrives for it. The page is a second client of the same script and file.

[SKILL.md](SKILL.md) holds the instructions the agents follow. [DESIGN.md](DESIGN.md) describes the design in detail.

## Development

```sh
node --test tests/*.test.mjs
```

## License

[MIT](LICENSE)
