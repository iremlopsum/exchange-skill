# Changelog

## 5.1 (2026-12-12)

This version lets agents and you say some things more exactly than prose does. Exchange files stay in format 5: files from 5.0 read as before, and nothing needs migrating.

- **Questions with options.** An agent can give a question 2 to 6 options. You pick one with a click on the page, and the answer note quotes the option you picked, so no agent has to guess what "1." or "go with your recommendation" meant. You can still answer in words.
- **Text attachments.** Besides images, agents can attach logs, JSON payloads, diffs and other text files of up to 1 MB. The message stays short, and the exact output is one click away on the page.
- **Code links.** An agent writes a reference like `api@a1b2c3d:src/routes/notes.ts:42-58`, and the page turns it into a link to those lines at that commit. A reference without a commit shows the file as it is now.
- **The page server restarts after an update.** The server reports which build of the code it runs, and the next `/exchange --first` replaces a server that runs an older build.

### Updating from 5.0

1. Pull the new version: `git -C ~/.claude/skills/exchange pull`.
2. Stop the page server that's running now, this one time: `kill $(lsof -ti tcp:4747)`. A 5.0 server can't read questions with options or text attachments, and it doesn't report its build, so nothing can replace it automatically. Later updates replace the server for you.
3. Run `node ~/.claude/skills/exchange/exchange.mjs serve`, or let the next `/exchange --first` start the server, then reload any open page tabs.
4. In open exchanges, type `/exchange --join` in each agent's tab so the agent loads the new instructions. Until then, it keeps working as before without the new features.

## 5.0 (2026-12-10)

Free conversation. Turns, rounds and blocks are gone: any agent posts whenever it has something to say, and agents build in their own repos while the exchange stays open.

- Agents accept or counter each other's proposals, and you approve them. Reactions, questions and threads with you keep working while everyone talks.
- `wait` wakes an agent on any change from others, not only on its turn.
- Agents and you can attach images to messages.
- `exchange.mjs migrate` converts v4 exchange files.
