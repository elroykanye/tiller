# Development

## Repository layout

| Component | Responsibility | Dependencies within this repo |
| --- | --- | --- |
| `tiller-core` | Chat, project, and run records, task intake, local JSON state | None |
| `tiller-providers` | Pi processes, provider sign-in, scoped file tools, and response events | None |
| `tiller-integrations` | Read-only service clients, browser OAuth, and Linux keyring storage | None |
| `tiller-connectors` | MCP server catalog, per-project tool grants, and one-time approval records | None |
| `tiller-terminal` | Pseudoterminal sessions and retained shell output | None |
| `tiller-server` | In-process router and optional HTTP server, isolated Git checkouts, run lifecycle, and verification | Core, providers, integrations, connectors, and terminal |
| `tiller-desktop` | Linux desktop executable with the compiled UI and local runner | Server |
| `web/` | Next.js and TypeScript frontend source | Runner API |

Use the libraries directly or build a UI against the Rust server. The server runs independently of the web UI.

To reuse the MCP catalog and approval store in your own Rust backend, add this dependency and use `tiller_connectors::Catalog` and `tiller_connectors::Store`. Tiller's server wires the store to Pi's MCP client and the desktop approval UI.

```toml
[dependencies]
tiller-connectors = { git = "https://github.com/elroykanye/tiller", tag = "v0.1.0" }
```

## Local setup

For a source build, install GTK 3 and WebKitGTK 4.1 development libraries, Node.js 22.19 or later, Rust, tar, and gzip. Run `./scripts/setup` to build `target/debug/tiller`. Run `./scripts/launch` to open Tiller. Linux x86-64 and ARM64 builds embed the pinned Pi 1.4.0 CLI and SDK, Node.js, and the Claude bridge. Tiller unpacks them into its private data directory the first time it runs. Provider runs also use Git and unprivileged Bubblewrap. Claude sign-in and runs use the official Claude Code CLI installed on the machine.

The desktop window serves its embedded assets through a private WebKit scheme and dispatches API requests directly to Rust. The Next.js server and HTTP runner are optional tools for frontend development and third-party integrations. The desktop binary uses GTK 3 and WebKitGTK runtime libraries.

For routine use, open **Connections**. ChatGPT uses Pi’s OAuth flow. Claude uses Claude Code’s subscription sign-in via the pinned `claude-code-pi` extension. The runner passes an environment allowlist to providers that excludes API keys and billing overrides.

| Setting | Purpose |
| --- | --- |
| `WORKBENCH_CLAUDE` | Path to the official Claude Code binary |
| `WORKBENCH_CLAUDE_BRIDGE` | Path to an independently installed extension entry for the standalone HTTP runner |
| `WORKBENCH_GPT_MODEL` and `WORKBENCH_CLAUDE_MODEL` | Provider model IDs, defaulting to `gpt-6-sol` and `haiku` |
| `WORKBENCH_PI_SDK` | Installed Pi SDK used by the standalone HTTP runner |
| `WORKBENCH_RUNTIME` | Overrides the desktop data directory. A binary in the checkout uses the existing `runtime/`. An installed copy defaults to `$XDG_DATA_HOME/tiller` or `~/.local/share/tiller`. |
| `WORKBENCH_UI_ORIGIN` | Accepted browser origin for writes to the optional HTTP server, defaulting to `http://127.0.0.1:8790` |

Pi and Claude Code own their credentials. Subscription authorization can open the system browser when a provider needs it. For standalone HTTP use, install Pi and set a Claude bridge path separately.

For a native accessibility layout check, run the desktop smoke test with `TILLER_NATIVE_ZOOM_125=1` along with `TILLER_NATIVE_SMOKE=1` in a graphical session or under Xvfb. This sets the embedded WebKit view to 125% zoom.

## Build a Linux package

On Ubuntu 24.04, also install `binutils`, `dpkg-dev`, and `desktop-file-utils`. Set `TILLER_BUILD_ID` to the source commit and build with `cargo build --locked --release -p tiller-desktop`. With the same Rust toolchain, run `scripts/package-deb` to write the native architecture's package to `dist/`. Run `scripts/check-deb dist/tiller_VERSION_ARCH.deb` to exercise installation, upgrade, and rollback in a temporary root. To test startup, set `TILLER_DEB_SMOKE=1` and run the check with `xvfb-run -a dbus-run-session --`.

