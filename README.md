# Routine and Schedule Runners

Obsidian tools for stepping through task lists and tracking time blocks in Daily Notes.

## Setup

1. Copy the top-level `.md` and `.js` files and the `schedule/`, `routine/`, and `shared/` directories into one folder in your vault. Keep their relative paths intact.
2. Enable Dataview's JavaScript queries. For Schedule Runner, enable Daily Notes and set its folder and date format.
3. Open `routine-runner.md` or `schedule-runner.md` in Reading view.

The Tasks plugin is optional; the runners use it for completion, recurrence, and custom statuses when available. Both runners edit your notes directly.

## Code structure

- `schedule-runner-ui.js` and `routine-runner-ui.js` mount and coordinate the two Dataview views.
- `schedule/` contains the schedule registry, block parsing and editing, mode analysis, timeline, time map, and scheduled routine integration.
- `routine/` contains the reusable task selection, task editing, session and run views, plus standalone cache persistence.
- `shared/` contains cache path utilities and notifications. Stylesheets live alongside their runner modules.
- `schedule-runner.js`, `routine-runner.js`, and `routine-runner-embed.js` provide the core and reusable component APIs. The Node tests use these entry points directly.

The runners load native JavaScript modules directly from vault resource URLs without a build step. Obsidian caches JavaScript modules until the application is reloaded. Reload Obsidian after editing a module. Run the regression suite from the routines directory using Node 22.13 or later with `node --experimental-vm-modules --test tests/*.test.js`.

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

Add planned intervals to the Daily Note. All schedule clocks use UTC. The date picker starts on the local date and remembers your selection.

```md
## Plan
- 0900-1100 w Work ^p-work
- 0910-0940 Draft report [[Tasks#^draft]] ^p-draft
- 0910-0935 Pomodoro ^p-pom
```

Use **Time → Calendar** for the timeline and **Block details** for the active cards and block picker. The timeline shows Plan and Actual side by side and continues past UTC midnight. Scroll toward the bottom to automatically extend the timeline by another day. Today opens at the now line. Select a block to inspect its times and actions. Use **Open daily note** in the **⋯** menu to open the selected Daily Note in another Obsidian tab. Refresh and Undo are available as icons beside the main navigation.

