# Scheduling

ClaudeX can send a message later, or keep sending one, with no browser open. The schedule button between the context ring and Send opens the form, prefilled with the composer's text.

| Kind | Sends | Run cap starts at |
|---|---|---|
| Once | one time, in 15 minutes, 1 hour, or 3 hours, or at a time you pick | always one run |
| Repeat | now, then again a set number of minutes after each run ends | 20 |
| Every N hours | now, then on the hour every 1 to 168 hours | no cap |

- **What it sends:** a typed prompt, a saved prompt, or a [playbook](03-chat.md). A saved one is copied when you schedule it, so later edits do not change the schedule.
- **Text only:** scheduling is unavailable while images are attached.
- **Storage:** schedules live in `~/.config/claudex/state.json` with their project.

## Once

The message waits above the composer in every tab, with a countdown, Send now, and Remove. The composer stays usable, and a project can hold several timed messages.

- **During a turn:** a message that comes due mid-turn sends when the turn and its subagents end. Send now does not wait for the subagents.
- **During a playbook:** a timed prompt sends between two of its steps. A timed playbook waits for the running one to finish.
- **Missed:** a message that came due while ClaudeX or the session was stopped comes back marked overdue. It waits for Send now or Remove.

## Repeating tasks

A project runs one repeating task at a time. One run is the prompt, or the whole playbook, and each run shows in the chat.

Pick by what should stay fixed, the gap or the clock:

- **Repeat** keeps the gap. The wait is counted from the end of a run and its subagents, and 0 minutes starts the next run right away. It suits work whose length varies, since the wait leaves room for usage limits.
- **Every N hours** keeps the clock, counted from the hour the task was created. A run that comes due while the session is busy is skipped rather than sent late.

| When a run comes due | Repeat | Every N hours |
|---|---|---|
| a turn, its subagents, or a compaction is going | waits, then sends | skipped |
| a playbook is sending | waits, then sends | skipped |
| a playbook is paused | sends | sends |
| ClaudeX is stopped | sends one interval after the session is back | skipped |

- **Timing:** ClaudeX checks for due runs once a minute, so a run can start up to a minute late.
- **Run cap:** the task ends after that many runs. 0 means no cap. Runs already made still count after a restart.
- **Composer:** it stays locked while a task exists, and shows what is sent, the cadence, the run count, and the next send.
- **Dashboard:** a session with a task leaves the header's session list and shows under Schedules on the Dashboard.

## Stopping and failing

- **Stop on a turn** ends only that run. The task sends again at its next one.
- **Stop scheduled task**, beside the permission mode, ends the task. A turn already running keeps going.
- **A failed step** drops the rest of that run, and the next run starts at the first step. With a 0-minute Repeat, the next run waits one minute.
- **The task ends by itself** at its run cap, when a send fails, and when a turn ends because the context is full. An Antigravity task also ends when its quota runs out, or when one prompt is larger than the model's context window. The chat says why.

A long task fills the context, and a full context ends it. The form says where the project compacts, and warns when nothing will. [Auto-compaction](05-auto-compaction.md#with-schedules-and-playbooks) covers how the two work together.
