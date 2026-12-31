# Tiller

Tiller is a Linux desktop app for [Pi](https://pi.dev), a coding agent. Open a Git project, ask a question about a file and check the answer against the source. When you ask for edits, you can inspect the diff and run your own checks in the project terminal.

[Download 0.2.1](https://github.com/elroykanye/tiller/releases/tag/v0.2.1) · [First project](docs/USER-GUIDE.md#your-first-project) · [Website](https://elroykanye.github.io/tiller/) · [All documentation](docs/README.md)

![The harbour project in Tiller with a quoted line from README.md and no file changes](docs/screenshots/harbour.png)

*The Ubuntu package running with a simulated reply. The [walkthrough](docs/USER-GUIDE.md#your-first-project) includes the file so you can try the same question with your model.*

## Install on Ubuntu 24.04

Run `dpkg --print-architecture`. Download the [amd64 package](https://github.com/elroykanye/tiller/releases/download/v0.2.1/tiller_0.2.1_amd64.deb) or the [arm64 package](https://github.com/elroykanye/tiller/releases/download/v0.2.1/tiller_0.2.1_arm64.deb) to match. [Verify the download](docs/INSTALL.md#verify-the-download), then run this from the folder containing the package.

```sh
sudo apt install "./tiller_0.2.1_$(dpkg --print-architecture).deb"
```

Pi and Node.js are bundled. You need a provider account or API key. For Claude, install the [Claude Code CLI](https://code.claude.com/docs/en/setup) as well. See [installation and rollback](docs/INSTALL.md) for details.

## Try a small project

1. Open **Settings → Accounts** and connect a provider.
2. [Create the harbour repository](docs/USER-GUIDE.md#your-first-project) and add it to Tiller. Start **New chat**, check the folder and select a model. The default **Full auto** mode allows edits and commands, so start with disposable files.
3. Ask “What time does the harbour open? Quote the line and leave the files alone.”
4. Open **Files → README.md** to compare the quote. Check **Changes** for edits. If the request fails, [inspect the attempt before retrying](docs/USER-GUIDE.md#stop-and-retry).

## When to use a team

A single chat is often enough to fix a typo. For a change to a parser, you might want one agent to implement the change and another to check how it handles empty input. [Set up a team](docs/USER-GUIDE.md#teams) with a manager and a lane for each job. Give the reviewer the exact revision to check and ask for the command, input and result. A lane finishing its work tells you very little about which cases it tried.

You can also connect [MCP servers and other tools](docs/USER-GUIDE.md#mcp-servers-and-connectors) and adjust context compaction in Settings.

## Project resources

- [User guide](docs/USER-GUIDE.md) and [troubleshooting](docs/USER-GUIDE.md#troubleshooting)
- [Development setup](docs/DEVELOPMENT.md), [contributing](CONTRIBUTING.md) and [maintainer handover](docs/HANDOVER.md)
- [Engine API](docs/API.md) and [teams API](docs/TEAMS-API.md)
- [Changelog](CHANGELOG.md), [report a bug](https://github.com/elroykanye/tiller/issues) or [report a vulnerability privately](SECURITY.md)

Tiller is a preview under the [MIT license](LICENSE). Bundled components have their own licenses.
