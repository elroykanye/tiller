# Contributing to Tiller

Thanks for helping. Tiller is a small project, so a clear issue or a focused pull request goes a long way.

## Before you start

- **Bugs and ideas:** open an [issue](https://github.com/elroykanye/tiller/issues/new/choose). Say what you did, what you expected, and what happened. **Settings → Diagnostics** shows the app's version and commit, and can produce a report to attach.
- **Security problems:** do not open an issue. Follow the [security policy](SECURITY.md).
- **Larger changes:** open an issue first, so we can agree on the shape before you write the code.

## Set up

Follow the [development guide](docs/DEVELOPMENT.md#local-setup). In short, on Ubuntu 24.04 with GTK 3, WebKitGTK 4.1, Node.js 22.19 or later and Rust installed:

```sh
./scripts/setup      # builds target/debug/tiller
./scripts/launch     # opens Tiller
```

A binary started from the checkout keeps its data in `runtime/`, which is ignored by Git. Use test accounts and throwaway projects while developing.

## Make the change

- Keep a pull request to one change. Small is easier to review.
- Every behaviour change comes with a test that fails without it. Web tests use Vitest and Testing Library beside the component (`web/app/ui/*.test.tsx`). Engine tests live in each crate. Guard and sandbox tests are in `tests/*.test.mjs`.
- Tests use synthetic data only. Never put a real key, token, email or private file in a test or a fixture. Write example secrets as obvious placeholders.
- User-facing text is plain English in full sentences. Hints use the app's own hint component; native `title` tooltips are refused by a test.
- Do not touch the user's display or real accounts in tests. The native checks run on a private X display.

## Check it

Run what CI runs before you push:

```sh
cargo fmt --all --check
npm run check --prefix web          # TypeScript
npm test --prefix web               # the Vitest suite (not run by CI yet, so run it here)
cargo test --locked --workspace
node --test tests/*.test.mjs
```

For a desktop change, also try the flow in the app and say in the pull request what you checked.

## Open the pull request

1. Describe the problem and the behaviour you expect, and link the issue.
2. Write commit subjects in the imperative, describing what changes for the user (for example "Keep the chosen model across restarts").
3. Fill in the pull request template, including what you tested.

CI must be green before a merge. By contributing, you agree that your work is released under the [MIT License](LICENSE).

## Code of conduct

Be kind and assume good faith. See the [code of conduct](CODE_OF_CONDUCT.md).