- Overlapping plans appear side by side. Drag along the narrow right edge of Plan, or through empty Plan space with a mouse, to create a block, including during an existing plan. Click or tap a block first to select it. Select the start or end time button to enter an exact UTC time. For an ended Actual block, enter `-` as the end time to continue it to now: it reopens as the same entry, refused while a conflicting block is active or a conflicting block came after it. Drag the selected block to move it or drag its top or bottom edge to resize it. Other blocks keep their times.
- Creating, moving, or resizing in either column snaps to the nearest unselected block’s start or end in Plan or Actual, or to the Now line on today’s calendar, within two minutes. Otherwise it snaps to the nearest five-minute mark. The details row above the calendar shows the proposed start and end while you drag. Choose **Select region**, then click a highlighted block and drag it to move the selection together with its spacing intact. **Undo time change** restores the previous times for the entire edit and stays available until the next schedule change.
- **Add since…** on the Now line starts an ongoing activity at an earlier time. Select a block’s end, click empty timeline space, or choose **Now**. Edit the selected UTC time if needed, then choose **Choose block →** to select the activity.
- **Start** records an occurrence at the current time. **Move plan to now** changes the plan. The picker includes earlier missed blocks, restarts, and unplanned activities.
- Right-click a calendar block to open the same actions as its timeline details. Active Actual cards in **Block details** also show their start time, **Edit tags and comment**, **Choose tasks**, **Switch**, **End**, and **Delete** directly. Edit tags and comment together in a single field, keeping the task links. **Continue now** opens a new Actual entry for the same block with its own Markdown anchor. Continuing from Actual carries forward that entry’s tags, description, and task links. Continuing from Plan uses the current plan.
- Choose **Delete** from a Plan or Actual block’s actions and confirm to remove that entry. Its corresponding entries in the other column and any linked tasks remain. Pause a running routine before deleting its active block. **Undo** restores the entry.
- The **Start a block** section is always available at the bottom. Start a planned or unplanned block there while other blocks are active. **Switch** on an active occurrence ends that occurrence and starts the selected one at the same instant. **End** closes the occurrence. Pause its running routine before ending or switching it.
- The runner matches comma-separated tags from the first token of a block against mode patterns in `config/time/modes.json` at the vault root (configurable via `config.modesPath`). Named groups determine exclusivity, color priority, and analysis rows. See [Mode groups](#mode-groups).
- Drag to create Plan or Actual intervals that cross midnight or start afterward. Hours continue counting on the same note, so `2330-2515` represents 23:30 through 01:15 the next UTC day. Older Actual ranges that wrap to a smaller clock value also retain their early-morning display. Overlapping Actual intervals appear side by side.
- Drag along the right edge of Actual to log a completed block, including during an existing block. With a mouse, you can also drag through empty Actual space.
- Drag a completed Actual block to move it or drag either edge to resize it. An active block has a draggable start edge and stays open until you choose **End** or **Switch**.
- Active occurrences have an open range such as `0910-`. Each stays open until explicitly ended or switched, even after its tasks finish or the scheduled end passes. Final sleep blocks can also end at the next Daily Note's first activity. Select a recorded start or end time on an active card or in **Time → Log** to edit it.

### Quick commands

Press **Ctrl+K** (**Cmd+K** on macOS) while the Schedule Runner tab is focused, or select **›** beside Undo, to open the command line. Set `commandHotkey` in `schedule-runner.md` to use another key, for example `"Mod+Shift+Space"`. In the command line, ↑/↓, Ctrl+J/K or Ctrl+N/P move through suggestions.

On mobile, tap the round **›** button that stays at the bottom-right of the view. Chips under the input insert the command letters, common `@-N` times, or **Now** without closing the keyboard, and tapping a suggestion runs it.

| Command | Action |
| --- | --- |
| `c w email` | Create: start now. Refused while a block from a different member of an exclusive group is active; end it or use **Switch** first. |
| `c w email @-3` | Start 3 minutes ago (`@-1h30` also works). |
| `c w email @1405` | Start at 14:05 UTC. After midnight on the previous day's note, `@0030` means 24:30. |
| `c x reddit @1405-1420` | Log a completed interval without touching active blocks. |
| `co w email` | Create, then open the new block's details, for example to choose its tasks. Takes the same times as `c`. |
| `.` | List active blocks; Enter ends the highlighted one. Type `. dish` to filter. |
| `. @-2` | End the highlighted block 2 minutes ago. |
| `.. @-2` | End every active block 2 minutes ago. |
| `e dish` | List the note's Actual blocks (active first); Enter opens the highlighted one as `p dishes @0900-0930`. Change the text or times and press Enter to save, or Esc to go back. Giving an active block an end time ends it. |
| `e dish @-3` | Move the matching block's start to 3 minutes ago without opening it. |
| `o dish` | Open the highlighted block. An active block opens in **Block details** with **Choose tasks** showing. A finished block opens selected in the Log. |
| `d dish` | Delete the highlighted block. |
| `u` | Undo the last change, the same as the **↶** button. |

Every command starts with a letter (`c`, `co`, `o`, `e`, `d`, `u`) or `.`. Open, edit and delete work on any day's note; creating and ending need today's or yesterday's. Undo after a quick command doesn't expire until the next change.

Suggestions list your recent Actual activities from the last three weeks, ranked by frequency with recent use weighted more heavily. The line above them previews exactly what Enter will do. Enter runs the highlighted suggestion, Tab copies it into the input, and Shift+Enter runs the text exactly as typed. Commands that would end or switch a block whose routine timer is running are refused. 
Use `HHMM- z` in both Plan and Actual for sleep at the end of a day.

```md
## Plan
- 2300- z Sleep

## Actual
- 2330- z Sleep
```

The runner infers each sleep end from the earliest activity in the corresponding section of the following Daily Note. For example, a planned start at `0700` the next day ends the Plan sleep at `3100` on its original note. Actual sleep uses the next day's Actual start and counts as completed in Time once that activity exists. The open range stays in Markdown, so the inferred end follows changes to the next day. If the following section has no activity, sleep stays open. Explicit end times take precedence, and older start-only final sleep blocks are also supported.

Existing start-only entries, nested plans, `+25m` annotations, and `HHMM —` boundaries remain readable. The timeline infers a legacy span from its enclosing interval or next main-line boundary. A question mark marks an unspecified end. Editing a span can make neighboring legacy spans explicit to preserve their timing.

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

Unlinked tasks start unchecked in **Choose tasks**. You can select a single nested task or select its parent to include the entire branch. Selections are saved as links on the block you opened in Plan or Actual. Tasks without block IDs receive IDs when selected. Tasks in the Daily Note itself are linked as `[[#^morning]]`; tasks in other notes are aliased to their ID, as in `[[Tasks#^morning|^morning]]`, so all links look alike. The runner also adds missing schedule block IDs automatically; keep existing IDs when editing your plan.

Timeline edits update the current plan in place. To keep a revision yourself, add a `###` heading inside `## Plan` and write the replacement beneath it. Only the last revision appears in the timeline and picker. Earlier revisions still resolve historical Actual links.

## Mode groups

The shared `modes.json` has two top-level objects, `groups` and `modes`. The former defines relationships across modes, and the latter contains the individual mode definitions and default settings. The current Intentional group looks like this:

```json
{
  "groups": {
    "intentional": {
      "members": ["w", "p", "f", "z", "x", "?"],
      "exclusive": true,
      "analysisRow": true,
      "colorPriority": 1
    }
  },
  "modes": {
    "w": { "label": "Work", "pattern": ".*w.*", "color": "#3296ff" },
    "p": { "label": "Personal", "pattern": ".*p.*", "color": "#ff3296" },
    "f": { "label": "Fun", "pattern": ".*f.*", "color": "#ffa500" },
    "z": { "label": "Sleep", "pattern": ".*z.*", "color": "#9632ff" },
    "x": { "label": "Waste", "pattern": ".*x.*", "color": "#8b4513" },
    "?": { "label": "Untracked", "pattern": "^[?]$", "color": "#000000" },
    "default": { "color": "#969696" }
  }
}
```

- `members` lists mode names with defined patterns. The first matching member in this list supplies the group's category for an activity. Tags can match members of several different groups.
- `exclusive: true` prevents activities with different members of that group from overlapping in Actual. Multiple activities with the same member can run together. An old `%%intent:…%%` marker is a fallback for matching a member of the intentional group.
- `analysisRow: true` gives the group a dedicated timeline row per date. Optional `label` sets the row name.
- `colorPriority` is an optional number. Among matching groups with a priority, the lowest number wins. If none matches, the first matching mode in file order supplies the color, then `modes.default.color` supplies the fallback.

Keep each mode's `pattern`, `label`, `color`, optional `alwaysShow`, and automation settings under its entry in `modes`. Older flat mode files are still readable. A mode file without groups still supplies colors and summary modes. If there is no modes file, the runner uses the six primary categories in the default intentional group with their fallback colors.

## Time

Open **Time** and choose **Calendar**, **Log**, or **Map**. All three use the date range and tag filter above the view buttons. Open the date range selector to set **From** and **To**, or choose **Today**, **Last 7 days**, or **This week** (Monday through today). Search tags using case-insensitive fragments separated by commas, for example `w,p`. The selected range and tag filter are retained when the view refreshes. The single-date picker in the date selector sets both ends of the range and determines which note the block picker and source button use. Block details uses the same selector for its focused date. The **⋯** menu displays the Daily Note path and clock information.

Calendar shows the editable Plan and Actual timeline for a single date. Longer ranges show compact daily timelines of Actual blocks. Non-matching blocks are dimmed without changing their positions or the layout of overlapping activities. The compact timeline uses the same UTC clocks and mode colors, with separate rows for configured analysis groups and Other. Hover over or select a line to see its details, then use **Edit block** to select it in Log.

Map is an experimental spatial calendar with one rotatable three-dimensional diagram. Use **Years**, **Year**, **Month**, and **Day** to zoom between a decade of the continuous helical path, one annual turn, the selected monthly section, and the selected day. Select a year label to see its month labels, a month label to see its day labels, or a day label to inspect the hour markings and activity arcs on two consecutive 12-hour turns. Drag the diagram or use Rotate and Tilt to change the viewing angle. In Day view, switch between **Clock** (the figure eight with two clock faces) and **Helix** (two consecutive 12-hour turns). Reset view restores the initial orientation for the chosen layout. The weekly phase uses absolute day numbers and never resets at a year or month boundary. A smaller continuous helix winds twice around each day of the weekly coil, with faint guides at 12, 3, 6, and 9 connecting corresponding clock positions in the monthly and daily helix views. The shared date and tag filters determine activity colors, including overnight portions and overlapping lanes. Use **Load year** or **Load month** to load records for the entire visible period when only part is selected. Select an activity arc and choose **Edit block** to open its log editing controls.

Log lists matching Actual blocks in reverse chronological order, including active blocks on today's note. Select a row to show its editing controls and **Open source**. Selecting a historical record focuses its originating Daily Note for editing, and assigns missing schedule IDs when necessary. The date range stays selected.

The mode summary is available in both views. It counts matching records and sums their durations. A record matching several modes contributes once to each matching mode. Modes with `alwaysShow: true` appear even when their count is zero. The summary includes completed intervals by default. To include elapsed time for open blocks, enable this setting in `schedule-runner.md`:

```js
analysisIncludeOpenBlocks: true,
```

Open blocks appear as dashed lines in the compact timeline and their provisional elapsed duration updates on refresh. An open block on the previous day’s note remains live after local midnight until activity begins on the next note. Older unresolved blocks are excluded. Sleep blocks with an inferred next-day endpoint are included as completed intervals. Browsing date ranges reads notes on demand, including notes without block IDs.

## Project codes

Edit `config.registry.projects` in `schedule-runner.md` to name your codes. The defaults include `w` (Work), `p` (Personal), and `運` (Exercise).

Combine codes with `/` for “and” (`p/運`) or `,` for “or” (`w,p`). Single-character codes can also be joined directly (`p運`). `parents` defines broader categories; `exclusive-groups` defines combinations that conflict.

Linked tasks show **Confirmed**, **Conflict**, or **Unconfirmed** according to their classification and the block's requirements. Unknown codes are unconfirmed.

## Saved state

Both `.md` configs set `cacheDir` to `cache/routines` at the vault root. Edit this vault-relative path in both configs to use another folder.

```js
cacheDir: "cache/routines",
```

Folders are created automatically. Move existing state files to the new folder before reloading both runners to keep your sessions. **Purge cache** resets the selected routine's saved state.

Caches contain private task text and timing data. The repository ignores `cache/` and runner state files, including sync-conflict copies. Exclude them when sharing a folder manually, too.

Task completion timestamps use your device's local timezone. Schedule block clocks use UTC.

## TODO

- [ ] Leave completed, manually entered Actual intervals alone unless they need IDs for runner controls or saved routines.
