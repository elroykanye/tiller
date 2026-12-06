# Tiller user guide

## Find your workspace

Choose **Developer**, **Student**, or **Researcher** at first launch. The workspace selector in the toolbar switches roles while keeping your project and conversations.

| Workspace | Start here | What you get |
| --- | --- | --- |
| Developer | Open a project, then describe the change in chat | A Pi session in your project, with tool activity, review controls and delivery evidence |
| Student | Choose notes or a PDF passage in the study desk | Recall cards, hints, a mistake history and a due-card review queue. Set reminders in the study planner. |
| Researcher | Create a claim and add source passages | Cited evidence, a reading comparison, methods analysis and report exports. Use a manager session to commission a research team. |

**Developer.** In **Integrations → Work board → Hand a ticket to a lane**, enter a ticket key and task, choose its manager and lane, and select **Assign ticket**. Follow the exchange in the session inbox. A Build assignment can propose an edit for approval in the lane. After committing the change, run **Run verification and recheck** for the ticket. In the repository’s release controls, a passing verdict for the pushed commit unlocks **New draft pull request**.

**Student.** Choose the notes or PDF and its line range. **Create recall exercise** lets you reveal an explanation and grade yourself. **Create source quiz** checks your answer against the missing term. A missed card comes back in one day and a recalled card in seven. Use **Study planner** for a reminder in the conversation. To discuss the selected material with Pi, open **Study with a tutor**, preview the passage and send your question.

**Researcher.** Add a claim, then search Crossref or choose a BibTeX, RIS or Zotero CSL JSON library. Filter a local library before importing. Select each source in the evidence notebook and use **Link passage to draft**. The project claims table shows the assessment and citation count for each claim. Library records identify publications. Import a project passage when you need a citation to the text itself. Save the synthesis and choose **Export research report** for a document or reference library.

<details><summary>See the three desktop workspaces</summary>

![Developer workspace in Tiller](screenshots/developer.png)

![Student workspace in Tiller](screenshots/student.png)

![Researcher workspace in Tiller](screenshots/researcher.png)

</details>

## Coordinate work

Open **Command center** in the activity rail, or find it with **Ctrl K**. Command Center and Session Directory open in the main workspace. The activity rail and open chat tabs stay available. Select a chat tab to return to its draft. Choose **All projects** to see other projects’ sessions. Each row shows the session’s state and working folder. While Pi is active, you can see its exact model, current assignment, tool and reported context usage. **Check GitHub queue** refreshes the selected project’s queue. **Open** takes you to the conversation. From an active chat, the message button beside another session sends it a question.

![Command Center in a sample local project](screenshots/command-center.png)

Select **View** under **Decisions waiting**. Questions support recommended answers, multiple selections when allowed, and a written answer. **Review in…** opens an edit or a held delivery in its source session. **Answered** includes past edit approvals and denials. **Stale** shows expired reviews and questions whose session is archived.

![Decisions in the desktop app with an example project question](screenshots/decisions.png)

Open **Session directory** to name a manager and lanes, ask a peer a question, or inspect replies. Each exchange links back to the two participating chats. A manager can create a fresh reviewer from **New agent** and select a saved project profile. In a forked chat, **Open original entry** takes you to the source. For an entry on another branch, Tiller opens a read-only view and keeps the current branch selected.

In **Workspace operations**, open **All schedules** to see upcoming work across chats and registry errors. **Activity ledger** searches recorded events. **Work board** under Integrations connects repository issues and pull requests to matching Jira tickets, runs and reserved versions.

