const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const S = require('../schedule-runner.js');
require('../routine-runner.js');
const E = require('../routine-runner-embed.js');
class Element {
  constructor(tag, options = {}) { this.tag = tag; this.children = []; this.style = { setProperty() {} }; Object.assign(this, options); }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  createEl(tag, options) { return this.appendChild(new Element(tag, options)); }
  createDiv(options) { return this.createEl('div', options); }
  createSpan(options) { return this.createEl('span', options); }
  empty() { this.children = []; }
  addClass() {}
  setAttribute() {}
  addEventListener() {}
  showModal() {}
  close() {}
  remove() { this.parent.children = this.parent.children.filter(x => x !== this); }
}
const find = (node, predicate) => predicate(node) ? node : node.children.map(x => find(x, predicate)).find(Boolean);
const byLabel = (node, label) => find(node, x => x.textContent === label);
const notePath = '2026-09-29.md';
const initial = '## Plan\n- 0900 Work ^p-work\n- 1000 Break ^p-break\n- 1100 Later ^p-later\n\n## Actual\n- 0900 Work ^a-work-1\n- 1000 Break ^a-break-1\n';
async function setup(running = false, note = initial, extraFiles = [], sessions = null) {
  const files = new Map([[notePath, note], ['Runner/cache/schedule-runner-state.yaml', JSON.stringify({ 'schedule-runner-state-version': 2, sessions: { 'p-break': { running } } })]]);
  for (const [path, text] of extraFiles) files.set(path, text);
  if (sessions) files.set('Runner/cache/schedule-runner-state.yaml', JSON.stringify({ 'schedule-runner-state-version': 2, sessions }));
  const root = new Element('root'), body = new Element('body'), notices = [], routineOptions = [];
  const app = { metadataCache: { getFileCache: () => ({}), getFirstLinkpathDest: path => files.has(path) ? { path } : null }, internalPlugins: { plugins: {} }, vault: {
    getMarkdownFiles: () => [...files.keys()].filter(path => path.endsWith('.md')).map(path => ({ path })),
    getAbstractFileByPath: path => files.has(path) ? { path } : null,
    read: async file => files.get(file.path), modify: async (file, text) => files.set(file.path, text),
    create: async (path, text) => { files.set(path, text); return { path }; }, adapter: { read: async () => '' },
  } };
  await vm.runInNewContext(fs.readFileSync(require.resolve('../schedule-runner-ui.js'), 'utf8'), {
    __scheduleRunnerEntry: { dv: { current: () => ({ file: { folder: 'Runner' } }), container: root, el: (_, text) => { throw new Error(text); } }, app,
      moment: Object.assign((value = '2026-09-29') => ({ format: () => value, isValid: () => true }),
        { utc: (value = '2026-09-29') => ({ format: () => value, isValid: () => true }) }),
      Notice: class { constructor(message) { notices.push(message); } }, config: { registry: { version: 1, projects: {} } } },
    ScheduleRunner: S, RoutineRunner: require('../routine-runner.js'), RoutineRunnerEmbed: { ...E, model: E.model, createRunState: E.createRunState, renderPurgeCacheButton() {}, renderSession(_host, options) { routineOptions.push(options); return { dispose() {} }; }, installStyles() {}, serializeSession: x => x, deserializeSession: x => x, runningSession: x => !!x?.running },
    document: { body, createElement: tag => new Element(tag) }, window: {}, setTimeout, clearTimeout,
  });
  return { root, body, files, notices, routineOptions };
}
(async () => {
  const taskSource = '- [ ] Morning -- private comment ⏱️ 5:00 ➕ 2026-09-27 ^morning';
  const linked = await setup(false, `${taskSource}\n- [ ] Later ^later\n## Plan\n- 0900 p [[#^morning]] ^p-morning\n- 1100 q [[#^later]] ^p-later\n## Actual\n- 0900 p [[#^morning]] ^a-morning-1\n`);
  const sharedLabel = E.model(taskSource, 0).root.display;
  assert.equal(sharedLabel, 'Morning');
  assert(find(linked.root, x => x.tag === 'strong' && x.text === `p ${sharedLabel}`), 'Schedule card must use the shared task tree label');
  assert(linked.routineOptions.some(options => options.canStart === true), 'Tasks in a started time block can be started');
  assert(!linked.routineOptions.some(options => options.canStart === false), 'Routine selection happens after entering a time block');
  const { root, body, files } = await setup();
  assert(!byLabel(root, 'Pause'));
  assert(!byLabel(root, 'End'));
  assert(byLabel(root, 'Restart'));
  assert(!byLabel(root, 'Select time block'), 'An active main block has only the Switch block entry point');
  assert.equal(byLabel(root, 'Switch block').disabled, false, 'Switch is available when the routine timer is paused');
  await byLabel(root, 'Switch block').onclick();
  assert.equal(files.get(notePath), initial, 'Opening chooser must not end current block');
  const selector = find(root, x => x.cls === 'sb-block-selector');
  assert.equal(selector.hidden, false);
  assert.equal(body.children.length, 0, 'Block selection must not open a popup');
  assert(find(selector, x => x.text === 'Ended blocks'));
  assert(byLabel(selector, 'Restart'));
  await byLabel(selector, 'Cancel').onclick();
  assert.equal(selector.hidden, true);
  assert.equal(files.get(notePath), initial);
  await byLabel(root, 'Switch block').onclick();
  await byLabel(selector, 'Restart').onclick();
  assert.equal(S.actualState(files.get(notePath)).mainLeaf.id, 'a-work-2');
  assert.doesNotMatch(files.get(notePath), /scheduled-block-paused| — /);
  await byLabel(root, 'Undo').onclick();
  assert.equal(files.get(notePath), initial);
  const guarded = await setup(true);
  assert.equal(byLabel(guarded.root, 'Switch block').disabled, true, 'Pause the routine timer before opening Switch block');
  assert(find(guarded.root, x => x.text === 'Pause the routine timer before switching or ending this scheduled block.'));
  assert(!byLabel(guarded.root, 'Select time block'), 'No alternate entry point while Switch block is disabled');
  assert(byLabel(guarded.root, 'Restart').disabled);
  assert(byLabel(guarded.root, 'Start new block').disabled);
  assert.equal(byLabel(guarded.root, 'Start new context').disabled, false);
  assert.equal(guarded.files.get(notePath), initial);
  const unplanned = await setup();
  await byLabel(unplanned.root, 'Switch block').onclick();
  find(unplanned.root, x => x.placeholder === 'Block description').value = 'Unexpected work';
  await byLabel(unplanned.root, 'Start new block').onclick();
  assert.equal(S.actualState(unplanned.files.get(notePath)).mainLeaf.body, 'Unexpected work');
  assert.doesNotMatch(unplanned.files.get(notePath), /scheduled-block-paused| — /);
  await byLabel(unplanned.root, 'Undo').onclick();
  assert.equal(unplanned.files.get(notePath), initial);
  await byLabel(unplanned.root, 'Switch block').onclick();
  find(unplanned.root, x => x.placeholder === 'Block description').value = 'Coworking';
  await byLabel(unplanned.root, 'Start new context').onclick();
  const withContext = S.actualState(unplanned.files.get(notePath));
  assert.equal(withContext.mainLeaf.id, 'a-break-1');
  assert.equal(withContext.contexts[0].body, 'Coworking');
  assert.equal(unplanned.body.children.length, 0);
  const idle = await setup(false, initial.split('## Actual')[0]);
  assert(byLabel(idle.root, 'Select time block'), 'Idle runner retains its selector entry point');
  assert(!byLabel(idle.root, 'Switch block'));

  // A planned block offers its linked tasks, and search can replace them without editing Plan.
  const plannedNote = '- [ ] Suggested ^suggested\n## Plan\n- 0900 Focus [[#^suggested]] ^p-focus\n';
  const picked = await setup(false, plannedNote, [['Tasks.md', '- [ ] Write report\n- [x] Finished report ^finished\n'], ['Other.md', '- [ ] Review report ^review']]);
  await byLabel(picked.root, 'Start late').onclick();
  let panel = find(picked.root, x => x.cls === 'sb-task-picker');
  assert.equal(panel.hidden, false, 'Entering a block opens its task picker');
  assert(find(panel, x => x.text === 'Suggested from the plan'));
  assert(find(panel, x => x.type === 'checkbox').checked, 'Planned tasks are suggested and selected');
  await byLabel(panel, 'Remove').onclick();
  assert.equal(find(panel, x => x.type === 'checkbox').checked, false, 'Removing a task updates its suggestion checkbox');
  let search = find(panel, x => x.type === 'search');
  search.value = 'report'; await search.oninput();
  let results = find(panel, x => x.cls === 'sb-task-results');
  assert(find(results, x => x.text === '2 matching tasks'), 'Search excludes completed tasks');
  const check = find(results, x => x.type === 'checkbox');
  check.checked = true; check.onchange();
  search.value = 'Other review'; await search.oninput();
  results = find(panel, x => x.cls === 'sb-task-results');
  const otherCheck = find(results, x => x.type === 'checkbox');
  otherCheck.checked = true; otherCheck.onchange();
  await byLabel(panel, 'Use selected tasks').onclick();
  assert.deepEqual(picked.notices, []);
  const pickedText = picked.files.get(notePath);
  assert.equal(pickedText.split('## Actual')[0].trim(), plannedNote.trim(), 'Task selection preserves Plan');
  const actual = S.actualState(pickedText).mainLeaf;
  assert(!actual.body.includes('#^suggested'));
  const links = S.taskLinks(actual.body);
  assert.equal(links.length, 2);
  assert.equal(links[0].path, 'Tasks.md');
  assert(picked.files.get('Tasks.md').includes(`^${links[0].blockId}`), 'Tasks without IDs receive a stable source ID');
  assert(picked.routineOptions.some(options => options.sourcePath === 'Tasks.md' && options.canStart));
  assert(picked.routineOptions.some(options => options.sourcePath === 'Other.md' && options.canStart));
  const reloaded = await setup(false, pickedText, [...picked.files].filter(([path]) => path !== notePath));
  assert(reloaded.routineOptions.some(options => options.sourcePath === 'Tasks.md'), 'Selections survive adapter reloads');

  // Timers in any selected note block switching and changes to the chosen tasks.
  const guardedNotes = await setup(false, pickedText, [...picked.files].filter(([path]) => path !== notePath), { 'p-focus::Tasks.md': { running: true } });
  assert.equal(byLabel(guardedNotes.root, 'Switch block').disabled, true);
  assert.equal(byLabel(guardedNotes.root, 'Choose tasks').disabled, false, 'Tasks can be added while a routine runs');
  assert.equal(byLabel(guardedNotes.root, 'Start new block').disabled, true);
  assert(!byLabel(guardedNotes.root, 'Pause routine'), 'A grouped routine belongs to its active card');

  // Extending a live queue preserves clocks, counts, focus, and completion history.
  const liveContent = '- [ ] Current ^current\n- [ ] Next ^next\n';
  const liveRoot = E.model(liveContent, 0).root;
  liveRoot._runKey = 'Current';
  const startedAt = Date.now() - 20000;
  const liveState = { ...E.createRunState(), running: true, screen: 'run', focusKey: 'Current', activeLeafKey: 'Current',
    sessions: { Current: { startedAt, elapsedBeforeStartMs: 4500, count: 7 } },
    runTree: [liveRoot], initialRunTree: [liveRoot], totalLeafCount: 1,
    actionHistory: [{ key: 'Earlier', kind: 'skip', retiredKeys: ['Earlier'], affected: 1 }], retired: ['Earlier'], processedCount: 1 };
  const liveNote = '## Plan\n- 0900 Focus ^p-focus\n## Actual\n- 0900 Focus [[Tasks.md#^current]] ^a-focus-1\n';
  const live = await setup(false, liveNote, [['Tasks.md', liveContent], ['Other.md', '- [ ] Outside ^outside']], { 'p-focus': liveState });
  await byLabel(live.root, 'Choose tasks').onclick();
  let livePanel = find(live.root, x => x.cls === 'sb-task-picker');
  assert(byLabel(livePanel, 'Remove').disabled, 'Existing tasks cannot be removed during a running timer');
  let liveSearch = find(livePanel, x => x.type === 'search');
  liveSearch.value = 'Next'; await liveSearch.oninput();
  let liveCheck = find(livePanel, x => x.type === 'checkbox');
  liveCheck.checked = true; liveCheck.onchange();
  await byLabel(livePanel, 'Use selected tasks').onclick();
  let latest = live.routineOptions.at(-1).state;
  assert.equal(latest.screen, 'run');
  assert.equal(latest.activeLeafKey, 'Linked tasks\u0000Current');
  assert.deepEqual(latest.sessions[latest.focusKey], liveState.sessions.Current, 'The task timer and count are retained');
  assert.equal(latest.processedCount, 1);
  assert.equal(latest.actionHistory.length, 1);
  assert.equal(latest.totalLeafCount, 3);
  assert(require('../routine-runner.js').flatten(latest.runTree).some(node => node.display === 'Next'), 'Added tasks join the live queue');
  assert.equal(E.lineForKeys(liveContent, [0, 1], latest.activeLeafKey), 0, 'The current task still resolves for completion');
  await byLabel(live.root, 'Choose tasks').onclick();
  livePanel = find(live.root, x => x.cls === 'sb-task-picker');
  liveSearch = find(livePanel, x => x.type === 'search');
  liveSearch.value = 'Outside'; await liveSearch.oninput();
  liveCheck = find(livePanel, x => x.type === 'checkbox');
  liveCheck.checked = true; liveCheck.onchange();
  await byLabel(livePanel, 'Use selected tasks').onclick();
  const liveOptions = live.routineOptions.filter(options => options.sourcePath === 'Tasks.md').at(-1);
  assert.deepEqual(liveOptions.state.sessions[liveOptions.state.focusKey], liveState.sessions.Current, 'Adding a second note keeps the original clock');
  assert.equal(liveOptions.state.screen, 'run');
  assert.equal(byLabel(live.root, 'Switch block').disabled, true);
  assert(live.routineOptions.some(options => options.sourcePath === 'Other.md'));
  assert.deepEqual(live.notices, []);

  // Unplanned work uses the same picker, and detects stale source lines.
  const stale = await setup(false, initial, [['Tasks.md', '- [ ] Draft proposal']]);
  find(stale.root, x => x.placeholder === 'Block description').value = 'Writing';
  await byLabel(stale.root, 'Start new block').onclick();
  panel = find(stale.root, x => x.cls === 'sb-task-picker');
  assert.equal(panel.hidden, false);
  search = find(panel, x => x.type === 'search');
  search.value = 'proposal'; await search.oninput();
  const staleCheck = find(panel, x => x.type === 'checkbox');
  staleCheck.checked = true; staleCheck.onchange();
  stale.files.set('Tasks.md', '- [ ] Different task');
  const beforeStale = stale.files.get(notePath);
  await byLabel(panel, 'Use selected tasks').onclick();
  assert(stale.notices.includes('A selected task changed. Remove it and search again.'));
  assert.equal(stale.files.get(notePath), beforeStale);
  assert.equal(stale.files.get('Tasks.md'), '- [ ] Different task');

  const empty = await setup(false, '- [ ] Only task ^only\n## Plan\n- 0900 [[#^only]] ^p-only\n## Actual\n- 0900 [[#^only]] ^a-only-1\n');
  await byLabel(empty.root, 'Choose tasks').onclick();
  panel = find(empty.root, x => x.cls === 'sb-task-picker');
  await byLabel(panel, 'Remove').onclick();
  await byLabel(panel, 'Use selected tasks').onclick();
  assert(S.actualState(empty.files.get(notePath)).mainLeaf, 'Removing the only task keeps the time block active');
  assert.equal(find(empty.root, x => x.cls === 'sb-task-picker').hidden, true, 'An empty selection can be confirmed');
  console.log('schedule-runner switch UI: all tests passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
