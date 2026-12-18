# Maintainer handover

Written on 18 December 2026, when the 0.2 work moved to `main` and 0.2.0 was released. This is the page to read first if you are picking Tiller up.

## Where things stand

- **`main`** is Tiller 0.2.0: the chats home, teams, the board, PA, the rebuilt Settings and every provider's models. It was fast-forwarded from `feature/tiller-0.2-ui`, which held the 0.2 work (about 600 commits since `v0.1.0`).
- **Release:** `v0.2.0`, built by the **Linux packages** workflow as signed amd64 and arm64 `.deb` packages. `v0.1.0` is the previous release.
- **Website:** GitHub Pages serves `site/` (with `docs/screenshots/`) through the **Pages** workflow on every push to `main`.
- **CI:** the **CI** workflow runs on pushes to `main` and on pull requests. It covers formatting, TypeScript, every Rust crate, the guard tests, the keyring OAuth check, a Bubblewrap probe and the native desktop smoke test.

## Branches

| Branch | State |
| --- | --- |
| `main` | Released 0.2.0. Merge here through pull requests. |
| `feature/tiller-0.2-ui` | The 0.2 development branch, now equal to `main` at the release. It can be deleted once nobody needs it. |
| `review/mcp-file-args` | **Not merged, on hold.** Lets local MCP servers use script files named in their command (`python3 ~/server.py`). See [open work](#open-work). |
| `tiller-0.2-base`, `codex/tiller-mcp-engine` | Older working branches, kept for history. |

## Open work

### 1. Script files for local MCP servers (branch `review/mcp-file-args`)

**Problem in 0.2.0:** the sandbox gives a local server only its program, so a server started as `python3 ~/server.py` cannot read its script and does not start. Inspect only says it did not start.

**The branch's design:** each file argument is opened by Tiller without following links, checked (a regular file of this user with one name, in the home folder or `/tmp`, at most 16 MiB), and its bytes are copied into a private 0700 folder under a name that carries their SHA-256. At start-up a small launcher, run inline with `node -e`, opens each copy again without following links, checks its hash and passes the bytes to Bubblewrap through a pipe (`--ro-bind-data`). A swapped path is never what the server reads. System files (under `/usr`, `/bin`, `/lib`) are accepted only when the file and every folder above it belong to root with no group or other write. Missing or refused files are reported by argument number, never by path, because a path can hold a key. `~/` is expanded.

**Review history:** an independent reviewer found, and the branch fixed with a failing test each:

- a symlink or hard link swapped in between the check and the bind;
- the staged copy swapped before start-up;
- a link to a system program that did not work;
- a user-writable file under a system folder;
- the launcher started from a file;
- a launch plan too long for one argument (E2BIG) with a few hundred file arguments.

The last fix (`78f3e97`, the branch head) passes the plan as separate short arguments.

**To finish:**

1. Run the full checks on `78f3e97`. The node and web suites passed, but the Rust step was interrupted.
2. Send it for one more independent review.
3. If it passes, merge it into `main` with a pull request and release it as 0.2.1.

Before releasing, consider surfacing the launcher's refusal ("a file named in this server's command changed after it was checked") in Inspect, instead of the generic "did not start".

### 2. Folders added to a local MCP server

Read-only folders a user adds to a local server (`mounts`) are still checked by path and then bound by path. That is the same check-then-use pattern the review rejected for files. They should be opened once and bound by file descriptor, or staged.

### 3. Smaller items

- After a restart, **Choose project tools** for a local server needs **Inspect** first.
- Files given to a local server must be in the home folder or `/tmp`.
- **Reads outside the project** were allowed in 0.2.0 (`outsideReadable` in `crates/providers/assets/guard.ts`), with a deny list of secret locations. The list is the security boundary for reads; extend it when you find another place that holds sign-ins. Turning a granted folder off now only removes edit and run access.
- The Manager's session profile has no `git_inspect`, so it is refused with "This tool is outside the session profile". That is by design (workers inspect), but the refusal could say who can do it instead.
- **Tests and the developer's home folder:** several Rust tests used to pass only because the developer's Pi was signed in or Claude Code was installed. CI now runs them with `WORKBENCH_CLAUDE=tests/fixtures/claude-signed-in`, a stand-in that only answers `auth status`. To run the suite like CI, set the same variable. The CI workflow also lets Bubblewrap create namespaces before the tests (`kernel.apparmor_restrict_unprivileged_userns=0`), because Pi's tool sandbox needs its own network namespace.
- A report that sending a message while an agent was thinking got "blocked" was never reproduced; nobody captured the exact text. Try sending and queueing during a long reply and check the message is accepted or queued, with a clear notice if not.
- Several documents in `docs/` describe 0.1 or the planning of 0.2 and are kept as history: `HARNESS-STATUS.md`, `PRODUCT-AUDIT.md`, `RELEASE-AUDIT-0.1.0.md`, `ARCHITECTURE-CURRENT.md`, `DESIGN-MULTI-SESSION.md` and `TILLER-PI-OVERLAP.md`. Update or remove them as you go.
- CI does not run the Vitest suite (`npm test --prefix web`). It passes locally; adding it to `ci.yml` would catch interface regressions.
- The older screenshots (`developer.png`, `student.png`, `researcher.png`, `command-center.png`, `decisions.png`) show the 0.1 interface.

## Build, run and check

See [Development](DEVELOPMENT.md). The short version:

```sh
./scripts/setup                       # build target/debug/tiller
./scripts/launch                      # run it, with data in runtime/
./scripts/build-preview               # rebuild in place
npm run check --prefix web            # TypeScript
npm test --prefix web                 # Vitest
cargo test --locked --workspace       # Rust
node --test tests/*.test.mjs          # guard and sandbox tests
```

Heavy suites take several minutes. The web suite has about 1,070 tests.

## Cut a release

1. Bump `version` in the root `Cargo.toml` (the workspace version), run `cargo update --workspace --offline`, and add a section to `CHANGELOG.md`.
2. Merge to `main` and wait for **CI** to pass.
3. Tag and push: `git tag -a vX.Y.Z -m "Tiller X.Y.Z" && git push origin vX.Y.Z`. The tag must match the `Cargo.toml` version.
4. The **Linux packages** workflow builds and attests both packages, verifies the attestations, and creates a **draft** release with them.
5. Edit the draft: paste the changelog section as the notes, then publish it.

To replace the packages on an existing release, run the **Linux packages** workflow by hand with **Replace the packages on an existing public release**.

## The website

`site/` is a static page with no build step: `index.html` and `style.css`. It is kept deliberately plain: one column, what Tiller does in concrete terms, two screenshots, install, and an honest "Not there yet" list. Update that list when you fix something on it. The **Pages** workflow copies `site/` and `docs/screenshots/` into one artifact and deploys it. To preview locally, run `python3 -m http.server -d site` after copying `docs/screenshots` to `site/screenshots`.

## How the code is laid out

- `crates/` holds the Rust engine. `tiller-server` is the hub; `tiller-desktop` is the GTK and WebKit window. The crate table is in [Development](DEVELOPMENT.md#repository-layout).
- `crates/providers/assets/` holds the JavaScript and shell files the engine runs beside Pi. They are embedded with `include_str!` and written out at start-up. A new asset must be added to the list in `crates/providers/src/lib.rs`. MCP sandboxing is in `mcp.mjs`.
- `web/app/ui/` is the interface. `frame.tsx` is the app frame, `live-teams.ts` connects it to the engine, and each screen has a component with its tests beside it.
- `tests/*.test.mjs` are Node tests for the sandbox, keys and guards. Several run real Bubblewrap.
- `spec/` and `docs/TEAMS-API.md` describe the teams contract between the interface and the engine.

## Conventions worth keeping

- Every change ships with a test that fails without it.
- Tests use synthetic data only; example secrets are written as placeholders.
- Interface text is plain English. Native `title` tooltips are refused by a test; use the hint component.
- Native checks run on a private X display, never on the user's own screen.
- Commit subjects say what changes for the user, in the imperative.
