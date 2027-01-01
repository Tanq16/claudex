# Chat

The chat shows replies, tool calls, subagents, background commands, and workflows as they happen.

- **Finished turns:** when a turn ends, its thinking, tool calls, subagents, and short notes fold into one line above the reply, and a click opens them. Answered questions, plans, commands you deny, errors, messages over 600 characters or with an image, and anything still running stay visible.
- **Approvals:** cards answer tool permissions, questions, plans, and MCP prompts. A pending approval in a project that is not on screen raises a toast.
- **Flagged commands:** Claude Code asks about some shell commands even in Bypass, when it cannot rule out a dangerous removal. ClaudeX denies one that gets no answer within 3 minutes, and tells Claude to rewrite the command or carry on without the removal. Prompts from your own ask rules wait for you.
- **Composer:** it switches the model, effort, and permission mode, and suggests slash commands. On a phone, one button opens all three, and Enter starts a new line, so only the Send button sends. Esc stops the turn.
- **Messages during a turn** queue until it ends. Each queued message can be removed or sent at once.
- **Images:** pasted and dropped images reach the model inside the message, up to 32 MiB per message. Other files go in through the file tree's Upload button.
- **Images in replies:** an image an agent writes as Markdown, such as `![mock](docs/mock.png)`, shows in the chat when the file is inside the project, and a click opens it full screen. Images a tool returns stay inside that tool's row until you open it. A `<picture>` with a light and a dark version follows ClaudeX's Light mode switch, here and in file previews.
- **Dictation:** the mic beside Send types for you. [Dictation](06-dictation.md) covers it.

## Prompts and playbooks

The Prompts and Playbooks button beside the schedule button, or ⌥+L (Alt+L), lists what you saved, most used first, with a preview. The list filters by kind, and search matches a title, then the content.

- **Prompt:** picking one puts its text at the composer's caret, with a space where it would touch a word.
- **Playbook:** a list of prompts sent one after another. Picking one sends its first prompt, or waits for the current turn to end.
- **Managing:** the plus button adds one, and each row's menu has Edit and Delete.
- **Storage:** both live in `~/.config/claudex/snippets.json`, shared by every project and every device.

## How a playbook runs

ClaudeX sends a playbook itself, so closing the browser does not stop it. Its progress shows above the composer in every tab.

- **Next prompt:** it is sent when the turn before it ends and that turn's subagents and workflows are done. If they report back in a turn of their own, that turn has to end too.
- **Waiting:** the row shows how many subagents it waits for, and Send now skips the wait. Background commands are not waited for, since a dev server never ends.
- **Pausing:** a playbook pauses when you stop its turn, when a turn or a compaction fails, at a usage limit, and at a restart. The step it was on is marked as not finished.
- **Resuming:** Resume asks the agent to finish that step, quoting the messages you sent it, then sends the next one. Skip to next step leaves the step as it is.
- **Plans:** an Antigravity turn that ends with a plan to approve pauses the playbook too. Its step counts as finished, so Resume sends the next one.
- **Your own messages:** one typed while a playbook runs waits until the playbook ends.
- **Several at once:** a second playbook waits for the first to finish. A timed one goes ahead of a paused one. Removing a paused playbook leaves the next one paused.

A playbook can also be [scheduled](04-scheduling.md), or sent as the project's [compaction](05-auto-compaction.md).
