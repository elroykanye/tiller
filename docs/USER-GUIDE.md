# Tiller user guide

## Work on a project

Choose **Add project** and select a Git folder with **Browse**. You can also add a test command such as `node --test`. To assign work directly, click **New run** in the project, describe the task, and choose a model and mode. Tiller creates a linked chat and copies committed HEAD into an independent checkout under `runtime/runs/`. Open the run to see progress, the patch, test output, and any model verdict. **Run queue** shows active, queued, and paused runs across projects. Set **Simultaneous runs** in **Manage projects**. The workspace admits up to four workers and holds up to 64 queued runs. New projects default to two workers. Waiting runs retain their place on restart, while interrupted workers pause for review. To try the bundled example, use **Calendar fixture** and ask Tiller to fix adjacent bookings overlapping.

**New run** shows the current branch and commit, lists working-folder edits, and lets you choose a branch, tag, or commit. The **Run** inspector shows which files Pi read, edited, or wrote. Enable **Verbose** for the model, tool timing, and requested read range when Pi reports them. Open **Run timeline** for measured queue, model, verification, review, and delivery phases. **Export evidence** saves a JSON record with the base commit, log, checks, tool activity, and patch. Tiller recovers paths in older runs when the saved Pi transcript matches their activity. Use **Changes** on a completed build to review files individually and apply selected patches to the working folder.

For a changed HTML file, choose **Check HTML rendering** in the run's chat or handoff. Tiller opens a sandboxed browser preview, identifies the checkout or working project it read, and reports the render result separately from tests and file delivery. The preview covers static markup and inline styles. Scripts, forms, navigation, and linked resources are disabled.

Open **Manage checkout** in the run inspector or chat to see the isolated folder and its disk use. **Preserve checkout** keeps its full Git directory and untracked files. **Restore checkout** returns it to the run folder, including after a restart. To reclaim the disk space for a completed or cancelled run, preserve its checkout first and confirm **Permanently delete checkout**. The run record and delivered files remain available.

The linked chat shows the agent checkout, the working project, and the output files. **Review edits** waits at **Ready to apply**, where you can review individual files, request a revision in the same checkout, or use **Apply to project** from the chat. **Apply edits automatically** applies changes after configured checks and model review succeed. Conflicts and deletion or symbolic-link changes return to review. Builds reach **Completed** after Tiller verifies the changed files in the working project. The linked chat can read from a settled checkout.

Use **Shell** in the terminal dock to start Bash with your local user permissions in the selected project or settled run checkout. Closing the dock leaves the shell running. Its command history is stored privately for that project or run and is available with Up Arrow after restarting a shell. **End shell** stops Bash and jobs in its terminal session that your user can signal. Deliberately detached processes run independently. End a checkout shell before resuming, applying, or moving the checkout. **Open terminal** still launches the system terminal.

Open **Manage projects** next to the project picker to rename, reorder, or archive projects. If a folder moves, use **Locate project** to keep its chats and runs linked to the new location.

Tab into **Project files** and use Up or Down to move, Right or Left to expand or collapse folders, and Enter to open a file. Home and End jump within the visible tree, and typing a filename prefix moves focus to a match. The file browser renders Markdown, including tables, code fences, task lists, and repository images. Paths resolve from the Markdown file's folder, or from the repository root when they start with a slash. You can also open image files directly. Remote HTTPS images load when you click **Load image**. Use **Source** to inspect the raw file. Use **Add reference** to preview the text a model will receive. Choose a line range or select saved lines in the editor and use **Attach selected lines**. Reviewed excerpts are preserved with the chat or run.

For a working-project PDF, open the file or choose it from the paperclip menu. **Attach excerpt** sends the reviewed selectable text, with an optional line range. Tiller uses Poppler's `pdftotext` in an offline sandbox and limits extraction to PDFs under 8 MiB, the first 50 pages, and 2,400 characters per attachment. The latest 64 attached excerpts stay in private workspace storage across reopening. Accepted text is retained with the chat or run. A changed file or an expired preview needs review again.

Attach PNG or JPEG images from the paperclip menu or the project file viewer. Preview the whole image and choose **Attach image**. Tiller checks the approved source again before sending. Chats and runs use the saved snapshot, including when retrying after the working file changes. **Approved image** opens that snapshot from the desktop chat. Pi may resize images for the selected model.

Images can be up to 1 MiB and 4,096 pixels per side. The private workspace retains up to 128 MiB of approved images. Workspace backups keep the conversation and text excerpts. Approved image files stay in the original workspace’s private image library.

Choose **Edit file** on a UTF-8 file in the working project to open a CodeMirror tab with syntax highlighting, line numbers, and text selection. Use **Save** or **Ctrl+S** to write the file. You can switch to another file or chat while keeping the draft in the open tab. If the file changes on disk, Tiller keeps your draft and asks before reloading it.

