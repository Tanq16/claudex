# Auto-compaction

Two things can compact a chat, and they work independently:

| | The agent's own | ClaudeX's |
|---|---|---|
| Starts at | 90% of the context | limits you pick, up to 85% |
| Default | on | off, turned on per project |
| When | in the middle of a turn, which then carries on | between turns, or after stopping one |

The agent's own compaction is the safety net. ClaudeX's runs earlier, at a point where the work can pause cleanly.

## The agent's own compaction

It is on by default for both agents, and their subagents compact themselves the same way.

- **Claude:** the [defaults](09-settings-defaults.md) set `autoCompactEnabled` to `true` and `env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` to `90`. Keep the two together, since without the percentage Claude also works with a smaller context window.
- **Older saved defaults** keep their old values. Click Use ClaudeX defaults in Settings > Config, or change both settings there. Then apply them and restart the session.
- **Antigravity:** ClaudeX starts its sessions with `AGY_CLI_AUTO_COMPACT_OVERRIDE=90%`.

## ClaudeX's compaction

The Auto-compaction button on a project page turns it on and sets the limits and what is sent. The settings are saved per project and kept while it is off. It needs no open browser.

One slider sets two limits, which start at 60% and 70%. The lower one can go down to 10%. The upper one sits 5 to 40 points above it, up to 85%.

| Context | What happens |
|---|---|
| Below the lower limit | Nothing. |
| Between the two | Nothing is interrupted. ClaudeX compacts once the turn and its subagents have finished. |
| At the upper limit | ClaudeX stops the turn and its subagents, compacts, then asks the agent to continue the stopped work. |

What it sends is `/compact` unless you change it. Add instructions after the command to say what to keep, such as `/compact keep the decisions`. A saved prompt or playbook can replace the command. If you delete it later, ClaudeX sends `/compact` again.

### When a turn is stopped

- **Current tool call:** it finishes first. A subagent Claude is waiting on counts as that call, so it finishes too.
- **Other subagents** are stopped, and start over if their result is still needed. A wider gap between the limits makes this rarer.
- **Continuing:** the agent gets a prompt quoting the messages you sent since your last request was answered. ClaudeX's own prompts are left out of the quote.

### When it does not compact

- **Skipped:** a turn that you stopped, that failed, or that left an approval waiting does not start a compaction. The next turn that ends cleanly does.
- **Failed:** a compaction that fails, that you stop, or that a restart cuts off is dropped. If it had stopped your work, the chat says that the work has not continued, except after a restart.
- **Still full:** when compacting leaves the context at or above the lower limit, the chat says so. ClaudeX tries again only after the context has dropped below the limit and filled back up. The agent's own compaction still covers it.
- **Large results:** ClaudeX reads the size from the agent's own messages. One very large tool result can jump past the upper limit before the turn stops.

## With schedules and playbooks

When a turn ends, ClaudeX sends whatever is due in this order:

1. The compaction
2. The prompt that continues stopped work
3. A timed message that is due
4. The next step of a playbook
5. The next run of a repeating task

Messages you typed during a compaction or a playbook go once it is done.

- **Between steps:** a playbook or a scheduled run can be compacted between two steps. It then carries on with the next step, and no continue prompt is needed.
- **In the middle of a step:** past the upper limit, the step is stopped, compacted, and continued. The next step waits for the continued work to finish.
- **Run count:** a run that was compacted partway is still one run.
- **Repeat:** the wait starts after a compaction that follows the run, so the gap is never spent compacting.
- **Every N hours:** a run that comes due during a compaction is skipped.
- **A failed compaction** pauses the playbook it interrupted. In a scheduled run, it drops the steps that are left, and the task goes on with its next run.

Turn ClaudeX's compaction on for a Repeat task with a short wait or no cap. The agent's own still covers it at 90%, but it can land in the middle of a step. With both off, the task ends when the context is full.
