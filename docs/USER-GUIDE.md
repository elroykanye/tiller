# Tiller user guide

This guide covers Tiller 0.2. It follows the app from the first screen to teams, tool servers and Settings.

- [The chats home](#the-chats-home)
- [Chats](#chats)
- [Projects and tasks](#projects-and-tasks)
- [Teams](#teams)
- [PA, your personal assistant](#pa-your-personal-assistant)
- [Decisions and notifications](#decisions-and-notifications)
- [MCP servers and connectors](#mcp-servers-and-connectors)
- [Settings](#settings)
- [Back up a workspace](#back-up-a-workspace)
- [Keyboard](#keyboard)

## The chats home

Tiller opens on the chats home. Type what you want and press **Enter** to start a chat. Under the composer you choose:

- **The folder.** A project starts the chat inside that Git folder. **No folder** starts a plain chat with no project files.
- **The model.** Any model from Pi's catalog: your ChatGPT or Claude subscription, or a provider you added a key for. **Pi default** uses the model Pi is set to for that provider.
- **The mode.** **Full auto** lets the agent edit and run without asking. **Edit auto** applies file edits without asking and asks before other actions. **Plan** proposes a plan first and changes nothing until you approve it. **Shift Tab** cycles the mode, and the mode chip changes it on an open chat.

**Run options** holds the less common choices for a new chat or task. **Recent chats** lists the chats you opened last.

![The chats home](screenshots/home.png)

The left sidebar lists every task. Group it by **Status**, **Project** or **Lane**. Status groups are **Needs you**, **Running**, **Ready to review**, **Blocked**, **Queued**, **Paused**, **Stopped**, **Backlog** and **Done**. Press **Ctrl 1** to **Ctrl 9** to jump to a task.

## Chats

A chat shows the agent's reply as it streams, including its thinking and every tool step. Steps fold away once the turn ends. Open one to see what the agent ran and what came back.

- **Send.** **Enter** sends. **Shift Enter** starts a new line. **Alt Enter** queues a follow-up while the agent is still working.
- **Stop.** **Esc** stops the agent. If a reply stalls, **Retry** asks for it again.
- **Change the model.** The model chip in the composer row switches an open chat to another model. Tiller remembers the choice across restarts. If the chat's model is not offered right now (for example, its account is signed out), the chip says **not available now** and keeps naming it, so you never send on a model you did not pick. A message sent while a change is still saving waits for it.
- **Rename.** **Rename chat** beside the title edits it in place. **Enter** saves and **Esc** keeps the old name. New chats get a short title of their own instead of their first message.

Tiller keeps typed drafts across sends, project switches and restarts. Pasted secrets are kept out of chat titles, and keys found in messages and tool output are hidden on screen.

## Projects and tasks

Choose **Add project** from the project menu in the title bar to open a Git folder. The agent works in a sandboxed view of the project: the project is read-only to commands, each command gets a fresh `/tmp` and no network, and file edits go through Pi's edit tools under the chat's mode.

A project task has these views:

- **Chat.** The conversation.
- **Changes.** The edits the agent made, as a diff. Click a line to leave a comment, then send the comments to the agent as one message.
- **Code.** An editor with the project's file tree. Open it with **Ctrl \\**. Selected text can be sent to the active task.

The activity rail on the right opens side panels:

| Panel | What it shows |
| --- | --- |
| Files | The project tree, with Git status letters |
| Search | Search file names and contents |
| Changes | Changed files across the project |
| Comments | Your line comments on the task's changes |
| History | The Pi session history |
| Terminal | A real shell in the project folder |
| Context | What the model received, and how full its context is |
| Usage | Token usage per session |
| Preview | A local development server page, sandboxed |
| Records | The activity ledger, decisions, handovers and rules for the project |

Pi can read files and list folders anywhere on your computer, like Claude Code, except places that hold secrets: SSH and GPG keys, cloud and GitHub sign-ins, keyrings, browser profiles, `.env` and key files, Tiller's own data, and `/proc`, `/sys`, `/dev` and `/run`. A search outside the project must name a file, not a folder. Reading never changes anything.

Editing and running commands stay inside the project. **Settings → Project overrides** can grant Pi folders outside the project. Each folder has **Read**, **Edit** and **Run** switches, and all three start off. Turning a folder off takes away editing and running there; Pi can still read it like any other folder.

## Teams

A team is a **manager** plus one or more **lanes**. The manager plans, hands out work, answers the lanes and comes to you for what you keep. Each lane is its own Pi session, with its own model, Git worktree and permissions.

### Create a team

Open **Board → New team**. The wizard has five steps:

1. **Start from.** Pick a starter: **Manager and two lanes**, **Builder and reviewer**, or **Start empty**. **Start now** creates the team as it is. **Next** lets you change it first.
2. **Manager.** The team name, the manager's model, where the work comes from (what you tell it in chat, a Jira query, a goal in words, or tasks you pick), and its standing jobs. Standing jobs include checking every lane each hour, giving an idle lane its next task, a morning summary, and writing a handover before a stop.
3. **Lanes.** For each lane: its name, what it owns, its model (or **Opposite vendor**, for a reviewer on another provider), where it runs (a Git worktree) and its permissions.
4. **Who decides.** For each kind of action, choose **Manager**, **Ask me** or **Never**. Merging a pull request, writing to shared stores or live infrastructure, messaging a person and making product decisions default to **Ask me**.
5. **Limits.** A daily token budget for the team, what happens when it runs out (pause and ask you, or move lanes to a smaller model), and whether the manager must propose a plan you approve first.

If something is missing, such as a lane with no model, the wizard takes you back to that step and says what to fix. The message goes away as soon as it is fixed.

![New team wizard](screenshots/new-team.png)

![The lanes step](screenshots/team-lanes.png)

### The board

The board shows the manager and one column per lane. A lane shows its state (running, needs you, queued, paused, stopped), its model, its worktree and its share of the budget. The manager column shows what needs you, the backlog and the standing jobs.

Use **Add lane**, **Team settings**, **Pause all**, **Hand over** and **Stop** from the board header. Each lane has pause, settings and more buttons.

![The team board](screenshots/board.png)

### The team channel

Below the board, the team channel carries the conversation between you, the manager and the lanes. Type to message the manager, or start with **@Build** (any lane's name) to message a lane directly. **Shift Enter** adds a new line. The manager's lane proposals appear as cards and change nothing until you click them.

### Safety rails

A lane's completed work goes to an independent review before it is accepted. Merges always need an explicit approval. Budgets are enforced at each Pi request, and a team pauses when it reaches its budget unless you allowed a smaller-model fallback.

## PA, your personal assistant

**PA** in the title bar opens your main chat in the side panel. PA sees every team across projects, answers questions about them, and passes recommendations to the managers you have granted it. PA's recommendations to a team need your approval.

## Decisions and notifications

When an agent needs you, Tiller shows a decision card: who is asking, what it proposes and what it tried, with two to four choices. Decisions also appear under **Needs you**, as a badge in the title bar, and as desktop alerts.

**Settings → Phone access** pairs a phone browser on your private tailnet, so you can read and reply to chats and answer decisions away from your desk. Tiller uses this computer's Tailscale.

**Settings → Operations** stops everything at once, pauses new work for a while, and sets quiet hours for notifications.

## MCP servers and connectors

Open **Settings → MCP servers**.

- **Ready servers** are set up the way their makers publish them (for example Slack, GitHub, and Jira and Confluence). Turn one on, sign in, then choose which tools each project may use.
- **Add server** adds your own: a remote HTTP endpoint, or a local command such as `python3 ~/server.py`.
- **Inspect** starts a server once and lists its tools, or says that it could not start.
- **Add variable** gives a server an environment variable. Values you mark secret are kept in the system keyring.

A tool call shows its exact arguments in the chat, and you choose **Allow once** or **Deny**. **Show approval history** lists past decisions.

Local servers run in a Bubblewrap sandbox with read-only system files, private writable storage and network access. The sandbox hides Tiller's state, your credential folders (such as `~/.ssh`, `~/.config` and Pi's and Claude's folders) and every file the server was not given. Add only local servers you trust.

In 0.2.0 the sandbox gives a local server its program but not script files named in its command, so a server started as `python3 ~/server.py` does not start. Package servers started with `npx` or `uvx` work. Support for script files is being reviewed for the next release.

**Settings → Connectors** holds accounts, your own script connectors, their keys and your ticket board.

## Settings

Open **Settings** with **Ctrl ,**. Search finds a setting by name or keyword.

| Group | Sections |
| --- | --- |
| Models and access | **Models** (the models you can use and the defaults), **Accounts** (ChatGPT and Claude sign-in, and API keys for every other provider), **Permissions**, **Phone access** |
| Running Pi | **Pi launch** (what Pi loads), **Compaction and retries**, **Project overrides** (one project's Pi settings and outside folders), **Diagnostics** (what is running, the app's commit, and a report to attach to a bug) |
| Extensions | **Project resources** (rules, skills, prompts and tools Pi found), **Packages**, **MCP servers**, **Connectors** |
| Automation | **Harness** (the instructions Tiller gives managers, lanes and reviewers), **Operations**, **Background tasks**, **Schedules** |
| Workspace | **Appearance**, **Keyboard**, **Gaming mode** (throttling heavy local work comes in a later version), **Workspace backup** |

Provider keys are kept in the system keyring and handed to Pi in memory. They never go into an environment variable, a command line or a file. See the [security policy](../SECURITY.md#provider-keys-what-is-protected-and-what-is-not) for the limits.

### Stay signed in

Sign-ins and keys use the default Linux system keyring. When it is unlocked, they survive restarts. When it is locked or missing, Tiller says which keys it is holding back, and you can still sign in for the current session.

## Back up a workspace

**Settings → Workspace backup** exports your projects, chats and runs to one JSON file, and imports one back. Pi history, notebooks, schedules, connector settings, folder grants and project files are not included. The file can contain sensitive conversation text, so keep it private. An import adds copies beside your current workspace and matches projects that are already registered.

## Keyboard

| Keys | Action |
| --- | --- |
| Ctrl K | Search files, tasks and commands |
| Ctrl N | New chat |
| Ctrl , | Settings |
| Ctrl \\ | Code view |
| Ctrl 1–9 | Jump to a task |
| Enter | Send the message you are typing |
| Shift Enter | New line |
| Alt Enter | Queue a follow-up |
| Shift Tab | Change the permission mode |
| Esc | Stop the agent, or close |

The **Student** and **Researcher** desks, in the desk switcher in the title bar, add study and research tools on the same projects.