Use **Suggest test commands** in project settings to find presets from committed Node, npm, Python, or Cargo files. You can still leave the command blank. In **New run**, **Check test setup** shows the selected commit and tool versions available in the test sandbox. The preflight inspects committed files and runs only fixed tool-version probes. Project scripts execute during verification. [Node test discovery](https://nodejs.org/docs/latest-v24.x/api/test.html#running-tests-from-the-command-line)

In **Project settings**, open **Dependency setup** to prepare dependencies before the test command in the same offline sandbox. Setup and tests read the run’s checkout at `/work`. Each execution gets a fresh writable `$TILLER_DEPS`. Its `bin` directory is on `PATH`, `python` is on `PYTHONPATH`, and Cargo uses its `cargo` directory. Use dependencies from committed files or a committed offline package cache. A setup failure stops verification before the test command runs.

After **Suggest test commands**, click detected runtime versions to pin the ones the project needs. Tiller checks those versions before setup and again before tests. Every new Build records the test command, setup, and pins at queue time. **Re-run checks** uses that record in a fresh sandbox even if the project settings have changed.

For example, a project with pip available and vendored wheels can set dependency setup to `python3 -m pip install --no-index --find-links /work/vendor/wheels --target "$TILLER_DEPS/python" -r requirements.lock` and the test command to `python3 -B -m unittest discover -s tests`. Use the project’s own locked dependency file and committed offline assets.

Tiller gives Pi scoped file tools for the run's checkout. Plan and Review modes use read-only tools. Verification and the terminal dock's **Commands** tab use a read-only Bubblewrap sandbox with a temporary home and no network. The sandbox exposes the system runtime and a Node executable when available. The Commands tab retains output in the current UI session.

Chat and task models are separate. A confirmed task can auto-start a linked run. Send an instruction from the run inspector to steer the next model turn. Pause the run to resume with another model. A build can hand off to a read-only review model when tests pass or when the project has no test command. Tiller reports the review verdict and the automated test result separately. Switch back to the chat with **Parent chat**. **Ctrl+K** opens commands and **Ctrl+P** opens files. Appearance settings include density, font size, color, panel placement, and layouts.

Each chat’s **…** menu lets you rename it, pin it in history, or archive it. Expand **Archived** in the Chats sidebar to read or restore archived chats. **F2** renames the active chat. **Ctrl+Shift+T** reopens a closed tab. The sidebar search matches titles and message text within the selected project.

Press **F6** to move among the visible workspace panes and **Shift+F6** to go back. Press **Tab** to move through the controls in the focused pane.

Tab into **Open chats** or **Open files**. Use Left or Right to move between tabs, Home or End to jump to either end, and Enter or Space to switch to the focused tab. Delete closes the focused tab. Tiller asks before discarding an unsaved editor draft and returns focus to that tab if you cancel.

The Chats sidebar’s search button can search across projects and open a matching message. The Files sidebar’s search button searches file contents and opens matching lines in source view. Unsent drafts and attached file references are stored by chat in the desktop profile.

Chat replies render as Markdown while Pi sends text. Tiller follows new output while you’re at the bottom and preserves your position when you scroll up.

The **Context** button in each chat shows the last measured context, the window Pi was given for that model, and the input, output, and cache tokens that Pi reported during the turn. Open a run’s **Context** tab to compare its model turns. Tiller shows when a turn started a fresh Pi session and when Pi compacted history. Model windows come from local provider metadata and may differ from subscription quotas.

Use **Preview chat input** to see the draft, reference excerpts, conversation seed, and project or run details Tiller will hand to Pi. **Send as chat** checks the preview version and routes the turn as a reply to the displayed model. **Trim to a fresh context** retains the visible transcript and lets you choose how many recent messages to carry into a new Pi session. Pi supplies system instructions, tool definitions, and any history from an existing session separately.

In **New project run**, choose **Preview run input** to review the first prompt for the selected model and commit. The file list comes from that commit. **Start reviewed run** checks the preview again before queuing. Steering queued before the first model reply is handled on a separate turn. The run’s **Context** tab in the desktop app keeps the latest 12 prepared inputs in local workspace storage, including steering and review turns. An input longer than 64 KiB is marked as truncated in that history.

After a completed chat reply or run turn, choose **Inspect Pi context** beside the reply or in the context meter. It shows the conversation, system instructions, tool declarations, and tool results Pi assembled before provider-specific conversion. The view omits image bytes, reasoning blocks, and provider transport fields. It marks messages that were shortened or omitted. Tiller keeps up to eight requests per turn and the most recent 64 turn snapshots in the private desktop workspace.

Use **Stop reply** to interrupt an ordinary chat response and **Retry reply** to try the same prompt again. While a reply is active, **Queue** saves one follow-up with its selected models and file references. If the active reply stops or fails, Tiller holds the follow-up until retry succeeds or you choose **Send queued instead**.

Save a model reply with its bookmark button and reopen it from **Saved replies** in the Chats sidebar. **Branch from reply** opens a new chat with the transcript through that reply. Its first model turn receives up to 16 copied messages with a 12,000-character context budget. Original run controls and saved markers stay with the source chat.

Choose **Plan only** to get a read-only proposal. Open **Review plan**, edit the proposal, and select a build model. **Approve and build** starts one isolated build linked to the source plan. The inspector lets you jump between the two runs.

Press **Enter** to send or **Shift+Enter** to start a new line. Type **@** at the start of the composer or after a space to pick a project file. The paperclip opens the same picker. Tiller attaches up to five text excerpts and keeps their paths in the chat. Runs read attached files from the committed checkout.

### Model routing and run budgets

In **Manage projects**, select **Switch models on a provider limit** to let an active run switch between GPT and Claude once. The activity log records the original provider and reason. The alternate provider continues in the same Pi session and checkout. Set up both subscriptions in **Connections**. A run retains its selected reviewer and waits for you if the reviewed first input or an attempted connector call makes an automatic switch unavailable.

An optional **Per-run token budget** stops another Pi turn after the run reaches the limit. Pi can report provider counts or use estimates, including counts for tool continuations and compaction when available. An in-progress turn can cross the threshold. Raise or clear the budget in **Manage projects** and resume the same run. The Run **Context** tab shows the accumulated count.

## Back up a workspace

Open **Workspace backups** in the desktop toolbar to export project entries, chats, and run history. The JSON backup contains conversation text, recorded checks, and saved patches. It may contain sensitive text. Tiller keeps project files, executable test commands, account sessions, connector grants and credentials, shell history, and private Pi request captures in their original locations.

Choose a backup and review its record counts before confirming. Import adds copies of chats and runs alongside the current workspace. Imported runs retain their recorded plan and activity as history. Tiller matches already registered project paths. In **Manage projects**, select **Locate** to choose the Git folder for a moved project or **Link history** to attach its history to an existing project.

Tiller writes version 1 workspace backups and can import older unversioned Tiller workspace state files. The backup file and the combined workspace after import must each fit within 12 MiB.

## Integrations

Open **Integrations** in the left rail. Choose a service and click **Sign in**. The provider opens in your system browser. After you approve access, return to Tiller.

| Tool | Read-only view |
| --- | --- |
| GitHub | Open pull requests and issues you’re involved in |
| Slack | Visible public and private channels and recent messages |
| Jira Cloud | Recent open issues assigned to you across sites you authorize |
| Gmail | Inbox subjects, senders, and snippets |
| Google Calendar | Upcoming events from your primary calendar |
| Linear | Open issues assigned to you |

GitHub uses the existing GitHub CLI session when available. For an unsigned-in installation with GitHub CLI, Tiller starts its official browser flow and copies the one-time browser code to the clipboard. **Disconnect from Tiller** detaches the integration and retains the CLI session for reuse. Tiller can also use a distributor-registered GitHub App for direct browser authorization.

### Stay signed in

Browser OAuth sign-ins in **Integrations** use the default system keyring on Linux. When the keyring is available, your sign-in survives closing and reopening Tiller. If it’s locked or missing, you can sign in for this session. Unlock the keyring and sign in again to save the account. **Disconnect** removes the saved sign-in. If the keyring is locked, Tiller stays disconnected and removes the saved sign-in when it can access the keyring again.

## Use MCP connectors

From a project, open **Connectors**, choose **Add MCP server**, and enter a Streamable HTTP endpoint or a local executable with its arguments. **Check connection** lists the server’s tools. Choose the Atlassian, Linear, Notion, or Slack preset to fill in its official endpoint. **Add and sign in** saves the server and starts Pi’s browser OAuth flow. You can also choose **Add server** and sign in later. Slack requires a PKCE-enabled app, its client ID, and its registered localhost callback URL. Use **Provider setup** for the provider’s requirements.

Check the tools you want for the open project. Chats and Build runs can use those tools with either subscription model. The parent chat shows each requested call and its arguments. Choose **Allow once** or **Deny**. **Approval history** is available from Connectors and from the chat toolbar. It records which tool was allowed or denied and any result reported by Pi. Call arguments and result bodies stay out of the history. Automatic edit delivery controls how files reach the working project. Connector approval is required in every delivery mode. Plan and Review runs use read-only project tools.

On Linux, Tiller announces new approval requests to your screen reader when its window has focus. Press Tab to reach **Connector action inputs** and scroll through the exact arguments before making a decision.

Local MCP executables run in Bubblewrap with read-only system files, optional read-only paths you select, private writable storage, and network access. The sandbox hides Tiller’s state and the default Pi and Claude credential locations. Approvals are available through the desktop’s private IPC. The standalone HTTP runner does not expose connector approvals. Add local executables you trust. Tiller keeps its connector accounts and permissions in its private runtime directory. [Pi MCP servers](https://docs.pi.dev/latest/mcp)