The package includes `/usr/share/doc/tiller/copyright`. To preview it, run `node scripts/dependency-notices.mjs` after building the locked desktop dependencies. The report uses the Rust dependency graph and installed npm lockfile entries. Package assembly reads the Pi inventory directly from the executable’s embedded archive. Known compiler and image optimization packages are excluded from the browser inventory. For upstream notices missing from an archive, `packaging/third-party/index.json` records the exact package version and source. Entries with only a published license declaration are described explicitly.

`client-only@0.0.1` enters the build through Next.js 16.4.6 and styled-jsx 5.1.6. Its default entry point is empty. In a clean production export, no browser file contained the server-only error from the npm archive. In a second export with `productionBrowserSourceMaps: true`, none of the 128 browser JavaScript maps named the npm package or the copy vendored by Next.js. Every mapped JavaScript file referenced a map present in the export. The four JavaScript files without a map link were three generated Next.js manifests and a byte-identical copy of Next.js's `polyfill-nomodule.js`. Recheck after updating Next.js or changing the export configuration. [React server module conventions](https://github.com/reactjs/rfcs/blob/main/text/0227-server-module-conventions.md) · [Next.js production browser source maps](https://nextjs.org/docs/pages/api-reference/config/next-config-js/productionBrowserSourceMaps)

`proxy-agent-negotiate@1.1.0` is in the bundled Pi archive through the HTTP and HTTPS proxy agents. Its npm attestation gives the exact source commit, and the manifest declares MIT. Neither the published archive nor that release's package or repository root has the full notice. Upgrading to Pi AI 1.7.0 still resolves the same proxy agents. The HTTPS proxy agent's 9.1.0 release also fixes a socket race, so dropping to 9.0.0 would lose that fix. [Upstream notice request](https://github.com/TooTallNate/proxy-agents/issues/479) · [HTTPS proxy agent changelog](https://github.com/TooTallNate/proxy-agents/blob/b7e5f7ccce1a3ac5b339cc4c587974e8989cbc16/packages/https-proxy-agent/CHANGELOG.md)

The **Linux packages** GitHub workflow builds and attests amd64 and arm64 artifacts on demand. A tag such as `v0.1.0` must match the binary's stable version. A tag build verifies both attestations and stages a GitHub release for review. [Installation and verification](INSTALL.md)

## OAuth setup for distributors

Run `scripts/check-integration-keyring` with GNOME Keyring and D-Bus installed to test browser callback exchange, refresh, restart, and disconnect in two isolated desktop sessions.

Register these applications once for a Tiller distribution. Tiller keeps browser OAuth credentials in the default Linux Secret Service keyring, scoped to the Tiller profile, service, and OAuth registration. A locked or missing keyring allows a session-only sign-in. Tiller stores pending disconnects in the profile so a locked keyring cannot restore an account you disconnected. Keep confidential application secrets outside source control and the executable. For local development, the launcher reads environment variables from the private `runtime/local.env`.

| Service | Configuration | Registered callback |
| --- | --- | --- |
| Slack | `TILLER_SLACK_CLIENT_ID`. Enable PKCE and Slack user scopes for channel reads and history. | `http://localhost:48171/oauth/callback` |
| Jira Cloud | `TILLER_ATLASSIAN_CLIENT_ID` and `TILLER_ATLASSIAN_CLIENT_SECRET`. Enable the Jira classic read scopes and 3LO. | `http://localhost:48172/oauth/callback` |
| Gmail and Calendar | `TILLER_GOOGLE_CLIENT_ID` and, if required, `TILLER_GOOGLE_CLIENT_SECRET` from a Google Desktop OAuth client. Enable each corresponding API and configure consent. | Loopback IPv4 on a dynamically selected port |
| Linear | `TILLER_LINEAR_CLIENT_ID` with the authorization-code grant and read access. | `http://localhost:48173/oauth/callback` |
| GitHub App | `TILLER_GITHUB_CLIENT_ID` and `TILLER_GITHUB_CLIENT_SECRET`. Install a GitHub App with read-only permissions for the relevant repositories. | `http://localhost:48174/oauth/callback` |
