# Tiller product audit

Audited on December 2, 2026. This review covers the native desktop shell, project setup, chats, files, Git, runs, providers, integrations, storage, and packaging. Status reflects the current source and available local tests.

Tiller already runs real work through Pi and can hand a build from GPT to Claude. The largest workflow gaps start where the user needs to inspect ongoing work, make a decision, and bring finished changes back into their project.

## Must-have features

| # | Requirement | Status | What Tiller needs to deliver |
| --- | --- | --- | --- |
| 1 | Folder-first project setup | Implemented | Select a Git folder in the native picker and start a chat. Test commands are optional. |
| 2 | Project management | Implemented | Rename, reorder, archive, and restore projects. Locate a moved Git folder in the native picker. Project IDs retain their chats and runs. |
| 3 | First-run readiness | Implemented | Connections checks Pi, Git, and Bubblewrap in the desktop app and explains how to resolve failures. GPT and Claude use their subscription status and sign-in flows. |
| 4 | Desktop installation and updates | Partial | Ubuntu packages provide the app menu launcher and support upgrades and rollbacks. Hosted amd64 and arm64 builds started Tiller and bundled Pi in fresh profiles, passed upgrade and rollback checks, and produced signed provenance. The downloaded packages passed independent attestation verification. The tagged v0.1.0 draft includes both verified packages. Public release publication is pending. |
| 5 | Clear chat roles and composer | Implemented | User messages sit in tinted right-aligned bubbles. Enter sends, Shift+Enter adds a line, and composition input is respected. |
| 6 | Chat tabs and recovery | Implemented | Open multiple chats and reopen the last closed tab. Project and tab selection persist. |
| 7 | Chat organization | Implemented | Rename, pin, archive, and restore. Archived chats have a labeled, counted section and remain readable. |
| 8 | Search across the workspace | Implemented | Search chat titles and messages across projects, filter by project and archive status, and jump to the matching message. |
| 9 | Persistent drafts | Implemented | The desktop profile stores unsent text and file references by chat, including across tab switches and restarts. |
| 10 | Branches and saved replies | Implemented | Branch up to a specific model reply or save it to a project library. The source is reachable. A branch seeds its first turn with bounded transcript text. |
| 11 | Reply and run controls | Implemented | Runs can pause, resume, or cancel. Ordinary chat supports Stop, Retry, and one queued follow-up per chat. A stopped or failed reply holds the pending follow-up for a decision. |
| 12 | Live responses | Implemented | Render Pi’s visible text updates as Markdown and show ongoing tool activity in a run. Chats follow new text while the reader is at the bottom. |
| 13 | Context selection | Implemented | Attach up to five reviewed UTF-8 or PDF excerpts and PNG or JPEG images. Review line ranges or whole images before sending. PDF extraction is sandboxed. Tiller rejects changed sources and preserves accepted text and approved image snapshots for retries and runs. |
| 14 | Context and usage visibility | Implemented | Chats and runs report context occupancy, model windows, usage, sessions, and compaction. Preview chat drafts and direct runs before sending, and trim prior chat context. The desktop inspector shows Pi’s assembled messages, system instructions and tools for recent chat and run turns, with visible capture limits. |
| 15 | Project tree and previews | Implemented | Expand folders, filter paths, and read source, rendered Markdown, and repo images. Separate pane scrolling and default line wrapping keep text readable. |
| 16 | Code editor | Implemented | Open working-project text files in CodeMirror tabs. Syntax highlighting, line numbers, selection, undo, and search are available. Save explicitly or press Ctrl+S. A stale save preserves both disk contents and the editor draft. |
| 17 | Search inside project files | Implemented | Search browsable text files with a path filter and line previews. Open a result at its highlighted line. |
| 18 | Git context and base selection | Implemented | The project run dialog shows the current branch and commit plus changed files. A run can target any local branch, tag, or commit, and retains its resolved base commit. |
| 19 | Isolated work and recovery | Implemented | Runs use isolated Git copies. Manage checkout shows its location and disk use, preserves the full checkout, restores it across restarts, and reclaims storage after explicit confirmation. The run record and delivered project files remain available. |
| 20 | Review and apply changes | Implemented | Review and apply individual files or apply the saved run output from chat. Request a revision in the same checkout. Automatic delivery is opt-in. Git rejects conflicts and verifies applied changes. |
| 21 | Plan approval | Implemented | Read-only planning, editable approval, model choice, and one linked isolated build. The user can inspect the source plan from the build. |
| 22 | Explicit tool permissions | Implemented | Runs distinguish plan, review, reviewed delivery, and automatic file delivery. Connector calls require one-time approval. Project and chat history retain the tool, decision, time, and reported result. |
| 23 | Run lifecycle control | Implemented | Start, pause, resume, cancel, and steer at model boundaries. A restart preserves interrupted runs as paused. |
| 24 | Concurrency controls | Implemented | The persistent FIFO queue admits eligible project runs within four workspace worker slots and a 64-run waiting limit. Per-project limits are adjustable. Run queue shows active, waiting, and paused work across projects. |
| 25 | Verification and environments | Implemented | Optional presets and preflight inspect the selected commit. Builds record the test command, dependency setup, and optional runtime pins when queued. Setup and tests share one fresh offline sandbox and a read-only checkout. Reruns use the recorded profile. Setup, tests, and model review have separate outcomes. |
| 26 | Model routing and fallback | Implemented | Pick the run model, switch manually where the run allows it, or opt in to one automatic switch on a provider usage limit. Review routing honors the selected reviewer. A per-run Pi token budget gates subsequent turns. Run activity records the switch reason and Context shows accumulated usage. |
| 27 | Run evidence and reproducibility | Implemented | Run activity shows paths, model, timing, read ranges, and verbose detail. The run timeline records phase durations and categorized failures. Export evidence saves JSON with the base commit, events, tool activity, checks, the patch, and verified file paths. |
| 28 | Terminal workflow | Implemented | Run isolated commands or start an embedded Bash session in the working project or settled checkout. The dock reconnects to running sessions with retained output. Bash recalls private command history per folder. The selected folder can also open in the system terminal. |
| 29 | Project data durability | Implemented | The local store recovers the previous workspace after a missing or corrupt save. A field-level change feed keeps the desktop current. Native file dialogs support versioned export, preview and confirmed import, migration of older state files, and explicit project folder recovery. Imported chats and runs preserve linked history. |
| 30 | Integration activation | Partial | GitHub works through the existing CLI session. Browser OAuth saves credentials in the Linux keyring. Isolated tests cover callback exchange, refresh, restart, and disconnect with a locked keyring. Distribute registered clients and verify live read-only data for each service. |
| 31 | Portable connectors and write approvals | Implemented | Add custom stdio and Streamable HTTP servers or select an official provider preset. Save and start browser OAuth in one step, then choose tools per project. GPT and Claude can request enabled tools in project chats and builds. Every connector call requires approval for its exact inputs. Native tests used both subscriptions with a disposable send tool and confirmed that only allowed calls reached it. |
| 32 | Keyboard and accessibility | Partial | Radix controls, shortcuts, and keyboard-focusable panes are available. The file tree has keyboard navigation and type-ahead. Chat and editor tabs have one Tab stop per strip, labelled panels, and focus recovery after closing or cancelling a close. The Linux accessibility API exposed both tab lists and their selection. The native smoke suite passed at desktop scale and 125% zoom. F6 and Shift+F6 cycle visible workspace panes, preserve dialog focus, and leave the embedded shell. Real F6 input produced focus events and Orca speech output for six workspace panes. Connector inputs can receive keyboard focus, and Orca named that region on focus. The pending approval updates an ARIA live region. Automatic speech for that update and further screen-reader workflows remain unverified. |
| 33 | Project release hygiene | Partial | GitHub Actions checks Rust, TypeScript, the file guard, and the native app. The packaging workflow checks repeatable archive assembly and signs package provenance. Contributor and security policies are in place, with private vulnerability reporting enabled. The project and Rust crates use MIT. Pi archive creation normalizes order, ownership, permissions, and timestamps. Two independent hosted Ubuntu build runs from the same source revision produced matching attested package SHA-256 hashes for both amd64 and arm64. Packages include dependency notices and source links. The packaged scrollbar dependency includes its upstream MIT notice. `client-only` and `proxy-agent-negotiate` still have license declarations alone. |
| 34 | Direct project runs and model review | Implemented | Start a task from the project using **New run**. Tiller creates the linked chat and can hand the finished diff to a read-only reviewer even when the project has no test command. |
| 35 | Completed-run handoff and follow-up | Implemented | Project builds wait for verified delivery before completing. The chat shows the destination, file links, Apply, and revision controls. Linked chat can inspect finished runs. Changed HTML files offer a separate static browser check for the checkout or working copy. |

