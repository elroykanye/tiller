# Tiller

Tiller is a local Linux desktop workspace for Pi. Use ChatGPT and Claude with your subscription sign-ins. Pi, Node.js, and the interface come bundled in the Rust executable.

- Open Git projects, work across chat tabs, and attach reviewed text, PDFs, and images.
- Start and steer runs in isolated checkouts. Review edits or apply them automatically after verification.
- Connect MCP servers from the desktop, choose tools per project, and approve calls from chat.

## Quick start

1. Install the [build prerequisites](docs/DEVELOPMENT.md#local-setup).
2. Run `./scripts/setup`, then launch **Tiller** from your app menu or run `./scripts/launch`.
3. Open **Connections** to sign in. Choose **Add project** to open a Git folder.

Claude uses the official Claude Code CLI. Tiller opens the browser when subscription or MCP sign-in requires it.

## Docs

- [User guide](docs/USER-GUIDE.md)
- [MCP connectors](docs/USER-GUIDE.md#use-mcp-connectors)
- [Development and repository layout](docs/DEVELOPMENT.md)
- [HTTP API](docs/API.md)
- [Product audit](docs/PRODUCT-AUDIT.md)
