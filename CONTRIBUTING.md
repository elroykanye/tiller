# Contributing to Tiller

Start with the [development guide](docs/DEVELOPMENT.md) to build and launch the Linux desktop app. It maps the Rust crates and embedded frontend.

1. Describe the problem and the expected behavior in your pull request. Link the issue if there is one.
2. Run `cargo fmt --all --check`, `cargo test --locked --workspace`, and `npm run check --prefix web`. For desktop changes, exercise the affected flow in the app and record what you verified.
3. Use temporary projects and test accounts where practical. Keep workspace data, OAuth credentials, and approval logs out of commits and screenshots.

For security issues, follow the [security policy](SECURITY.md).