**Phone access** pairs a browser on your tailnet. For background notifications, enable **Phone notifications**, choose an HTTPS ntfy server, and subscribe to the generated topic in the ntfy app. Treat the subscription URL as private. Decision, task, watch, lane-blocked and dispatch-resumed alerts contain short status messages. [ntfy phone subscriptions](https://docs.ntfy.sh/subscribe/phone/)

### Follow a question between sessions

Open **Session directory → Inbox** in the project. Search by sender, ticket, status or a phrase. Open a question to read the full text and reply. **Show original message** takes you back to the exchange. A manager's Inbox also includes the external file-based channel. Held questions show their status until the operator decides or the delivery expires.

### Review a ticket

Open the ticket gate and choose **View saved verdict**. The commit and verification command identify the result. Expand **Independent review** for the coverage inventory, findings and source entry. **Recorded verification** shows the command and output for the unmodified commit and its disposable mutation. A reviewer's helper can use a separate committed worktree when requested. Ordinary project edits use the open project.

## Settings

Open **Settings** below **Integrations**. **Tiller** controls menu spacing, panel sizes and visibility, composer shortcuts, and defaults for chats and runs. **Project** controls simultaneous runs and model routing, with links to verification and project management. **Pi** selects a specific ChatGPT or Claude model from bundled Pi’s catalog and controls thinking level and discovery of instructions, skills, prompt templates, extensions, themes, project configuration and native MCP servers. Discovery is on by default. Project configuration follows Pi’s trust settings. The tab also shows the bundled Pi version and its settings catalog.

**Pi runtime** controls native compaction, retries, transport, and cache warming. After a project turn, open **Effective runtime settings and their sources** to see the value Pi actually used and whether it came from Tiller, the project, your user settings, or Pi’s defaults. Model-specific compaction overrides show the model. Use **Inherit** or clear an optional field to remove a Tiller override.

The **Pi packages** section lists project and personal declarations. Project controls can set a version or ref, update a floating package, restore its recorded previous revision, or enable and disable a package’s resources. These actions operate on project declarations. Tiller does not apply them to the Pi user profile.

In a project chat, type `/` to find skills and prompt templates Pi reported. Use the arrow keys and Enter or Tab to insert a command. The command remains in the draft until you send it. **Pi skills and prompts** also opens a searchable list with the loaded source and a text preview.


### Inspect what a model received

1. Open the project and send a turn in one of its chats. In **Native Pi controls**, open **Project resources reported by Pi**. Inspect the source path and status of each rule, skill or extension. Expand **Active model tools** for the tools available to the runtime.
2. Open the context indicator on the chat turn and select **Inspect Pi context**. Expand **Instruction text in this request** and **Runtime settings for this request**. Compare snapshots across the two turns when testing a model switch.
3. Open Pi history after compaction. Expand **Retained messages** and **Preserved system instructions** at the checkpoint. **Prompt cache for this branch** shows the available cache observations. A provider can omit usage details.
4. Under **Runtime diagnostics**, inspect **Settings used by the last measured run turn**. Use **Save redacted diagnostics** when sharing a report. Include the chat or run ID so the recipient knows which activity you examined.

## Chat and work

Select a project and open a chat. **Enter** sends the message to Pi and **Shift Enter** inserts a line break. Pi can answer a question, inspect the project or use a tool in the same conversation. For example, ask “Create hello-world.html with a Hello World heading.” In **Review edits**, inspect the proposed patch before accepting or denying the write. After an accepted write, the tool result identifies the file Tiller read back. You can continue with “Change that heading to Welcome.”

A managed terminal session appears in Tiller under the same project. Open it to follow its history. If the terminal holds the writer lease, **Take over** requests it when the current work settles. A terminal opened later can resume the same session. Older chats are labelled **Legacy**. Explicit project runs are available from **New run**.

Ask a chat to consult another Tiller chat by name, for example “Ask my Claude API chat which endpoints changed and bring the reply back.” Tiller sends the question to the existing session with its own provider and history. The source chat shows the response and links to the recipient. A busy peer can answer at its next tool round. Held questions appear for approval. Resolve a failed turn before sending a fresh question to an idle peer.

### Background tasks

In a project chat, ask “Run the configured test command in the background and tell me when it finishes.” For a custom command, choose **Background tasks** beside the open chat tabs. The command runs with the selected project mounted read-only at `/work` and a private writable `/tmp`. You can switch chats while it runs.

Open **View output** to inspect the latest output, or **Stop task** to cancel. Tiller delivers the exit status to the originating chat when its current turn and active runs have settled. That chat’s selected model then replies. Keep the desktop app open for running tasks. Completion messages stay in chat history.

## Work on a project

To inspect an API or database, choose **Manage projects → API and database explorer**, enter the file path relative to the project and select **Inspect**. An OpenAPI JSON file shows its methods and paths. A SQLite export lets you choose a table and inspect up to 50 rows. Use a consistent database export if the original uses a write-ahead log.

Choose **Add project** and select your working folder with **Browse**. You can also add a test command such as `node --test`. To assign work directly, click **New run** in the project, describe the task, and choose a model and mode. Tiller creates a linked chat and runs Pi in the open project. Pi discovers its usual project instruction files from that folder and its parent directories. Open the run to see progress, the patch, test output, and any model verdict. **Run queue** shows active, queued, and paused runs across projects. **Needs attention** collects plans awaiting approval, proposed changes ready to apply, and blocked runs. **Results** links to completed output and verification. Both views can be filtered by project. Set **Simultaneous runs** in **Manage projects**. The workspace admits up to four workers and holds up to 64 queued runs. New projects default to two workers. Waiting runs retain their place on restart, while interrupted workers pause for review. To try the bundled example, use **Calendar fixture** and ask Tiller to fix adjacent bookings overlapping.

**New run** shows the current branch and commit, lists working-folder edits, and uses the branch currently checked out. The **Run** inspector shows which files Pi read, edited, or wrote. Enable **Verbose** for the model, tool timing, and requested read range when Pi reports them. Open **Run timeline** for measured queue, model, verification, review, and delivery phases. **Export evidence** saves a JSON record with the base commit, log, checks, tool activity, and patch. Tiller recovers paths in older runs when the saved Pi transcript matches their activity. Use **Changes** on a build that is ready to apply or completed to review files individually and apply selected patches to the working folder.

For a changed HTML file, choose **Check HTML rendering** in the run's chat or handoff. Tiller opens a sandboxed browser preview, identifies the checkout or working project it read, and reports the render result separately from tests and file delivery. The preview covers static markup and inline styles. Scripts, forms, navigation, and linked resources are disabled.

For older runs with a saved checkout, open **Manage checkout** to see its location and disk use. **Preserve checkout** keeps its full Git directory and untracked files. **Restore checkout** returns it to the run folder, including after a restart. To reclaim the disk space for a completed or cancelled run, preserve its checkout first and confirm **Permanently delete checkout**. The run record and delivered files remain available.

The linked chat shows the working folder and proposed files. In **Review edits**, the agent reads the project and proposes a patch. Open **Review changes**, request a revision, or choose **Apply to project**. **Apply edits automatically** validates and applies the patch after any configured model review. Git rejects overlapping edits, and deletions require approval. Tiller verifies the applied files and runs any configured project checks before marking the build **Completed**. If a check fails after applying the patch, use **Retry verification** in the chat.

If the proposal’s hunk headers contain incorrect line counts, Tiller corrects the counts and runs Git’s normal validation. The run activity records the correction. A malformed proposal and a patch that conflicts with the current project produce different messages.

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

The Chats sidebar’s search button can search across projects and open a matching message. Unsent drafts and attached file references are stored by chat in the desktop profile.

In **Files**, click a file to preview it or return to its open editor. Right-click and choose **Edit file**, or focus the file and press **Ctrl+Enter**, to open it directly in the editor. Filter by path words or extension, such as `src ext:rs`. Use **Search in files** or **Ctrl+Shift+F** to search project contents. A match can open in the preview or jump to its line in the editor while preserving the draft.

Chat replies render as Markdown while Pi sends text. Tiller follows new output while you’re at the bottom and preserves your position when you scroll up.

The **Context** button in each chat shows the last measured context, the window Pi was given for that model, and the input, output, and cache tokens that Pi reported during the turn. Open a run’s **Context** tab to compare its model turns. Tiller shows when a turn started a fresh Pi session, reused a running Pi worker, or compacted history. A change in model, permissions, or tracked project resources restarts the worker and reopens the saved Pi history. Turns with image attachments or a Tiller-managed MCP grant use a dedicated worker. Model windows come from local provider metadata and may differ from subscription quotas.

**Pi → Diagnostics** shows how many Pi workers are idle. Tiller keeps up to six workers for up to 30 minutes. Provider cache warming while idle is a separate opt-in setting.

Open **Pi runtime** for the current project to see live cache decisions, refresh requests, completed refreshes, and the tokens Pi reported. This panel follows the most recent Pi worker for the project. **Pi session history** shows persisted cache usage for the selected branch and the cache misses Pi estimated from provider usage. Tiller includes confirmed refresh usage from an active run in that run’s token total and shows idle refreshes in session history. Refreshes can count against subscription quota.

Use **Preview chat input** to see the draft, reference excerpts, conversation seed, and project or run details Tiller will hand to Pi. **Send as chat** checks the preview version and routes the turn as a reply to the displayed model. **Trim to a fresh context** retains the visible transcript and lets you choose how many recent messages to carry into a new Pi session. Pi supplies system instructions, tool definitions, and any history from an existing session separately.

Choose **Compact now** in **Preview chat input** to have Pi summarize older history in the current session. It uses the retention settings for the active model and applies trusted project overrides. The result in chat shows the summary, Pi’s estimated context before and after compaction, and reported summary usage. Open **Pi session history** to browse **Retained messages** and any **Preserved system instructions** at the current checkpoint. The visible chat transcript remains available.

In **New project run**, choose **Preview run input** to review the first prompt for the selected model and commit. The file list comes from that commit. **Start reviewed run** checks the preview again before queuing. Steering queued before the first model reply is handled on a separate turn. The run’s **Context** tab in the desktop app keeps the latest 12 prepared inputs in local workspace storage, including steering and review turns. An input longer than 64 KiB is marked as truncated in that history.

After a completed chat reply or run turn, choose **Inspect Pi context** beside the reply or in the context meter. It shows the conversation, system instructions, tool declarations, and tool results Pi assembled before provider-specific conversion. The view omits image bytes, reasoning blocks, and provider transport fields. It marks messages that were shortened or omitted. Tiller keeps up to eight requests per turn and the most recent 64 turn snapshots in the private desktop workspace.

Use **Stop reply** to interrupt an ordinary chat response and **Retry reply** to try the same prompt again. While a reply is active, **Queue** saves one follow-up with its selected models and file references. If the active reply stops or fails, Tiller holds the follow-up until retry succeeds or you choose **Send queued instead**.

When Pi schedules an agent retry, the chat or run inspector shows the cause, attempt number, and time until the next attempt. Use **Cancel retry** while Pi is waiting. To switch providers after cancelling a chat retry, choose the other **Chat** model and select **Retry reply**. For a run, use the run’s resume controls when they become available. Agent and provider retry limits remain separate in **Pi runtime**.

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

In **Integrations → GitHub → Project repository**, expand **GitHub Actions**. Load runs, choose a job and select **Read step log** for the first 16 KiB. The GitHub account needs permission to read Actions in that repository.

### Stay signed in

Browser OAuth sign-ins in **Integrations** use the default system keyring on Linux. When the keyring is available, your sign-in survives closing and reopening Tiller. If it’s locked or missing, you can sign in for this session. Unlock the keyring and sign in again to save the account. **Disconnect** removes the saved sign-in. If the keyring is locked, Tiller stays disconnected and removes the saved sign-in when it can access the keyring again.

## Use MCP connectors

Open **Connectors → Available presets** and select **Slack**, **Atlassian**, **Figma Desktop**, **Linear**, or **Notion**. Click **Sign in** beside a remote service. Tiller checks for an existing Pi connection first, then asks Pi to start browser authorization if needed. Removing this preset from Tiller preserves the Pi account. Explicit **Sign out** also signs that shared account out in Pi. **Connect** checks the local Figma Desktop server. Selecting a provider name opens its advanced setup. For another provider, choose **Add MCP server** and enter a Streamable HTTP endpoint or a local executable with its arguments. **Check connection** lists the server’s tools. **Add and sign in** saves the server and starts Pi’s browser OAuth flow. You can also choose **Add server** and sign in later. Packagers enable Slack sign-in by supplying their registered public Slack client ID via the GitHub Actions variable or build environment variable `TILLER_SLACK_MCP_CLIENT_ID`. Register `http://localhost:48178/callback` on that PKCE-enabled app. A host configured with Tiller’s existing Slack public client ID can reuse that registration with its registered `http://localhost:48171/oauth/callback` redirect when the app is approved for MCP. Desktop users authorize their own account in the browser. Use **Provider setup** for the provider’s requirements.

Check the tools you want for the open project. Chats and Build runs can use those tools with either subscription model. The parent chat shows each requested call and its arguments. Choose **Allow once** or **Deny**. **Approval history** is available from Connectors and from the chat toolbar. It records which tool was allowed or denied and any result reported by Pi. Call arguments and result bodies stay out of the history. Automatic edit delivery controls how files reach the working project. Connector approval is required in every delivery mode. Plan and Review runs use read-only project tools.

On Linux, Tiller announces new approval requests to your screen reader when its window has focus. Press Tab to reach **Connector action inputs** and scroll through the exact arguments before making a decision.

Local MCP executables run in Bubblewrap with read-only system files, optional read-only paths you select, private writable storage, and network access. The sandbox hides Tiller’s state and the default Pi and Claude credential locations. Approvals are available through the desktop’s private IPC. The standalone HTTP runner does not expose connector approvals. Add local executables you trust. Tiller keeps its connector accounts and permissions in its private runtime directory. [Pi MCP servers](https://docs.pi.dev/latest/mcp)
