# Changelog

All notable changes to Tiller are listed here. Versions follow [semantic versioning](https://semver.org/), and while Tiller is below 1.0 a minor version can change behaviour.

## 0.3.0 - Unreleased

### Changed

- Tiller uses a Tauri desktop shell and a softer workbench interface. Linux is the first supported platform in the 0.3 cross-platform series; Windows and macOS support is still in development.
- Team budgets are optional, and context compaction settings help manage long conversations.
- OpenCode Go setup in Accounts explains the required workspace key and refreshes Pi's models after saving it.
- Release-tagged Linux packages are signed automatically with the dedicated Tiller release key.

### Fixed

- Project folder searches use the isolated project view, excluding protected files and linked paths.
- Stop, Retry, draft recovery and background-task handling have been improved for Linux desktop sessions.

## 0.2.1 - 2026-12-20

### Fixed

- Claude Code requests now pass Pi instructions as system context, omit prior thinking from replayed user messages, and identify team messages correctly. This fixes a reproduced safeguard refusal on an ordinary team task.
- Managed sessions now offer only tools permitted by the session profile, so a team manager is not offered tools that Tiller would reject.
- Supported solo Stop and Retry flows keep the original attempt and its partial reply, and require confirmed local cleanup before retrying an interrupted reply. Repeated Retry clicks are tied to the attempt shown in the chat.
- Managed mail retains recovery records when delivery or settlement cannot be confirmed, and shows a recovery warning with available details for uncertain deliveries without automatically sending them again.

## [0.2.0] - 2026-12-18

Tiller 0.2 is a new app on the same engine. The classic interface is gone. Tiller now opens on a chats home and adds teams of agents, a board, PA, and a rebuilt Settings.

### Added

- **Chats home.** Tiller opens on a composer: type and press Enter to start a chat in a project folder or in no folder, with a model and a mode (Full auto, Edit auto, Plan).
- **Every provider's models.** Chats, PA and teams can run on any model in Pi's catalog. Settings can add, replace and remove an API key for every Pi provider, alongside ChatGPT and Claude subscription sign-in. Keys live in the system keyring and reach Pi in memory over a private pipe.
- **Teams.** A manager plus lanes, each a Pi session with its own model, Git worktree and permissions. A five-step New team wizard sets the starter, the manager and its work source, the lanes, who decides each kind of action, and the limits.
- **The board.** A column per lane with live state, budget and backlog. Needs you, standing jobs, Add lane, Pause all, Hand over and Stop. A team channel where you message the manager or `@lane` directly, with lane proposal cards that act only on click.
- **Safety rails for teams.** Independent review (another vendor's model by default) before work is accepted, an explicit approval for every merge, budgets enforced at each Pi request, and plan approval in plan mode.
- **PA.** A personal assistant chat in the side panel with oversight of every team across projects. Its recommendations to a team need your approval.
- **Decisions.** Decision cards with two to four choices, a Needs you group, a title bar badge, desktop alerts, and phone access over your tailnet.
- **Live agent steps.** Thinking and tool steps stream into the chat and fold away after the turn. Replies render as Markdown.
- **Changes and review.** A Changes view with verified edits, line comments sent to the agent as one message, and a Code view with editor, file tree and terminal.
- **Side panels.** Files, Search, Changes, Comments, History, Terminal, Context, Usage, Preview and Records.
- **MCP servers.** Ready servers turned on from one list, your own remote or local servers, per-server variables with keyring secrets, Inspect with a plain reason when a server cannot start, and per-call approvals with history. npx and uvx servers start with the files they need. Package runners must name an exact version.
- **Script connectors** with named keys in the keyring, a built-in Jira and Confluence connector, and a ticket board.
- **Project folder grants.** Give Pi folders outside a project, each with Read, Edit and Run switches that start off.
- **Reading outside the project.** Pi can read files and list folders outside the project, as Claude Code can, so it can look at a sibling repository without a grant. Secret locations (SSH and GPG keys, cloud and GitHub sign-ins, keyrings, browser profiles, `.env` and key files, Tiller's data, `/proc`, `/sys`, `/dev`, `/run`) stay refused, including through links. Edits and commands still need the project or a grant.
- **Records.** An activity ledger, decisions, handovers and rules kept beside each project, with optional hourly sync.
- **Settings** rebuilt in five groups: Models and access, Running Pi, Extensions, Automation, Workspace. Includes Diagnostics with the running commit, Operations (stop everything, pause, quiet hours) and Schedules. Gaming mode and the update check have their place in Settings but arrive in a later version.
- **Keyboard.** Ctrl K palette over files, tasks and commands, Ctrl N, Ctrl comma, Ctrl backslash, Ctrl 1 to 9, Alt Enter to queue, Shift Tab for the mode.
- **Chat management.** Change an open chat's model, rename a chat in place, and get a short generated title for each new chat.

### Changed

- The interface moved to Mantine with resizable, remembered panes. The side panel becomes a drawer below 1000 px.
- Claude turns run without your own Claude Code settings and hooks, and the next `claude -p` is kept warm so replies skip start-up.
- Hints are drawn in the page instead of native tooltip windows.
- WebKit's DMA-BUF renderer is turned off, which fixes glitches on NVIDIA while a reply streams.

### Fixed

- The chosen model is kept across restarts, and a chat's model change survives stale reads.
- A send or retry made while a model change is saving waits for it, and quick model changes are applied in order.
- With an empty model catalog, a chat keeps naming its own model instead of showing an old run's.
- Shift Enter makes a new line in the team channel instead of sending.
- In PA's narrow side panel the send arrow stays inside the message box; it used to sit over the panel rail, where a click missed it.
- One broken MCP server no longer stops a chat or silently drops tools, and the chat says when a server was left out for want of its key.
- Keys are hidden in chat titles, messages, run goals and tool output, including percent-encoded and URL-safe Base64 forms.
- Typed text is kept until the engine accepts it, and drafts survive project switches and restarts.

### Security

- Provider keys never go into an environment variable, a command line or a file.
- Local MCP servers run in Bubblewrap with Tiller's state and your credential folders hidden.
- An Atlassian site must be https, and redirects are refused so the token never follows one.

### Removed

- The classic interface and its Command Center, which the board, PA and Records replace.

## [0.1.0] - 2026-12-03

First public release: a Linux desktop workspace for Pi with ChatGPT and Claude subscription sign-in, project chats and runs in sandboxed Git checkouts, Developer, Student and Researcher desks, read-only integrations (GitHub, Slack, Jira, Gmail, Calendar, Linear), MCP connectors with per-call approval, workspace backups, and signed amd64 and arm64 Debian packages.

[0.2.0]: https://github.com/elroykanye/tiller/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/elroykanye/tiller/releases/tag/v0.1.0
