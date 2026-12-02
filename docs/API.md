# HTTP API

The desktop loads a workspace snapshot on its first connection and then waits for changes. Updates include changed project, chat, and run fields and the affected slices of message and event histories. Tiller sends a new snapshot when the runner restarts or a client falls behind the retained changes.

Embedding hosts call `Runner::start_queued().await` in their Tokio runtime to admit persisted waiting runs. The optional standalone server binds to `127.0.0.1:8791`. The Next.js development server proxies `/api/*` to it. Mutations accept the configured browser `Origin` and JSON.

| Method and path | Request |
| --- | --- |
| `GET /api/state` | Projects, chats, runs, and retained evidence |
| `POST /api/workspace/changes` | Send the previous response’s `cursor` and optional `wait_ms` up to 12,000. Returns a current cursor with a full `snapshot` or ordered `changes`. Omit the cursor to request a snapshot. |
| `POST /api/verification/preflight` | Local Git `path`, optional `revision`, and optional `command`. Returns the resolved commit, sandbox and runtime readiness, and matching presets. |
| `POST /api/projects` | Register or update a Git `path` with optional `check`, `verification_setup`, and `verification_runtimes` version pins. |
| `POST /api/projects/{id}` | `rename` with `name`, `relocate` with `path`, `archive` with `archived`, `move` with `direction`, or `routing` with a `routing` object containing `switch_on_limit` and optional `token_budget` |
| `POST /api/projects/{id}/runs` | `task`, `model`, optional `mode`, `review_model`, and `base_revision`. Creates a linked chat. |
| `GET /api/projects/{id}/git` | Current branch, commit, branches, and working-folder changes |
| `GET /api/projects/{id}/search` | `query` and optional `path` substring filter. Returns matching lines in browsable text files. |
| `GET /api/projects/{id}/files` | Lists paths. Pass `path` to preview a file and optional `run_id` to use the run's checkout. |
| `GET /api/runs/{id}/evidence` | Exports the run record as versioned JSON, including its measured phases, failures, checks, and patch. |
| `GET /api/projects/{id}/reference` | Previews a working-project text excerpt by `path` and optional `start_line` and `end_line`. Returns an excerpt version for submission. |
| `POST /api/projects/{id}/reference` | Confirm a previewed PDF excerpt with its `path`, `start_line`, `end_line`, and `version`. |
| `GET /api/chats/{id}/image-reference` | In the desktop app, open a saved approved image by `version`. |
| `GET /api/projects/{id}/editor` | Opens a UTF-8 project file by `path` and returns its version for saving. |
| `POST /api/projects/{id}/editor` | Saves `path`, `version`, and `text` to the working project when the file version matches. |
| `GET /api/projects/{id}/image` | Image data for `path`, with optional `run_id` to use the run's checkout. |
| `GET /api/integrations` | Connection status for supported services |
| `POST /api/integrations/{tool}` | `start` browser authorization, `list` read-only items, or `disconnect` a service |
| `POST /api/chats` | Optional `project_id`. Omitting it selects the fixture. |
| `POST /api/chats/{id}` | `rename` with `title`, `pin` with `pinned`, or `archive` with `archived` |
| `POST /api/chats/{id}/messages` | `text`, `chat_model`, `run_model`, `auto`, `manual`, optional `mode`, `review_model`, project file `references`, and an optional `request_id` with 32 hex digits for idempotent submissions |
| `POST /api/chats/{id}/context/preview` | Preview the text Tiller will pass to Pi for `text`, `model`, and optional `references`. Pass the returned `version` as `context_version` with `auto: false` and `manual: false` when sending the reviewed draft. |
| `POST /api/chats/{id}/context/trim` | Start a fresh chat session and `keep` up to 16 recent eligible messages as seed context. The chat transcript stays visible. |
| `POST /api/projects/{id}/runs/preview` | Prepare the first input from the selected task, model, mode, and commit. Use the returned `version` as `preview_version` when creating the reviewed run. |
| `GET /api/chats/{id}/live` | In-progress reply text when Pi has emitted visible text |
| `POST /api/chats/{id}/reply` | `stop` an active reply or `retry` the same prompt with a selected `model` |
| `POST /api/chats/{id}/messages/{index}` | `save` with `saved` or `branch` from a zero-based model reply index |
| `POST /api/runs/{id}` | `action` of pause, resume, or cancel. Resume accepts a `model`. |
| `POST /api/runs/{id}/approve` | Approve a completed Plan with `plan`, a build `model`, and an optional `review_model` |
| `POST /api/runs/{id}/instructions` | Queue `text` for the next model turn in an active or paused run |
| `POST /api/runs/{id}/terminal` | Isolated `command` for a paused or finished run |
| `GET /api/runs/{id}/changes` | Files changed in a completed build or the Git patch for a selected `path` |
| `GET /api/runs/{id}/handoff` | Exact checkout and project paths, changed files, file matches, and recorded verification evidence |
| `GET /api/runs/{id}/checkout` | Checkout location, allocated disk bytes when available, and available storage actions |
| `POST /api/runs/{id}/checkout` | Preserve or restore a settled checkout. Deletion uses `action: "delete", confirm: true` and requires a preserved, completed or cancelled run. |
| `POST /api/runs/{id}/changes` | Apply and verify the saved output with `all: true`, `destination`, and the handoff’s `manifest_version`. For selected files, pass a `reviewed` object mapping paths to diff versions. |
| `POST /api/runs/{id}/revise` | Send `feedback` and a `model` to a run that is ready and still awaiting application. |
| `POST /api/projects/{id}/terminal` | Run a read-only `command` in the working project |
| `GET /api/connections` | Subscription readiness |
| `POST /api/connect/{provider}` | Starts provider sign-in |
| `GET /api/connect/{provider}` | Polls sign-in, including the provider authorization URL when available |

Model selectors accept `GPT` or `Claude`. Run modes are `Build`, `Plan`, and `Review`. Use one runner per local state directory.
