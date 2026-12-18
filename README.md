# Tiller

Tiller is a Linux desktop app for working with AI coding agents. It runs [Pi](https://pi.dev) for you. You chat with ChatGPT, Claude or any provider Pi supports, point it at your Git projects, and let a small team of agents (a manager plus lanes) split up the work while you keep every decision that matters.

![Tiller's chats home](docs/screenshots/home.png)

**Website:** <https://elroykanye.github.io/tiller/> · **Download:** [latest release](https://github.com/elroykanye/tiller/releases/latest) · **License:** [MIT](LICENSE)

## What you can do with it

- **Chat with any model.** Sign in with a ChatGPT or Claude subscription, or add an API key for DeepSeek, GLM, Kimi, Gemini, Grok, OpenRouter and the other providers Pi knows. Pick a model per chat and switch it mid-conversation.
- **Work on your projects.** Open a Git folder and the agent reads, edits and runs checks inside a sandboxed view of it. You see every tool step live, review the changes as a diff, and leave line comments.
- **Run a team.** Create a team with a manager and lanes (for example a builder and an independent reviewer), each with its own model, Git worktree and permissions. The board shows who is doing what, what is queued, and what needs you.
- **Decide what is yours to decide.** For each kind of action (pushing, merging, writing to live systems, messaging people) you choose whether the manager may do it, must ask you, or may never do it. Decisions arrive as cards, desktop alerts and, if you like, on your phone.
- **Connect tools.** Add MCP servers, remote or local. Local ones run in a Bubblewrap sandbox. Their keys stay in the system keyring, and you approve tool calls per project.
- **Keep oversight.** PA, your personal assistant chat, sees every team across projects. Records keep an activity ledger, decisions and handovers beside each project.

## Install

Tiller ships as `.deb` packages for Ubuntu 24.04 on amd64 and arm64. Pi, Node.js and the interface come with the app. Claude needs the official Claude Code CLI on your machine.

```sh
sudo apt install ./tiller_0.2.0_amd64.deb
```

Every package carries signed build provenance. See [Install Tiller on Linux](docs/INSTALL.md) for verification, upgrades and rollbacks, or [Development](docs/DEVELOPMENT.md#local-setup) to build from source.

## Quick start

1. Open **Tiller**. It opens on the chats home.
2. Press **Ctrl ,** for Settings, open **Accounts**, and sign in to ChatGPT or Claude, or add a provider key.
3. Choose **Add project** from the project menu and pick a Git folder.
4. Type what you want and press **Enter**. **Shift Enter** starts a new line.
5. When you want more than one agent, open **Board → New team**.

The [user guide](docs/USER-GUIDE.md) walks through every screen.

## Documentation

| Document | For |
| --- | --- |
| [User guide](docs/USER-GUIDE.md) | Using Tiller: chats, projects, teams, PA, MCP servers, Settings |
| [Install](docs/INSTALL.md) | Installing, verifying, upgrading and rolling back |
| [Development](docs/DEVELOPMENT.md) | Building from source, the crate layout, packaging |
| [Contributing](CONTRIBUTING.md) | How to propose a change |
| [Security policy](SECURITY.md) | Reporting a vulnerability, and what Tiller protects |
| [Changelog](CHANGELOG.md) | What changed in each release |
| [Maintainer handover](docs/HANDOVER.md) | Project state, open work and how to cut a release |
| [Teams API](docs/TEAMS-API.md) · [API](docs/API.md) | The engine's routes, for building against the Rust server |

## Status

Tiller 0.2.0 is a preview for people comfortable with Linux and AI coding agents. Expect rough edges. Open work is listed in the [maintainer handover](docs/HANDOVER.md#open-work).

## License

Tiller is released under the [MIT License](LICENSE). Bundled third-party software keeps its own licenses. The installed package lists them in `/usr/share/doc/tiller/copyright`.
