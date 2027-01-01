# Subagents and delegation

For parallel edits, ask the agent to delegate each task in a separate Git worktree. **Uncommitted edits stay behind.** Without isolation, agents can edit the same files.

- **Same project**. The worktree starts at the parent thread's commit. Commit any required edits first.
- **Another project on the same machine**. The task runs in that project's folder, or in a worktree from its default branch. Moving the parent to another project leaves the task where it is. Deleting the parent or removing its project also deletes the task.
- **[Linked machine](./remote-access.md#link-another-environment)**. The worktree uses the target project's remote default branch when available. If it needs changes from your feature branch, give the agent a patch or a commit it can fetch.

Use `@` to suggest another model. A delegated agent can't exceed the parent's [permissions](./permission-modes.md).

Expand the work duration or tap the mobile agent count. Open a delegated thread to send instructions or approve work. Provider-native agents are read-only here. Message their parent instead.

Stopping the parent also stops delegated work. Finish or cancel it before archiving. Ask the parent to [watch PRs](./source-control.md#linked-pull-requests-and-watching).

## Captains (Labs)

A captain is a thread that runs other threads for you. You talk to the captain, and it starts, checks and corrects the rest. It leaves the work itself to them: even a small request, such as looking something up or changing one line, goes to a thread. Its chat holds only what you write and what it decides to tell you.

1. Turn on **Settings → Labs → Captain mode**.
2. Open a new thread and type `/captain`, alone or followed by what you want done. To turn an existing thread into a captain, type `/captain` there between turns, or right-click it (long-press on a phone) and choose **Make captain**. It keeps its history and waits for your next message.
3. Ask for something. Write again whenever you like: a captain reads your message even while it works. The last line of the chat shows what it is doing, then how many threads are working or need you.

In the sidebar, a captain's card has one line in its own words about where the work stands, such as "Fixes pushed, waiting on CI". It keeps that line up to date as things change. Below it are how many of its threads are working and how long they have been at it. On a phone, the line is under the captain's title in the thread list. Stopping the captain clears it.

When a thread needs something only you can give, it shows up above the message box in the captain's chat: a question with its choices, an approval, a secret or a sign-in. Your answer goes straight to the thread, so you never have to open it. A sign-in shows what to do instead, and you finish it outside T3 Code. The captain answers the questions it can settle itself. When it needs a decision of its own from you, that shows up in the same place while it keeps working. Pick an answer, or just write back: writing anything else closes its question.

Its threads show only in the captain's thread details (**Agents** on a phone), with the ones that need you first and the model each one runs on. When they all run on the same model, it is named once at the top. Open one to read along, or click its pull request to review it. To change what a thread does, tell the captain, or write to the thread yourself: its message box works like any other. The captain hears what you wrote there with the next message it gets. **Ask the captain** in an open thread takes you to its chat.

To hand a captain a thread you already have, drag the thread onto the captain in the sidebar, or right-click it (long-press on a phone) and choose **Move to captain**. It keeps its history and goes on with its work. The captain reads where it stands, tells you, and carries on with it or asks what you want. To take a thread back, right-click it in the captain's thread details (long-press under **Agents** on a phone) and choose **Remove from captain**. You can take back threads the captain started, too.

A captain runs threads on its own machine. When you move a thread to a captain on another linked machine, T3 Code first asks to [move the thread there](./remote-access.md#continue-a-thread-on-another-machine) with its conversation and code, where it continues its work before the captain takes over. The thread has to be idle, and you move one at a time.

- The eye button in the thread details shows the work a captain keeps out of the chat.
- The stop button stops the captain and every thread it runs.
- **Stop being captain** turns it back into a normal thread and shows everything it did.
- When you archive or delete a captain, or it stops being one, the threads you moved to it come back to your sidebar.
