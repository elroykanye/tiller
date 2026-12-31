# Maintainer handover

Use the [changelog](../CHANGELOG.md) to identify fixes and [GitHub Releases](https://github.com/elroykanye/tiller/releases) to check which packages users can download. A commit on `main` can be newer than the installed app. Ask for the version and commit shown in **Settings → Diagnostics** when investigating a report.

## Find the implementation

| If the issue concerns | Start here |
| --- | --- |
| A screen, keyboard action or chat state | [Desktop UI](../web/app/ui) and the tests alongside the component |
| A missing or failing request | [API guide](API.md), [runner routes](../crates/server/src/lib.rs) and [teams contract](TEAMS-API.md) |
| A provider tool, file permission or sandbox | [Provider assets](../crates/providers/assets) and [guard tests](../tests) |
| An installed package behaving differently from source | [Desktop build](../crates/desktop/build.rs), [package script](../scripts/package-deb) and [installation checks](INSTALL.md) |

Follow [Development](DEVELOPMENT.md) for setup and [Contributing](../CONTRIBUTING.md) for review. Reproduce the issue in a disposable project. Record the failing action, expected state, actual state, revision and checks that would catch a regression. For example, after stopping a solo reply, check what remains in the transcript and whether another attempt can start safely after reopening the app.

## Carry forward unresolved work

The [December 2026 MCP investigation](https://github.com/elroykanye/tiller/blob/28e5fd158f125ab7e745e6613292a637e3149a50/docs/HANDOVER.md) covered local servers launched with a script argument. The historical proposal at `78f3e97` staged script files and passed their contents to Bubblewrap. Its Rust check was interrupted. Recheck the current code and [open pull requests](https://github.com/elroykanye/tiller/pulls) before resuming that work. The proposal alone provides no evidence that an installed version accepts a given script.

Preserve the regression cases for links, replaced files, writable system paths, long argument lists and error messages that could reveal private paths. Check folder mounts separately. A file check cannot establish that a directory still names the same object when the sandbox starts. Follow the [security policy](../SECURITY.md) for sensitive findings.

## Cut a release

1. Choose an unused version. Update the workspace version in [Cargo.toml](../Cargo.toml), refresh the lockfile with `cargo update --workspace --offline` and inspect the diff for unrelated changes. Add user-facing notes to the changelog.
2. Obtain independent review and run the relevant checks on the exact commit. Record the commit and confirm the version matches the intended tag.
3. Build the executable on each Linux target, package it with `scripts/package-deb`, then run `scripts/check-deb` against each package. Exercise the affected flows in the exact candidate and retain its checksum. Identify which architecture was actually tested.
4. Build from a clean commit with `TILLER_BUILD_ID=$(git rev-parse HEAD)`, then set the matching `TILLER_RELEASE_TAG` when packaging. This automatically signs the package with the dedicated local Tiller key and verifies the signature. Keep an offline backup of the private key and its keyring passphrase before publishing. There is no automated release workflow or GitHub build attestation in this checkout; upload the package and its `.asc` signature together and describe their actual provenance.
5. Review the release notes and limitations against the package evidence. After publication, confirm the public downloads and [verification instructions](INSTALL.md) work. If the release already exists, inspect its assets before taking further action.

## Preview and verify GitHub Pages

The [website](https://elroykanye.github.io/tiller/) uses `site/` and screenshots from `docs/screenshots/`. This checkout has no Pages publishing workflow; check the repository's current Pages settings before promising a deployment. A Markdown-only guide edit does not update the website copy.

To reproduce the published paths from the repository root, serve a temporary copy. The following shell runs in a subshell and removes its temporary files on exit.

```sh
(
  set -eu
  preview=$(mktemp -d)
  trap 'rm -rf -- "$preview"' EXIT
  mkdir -p "$preview/screenshots"
  cp -R site/. "$preview/"
  cp docs/screenshots/*.png "$preview/screenshots/"
  python3 -m http.server 8000 --bind 127.0.0.1 --directory "$preview"
)
```

Open `http://127.0.0.1:8000/`. Check the install path, navigation, keyboard focus, code examples and images on a narrow phone and a desktop. Stop the server with Ctrl+C. After deployment, repeat the link checks under the actual `/tiller/` prefix. A root-relative asset can work locally and fail on Pages.
