# Tiller user guide

Tiller runs a coding agent called Pi on your Linux desktop. You choose a model, give it a project and review what it did in the same window. This guide follows [Tiller 0.2.1](INSTALL.md).

[First project](#your-first-project) · [Stop and retry](#stop-and-retry) · [Review changes](#projects-and-tasks) · [Teams](#teams) · [Tools](#mcp-servers-and-connectors) · [Settings](#settings) · [Troubleshooting](#troubleshooting) · [Keyboard](#keyboard)

## Your first project

Start with a file you can check by eye. In a terminal, go to a directory where you can create a new folder. This example creates a local Git repository called `harbour`. The name and email apply to the example commit only. Nothing is pushed.

```sh
mkdir harbour &&
cd harbour &&
git init &&
printf '%s\n' 'The harbour opens at 9.' > README.md &&
git add README.md &&
git -c user.name="Harbour Demo" -c user.email="demo@example.org" commit -m "Record opening time" &&
pwd
```

Keep the path printed by `pwd`. If `harbour` already exists, choose another parent directory and start again. The commit gives you a baseline for checking edits later.

1. Open **Tiller**. Press **Ctrl+,** and choose **Accounts**. Sign in or use **Add key** for your provider, then check **Models**. Close Settings.
2. On the empty screen, choose **Add project**. You can also press **Ctrl+K** and search for **Add project**. Use **Browse** or paste the full path into **Project folder**. Leave **Check command** and **Setup command** empty. Choose **Add project**.
3. Open **New chat**. Check that **harbour** appears below the message box and select a model. Review the [permission mode](#the-chats-home) before sending. The default, **Full auto**, allows edits and commands. A request to leave files alone is only an instruction to the model.
4. Paste the question below and choose **Start chat**.

> What time does the harbour open? Quote the line and leave the files alone.

Check that the answer quotes “The harbour opens at 9.” The file gives no time zone or closing time. If the answer includes either, ask where it came from. Open **Changes** and check for unexpected edits.

![A Tiller project chat with the harbour question and a reply quoting the opening time](screenshots/harbour.png)

*A simulated reply in Tiller 0.2.1. The Changes panel confirms that no files changed.*

To compare the reply with the source, open **Files** on the right and select `README.md`. The **Code** view displays the file above the terminal.

![The Code view shows the original sentence in README.md with the harbour terminal below it](screenshots/harbour-file.png)

## The chats home

Press **Ctrl+N** to return to the new chat screen. The controls under the message box decide where the work happens, which model receives the request and what the agent can do.

- Select a project to work from its Git history. **No folder** starts a conversation without selecting project files. If the box says **Add a folder first**, register a project before continuing.
- Choose a specific model or **Pi default** where offered. The default follows that provider's Pi configuration.
- Select **Plan** to discuss an approach before making changes. **Edit auto** allows edits and asks about commands. **Full auto** lets the agent edit and run project commands without asking each time. Tool approvals can still apply.

**Run options → Run on two models** sends the same request to two providers. Both requests can count towards provider usage. Avoid running competing edits on the same files. For a single answer, use **Start chat**.

## Chats

Open a chat from **Recent chats** or the sidebar. Expand a tool step to inspect what ran and what came back. Use **Shift+Enter** for a new line or **Alt+Enter** to queue a follow-up while the agent works.

To switch models, open the model selector in the chat. If it says **not available now**, reconnect the account or choose another available model. To change the chat title, select **Rename chat**, then press **Enter** to save or **Esc** to cancel.

### Stop and retry

In a solo chat, click **Esc stop** beneath the message box or press **Esc** with the cursor in the box. Stopping a reply cannot undo an edit or a request already sent to an external service. Read the partial reply, inspect **Changes** and check any external result before trying again.

The next action depends on what Tiller could establish about that attempt.

| What you see | What to do |
| --- | --- |
| No reply for two minutes | Check the last tool step. A quiet task can still be running. Use **Stop** to interrupt it, or **Retry** if offered and safe. |
| **Retry in this chat** | The initial task did not start or finish successfully. This sends its saved request as a chat message. The original run and its verification record stay unchanged. |
| **Retry reply** | Retry the interrupted follow-up. Tiller keeps the earlier attempt and any partial reply. |
| **Try another model** | Choose an available GPT or Claude model for this one retry. Review what will be sent and any possible charges, then approve or continue without changing. Your chat's selected model stays the same. |
| **Continue without replay** | Local work ended, but the outcome is unknown. Check the project first, then choose **Continue** to proceed without sending that request again. Queued messages may still run. |
| Delivery unconfirmed | Use **Open session history** and check the sender's results. Tiller has not automatically resent the message. |

![A blocked harbour task offers Retry in this chat beneath the provider error](screenshots/retry.png)

*The simulated provider failed on the initial request. A failed follow-up may show only a message to check your sign-in, key and chosen model. Fix the connection and check the work before resending.*

For example, asking again for the opening time is reasonable after checking that no files changed. If you asked an agent to open an issue, look for that issue on the service first. A missing reply does not tell you whether the service created it.

If the stopped request has no retry button, wait for the status to settle. Tiller needs confirmation that earlier local work ended before it can retry an interrupted request. Avoid starting the same work in a second chat while the first is unresolved.

## Projects and tasks

**A solo chat can edit your project folder directly.** In 0.2.1, **Run options** describes a Git worktree, but solo chats with a permission mode operate in the selected folder. Commit or back up any work you want to keep before asking for edits. Use a disposable copy when you need isolation.

For an editing exercise, start another chat in **harbour**, choose **Edit auto** and send this request.

> In README.md replace “9” with “09:00”. Keep everything else, including the final newline, unchanged.

Select **Changes** and open `README.md`. Look for this single replacement.

```diff
-The harbour opens at 9.
+The harbour opens at 09:00.
```

In the terminal where you created the example, run `git diff -- README.md` to compare the file with the original. Use `git status --short` to check for other edits.

If another line changed, click it in **Changes**, write what to restore and choose **Add comment**. Send the collected comments to the agent, then check the revised diff. When a review is pending, choose **Return for another pass** or **Accept** after examining all the changed files.

Use **Code** to browse the project. The side panels include **Files**, **Search**, **Comments**, **History**, **Context**, **Usage** and **Records**. The **Terminal** runs a real shell. Commands you type there can change your files.

### What the agent can read

Pi can read files outside the project. Tiller blocks known credential locations, but a secret in an ordinary text file may still be readable. File contents used in a request can reach the model provider. Use only data you are allowed to share. See [what Pi can read](../SECURITY.md#what-pi-can-read).

For access beyond the project, inspect **Settings → Project overrides**. Grant **Edit** or **Run** only for the directories that need it. Removing a grant does not prevent ordinary file reads.

## Teams

With OpenCode Go connected, **Recommended** offers a manager, a Build lane and a separate Review lane using available Go models. Check the displayed models and edit them before creating the team. If a preferred model is missing, Tiller shows the available choice instead. An independent review needs two recognised model vendors and real review evidence. If no configured Go reviewer is available, the team can ask you to approve one available GPT or Claude model for that task's current checkpoint. The decision shows that project context will be sent and charges or plan usage may apply. You can continue without the premium review. Tiller will not switch to a premium model without your choice, and an approval for an older checkpoint cannot authorize a new one.

On Linux, Tiller includes a private Vince helper and Python runtime. Agents can inspect the open project or Tiller's private Vince store without setting up an MCP server. A ledger status is recorded evidence, not proof that a test ran or a review passed.

Use a team when you want separate sessions to build and review a change. The manager coordinates the work. Each lane has a model, permissions and a working copy.

### Create a team

Open **Board → New team**. To split the harbour edit and its review, walk through the setup with **Next**.

1. **Start from**. Pick **Builder and reviewer**. In 0.2.1, choose a **Daily token budget** when prompted. **No local limit** removes the local cap. Your provider's charges and limits still apply.
2. **Manager**. Choose an available model and use the conversation as the work source.
3. **Lanes**. Check the **Build** and **Review** assignments. If **Opposite vendor** cannot resolve to an available model, check your second provider or choose a supported reviewer.
4. **Who decides**. Use **Ask me** for actions you want to review and **Never** for actions the team must refuse.
5. **Limits**. Check the budget, what happens when it runs out and the plan requirements. Choose **Create team** when the settings match your intent.

![The Lanes step assigns implementation to Build and independent review to Review](screenshots/team-lanes.png)

*The 0.2 team wizard. Check the model and permissions on each row before continuing.*

### The board

Read **Needs you** in the manager column first. Check each lane's status and budget before assigning more work. Use **Pause all** to pause the team or **Team settings** to revise its configuration.

![Team board with the manager's backlog and separate Build and Review columns](screenshots/board.png)

*An example 0.2 board with both lanes idle. The manager's backlog is empty.*

### The team channel

Send a message below the board to address the manager. Start with a lane name such as `@Build` to address it directly. A useful review request names the observable result, for example “Check that only the time changed and the file still ends with a newline.”

### Safety rails

Check the actual diff and the reviewer's findings before approving a merge. A budget limits local token accounting. It cannot guarantee the final amount on a provider invoice.

## PA, your personal assistant

Open **PA** in the title bar for a conversation across teams. Try asking which teams need a decision. Check which managers PA can contact before approving a recommendation.

## Decisions and notifications

Open **Needs you** and read who is asking, the proposed action and the available choices. Check the target project before answering. **Settings → Operations** includes quiet hours and controls for pausing new work. **Phone access** uses Tailscale for access from a phone on your private network.

## MCP servers and connectors

An MCP (Model Context Protocol) server makes tools available to the agent. For example, a service might offer separate tools for reading an issue and adding a comment. To let a project read issues, leave the comment tool unchecked.

1. Open **Settings → Tools & connections → Add or manage MCP servers**. Choose a trusted entry under **Ready servers** or expand **Add a custom server**. A custom server can use **Remote HTTP** or a **Local executable**.
2. Connect the server and choose **Inspect** beside its name. This can start a program or contact the service. Review the tools it reports.
3. In **Tools & connections**, check **General defaults** first. New servers can expose all their tools by default. Select **Choose tools**, then **Save general defaults**. An empty selection allows none.
4. Select **Project settings**, check the project folder and use **Choose tools** to select just the tools it needs. Choose **Save project override**. Start a new chat to use the changed selection.

Project overrides take precedence over general defaults. Sign-ins remain shared. When an approval appears, check the tool name and arguments before choosing **Allow once** or **Deny**. Use **Show approval history** in MCP setup to revisit earlier decisions.

Local servers run with network access. Use only software you trust. For local commands, enter the executable and one argument per line in their separate fields. Run `npx` or `uvx` directly with an exact package version and a cutoff date. Use **Add variable** for a required environment variable and mark sensitive values secret.

For script connectors and their credentials, open **Tools & connections → Manage connectors and keys**.

## Settings

Press **Ctrl+,** and search for a setting by name.

| To change | Open |
| --- | --- |
| Provider sign-in, keys or default model | **Accounts** or **Models** |
| Pi startup, context compaction or automatic retries | **Pi launch** or **Compaction and retries** |
| Resources and folder access for a project | **Project resources** or **Project overrides** |
| Recurring work | **Schedules** or **Background tasks** |
| Team instructions and operational controls | **Harness** or **Operations** |
| App details and a diagnostic report | **Diagnostics** |

For a background task, select **Show output** to follow it while it runs. Tiller hides recognized credential patterns; text that could be part of a credential may wait for more output or a line break. The filter cannot recognize every secret, so avoid printing credentials. If saving output fails, the task and its completion message warn that the file may be incomplete.

### Stay signed in

Tiller uses the Linux desktop keyring for saved provider keys. If it is locked, unlock it and check **Accounts** again. Install only trusted Pi extensions, since they run inside Pi and can access keys in memory. See [provider key protection](../SECURITY.md#provider-keys-what-is-protected-and-what-is-not).

### Connect OpenCode Go

In **Accounts**, find **OpenCode Go** and select **Connect**. Open the linked OpenCode Console, select a workspace with a Go subscription, and create a personal API key from the account menu. Paste the key into Tiller and save it. The key stays in your system keyring; Tiller refreshes Pi's available models after saving. Select an OpenCode Go model in the chat model menu.

The bundled Pi supports an API key for this provider, not a browser-only sign-in. OpenCode's separate setup CLI also imports workspace policies, tools and settings; Tiller does not run it. Go and OpenCode's pay-as-you-go provider are separate choices. Saving a key does not verify its validity or subscription: if a request fails, check the workspace, subscription and key in OpenCode Console. If no Go models appear, refresh the provider list and check your Pi version.

## Back up a workspace

Open **Settings → Workspace backup → Export backup**. Store the JSON file privately. It includes project records, chat messages and run history. Conversation text can contain sensitive information.

Back up your project files separately. The export excludes image attachments, Pi session history, notebooks, teams, folder grants, workspace settings, credentials, connectors, schedules and background task output.

To restore, select **Choose backup**, check the project, chat and run counts, then choose **Import backup**. Matching project folders are reused. Locate any missing folders before using them. Each import creates new copies of chats and runs, so check for an earlier import before repeating it.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| **Start chat** is disabled | Confirm a folder is registered, a model is selected and the message contains text. |
| Tiller cannot add the folder | Use an absolute path to a local directory you can open. If you need a clean starting point, create the [sample project](#your-first-project). |
| Claude models are missing | Check that the [Claude Code CLI](https://code.claude.com/docs/en/setup) is installed and signed in. |
| A draft reappeared after sending | Check the conversation before resending. If the first send arrived, remove the duplicate draft. |
| A reply appears stuck | Inspect the last step and follow [Stop and retry](#stop-and-retry). |
| A tool is missing | Check the selected project's override, inspect the server and open a fresh chat. |

For a reproducible problem, note the version in **Diagnostics** and the smallest steps that reproduce it. Remove personal information, keys, private paths and prompts from any attachments. [Report ordinary bugs](https://github.com/elroykanye/tiller/issues) or [report a security issue privately](../SECURITY.md).

## Keyboard

| Keys | Action |
| --- | --- |
| Ctrl+K | Search files, tasks and commands |
| Ctrl+N | Start a new chat |
| Ctrl+, | Open Settings |
| Ctrl+\\ | Open Code |
| Ctrl+1 to Ctrl+9 | Jump to a task |
| Enter | Send a message |
| Shift+Enter | Insert a new line |
| Alt+Enter | Queue a follow-up while the agent works |
| Shift+Tab | Cycle through permission modes |
| Esc | Stop an active reply from the message box or close an open dialog |

[Installation and upgrades](INSTALL.md) · [All documentation](README.md)
