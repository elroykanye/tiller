# Security policy

Use GitHub private vulnerability reporting for issues affecting Tiller, its bundled runtime, project isolation, or connector approvals. Report ordinary bugs in Issues. [Report a vulnerability privately](https://github.com/elroykanye/tiller/security/advisories/new)

Include the Tiller version or source commit, Linux distribution, steps to reproduce, and the impact. Use a disposable project or test account where possible. Remove credentials, private emails and files, signed URLs, and OAuth callback codes from attached logs and screenshots.

Keep the details private while maintainers investigate and coordinate disclosure through the advisory. If a fix is available, the advisory can identify affected versions and how to update.

## Provider keys: what is protected and what is not

Tiller keeps provider API keys in the system keyring. It passes them to Pi through a private pipe, and Pi holds them in memory. They are not written to an environment variable, a command line, or a file. Tests check this against an ordinary child process, the sandboxed project shell, and a local MCP server. If saved keys cannot be passed, Tiller does not start Pi.

Two known limits remain:

- **Extensions run inside Pi.** An extension can read any key Pi holds, so install only extensions you trust.
- **Other programs running as you.** Tiller does not protect against a program under your own user account reading Pi's memory, for example through `ptrace` or `/proc/<pid>/mem`. Whether that is possible depends on your system's settings, and Tiller's tests do not cover it.

## What Pi can read

Pi's read, list and search tools run on your machine, outside the sandbox. Since 0.2.0 they can read outside the project, so the model can look at other folders without a grant. Tiller refuses locations that hold secrets: `~/.ssh`, `~/.gnupg`, cloud, Kubernetes, Docker, GitHub and gcloud sign-ins, Claude and Codex folders, keyrings, browser profiles, Tiller's data, any `.env`, `.git`, key or credentials file, and `/proc`, `/sys`, `/dev`, `/run` and `/root`. Paths are checked both as given and after following links. A file with a second name (a hard link) is refused. A search outside the project must name a single file. The list is a deny list, so a secret kept somewhere unusual is readable. Keep secrets in the usual places or in the keyring. Edits and commands stay inside the project and the folders you grant, and commands run in Bubblewrap.

## Local MCP servers

Local MCP servers run under Bubblewrap. A server sees read-only system folders, a private writable folder of its own, a fresh `/tmp` and the network. Tiller's data folder, Pi's and Claude's credential folders, `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config`, the keyrings folder, `~/.netrc`, `~/.npmrc` and `~/.gitconfig` are hidden from it, and so is the rest of your home folder. A server's own variables can carry secrets from the keyring. Every tool call asks for your approval with its exact arguments unless you allowed that tool for the project.

A local server is still a program you chose to run with network access, so add only servers you trust.

## Supported versions

Security fixes go into the latest release. Upgrade to it before reporting, and say which version you tested.
