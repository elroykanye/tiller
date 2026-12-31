# Tiller

Tiller is a Linux desktop app for working with [Pi](https://pi.dev). Open a project, choose a model and work in a chat. You can review changes, use a terminal, connect tools and, when a job needs more than one agent, set up a team.

![Tiller's chat screen](docs/screenshots/home.png)

[Download Tiller](https://github.com/elroykanye/tiller/releases/latest) · [User guide](docs/USER-GUIDE.md) · [Website](https://elroykanye.github.io/tiller/)

## Getting started

Tiller provides Debian packages for Ubuntu 24.04 on amd64 and arm64. Download the package for your machine from the [latest release](https://github.com/elroykanye/tiller/releases/latest), then install it from your downloads folder. For example:

```sh
sudo apt install ./tiller_0.2.1_amd64.deb
```

Open Tiller, go to **Settings → Accounts**, and sign in or add a provider key. Then choose a project folder and start a chat. Pi and Node.js are included; using Claude also requires the [Claude Code CLI](https://code.claude.com/docs/en/setup).

For package verification, upgrades and rollbacks, see the [installation guide](docs/INSTALL.md).

## Working in Tiller

- **Chats** give an agent a project and a mode. Watch its work as it happens, stop a reply, and review changes in a diff.
- **Teams** bring a manager and lanes together on a board. Each lane has its own session and model. You choose which decisions need your approval.
- **Tools** include project files, a terminal, MCP servers and connectors. Settings let you control what a project can use.
- **Context and usage** show information from a session. Pi can compact older context as conversations grow.

Start with the [user guide](docs/USER-GUIDE.md) for the details. Tiller is still a preview; if something doesn't work, please [open an issue](https://github.com/elroykanye/tiller/issues).

## Documentation

- [Install and verify a package](docs/INSTALL.md)
- [Use Tiller](docs/USER-GUIDE.md)
- [Build from source](docs/DEVELOPMENT.md)
- [Contribute](CONTRIBUTING.md) or [report a security issue](SECURITY.md)
- [Read the changelog](CHANGELOG.md)
- [API](docs/API.md) and [teams API](docs/TEAMS-API.md)

## License

Tiller is available under the [MIT License](LICENSE). Bundled software has its own licenses, listed in the package at `/usr/share/doc/tiller/copyright`.
