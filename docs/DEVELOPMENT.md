# Development

For a source build, start with [local setup](#local-setup). To run a packaged copy, use [Install](INSTALL.md). Contributors can jump to [tests](#tests), [packaging](#build-a-linux-package) or the [API guide](API.md).

## Repository layout

| Crate | Responsibility | Depends on (within this repo) |
| --- | --- | --- |
| `tiller-core` | Chat, project and run records, task intake, local JSON state | None |
| `tiller-native-sessions` | Reading and controlling Pi's own sessions | None |
| `tiller-providers` | Pi processes, provider sign-in and keys, scoped file tools, MCP sandboxing and response events | Native sessions |
| `tiller-teams` | Team commands, revisions and events (the teams contract) | None |
| `tiller-channel` | Local dated agent mailboxes compatible with the say/hear line protocol | None |
| `tiller-integrations` | Service clients, browser OAuth, Linux keyring storage and the update check | Channel |
| `tiller-connectors` | MCP server catalog, per-project tool grants and one-time approval records | Channel |
| `tiller-terminal` | Pseudoterminal sessions and retained shell output | None |
| `tiller-scheduler` | Durable local-time schedules for sessions | None |
| `tiller-background-tasks` | Permission-gated background commands with streamed output | None |
| `tiller-server` | In-process router and optional HTTP server, isolated Git checkouts, runs, teams and verification | All of the above |
| `tiller-desktop` | Linux desktop executable with the compiled UI and local runner | Server, providers, connectors, channel, native sessions |
| `web/` | Next.js, React and Mantine frontend source, exported and embedded in the desktop binary | Runner API |

Use the libraries directly or build a UI against the Rust server. The server runs independently of the web UI.

To reuse the MCP catalog and approval store in your own Rust backend, add this dependency and use `tiller_connectors::Catalog` and `tiller_connectors::Store`. Tiller's server wires the store to Pi's MCP client and the desktop approval UI.

```toml
[dependencies]
tiller-connectors = { git = "https://github.com/elroykanye/tiller", tag = "v0.2.1" }
```

## Local setup

Use Ubuntu 24.04 on x86-64 or ARM64 with Git, a C toolchain, pkg-config, GTK 3 and WebKitGTK 4.1 development libraries, tar, gzip and Rust with edition 2024 support. Use Node.js 22.19 or later with npm.

From the repository root, install the locked web dependencies and build the debug executable, then open a desktop window.

```sh
./scripts/setup
./scripts/launch
```

The launcher defaults to `runtime/` in the checkout. It sources `runtime/local.env` as shell code if present. Review that file before launching. A direct invocation of `target/debug/tiller` can use the installed profile if the checkout has no `runtime/` directory. For an isolated profile, set `WORKBENCH_RUNTIME` explicitly and use a disposable project. A different profile alone does not isolate your home directory or external accounts.

Linux x86-64 and ARM64 builds embed the pinned Pi 1.4.0 CLI and SDK, Node.js, and the Claude bridge. Tiller unpacks them into its private data directory the first time it runs. Provider runs also use Git and unprivileged Bubblewrap. Claude sign-in and runs use the official Claude Code CLI installed on the machine.

Rebuild in place with `./scripts/build-preview`. It serializes preview builds, reuses this checkout’s `target/`, and prunes old objects before a build when the directory reaches 8 GiB. Development and test profiles omit debug symbols and incremental caches. The local compiler guard samples the build directory every 15 seconds and stops new compiler invocations at 12 GiB. A build already in flight can exceed that threshold. Run `./scripts/prune-builds` between builds to clear generated objects and keep the desktop launch binaries.

The desktop window serves its embedded assets through a private WebKit scheme and dispatches API requests directly to Rust. The Next.js server and HTTP runner are optional tools for frontend development and third-party integrations. The desktop binary uses GTK 3 and WebKitGTK runtime libraries.

## Pi tools and permissions

The [Claude bridge](../crates/desktop/pi/claude-code-pi/src/index.ts) streams partial output, stages system instructions separately and excludes prior thinking blocks from replayed user messages. See the [0.2.0 investigation](investigations/SAFEGUARD-FLAG-2026-12-20.md) for the observed failure and limits of the reproduction.

| Pi 1.4.0 capability | Tiller integration |
| --- | --- |
| Agent turns, session JSONL, compaction, parallel and sequential tool execution | The managed chat uses the bundled Pi worker and displays its native events. The run scheduler is used by explicit runs. |
| RPC steering and follow-up | Busy managed chats use Pi's queues and events for delivery and pending counts. The writer stores stable receipts in Pi's transcript and adds the same ID to the consumed message. After owner loss, an interrupted instruction can be resumed explicitly in its original chat. |
| Foreground Bash output, deadlines and cancellation | The managed Bash tool uses Pi's tool definition and local execution callbacks with Tiller's restricted project view. |
| Native absolute file paths | In Project settings, Additional folders grants read access and optionally native edits or a read-only Bash mount. The Pi tool `project_roots` lists granted file paths and command mount paths. A worker receives only the supplemental folders and operations selected for its assignment. Grant changes apply to future tool calls. |
| Custom messages, steering and the settled-turn event | Tiller routes deliveries between existing chats and binds assignment authority to stored receipts. A verified result for an active human task can enter the Manager's run after a Pi tool batch finishes. The original human entry still authorizes tools. Ordinary mail and results for other tasks wait for settlement. A closing headless writer stops accepting mail, and Tiller checks for unread deliveries after a clean exit. |
| Process output and Bash cancellation | Tiller's background task handle supplies individual ownership, completion, and stop control. Pi's Bash abort operates at session scope. |

Read access outside a project follows the [file policy](../SECURITY.md#what-pi-can-read). Removing a folder grant can restrict edits or shell access while an ordinary file there remains readable.

Additional folders must use a supported working filesystem and a canonical path. Tiller binds each grant to the folder's device and inode, rejects descendant mount crossings, and ignores any grant whose folder was replaced. Moving a project's main folder clears its grants. Workspace backups carry no additional folder grants.

Managed project chats use Pi's Bash tool for foreground checks. Its execution adapter uses the same filtered Bubblewrap project mount as Tiller verification. The project view is read-only and commands have a fresh `/tmp` and no network. The bundled Node and npm can install local packages offline into the chat's writable dependency cache. Later commands in that chat can use those packages and its Cargo build cache. Pi handles streaming output, exit status, optional command deadlines, and cancellation. File edits use Pi's file tools under the session's selected approval mode. Background work uses Tiller's independently stoppable process handles.

When the user authorizes an npm install, `prepare_npm_dependencies` reads the selected project or command-granted folder's version 2 or 3 `package-lock.json`. It downloads public npm registry archives without credentials or redirects, verifies their SHA-512 integrity, and returns an offline Bash install command. Only archives prepared for that folder's current lockfile are mounted into Bash. Each folder has its own installed modules. The returned `npm ci` command leaves lockfile edits and lifecycle scripts under the chat's ordinary tool permissions.

`git_inspect` provides local status, working and staged diffs, and recent commit subjects. It filters private paths from the output, including paths tracked by Git. Raw Git objects stay outside ordinary Bash and are available only to the scoped Git helper. Linked worktree inspection requires command access to its source repository on the same filesystem.

In a human task with direct edit permissions, `git_stage` stages the listed files and deletions in the real index. `git_commit` uses the staged snapshot and requires that its changed paths match the selected paths exactly. It uses the author supplied by the user and updates the selected local branch only if its tip still matches the snapshot. These writes support standard SHA-1 repositories, and commits require a named branch. Repository hooks and working-tree filters do not run. An additional folder requires both edit and command grants.

A Manager assigning an existing same-folder lane can include `sandbox_checks` when the human authorized checks. The grant applies only to that assignment's Pi Bash tool and expires with the assignment. Tiller also checks that the Manager's current tool profile still permits Bash. Delegated edits still use the edit approval flow.

After an assigned lane settles, its result can carry the assignment receipt back to the Manager. `review_assignment` sends the original request and worker report to an existing reviewer in the same project. The review request carries no new file or command permissions. `return_assignment` accepts a worker result or its bound review and sends correction feedback to the original worker under the original task ID, root, scope, and expiry. The Manager can return each worker result once. A retry with the same feedback reuses the delivery. Returned work checks the original grant again before authorizing edits or local checks. A turn that ends in an error, is stopped, or records a permission denial does not create a correction grant.

## Provider and profile settings

For routine use, open **Settings → Accounts**. ChatGPT uses Pi’s OAuth flow. Claude uses Claude Code’s subscription sign-in via the pinned `claude-code-pi` extension. The runner passes an environment allowlist to providers that excludes API keys and billing overrides.

| Setting | Purpose |
| --- | --- |
| `WORKBENCH_CLAUDE` | Path to the official Claude Code binary |
| `WORKBENCH_CLAUDE_BRIDGE` | Path to an independently installed extension entry for the standalone HTTP runner |
| `WORKBENCH_GPT_MODEL` and `WORKBENCH_CLAUDE_MODEL` | Provider model IDs, defaulting to `gpt-6-sol` and `haiku` |
| `WORKBENCH_PI_SDK` | Installed Pi SDK used by the standalone HTTP runner |
| `WORKBENCH_RUNTIME` | Overrides the desktop data directory. A binary in the checkout uses the existing `runtime/`. An installed copy defaults to `$XDG_DATA_HOME/tiller` or `~/.local/share/tiller`. |
| `WORKBENCH_ROOT` | Standalone server only. The server uses the `runtime/` subdirectory under this root, defaulting to the checkout root. |
| `WORKBENCH_UI_ORIGIN` | Accepted browser origin for writes to the optional HTTP server, defaulting to `http://127.0.0.1:8790` |

Pi and Claude Code own their credentials. Subscription authorization can open the system browser when a provider needs it. For standalone HTTP use, install Pi and set a Claude bridge path separately.

For a native accessibility layout check, run the desktop smoke test with `TILLER_NATIVE_ZOOM_125=1` along with `TILLER_NATIVE_SMOKE=1` through `scripts/check-native-smoke` on its private Xvfb display. This sets the embedded WebKit view to 125% zoom.

## Build a Linux package

The default desktop build uses Tauri. The legacy Linux walkthroughs select the legacy shell explicitly; their results do not verify Tauri. Windows and macOS builds still require testing on those operating systems.

The macOS interactive terminal uses a portable PTY. Its shared adapter has been exercised on Linux, not macOS; its macOS current-directory lookup and termination of detached or background jobs still need testing on a Mac. Agent project commands still require a macOS isolation backend and are not enabled by this terminal work.

Agent command isolation must also hide private files reached through links and keep the project view read-only. The Linux implementation excludes hard-linked files as well as protected names and symlinks. When evaluating a shared backend, do not assume its default policy provides those properties: the published `@anthropic-ai/sandbox-runtime` 0.0.84 describes reads as allowed by default, notes limits around macOS hard links, and requires Windows account and network-filter setup. It is not integrated or qualified for Tiller. Any replacement needs platform-specific tests of these boundaries on the actual operating system, including aliases, links, writes, network and cancellation. See the [sandbox runtime documentation](https://github.com/anthropics/sandbox-runtime#readme).

On Ubuntu 24.04, also install `binutils`, `dpkg-dev`, and `desktop-file-utils`. Set `TILLER_BUILD_ID` to the source commit and build with `cargo build --locked --release -p tiller-desktop`. With the same Rust toolchain, run `scripts/package-deb` to write the native architecture's package to `dist/`. Run `scripts/check-deb dist/tiller_VERSION_ARCH.deb` to exercise installation, upgrade, and rollback in a temporary root. To test startup, set `TILLER_DEB_SMOKE=1` and run the check with `xvfb-run -a dbus-run-session --`.

The package includes `/usr/share/doc/tiller/copyright`. To preview it, run `node scripts/dependency-notices.mjs` after building the locked desktop dependencies. The report uses the Rust dependency graph and installed npm lockfile entries. Package assembly reads the Pi inventory directly from the executable’s embedded archive. Known compiler and image optimization packages are excluded from the browser inventory. For upstream notices missing from an archive, `packaging/third-party/index.json` records the exact package version and source. Entries with only a published license declaration are described explicitly.

### Dependency notice investigations

`client-only@0.0.1` enters the build through Next.js 16.4.6 and styled-jsx 5.1.6. Its default entry point is empty. In a clean production export, no browser file contained the server-only error from the npm archive. In a second export with `productionBrowserSourceMaps: true`, none of the 128 browser JavaScript maps named the npm package or the copy vendored by Next.js. Every mapped JavaScript file referenced a map present in the export. The four JavaScript files without a map link were three generated Next.js manifests and a byte-identical copy of Next.js's `polyfill-nomodule.js`. Recheck after updating Next.js or changing the export configuration. [React server module conventions](https://github.com/reactjs/rfcs/blob/main/text/0227-server-module-conventions.md) · [Next.js production browser source maps](https://nextjs.org/docs/pages/api-reference/config/next-config-js/productionBrowserSourceMaps)

`proxy-agent-negotiate@1.1.0` is in the bundled Pi archive through the HTTP and HTTPS proxy agents. Its npm attestation gives the exact source commit, and the manifest declares MIT. Neither the published archive nor that release's package or repository root has the full notice. Upgrading to Pi AI 1.7.0 still resolves the same proxy agents. The HTTPS proxy agent's 9.1.0 release also fixes a socket race, so dropping to 9.0.0 would lose that fix. [Upstream notice request](https://github.com/TooTallNate/proxy-agents/issues/479) · [HTTPS proxy agent changelog](https://github.com/TooTallNate/proxy-agents/blob/b7e5f7ccce1a3ac5b339cc4c587974e8989cbc16/packages/https-proxy-agent/CHANGELOG.md)

For a signed release package, build from a clean commit with `TILLER_BUILD_ID=$(git rev-parse HEAD)` and set `TILLER_RELEASE_TAG` to the matching version when running `scripts/package-deb`. The script checks the binary's build ID and signs the package automatically. Without the tag it produces an explicitly unsigned local test package. The signing key is held in the dedicated local GnuPG home; its passphrase is stored in the system keyring, which must be unlocked. Keep an offline backup of both the private signing key and its passphrase before publishing.

The public key is [packaging/release-signing-key.asc](../packaging/release-signing-key.asc), fingerprint `36E3 FB85 DA10 24B4 67BE CD2E 6276 64F2 9765 E7D7`. Verify a package and its detached `.asc` signature with an independently obtained copy of that key. This signature establishes that the holder of the Tiller release key signed those bytes; it is not a GitHub build attestation. There is no automated release workflow in this checkout. [Installation and verification for the existing release](INSTALL.md)

For example, with the package and signature in the current directory:

```sh
verify_home=$(mktemp -d)
gpg --homedir "$verify_home" --import packaging/release-signing-key.asc
gpg --homedir "$verify_home" --fingerprint
gpg --homedir "$verify_home" --verify tiller_0.3.0_amd64.deb.asc tiller_0.3.0_amd64.deb
```

Check that the fingerprint matches the one above from a trusted copy of the source. Do not treat a key downloaded alongside an untrusted package as independent proof of identity.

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

## Tests

Several tests load the bundled Pi dependencies directly. A fresh checkout needs the archive from the debug executable built by `./scripts/setup`. In a clean checkout with no existing `crates/desktop/pi/node_modules`, follow the same extraction pattern as CI. Keep the extracted directory until the suites finish.

```sh
(
  set -eu
  modules=crates/desktop/pi/node_modules
  bundle=$(mktemp -d)
  printf 'Extracting Pi into %s\n' "$bundle"
  target/debug/tiller --print-pi-archive > "$bundle/pi.tar.gz"
  tar -xzf "$bundle/pi.tar.gz" -C "$bundle"
  ln -sT "$bundle/node_modules" "$modules"
  trap 'if [ "$(readlink "$modules")" = "$bundle/node_modules" ]; then unlink "$modules"; fi' EXIT
  export WORKBENCH_CLAUDE="$PWD/tests/fixtures/claude-signed-in"
  cargo test --locked --workspace
  node --test tests/*.test.mjs
)
```

The fixture answers a Claude sign-in status check. It does not establish a live subscription. If the link already exists, inspect its owner and target before proceeding. The subshell removes only the link it created. Remove the extracted temporary bundle after use.

| Command | What it covers |
| --- | --- |
| `npm run check --prefix web` | TypeScript for the interface |
| `npm test --prefix web` | Full interface suite |
| `cargo test --locked --workspace` | Every Rust crate |
| `node --test tests/*.test.mjs` | Guard, sandbox and provider-key tests, including real Bubblewrap runs |
| `scripts/check-native-smoke` | Legacy-shell walkthrough on its own Xvfb, with a throwaway HOME, D-Bus session and keyring (`XVFB=/path/to/Xvfb`; this does not test the Tauri shell) |
| `scripts/check-native-tour` | Legacy-shell screen tour with frames and a report; requires ffmpeg and a separately supplied prototype via `PROTOTYPE`. This does not test the Tauri shell |

Native checks refuse display `:0` and run on a private X display, so they never touch your own screen.

## Release a version

See [Cut a release](HANDOVER.md#cut-a-release) in the maintainer handover.