## Reported problem with a completed Hello World run

Claude reported creating `hello-world.html` at “the repo root.” The user looked in the working folder and could not find it. The linked chat then asked what “it” meant and said it could not look up the file. The completion message combined a passing project check with a model summary that said the model had never reopened the page.

- **Show where the file landed.** List new and changed files in the completion card. Label each file **Run checkout** or **Working project**, show its relative path, and expose **Open file** and **Review and apply** there. Update the label after a successful apply.
- **Keep the run context in follow-up chat.** A reply such as “I don’t see it” in the linked chat should resolve the most recent run and its changed files. Give the chat a read-only way to distinguish files in the checkout from files in the working project. Ask for clarification when several outputs could reasonably match.
- **Show what was checked.** Report which command ran and its outcome, whether a model reviewer passed, and whether Tiller reopened or otherwise checked the actual output. Report HTML rendering as a separate result when a browser check ran.

Reproduce with a direct project run that creates `hello-world.html`. Open the linked chat, ask “Where is it?”, open the file from the completion card, and apply it. Verify that the file appears in the working folder and that the completion evidence reflects the checks actually performed.

## Build order

1. **Make run outputs easy to locate and deliver** — file links and apply state in completion, follow-up context, checkout management, verification evidence and export, queue limits, and model routing rules.
2. **Make project context practical** — editor, line-level references, and context usage.
3. **Make the product installable and diagnosable** — signed releases, backups, and migration tests.
4. **Make external tools useful inside the workspace** — finish provider registrations, retain credentials securely, and let users attach reviewed records.

Tiller supplies the project’s connector configuration to Pi’s MCP client. The connector catalog, tool grants, and one-time approvals live in the independent Rust connector crate. [Pi MCP servers](https://docs.pi.dev/latest/mcp)

Native smoke tests cover key UI paths and live probes have exercised subscription runs and GitHub. The missing and partial items are requirements for a complete workspace, with build status tracked independently of the test coverage.
