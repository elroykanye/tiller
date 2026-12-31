# Contributing to Tiller

Start with a reproducible problem. For example, if Retry stays unavailable after a stop, record what the chat showed before and after reopening Tiller, and whether any files changed.

## Before you start

- **Bugs and ideas:** open an [issue](https://github.com/elroykanye/tiller/issues/new/choose). Say what you did, what you expected, and what happened. **Settings → Diagnostics** shows the app's version and commit, and can produce a report. Check it for private information before sharing.
- **Security problems:** do not open an issue. Follow the [security policy](SECURITY.md).
- **Larger changes:** open an issue first, so we can agree on the shape before you write the code.

## Set up

Follow the [development guide](docs/DEVELOPMENT.md#local-setup). In short, on Ubuntu 24.04 with GTK 3, WebKitGTK 4.1, Node.js 22.19 or later and Rust installed:

```sh
./scripts/setup      # builds target/debug/tiller
./scripts/launch     # opens Tiller
```

`./scripts/launch` defaults to the Git-ignored `runtime/` directory. Running the binary directly can select your installed profile. Use test accounts and throwaway projects while developing.

## Make the change

- Keep a pull request to one change. Small is easier to review.
- Every behaviour change comes with a test that fails without it. Web tests use Vitest and Testing Library beside the component (`web/app/ui/*.test.tsx`). Engine tests live in each crate. Guard and sandbox tests are in `tests/*.test.mjs`.
- Tests use synthetic data only. Never put a real key, token, email or private file in a test or a fixture. Write example secrets as obvious placeholders.
- User-facing text is plain English in full sentences. Hints use the app's own hint component; native `title` tooltips are refused by a test.
- Do not touch the user's display or real accounts in tests. The native checks run on a private X display.

## Check it

For code changes, start with the [development test setup](docs/DEVELOPMENT.md#tests). It shows how to expose the bundled Pi modules for the Rust and Node suites. Run the following checks from the repository root as well.

```sh
cargo fmt --all --check
npm run check --prefix web          # TypeScript
npm test --prefix web               # full Vitest suite
```

For a desktop change, also try the flow in the app and say in the pull request what you checked.

## Review a documentation change

Run `python3 scripts/check-docs.py` for links, anchors, images and example syntax. It needs `beautifulsoup4` and `markdown-it-py`. For layout, run `python3 scripts/check-docs-layout.py <output-directory>` with Playwright and Chromium installed. Inspect the screenshots and the rendered GitHub Markdown; automated checks cannot establish that a command works or an explanation is clear.

For a guide, have a second person follow the steps on the stated version using fictional data. Record the expected outcome of each step, what they saw and any gaps. Include before and after views for visual changes. Check that a reader using a keyboard or a narrow screen can reach the same instruction. See [the local Pages preview](docs/HANDOVER.md#preview-and-verify-github-pages).

## Open the pull request

1. Describe the problem and the behaviour you expect, and link the issue.
2. Write commit subjects in the imperative, describing what changes for the user (for example "Keep the chosen model across restarts").
3. Fill in the pull request template, including what you tested.

Run the relevant checks before a merge and include their results in the pull request. By contributing, you agree that your work is released under the [MIT License](LICENSE).

## Code of conduct

Be kind and assume good faith. See the [code of conduct](CODE_OF_CONDUCT.md).
