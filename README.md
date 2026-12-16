# Routine and Schedule Runners

Obsidian tools for stepping through task lists and tracking time blocks in Daily Notes.

## Setup

1. Copy the `.md` and `.js` files into one folder in your vault.
2. Enable Dataview's JavaScript queries. For Schedule Runner, enable Daily Notes and set its folder and date format.
3. Open `routine-runner.md` or `schedule-runner.md` in Reading view.

The Tasks plugin is optional; the runners use it for completion, recurrence, and custom statuses when available. Both runners edit your notes directly.

## Run a task list

Open **Routine Runner**, choose a note and optional section, select tasks, then start.

Both runners have a **Today** button beside the note search, using your Daily notes plugin's folder and date format. In task trees, the switches on the right include tasks in the run. Completion checkboxes stay hidden until you choose **Show completion checkboxes**.

```md
- [ ] Morning routine
  - [ ] Stretch ⏱️ 5:00
  - [ ] Push-ups 🎯 20
  - [ ] Make breakfast
```

Use `⏱️ mm:ss` or `⏱️ hh:mm:ss` for a time estimate and `🎯` for a count goal. Tasks without estimates have no countdown target. Nested tasks run in order; click the breadcrumb trail to work on a parent task.

| Control | Action |
| --- | --- |
| Done | Mark the task complete and record elapsed time (`🏁`) and count (`🥅`). |
| Skip | Move on without changing the task in the note. |
| Pause | Stop the task timer; time continues as unassigned time. |
| Pause runner | Take a break; task and unassigned time stop. |
| Stop | Return to task selection. |

A chime sounds when a task reaches its estimate. Desktop notifications appear where supported. Nothing completes automatically. Once every child has been completed or skipped, the runner asks you to choose a status for their parent.

Use **Show task tree** to inspect tasks. The tree lets you reorder tasks, add tasks, edit estimates, or right-click for statuses and deletion. These actions also update the source note. **Undo** on a processed task reverts that action and every later Skip/Done in the run.

The summary excludes breaks. Parent elapsed times include their children; the total counts that time once.

## Run a daily schedule

Add a `## Plan` section to a Daily Note:

```md
## Plan
- 0900 w "Work"
  - 0900 +25m "Pomodoro"
- 1000 p "Errands"
- 1100-1200 "Coworking"
```

**All schedule times are UTC.** The date picker uses your local date initially and remembers your last selection.

Open **Schedule Runner**, select the date, and start a planned block or enter a description under **Unplanned block**. Then choose the tasks to work on during the block. The runner records starts and switches under `## Actual` in that Daily Note.

- **Switch block** changes the current activity. Pause any running task timer first.
- **Start new block** records unplanned work.
- **Start new context** records overlapping activity; use **End** to close it.
- **Add context** on the active block starts a planned or unplanned context alongside it, even while its routine timer is running.
- Right-click (or long-press) an active block's or context's name to edit its tags and comment. The Actual line keeps the form `- HHMM <tags> <comment> <task links> ^id`: tags are the first space-separated word, and the comment is the rest.
- **Restart** returns to an ended planned block.
- Click a recorded time to edit it. Schedule edits have a ten-second **Undo** by default.

Indent blocks to nest them. `+25m` starts a timer when you start the block. A range such as `1100-1200` describes an overlapping context. Use `HHMM —` for an explicit main-block boundary. Blocks never start, switch, or end automatically.

When you enter a block or context, **Choose tasks for this block** opens. Tasks linked in the plan are suggested and selected initially. Both runners share the note search and task-tree selector: choose a note, then select whole task trees or individual branches using the same search, expand/collapse, enable/disable, and keyboard controls. No notes are suggested before you type, and only the chosen note is read to find tasks. You can choose another note to add more tasks while keeping your selection. Remove any task suggestions you don't want, then click **Use selected tasks**. You can also leave the selection empty to track the block or context without a routine.

To suggest a task in advance, link to a checkbox's Obsidian block ID:

```md
- 0900 w [[Tasks#^morning-routine]]
```

To run tasks at the same time as a block's own tasks, such as pomodoro timers, link them to an overlapping context. The block and the context each have their own routine:

```md
- 0900 w [[Tasks#^morning-routine]]
- 0900-1100 pom [[Pomodoro#^pom-set]]
```

Selected tasks appear with **Start routine** and the same task selection and execution controls as Routine Runner. Tasks from different notes have separate routine controls. Use **Choose tasks** to add tasks while working: the current task, timer, counts, and history continue, and additional tasks from the same note join the routine's queue. Pause running routines before removing existing tasks; removing tasks resets that block's routine selection.

Selections are saved as links on the current `## Actual` entry, leaving the plan's suggestions unchanged. Tasks without block IDs receive IDs when selected. Tasks in the Daily Note itself are linked as `[[#^morning]]`; tasks in other notes are aliased to their ID, as in `[[Tasks#^morning|^morning]]`, so all links look alike. The runner also adds missing schedule block IDs automatically; keep existing IDs when editing your plan.

To replan, add a `###` heading inside `## Plan` and write the replacement plan beneath it. Only the last revision is offered for starting; earlier plans and Actual records remain.

## Project codes

Edit `config.registry.projects` in `schedule-runner.md` to name your codes. The defaults include `w` (Work), `p` (Personal), and `運` (Exercise).

Combine codes with `/` for “and” (`p/運`) or `,` for “or” (`w,p`). Single-character codes can also be joined directly (`p運`). `parents` defines broader categories; `exclusive-groups` defines combinations that conflict.

Linked tasks show **Confirmed**, **Conflict**, or **Unconfirmed** according to their classification and the block's requirements. Unknown codes are unconfirmed.

## Saved state

Both `.md` configs set `cacheDir` to a `cache` folder beside the runners. To use another vault folder, set:

```js
cacheDir: "private/runner-cache",
```

Folders are created automatically. Move existing state files to the new folder before reloading both runners to keep your sessions. **Purge cache** resets the selected routine's saved state.

Caches contain private task text and timing data. The repository ignores `cache/` and runner state files, including sync-conflict copies. Exclude them when sharing a folder manually, too.

Task completion timestamps use your device's local timezone. Schedule block clocks use UTC.

## TODO

- [ ] Leave completed, manually entered Actual intervals alone unless they need IDs for runner controls or saved routines.
