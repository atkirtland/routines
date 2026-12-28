const assert = require('assert');
const { loadUI } = require("./modules.cjs");
const S = require('../schedule-runner.js').default;
const E = require("./modules.cjs").embed;
class Element {
  constructor(tag, options = {}) { this.tag = tag; this.children = []; this.events = {}; this.style = { setProperty(name, value) { this[name] = value; } }; Object.assign(this, options, options.attr || {}); }
  appendChild(child) { if (child.parentNode) child.parentNode.children = child.parentNode.children.filter(node => node !== child); child.parent = this; child.parentNode = this; this.children.push(child); return child; }
  createEl(tag, options) { return this.appendChild(new Element(tag, options)); }
  createDiv(options) { return this.createEl('div', options); }
  createSpan(options) { return this.createEl('span', options); }
  empty() { this.children.forEach(child => { child.parentNode = null; }); this.children = []; }
  addClass(value) { this.cls = [this.cls, value].filter(Boolean).join(' '); }
  setAttribute(name, value) { this[name] = value; }
  getAttribute(name) { return this[name] ?? null; }
  closest(selector) { return selector === '[data-id]' && this['data-id'] ? this : this.parent?.closest(selector); }
  setPointerCapture() {}
  releasePointerCapture() {}
  getBoundingClientRect() { return { top: 0 }; }
  get clientHeight() { return this.layoutHeight ?? (this.cls === 'sb-time-scroll' ? 400 : 0); }
  get isConnected() { return this.tag === 'root' || !!this.parentNode?.isConnected; }
  addEventListener(name, fn) { this.events[name] = fn; }
  focus() {}
  select() {}
  showModal() {}
  close() {}
  remove() { this.parent.children = this.parent.children.filter(x => x !== this); }
}
const find = (node, predicate) => predicate(node) ? node : node.children.map(x => find(x, predicate)).find(Boolean);
const findAll = (node, predicate) => [...(predicate(node) ? [node] : []), ...node.children.flatMap(child => findAll(child, predicate))];
const byLabel = (node, label) => find(node, x => x.tag === 'button' && (x.textContent === label || x.text === label || x['aria-label'] === label));
const chooseNote = async (panel, path) => {
  const input = find(panel, x => x.placeholder === 'Type a note name…');
  input.value = path; input.events.input();
  await byLabel(find(panel, x => x.cls?.includes('rr-note-results')), path).events.click();
};
const taskSearch = panel => find(panel, x => x.cls?.split(' ').includes('rr-task-search'));
const treeRow = (panel, label) => find(panel, x => x.cls?.split(' ').includes('rr-review-item') && find(x, y => y.cls === 'rr-review-label' && y.text === label));
const selectTask = (panel, label, enabled = true) => {
  const cell = find(treeRow(panel, label), x => x.cls === 'rr-checkbox-cell');
  const check = find(cell, x => x.type === 'checkbox');
  check.checked = enabled; check.events.change();
};
const notePath = '2026-09-29.md';
const initial = '## Plan\n- 0900 Work ^p-work\n- 1000 Break ^p-break\n- 1100 Later ^p-later\n\n## Actual\n- 0900 Work ^a-work-1\n- 1000 Break ^a-break-1\n';
class FixtureDate extends Date {
  constructor(...args) { super(...(args.length ? args : ['2026-09-29T12:00:00Z'])); }
}
async function setup(running = false, note = initial, extraFiles = [], sessions = null, clock = FixtureDate, configOverrides = {}) {
  const files = new Map([[notePath, note], ['Runner/cache/schedule-runner-state.yaml', JSON.stringify({ 'schedule-runner-state-version': 2, sessions: { 'p-break': { running } } })]]);
  for (const [path, text] of extraFiles) files.set(path, text);
  if (sessions) files.set('Runner/cache/schedule-runner-state.yaml', JSON.stringify({ 'schedule-runner-state-version': 2, sessions }));
  const root = new Element('root'), body = new Element('body'), notices = [], routineOptions = [], reads = [], confirmations = [], opened = [];
  const versions = new Map();
  const app = { workspace: { getLeaf: kind => ({ openFile: async (file, options) => opened.push({ kind, path: file.path, options }) }), openLinkText: (linktext, sourcePath, newLeaf) => opened.push({ linktext, sourcePath, newLeaf }), trigger() {} }, metadataCache: { getFileCache: () => ({}), getFirstLinkpathDest: path => files.has(path) ? { path } : null }, internalPlugins: { plugins: {} }, vault: {
    getMarkdownFiles: () => [...files.keys()].filter(path => path.endsWith('.md')).map(path => ({ path })),
    getAbstractFileByPath: path => files.has(path) ? { path, stat: { mtime: versions.get(path) ?? 0 } } : null,
    read: async file => { reads.push(file.path); return files.get(file.path); }, modify: async (file, text) => { files.set(file.path, text); versions.set(file.path, (versions.get(file.path) ?? 0) + 1); },
    create: async (path, text) => { files.set(path, text); return { path }; }, adapter: { exists: async path => files.has(path), stat: async path => versions.has(path) ? { mtime: versions.get(path) } : null, read: async path => files.get(path) || '' },
  } };
  const observers = new Map(), timers = new Map();
  let nextTimer = 0;
  const window = {
    confirm(message) { confirmations.push(message); return this.acceptConfirmation ?? false; },
    setInterval(callback, delay) { timers.set(++nextTimer, { callback, delay }); return nextTimer; },
    clearInterval(id) { timers.delete(id); },
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(target) { this.target = target; observers.set(target, this); }
      disconnect() { observers.delete(this.target); }
    },
  };
  const resize = (target, height) => {
    target.layoutHeight = height;
    const observer = observers.get(target);
    observer?.callback([{ contentRect: { height } }], observer);
  };
  const run = () => loadUI({
    __scheduleRunnerEntry: { dv: { current: () => ({ file: { folder: 'Runner' } }), container: root, el: (_, text) => { throw new Error(text); } }, app,
      moment: Object.assign((value = clock.localDate ?? '2026-09-29') => ({ format: () => value, isValid: () => true }),
        { utc: (value = '2026-09-29') => ({ format: () => value, isValid: () => true }) }),
      Notice: class { constructor(message) { notices.push(message); } }, config: { registry: { version: 1, projects: {} }, ...configOverrides } },
    document: { body, createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) }, window, Date: clock, setTimeout, clearTimeout,
  }, {
    "schedule-runner.js": S,
    "routine-runner-embed.js": () => ({ ...E, model: E.model, createRunState: E.createRunState, renderPurgeCacheButton() {}, renderSession(_host, options) { routineOptions.push(options); return { dispose() {} }; }, installStyles() {}, serializeSession: x => x, deserializeSession: x => x, runningSession: x => !!x?.running }),
  });
  await run();
  const tick = () => [...timers.values()].forEach(({ callback }) => callback());
  return { root, body, files, versions, notices, routineOptions, reads, resize, timers, tick, confirmations, opened, window,
    rerun: async () => { root.empty(); await run(); } };
}
(async () => {
  const moduleReload = await setup(false, initial, [
    ['Runner/schedule/timeline.js', ''],
  ]);
  const firstMount = moduleReload.root.scheduleRunnerMount;
  assert(await firstMount.current());
  await moduleReload.rerun();
  assert.equal(moduleReload.root.scheduleRunnerMount, firstMount, 'Unchanged module dependencies reuse the mounted view');
  moduleReload.versions.set('Runner/schedule/timeline.js', 1);
  assert(!await firstMount.current(), 'A changed timeline module invalidates the mount');
  await moduleReload.rerun();
  assert.notEqual(moduleReload.root.scheduleRunnerMount, firstMount);
  const secondMount = moduleReload.root.scheduleRunnerMount;
  moduleReload.versions.set('Runner/schedule/styles.css', 1);
  assert(!await secondMount.current(), 'An unindexed stylesheet change invalidates the mount');

  // Both hosts use this picker: Today must resolve configured daily-note paths
  // without searching or reading unrelated notes.
  const pickerHost = new Element('div'), pickerNotices = [], dailySelections = [];
  const daily = { path: 'Daily/2026-09-29.md', extension: 'md' };
  const dailyPlugin = { enabled: true, instance: { options: { folder: '/Daily/', format: 'YYYY-MM-DD' } } };
  E.renderNotePicker(pickerHost, {
    app: { internalPlugins: { getPluginById: () => dailyPlugin }, vault: {
      getAbstractFileByPath: path => path === daily.path ? daily : null,
      getMarkdownFiles: () => { throw new Error('Today must not index notes'); },
    } },
    moment: () => ({ format: format => { assert.equal(format, 'YYYY-MM-DD'); return '2026-09-29'; } }),
    onNotice: message => pickerNotices.push(message), onSelect: file => dailySelections.push(file),
  });
  await byLabel(pickerHost, 'Today').events.click();
  assert.deepEqual(dailySelections, [daily]);
  dailyPlugin.instance.options.folder = 'Missing';
  await byLabel(pickerHost, 'Today').events.click();
  assert.match(pickerNotices.pop(), /not found at Missing\/2026-09-29.md/);
  dailyPlugin.enabled = false;
  await byLabel(pickerHost, 'Today').events.click();
  assert.match(pickerNotices.pop(), /Enable Obsidian/);

  const selectionHost = new Element('div'), selectionState = {}, selectionTasks = require('../routine-runner.js').default.parseRoutineText('- [ ] Task').tasks;
  let statusWrites = 0;
  const renderSelection = () => {
    selectionHost.empty();
    E.renderSelection(selectionHost, { state: selectionState, tasks: selectionTasks, render: renderSelection,
      onCheck: async () => { statusWrites++; return { checked: true }; } });
  };
  renderSelection();
  assert(!find(find(selectionHost, x => x.cls === 'rr-status-checkbox-cell'), x => x.type === 'checkbox'), 'Completion is hidden by default');
  let inclusion = find(selectionHost, x => x.role === 'switch');
  assert.equal(inclusion['aria-label'], 'Include in run: Task');
  inclusion.checked = false; inclusion.events.change();
  assert.equal(statusWrites, 0, 'Disabling a task must never complete it');
  assert.equal(selectionTasks[0].selected, false);
  byLabel(selectionHost, 'Show completion checkboxes').events.click();
  const completion = find(find(selectionHost, x => x.cls === 'rr-status-checkbox-cell'), x => x.type === 'checkbox');
  assert(completion && !completion.disabled);
  completion.checked = true; await completion.events.change();
  assert.equal(statusWrites, 1);
  byLabel(selectionHost, 'Hide completion checkboxes').events.click();
  assert(!find(find(selectionHost, x => x.cls === 'rr-status-checkbox-cell'), x => x.type === 'checkbox'));

  const overnightNote = '## Actual\n- 2000-0449 p購 ^a-htgz811sek-1\n- 0019-0448 p整 4 finger gestures ^a-olcw6orc13\n';
  const overnight = await setup(false, overnightNote);
  const morning = find(overnight.root, e => e['data-id'] === 'a-htgz811sek-1' && e.style.top === '0px');
  const evening = find(overnight.root, e => e['data-id'] === 'a-htgz811sek-1' && e.style.top === '2400px');
  const gestures = find(overnight.root, e => e['data-id'] === 'a-olcw6orc13');
  assert.equal(morning.style.height, '578px');
  assert.equal(evening.style.height, '1058px');
  assert.equal(gestures.style.top, '38px');
  assert.equal(gestures.style.height, '538px');
  assert.equal(morning.style.width, '50%');
  assert.equal(gestures.style.width, '50%');
  assert.notEqual(morning.style.left, gestures.style.left);
  assert(morning.title.endsWith(' · p') && gestures.title.endsWith(' · p'));
  assert.match(morning.title, /20:00–04:49 \(8h49m\)/);
  assert.equal(evening.title, morning.title);
  assert(S.validateActualIntervals(overnightNote).ok);
  assert(!find(overnight.root, e => e['aria-label'] === 'Intentional category'));

  const bedtimeNote = '## Plan\n- 2300- z Sleep ^p-sleep\n## Actual\n- 2330- z Sleep ^a-sleep-1\n';
  const wakeNote = '## Plan\n- 0700-0800 p Morning ^p-morning\n## Actual\n- 0715- p Morning ^a-morning-1\n';
  const sleep = await setup(false, bedtimeNote);
  assert.match(find(sleep.root, e => e['data-id'] === 'p-sleep').title, /23:00–\?/);
  assert.match(find(sleep.root, e => e['data-id'] === 'a-sleep-1').title, /23:30–active/);
  assert(find(sleep.root, e => e.text === 'Active'));
  sleep.files.set('2026-09-30.md', wakeNote);
  await sleep.rerun();
  assert.match(find(sleep.root, e => e['data-id'] === 'p-sleep').title, /23:00–31:00 \(8h\)/);
  assert.match(find(sleep.root, e => e['data-id'] === 'a-sleep-1').title, /23:30–31:15 \(7h45m\)/);
  assert(!find(sleep.root, e => e.text === 'Active'));
  assert(!find(sleep.root, e => e.text === 'Recently ended'));
  await byLabel(sleep.root, 'Time').onclick();
  const sleepBar = find(sleep.root, e => e.cls === 'sb-analysis-bar');
  assert.match(sleepBar.title, /2026-09-29 · 23:30–31:15 · 7h 45m/);
  assert.equal(sleepBar['data-provisional'], 'false');
  assert.equal(sleep.files.get(notePath), bedtimeNote, 'Inferred sleep ends leave the source range open');
  sleep.files.set('2026-09-30.md', wakeNote.replace('0715-', '0730-'));
  await byLabel(sleep.root, 'Refresh').onclick();
  assert.match(find(sleep.root, e => e.cls === 'sb-analysis-bar').title, /23:30–31:30 · 8h 0m/);

  const modeConfig = JSON.stringify({
    groups: { intentional: { members: ["w", "p"], exclusive: true, analysisRow: true, colorPriority: 1 } },
    modes: {
      x: { label: 'Exercise', color: '#008800', pattern: '^x', alwaysShow: true },
      w: { label: 'Work', color: '#123456', pattern: '^w' },
      p: { label: 'Personal', color: '#abcdef', pattern: '^p' },
      default: { color: '#999999' },
    },
  });
  const historyPath = '2026-09-28.md';
  const history = '## Actual\n- 2330-2515 w,p Overnight\n- 2400-2430 p Concurrent\n- 2300- w Unfinished\n';
  const analysisNote = '## Plan\n- 0900-1000 p Planned ^p-color\n## Actual\n- 0800-0900 x,w Recorded ^a-recorded\n- 1000- w Open ^a-open\n- 1100-1130 ? Unknown ^a-unknown\n';
  const analysis = await setup(false, analysisNote, [['config/time/modes.json', modeConfig], [historyPath, history]]);
  const analysisPanel = () => find(analysis.root, e => e['aria-label'] === 'Time');
  const analysisBars = () => findAll(analysisPanel(), e => e.cls === 'sb-analysis-bar');
  const analysisInput = name => find(analysis.root, e => e['aria-label'] === name);
  assert.equal(find(analysis.root, e => e['data-id'] === 'p-color').style['--sb-mode-color'], '#abcdef');
  assert.equal(find(analysis.root, e => e['data-id'] === 'a-recorded').style['--sb-mode-color'], '#123456');
  assert.equal(find(analysis.root, e => e['data-id'] === 'a-unknown').style['--sb-mode-color'], '#999999');
  assert(!analysis.reads.includes(historyPath), 'Historical records load only when requested');
  const filtersRow = analysisInput('Filter activity tags').parent;
  const viewRow = byLabel(analysis.root, 'Calendar').parent.parent;
  assert(filtersRow.parent.children.indexOf(filtersRow) < filtersRow.parent.children.indexOf(analysisPanel()), 'Shared filters appear above the Calendar / Log toggle');
  const calendarView = find(analysisPanel(), e => e['aria-label'] === 'Calendar' && e.role === 'tabpanel');
  const logView = find(analysisPanel(), e => e['aria-label'] === 'Log' && e.role === 'tabpanel');
  assert.equal(calendarView.hidden, false);
  assert.equal(logView.hidden, true);
  const calendarToolbar = find(viewRow, e => e.cls === 'sb-calendar-tools');
  assert.equal(calendarToolbar.hidden, false);
  assert(byLabel(calendarToolbar, 'Select region'));
  assert(byLabel(calendarToolbar, 'Go to now'));
  const oneDayFilter = analysisInput('Filter activity tags');
  oneDayFilter.value = 'p';
  oneDayFilter.oninput();
  assert.equal(find(analysis.root, e => e['data-id'] === 'p-color')['data-filtered'], 'false');
  assert.equal(find(analysis.root, e => e['data-id'] === 'a-recorded')['data-filtered'], 'true');
  assert.equal(find(analysis.root, e => e['data-id'] === 'a-recorded').hidden, undefined, 'Filtered activities retain their calendar position');
  oneDayFilter.value = '';
  oneDayFilter.oninput();
  await byLabel(analysis.root, 'Log').onclick();
  assert.equal(calendarView.hidden, true);
  assert.equal(logView.hidden, false);
  assert.equal(calendarToolbar.hidden, true);
  const dailyRows = findAll(logView, e => e.cls === 'sb-log-row');
  assert.deepEqual(dailyRows.map(row => row.children[1].text), ['11:00', '10:00', '08:00'], 'The log starts with the most recent activity');
  await byLabel(logView, 'Select activity 2026-09-29 10:00').onclick();
  for (const label of ['1000', 'Edit tags and comment', 'Choose tasks', 'Switch', 'End', 'Delete'])
    assert(byLabel(logView, label), 'Active log row exposes ' + label);
  byLabel(find(logView, e => e.cls === 'sb-log-actions'), 'Close').onclick();
  assert(find(logView, e => e.cls === 'sb-log-actions').hidden);
  assert(findAll(logView, e => e.cls === 'sb-log-row').every(row => row['aria-selected'] === 'false'));
  await byLabel(analysis.root, 'Calendar').onclick();
  const calendarBlock = find(calendarView, e => e['data-id'] === 'a-recorded');
  calendarBlock.onclick();
  const calendarActions = find(calendarView, e => e.cls === 'sb-detail-actions');
  byLabel(calendarActions, 'Close').onclick();
  assert.equal(calendarBlock['aria-pressed'], 'false');
  assert.equal(calendarActions.children.length, 0);

  const moreSettings = byLabel(analysis.root, 'Daily note settings');
  assert.equal(moreSettings['aria-expanded'], 'false');
  moreSettings.onclick();
  assert.equal(moreSettings['aria-expanded'], 'true');
  await byLabel(analysis.root, 'Open daily note').onclick();
  moreSettings.onclick();
  assert.deepEqual(analysis.opened[0], { kind: 'tab', path: notePath, options: undefined });
  await byLabel(analysis.root, 'Time').onclick();
  assert.equal(analysisBars().length, 3, 'Open blocks appear on the timeline by default');
  const activeLine = analysisBars().find(bar => bar['data-provisional'] === 'true');
  assert.match(activeLine.title, /10:00–12:00 · 2h 0m \(open\)/);
  assert.equal(activeLine.style['--sb-mode-color'], '#123456');
  assert.equal(analysisBars().find(bar => bar.title.includes('Recorded')).style['--sb-mode-color'], '#123456');
  assert.equal(analysisBars().find(bar => bar.title.includes('Unknown')).style['--sb-mode-color'], '#999999');
  assert(analysisBars().every(bar => !bar.textContent), 'Activity lines have no cramped text');
  const recordsTable = () => find(analysisPanel(), e => e.cls === 'sb-analysis-table');
  assert(find(recordsTable(), e => e.text === 'Open'), 'The log includes active activities');
  assert.match(analysisBars().find(bar => bar.title.includes('Recorded')).parent['aria-label'], /Intentional/);
  assert.match(analysisBars().find(bar => bar.title.includes('Unknown')).parent['aria-label'], /Other/);
  const rangeButton = byLabel(analysis.root, 'Date range');
  assert.equal(rangeButton.textContent, 'Today ▾');
  rangeButton.onclick();
  assert.equal(rangeButton['aria-expanded'], 'true');
  const startInput = analysisInput('Analysis start date');
  startInput.value = '2026-09-28';
  await startInput.onchange();
  assert.equal(rangeButton.textContent, 'This week ▾');
  assert.equal(analysisBars().length, 5);
  assert.equal(analysis.files.get(historyPath), history, 'Browsing does not assign IDs or change historical notes');
  const lateBar = analysisBars().find(bar => bar.title.includes('Overnight'));
  assert(lateBar.title.includes('23:30–25:15'));
  assert.equal(lateBar.style['--sb-mode-color'], '#123456');
  assert.notEqual(lateBar.style.top, analysisBars().find(bar => bar.title.includes('Concurrent')).style.top);
  assert.strictEqual(lateBar.parent, analysisBars().find(bar => bar.title.includes('Concurrent')).parent);
  await lateBar.onclick();
  const lineDetails = find(analysisPanel(), e => e.cls === 'sb-analysis-detail');
  assert.equal(lineDetails.textContent, lateBar.title);
  assert.equal(lateBar['aria-pressed'], 'true');
  assert.equal(analysis.opened.length, 1, 'Selecting a line keeps the analysis view open');
  const concurrentLine = analysisBars().find(bar => bar.title.includes('Concurrent'));
  concurrentLine.onclick();
  assert.equal(lineDetails.textContent, concurrentLine.title);
  assert.equal(lateBar['aria-pressed'], 'false');
  assert.equal(concurrentLine['aria-pressed'], 'true');
  assert.equal(concurrentLine.style['--sb-mode-color'], '#abcdef');
  byLabel(lineDetails.parent, 'Close').onclick();
  assert.equal(concurrentLine['aria-pressed'], 'false');
  assert(!byLabel(lineDetails.parent, 'Edit block'));
  await byLabel(analysis.root, 'Log').onclick();
  await byLabel(recordsTable(), 'Select activity 2026-09-28 23:30').onclick();
  assert(byLabel(analysisPanel(), 'Edit tags and comment'));
  assert(byLabel(analysisPanel(), 'Delete'));
  await byLabel(analysisPanel(), 'Open source').onclick();
  assert.equal(analysis.opened.at(-1).path, historyPath);
  assert.equal(analysis.opened.at(-1).options.eState.line, 1);
  const historicalEdit = byLabel(analysisPanel(), 'Edit tags and comment').onclick();
  const historicalDialog = analysis.body.children.at(-1);
  find(historicalDialog, e => e.tag === 'input').value = 'w,p Updated overnight';
  await byLabel(historicalDialog, 'Save').onclick();
  await historicalEdit;
  assert.match(analysis.files.get(historyPath), /2330-2515 w,p Updated overnight/);
  assert.equal(analysis.files.get(notePath), analysisNote, 'Historical edits affect the selected record’s source note');

  const filter = analysisInput('Filter activity tags');
  filter.value = ' P ';
  filter.oninput();
  assert.equal(analysisBars().length, 5);
  assert.equal(analysisBars().filter(bar => bar['data-filtered'] === 'false').length, 2);
  assert.equal(findAll(recordsTable(), e => e.cls === 'sb-log-row').length, 2, 'The same filter hides non-matching log rows');
  await byLabel(analysis.root, 'Refresh').onclick();
  assert.equal(analysisInput('Filter activity tags').value, ' P ');
  assert.equal(analysisBars().length, 5);
  assert.equal(analysisBars().filter(bar => bar['data-filtered'] === 'false').length, 2);
  assert.equal(findAll(recordsTable(), e => e.cls === 'sb-log-row').length, 2, 'The same filter hides non-matching log rows');
  await byLabel(analysis.root, 'Calendar').onclick();
  byLabel(analysis.root, 'Calendar').onkeydown({ key: 'ArrowLeft', preventDefault() {} });
  assert.equal(byLabel(analysis.root, 'Map')['aria-selected'], 'true');
  const mapView = find(analysisPanel(), e => e['aria-label'] === 'Map' && e.role === 'tabpanel');
  const yearlyMap = find(mapView, e => e['aria-label'] === 'Time map year');
  assert.equal(findAll(mapView, e => e.tag === 'svg').length, 1, 'All levels share a single diagram');
  assert.equal(findAll(yearlyMap, e => e.tag === 'g' && /2026$/.test(e['aria-label'] || '')).length, 12, 'Year view labels its months');
  assert.equal(findAll(yearlyMap, e => e.tag === 'path' && /^2026-\d{2}-\d{2}$/.test(e['aria-label'] || '')).length, 365);
  const dayPoint = find(yearlyMap, e => e['aria-label'] === '2026-09-29');
  const followingDayPoint = find(yearlyMap, e => e['aria-label'] === '2026-09-30');
  assert.equal(dayPoint.d.split(' ').at(-1).slice(1), followingDayPoint.d.split(' ')[0].slice(1), 'Consecutive daily helices meet at midnight');
  assert.equal(dayPoint.d.split(' ').length, 49, 'Each day samples two continuous 12-hour turns');
  const originalProjection = dayPoint.d;
  const rotation = find(mapView, e => e['aria-label'] === 'Map rotation');
  rotation.value = '90'; rotation.oninput();
  assert.notEqual(dayPoint.d, originalProjection, 'Rotating the real 3D coordinates changes the projected daily helix');
  const rotatedProjection = dayPoint.d;
  const tilt = find(mapView, e => e['aria-label'] === 'Map tilt');
  tilt.value = '90'; tilt.oninput();
  assert.notEqual(dayPoint.d, rotatedProjection, 'Tilting exposes the axial depth of the weekly coil');
  yearlyMap.events.pointerdown({ button: 0, pointerId: 1, clientX: 10, clientY: 10 });
  yearlyMap.events.pointermove({ pointerId: 1, clientX: 60, clientY: 20 });
  yearlyMap.events.pointerup({ pointerId: 1 });
  assert.equal(rotation.value, '120');
  assert.equal(tilt.value, '84');
  byLabel(mapView, 'Reset view').onclick();
  assert.equal(dayPoint.d, originalProjection, 'Reset restores the initial camera without changing the selected day');
  byLabel(mapView, 'Years').onclick();
  const lifetimeMap = find(mapView, e => e['aria-label'] === 'Time map years');
  assert.equal(findAll(lifetimeMap, e => e.tag === 'g' && /^20\d{2}$/.test(e['aria-label'] || '')).length, 10);
  find(lifetimeMap, e => e['aria-label'] === '2026').onclick();
  const monthLabel = find(mapView, e => e['aria-label'] === 'September 2026');
  monthLabel.onclick();
  const monthMap = find(mapView, e => e['aria-label'] === 'Time map month');
  assert.equal(findAll(monthMap, e => e.tag === 'g' && /^Day 2026-09-/.test(e['aria-label'] || '')).length, 30, 'Month view labels every day');
  assert.equal(findAll(mapView, e => e.tag === 'svg').length, 1);
  assert.equal(findAll(monthMap, e => e.tag === 'path' && e['class']?.includes('sb-map-hour-guide')).length, 4, 'Month view connects corresponding hours across days');
  find(monthMap, e => e['aria-label'] === 'Day 2026-09-29').onclick();
  const dayMap = find(mapView, e => e['aria-label'] === 'Time map day');
  assert.equal(findAll(dayMap, e => e.tag === 'text' && /^\d+$/.test(e.textContent || '')).length, 24, 'Day view labels both 12-hour turns');
  assert.equal(findAll(mapView, e => e.tag === 'svg').length, 1);
  assert.equal(findAll(dayMap, e => e.tag === 'path' && e['class']?.includes('sb-map-hour-guide')).length, 4, 'Day view connects corresponding AM and PM hours');
  const overnightArc = find(dayMap, e => e.tag === 'path' && e['aria-label']?.includes('Updated overnight'));
  assert(overnightArc, 'An activity crossing UTC midnight is shown on the following daily helix');
  overnightArc.onclick();
  assert(byLabel(mapView, 'Edit block'));
  assert(overnightArc['class'].includes('sb-map-select'));
  byLabel(mapView, 'Close').onclick();
  assert(!byLabel(mapView, 'Edit block'));
  assert.equal(byLabel(mapView, 'Helix')['aria-pressed'], 'true');
  byLabel(mapView, 'Clock').onclick();
  assert.equal(byLabel(mapView, 'Clock')['aria-pressed'], 'true');
  const clockMap = find(mapView, e => e['aria-label'] === 'Time map day');
  assert.equal(findAll(clockMap, e => e.tag === 'text' && /^\d+$/.test(e.textContent || '')).length, 24);
  assert.equal(findAll(clockMap, e => e.tag === 'path' && e['class']?.includes('sb-map-hour-guide')).length, 0);
  const clockArc = find(clockMap, e => e.tag === 'path' && e['aria-label']?.includes('Updated overnight'));
  assert.notEqual(clockArc.d, overnightArc.d, 'Clock and helix project different geometry for the same record');
  clockArc.onclick();
  assert(byLabel(mapView, 'Edit block'));
  byLabel(mapView, 'Month').onclick();
  assert(!byLabel(mapView, 'Clock'));
  byLabel(mapView, 'Day').onclick();
  assert.equal(byLabel(mapView, 'Clock')['aria-pressed'], 'true', 'Day layout survives zooming out and back in');
  byLabel(mapView, 'Helix').onclick();
  assert.equal(byLabel(mapView, 'Helix')['aria-pressed'], 'true');
  await byLabel(analysis.root, 'Log').onclick();
  assert.equal(byLabel(analysis.root, 'Log')['aria-selected'], 'true');
  const withOpen = await setup(false, analysisNote, [['config/time/modes.json', modeConfig], [historyPath, history]], null, FixtureDate, { analysisIncludeOpenBlocks: true });
  await byLabel(withOpen.root, 'Log').onclick();
  const provisional = find(withOpen.root, e => e['data-provisional'] === 'true');
  assert(provisional.title.includes('2h 0m (open)'));
  assert(find(find(withOpen.root, e => e.cls === 'sb-analysis-table'), e => e.text === 'Open'), 'The option includes open activities in the records report');
  const dateControl = () => find(analysis.root, e => e['aria-label'] === 'Daily note date');
  await byLabel(analysis.root, 'Block details').onclick();
  assert(analysisInput('Filter activity tags').hidden);
  await byLabel(analysis.root, 'Time').onclick();
  assert.equal(analysisInput('Filter activity tags').hidden, false);
  dateControl().value = '2026-09-30';
  await dateControl().onchange();
  assert(byLabel(analysis.root, 'Open daily note').disabled);
  assert.equal(analysisInput('Analysis start date').value, '2026-09-30');
  assert.equal(analysisInput('Analysis end date').value, '2026-09-30');
  await byLabel(analysis.root, 'Last 7 days').onclick();
  assert.equal(analysisBars().length, 5, 'Historical activity remains available with a missing focused note');

  let time = '2026-09-29T12:00:00Z';
  const midday = class extends Date {
    constructor(...args) { super(...(args.length ? args : [time])); }
  };
  const refreshed = await setup(false, initial, [], null, midday);
  const timeScroll = () => find(refreshed.root, e => e.cls === 'sb-time-scroll');
  const centered = 12 * 60 * 2 - timeScroll().clientHeight / 2;
  assert.equal(timeScroll().scrollTop, centered);
  assert.match(find(refreshed.root, e => e['data-id'] === 'a-break-1').title, /10:00–active \(2h\)/);
  timeScroll().scrollTop = 100;
  timeScroll().onscroll?.();
  await byLabel(refreshed.root, 'Refresh').onclick();
  assert.equal(timeScroll().scrollTop, centered, 'Refresh brings the now line back into view');
  const reusedView = timeScroll();
  reusedView.scrollTop = 0;
  await refreshed.rerun();
  assert.strictEqual(timeScroll(), reusedView);
  assert.equal(reusedView.scrollTop, centered, 'Reattaching a view restores now if the scroll position reset');
  refreshed.resize(reusedView, 0);
  reusedView.scrollTop = 0;
  refreshed.resize(reusedView, 400);
  assert.equal(reusedView.scrollTop, centered, 'Showing the tab again restores now after a scroll reset');
  reusedView.scrollTop = 100;
  refreshed.resize(reusedView, 350);
  assert.equal(reusedView.scrollTop, 100, 'Resizing a visible tab preserves manual scrolling');
  const nowLine = find(reusedView, e => e.cls === 'sb-now');
  const description = find(refreshed.root, e => e.placeholder === 'Block description');
  description.value = 'Unfinished draft';
  const readsBeforeTick = refreshed.reads.length;
  assert.equal(refreshed.timers.size, 1);
  assert([...refreshed.timers.values()][0].delay <= 60000);
  time = '2026-09-29T12:01:00Z';
  refreshed.tick();
  assert.equal(nowLine.style.top, '1442px');
  assert.match(find(reusedView, e => e['data-id'] === 'a-break-1').title, /10:00–active \(2h1m\)/);
  assert.equal(reusedView.scrollTop, 100, 'Clock updates preserve manual scrolling');
  assert.equal(refreshed.reads.length, readsBeforeTick, 'Clock updates do not read the daily note');
  assert.strictEqual(find(refreshed.root, e => e.placeholder === 'Block description'), description);
  assert.equal(description.value, 'Unfinished draft');

  refreshed.root.empty();
  refreshed.tick();
  assert.equal(refreshed.timers.size, 0, 'A detached calendar stops ticking');
  time = '2026-09-29T12:02:00Z';
  await refreshed.rerun();
  assert.equal(refreshed.timers.size, 1, 'A cached calendar restarts its clock after reattaching');
  assert.equal(nowLine.style.top, '1444px', 'Reattaching updates the clock immediately');
  time = '2026-09-30T00:01:00Z';
  refreshed.tick();
  assert.equal(nowLine.style.top, '2882px', 'The Now line continues past UTC midnight');
  assert.strictEqual(timeScroll(), reusedView);
  assert.equal(description.value, 'Unfinished draft');
  midday.localDate = '2026-09-30';
  time = '2026-09-30T04:00:00Z';
  refreshed.tick();
  assert.equal(find(reusedView, e => e.cls === 'sb-now').style.top, '3360px', 'The Now line follows an open activity across local midnight');
  assert.equal(refreshed.timers.size, 1);
  assert.match(find(reusedView, e => e['data-id'] === 'a-break-1').title, /10:00–active \(18h\)/);
  assert.strictEqual(timeScroll(), reusedView);
  assert.equal(description.value, 'Unfinished draft');

  // Exercise pointer gestures through the same event handlers installed in Dataview.
  const timelineText = '## Plan\n- 0800-0810 Old ^p-old\n### Current\n- 0900-0920 A ^p-a\n- 0930-0940 B ^p-b\n## Actual\n- 0900-0905 Observed ^a-observed\n';
  const timeline = await setup(false, timelineText);
  const planLane = () => find(timeline.root, e => typeof e.onpointerdown === 'function');
  const planBox = id => find(planLane(), e => e['data-id'] === id);
  const pointer = (target, minute) => ({ target, pointerId: 1, button: 0, clientY: minute * 2, preventDefault() {} });
  const drag = async (target, from, to) => {
    const lane = planLane();
    lane.onpointerdown(pointer(target, from)); lane.onpointermove(pointer(target, to));
    await lane.onpointerup(pointer(target, to));
  };
  assert(!planBox('p-old'));
  assert.equal(planBox('p-a').style.top, '1080px', '09:00 is 540 minutes below midnight');
  assert.match(planBox('p-a').title, /09:00–09:20 \(20m\)/);
  assert.equal(planBox('p-b').style.top, '1140px', '09:30 appears below 09:00');
  for (const target of [planBox('p-a'), find(planBox('p-a'), e => e['data-edge'] === 'end')]) {
    await drag(target, 550, 565);
    assert.equal(timeline.files.get(notePath), timelineText);
    assert.notEqual(planBox('p-a')['aria-pressed'], 'true');
  }
  await byLabel(timeline.root, 'Select region').onclick();
  await drag(planLane(), 535, 585);
  assert.equal(planBox('p-a')['aria-pressed'], 'true');
  assert.equal(planBox('p-b')['aria-pressed'], 'true');
  planBox('p-a').onclick();
  await drag(planBox('p-a'), 548, 558);
  const spans = () => S.planIntervals(timeline.files.get(notePath)).map(i => [i.start, i.end]);
  assert.deepEqual(spans(), [[550,570],[580,590]]);
  await byLabel(timeline.root, 'Undo time change').onclick();
  assert.equal(timeline.files.get(notePath), timelineText);
  planBox('p-a').onclick();
  await drag(find(planBox('p-a'), e => e['data-edge'] === 'end'), 560, 565);
  assert.deepEqual(spans(), [[540,565],[570,580]]);
  const rightClick = element => element.oncontextmenu({ preventDefault() {}, stopPropagation() {} });
  const snapText = '## Plan\n- 0903-0920 Move me ^p-drag\n- 0932-0947 Neighbor ^p-neighbor\n';
  const snapping = await setup(false, snapText);
  const snapBox = () => find(snapping.root, e => e['data-id'] === 'p-drag');
  const dragLabel = root => find(root, e => e.cls === 'sb-drag-time' && !e.hidden);
  const snapLane = snapBox().parent.parent;
  snapBox().onclick();
  snapLane.onpointerdown(pointer(snapBox(), 550));
  snapLane.onpointermove(pointer(snapBox(), 561));
  assert.equal(dragLabel(snapping.root).textContent, '09:15–09:32', 'Move matches an off-grid end while preserving duration');
  assert.equal(dragLabel(snapping.root).parent.cls, 'sb-detail-time');
  await snapLane.onpointerup(pointer(snapBox(), 561));
  assert(!dragLabel(snapping.root));
  assert.match(snapping.files.get(notePath), /0915-0932 Move me/);
  await byLabel(snapping.root, 'Undo time change').onclick();
  const restoredSnapLane = snapBox().parent.parent;
  snapBox().onclick({ detail: 0 });
  const inspectedTime = find(snapping.root, e => e.cls === 'sb-detail-time').children[0];
  assert.match(inspectedTime.textContent, /09:03–09:20/);
  const snapStart = find(snapBox(), e => e['data-edge'] === 'start');
  restoredSnapLane.onpointerdown(pointer(snapStart, 543));
  restoredSnapLane.onpointermove(pointer(snapStart, 546));
  assert.equal(dragLabel(snapping.root).textContent, '09:05–09:20', 'Resize falls back to the five-minute grid');
  assert.equal(inspectedTime.style.visibility, 'hidden');
  restoredSnapLane.onlostpointercapture();
  assert(!dragLabel(snapping.root));
  assert.equal(inspectedTime.style.visibility, '');
  assert.equal(snapping.files.get(notePath), snapText);
  const snapEnd = find(snapBox(), e => e['data-edge'] === 'end');
  restoredSnapLane.onpointerdown(pointer(snapEnd, 560));
  restoredSnapLane.onpointermove(pointer(snapEnd, 571));
  assert.equal(dragLabel(snapping.root).textContent, '09:03–09:32');
  await restoredSnapLane.onpointerup(pointer(snapEnd, 571));
  assert.match(snapping.files.get(notePath), /0903-0932 Move me/);

  time = '2026-09-29T12:03:00Z';
  midday.localDate = '2026-09-29';
  const crossSnap = await setup(false, '## Plan\n- 1103-1117 Planned ^p-cross\n## Actual\n- 0917-0943 Earlier ^a-earlier\n- 1003-1021 Recorded ^a-cross\n', [], null, midday);
  const crossPlan = find(crossSnap.root, e => e['data-id'] === 'p-cross');
  const crossActual = find(crossSnap.root, e => e['data-id'] === 'a-cross');
  const crossPlanLane = crossPlan.parent.parent, crossActualLane = crossActual.parent.parent;
  const previewSnap = (lane, target, from, to, expected) => {
    target.closest('[data-id]')?.onclick();
    lane.onpointerdown(pointer(target, from));
    lane.onpointermove(pointer(target, to));
    assert.equal(dragLabel(crossSnap.root).textContent, expected);
    lane.onlostpointercapture();
  };
  previewSnap(crossPlanLane, find(crossPlanLane, e => e.cls === 'sb-create-strip'), 604, 722, '10:03–12:03');
  previewSnap(crossActualLane, find(crossActualLane, e => e.cls === 'sb-create-strip'), 678, 722, '11:17–12:03');
  previewSnap(crossActualLane, find(crossActualLane, e => e.cls === 'sb-create-strip'), 582, 589, '09:43–09:50');
  previewSnap(crossActualLane, crossActual, 610, 670, '11:03–11:21');
  previewSnap(crossPlanLane, crossPlan, 670, 715, '11:49–12:03');
  previewSnap(crossPlanLane, find(crossPlan, e => e['data-edge'] === 'start'), 663, 622, '10:21–11:17');
  previewSnap(crossActualLane, find(crossActual, e => e['data-edge'] === 'end'), 621, 662, '10:03–11:03');
  const crossEnd = find(crossActual, e => e['data-edge'] === 'end');
  crossActualLane.onpointerdown(pointer(crossEnd, 621));
  crossActualLane.onpointermove(pointer(crossEnd, 722));
  assert.equal(dragLabel(crossSnap.root).textContent, '10:03–12:03');
  time = '2026-09-29T12:04:00Z';
  crossSnap.tick();
  await crossActualLane.onpointerup(pointer(crossEnd, 723));
  assert.match(crossSnap.files.get(notePath), /1003-1204 Recorded/);

  const night = await setup(false, '## Plan\n- 2330-2355 Late ^p-late\n');
  const nightGrid = find(night.root, e => e.cls === 'sb-axis-row sb-day');
  const initialHeight = Number.parseInt(nightGrid.style.height);
  const nightView = find(night.root, e => e.cls === 'sb-time-scroll');
  assert(!byLabel(night.root, 'Show more time'));
  nightView.scrollHeight = initialHeight + 20;
  nightView.scrollTop = 100;
  nightView.onscroll();
  assert.equal(Number.parseInt(nightGrid.style.height), initialHeight, 'Scrolling within the timeline does not extend it');
  nightView.scrollTop = nightView.scrollHeight - nightView.clientHeight - 60;
  nightView.onscroll();
  assert.equal(Number.parseInt(nightGrid.style.height), initialHeight + 2880);
  const nightPlan = find(nightGrid, e => e['data-id'] === 'p-late');
  const nightPlanLane = nightPlan.parent.parent;
  const nightPlanHandle = find(nightPlan, e => e['data-edge'] === 'end');
  nightPlan.onclick();
  nightPlanLane.onpointerdown(pointer(nightPlanHandle, 1435));
  await nightPlanLane.onpointerup(pointer(nightPlanHandle, 1515));
  assert.match(night.files.get(notePath), /2330-2515 Late/);
  assert.equal(Number.parseInt(find(night.root, e => e.cls === 'sb-axis-row sb-day').style.height), initialHeight + 2880);
  find(night.root, e => e['data-id'] === 'p-late').onclick();
  rightClick(find(night.root, e => e['data-id'] === 'p-late'));
  const nightEdit = byLabel(night.body.children.at(-1), '2515').onclick();
  const nightEditDialog = night.body.children.at(-1);
  find(nightEditDialog, e => e.tag === 'input').value = '01:30';
  await byLabel(nightEditDialog, 'Save').onclick();
  await nightEdit;
  assert.match(night.files.get(notePath), /2330-2530 Late/);
  const nightStrip = find(night.root, e => e.title === 'Drag to log a completed block');
  nightStrip.parent.onpointerdown(pointer(nightStrip, 1435));
  const nightLogging = nightStrip.parent.onpointerup(pointer(nightStrip, 1460));
  const nightDialog = night.body.children.at(-1);
  find(nightDialog, e => e.tag === 'input').value = 'Logged overnight';
  await byLabel(nightDialog, 'Save').onclick();
  await nightLogging;
  assert.match(night.files.get(notePath), /2355-2420 Logged overnight/);
  assert.deepEqual(S.actualIntervals(night.files.get(notePath)).map(i => [i.start, i.end]), [[1435, 1460]]);

  time = '2026-09-30T01:00:00Z';
  midday.localDate = '2026-09-29';
  const crossingMidnight = await setup(false, '## Actual\n- 2330- w Overnight ^a-overnight\n', [], null, midday);
  assert.equal(find(crossingMidnight.root, e => e['data-id'] === 'a-overnight').style.height, '180px');
  const midnightLog = () => find(crossingMidnight.root, e => e.cls === 'sb-log-row');
  await byLabel(crossingMidnight.root, 'Log').onclick();
  assert.deepEqual(midnightLog().children.slice(1, 4).map(cell => cell.text), ['23:30', '25:00 (open)', '1h 30m']);
  time = '2026-09-30T04:10:00Z';
  midday.localDate = '2026-09-30';
  await byLabel(crossingMidnight.root, 'Refresh').onclick();
  assert.deepEqual(midnightLog().children.slice(1, 4).map(cell => cell.text), ['23:30', '28:10 (open)', '4h 40m']);
  crossingMidnight.files.set('2026-09-30.md', '## Actual\n- 0400- w New day ^a-new-day\n');
  await byLabel(crossingMidnight.root, 'Refresh').onclick();
  assert(!midnightLog(), 'Unresolved historical blocks are excluded after the next day starts recording activities');

  time = '2026-09-30T01:00:00Z';
  midday.localDate = '2026-09-29';
  const runningOvernight = await setup(false, '## Plan\n- 2500-2800 Late ^p-late\n', [], null, midday);
  rightClick(find(runningOvernight.root, e => e['data-id'] === 'p-late'));
  await byLabel(runningOvernight.body.children.at(-1), 'Start').onclick();
  assert.match(runningOvernight.files.get(notePath), /2500- Late/);
  time = '2026-09-30T04:10:00Z';
  midday.localDate = '2026-09-30';
  runningOvernight.tick();
  assert.match(find(runningOvernight.root, e => e['data-id'] === 'a-late-1').title, /25:00–active \(3h10m\)/);
  await byLabel(runningOvernight.root, 'Refresh').onclick();
  const overnightBlock = find(runningOvernight.root, e => e['data-id'] === 'a-late-1');
  assert.equal(overnightBlock.style.height, '380px');
  await byLabel(runningOvernight.root, 'Log').onclick();
  const overnightRow = find(runningOvernight.root, e => e.cls === 'sb-log-row');
  assert.deepEqual(overnightRow.children.slice(1, 4).map(cell => cell.text), ['25:00', '28:10 (open)', '3h 10m']);
  await byLabel(runningOvernight.root, 'Calendar').onclick();
  rightClick(find(runningOvernight.root, e => e['data-id'] === 'a-late-1'));
  await byLabel(runningOvernight.body.children.at(-1), 'End').onclick();
  assert.match(runningOvernight.files.get(notePath), /2500-2810 Late/);

  const deletionText = '## Plan\n- 0800-0900 Focus ^p-focus\n## Actual\n- 0810-0830 Focus ^a-focus-1\n- 0820-0840 Reading ^a-reading\n';
  const deletion = await setup(false, deletionText);
  const deleteFromMenu = async id => {
    rightClick(find(deletion.root, e => e['data-id'] === id));
    await byLabel(deletion.body.children.at(-1), 'Delete').onclick();
  };
  await deleteFromMenu('p-focus');
  assert.match(deletion.confirmations.at(-1), /Delete this Plan block/);
  assert.equal(deletion.files.get(notePath), deletionText);
  deletion.window.acceptConfirmation = true;
  await deleteFromMenu('p-focus');
  assert.deepEqual(S.planIntervals(deletion.files.get(notePath)), []);
  assert.deepEqual(S.actualIntervals(deletion.files.get(notePath)).map(i => i.entry.id), ['a-focus-1', 'a-reading']);
  await byLabel(deletion.root, 'Undo').onclick();
  assert.equal(deletion.files.get(notePath), deletionText);
  await deleteFromMenu('a-focus-1');
  assert.match(deletion.confirmations.at(-1), /Delete this Actual block/);
  assert.equal(S.planIntervals(deletion.files.get(notePath))[0].entry.id, 'p-focus');
  assert.deepEqual(S.actualIntervals(deletion.files.get(notePath)).map(i => i.entry.id), ['a-reading']);
  await byLabel(deletion.root, 'Undo').onclick();
  assert.equal(deletion.files.get(notePath), deletionText);
  await byLabel(timeline.root, 'Undo time change').onclick();
  rightClick(planBox('p-a'));
  const startEdit = byLabel(timeline.body.children.at(-1), '0900').onclick();
  let timeEditor = timeline.body.children.at(-1);
  find(timeEditor, e => e.tag === 'input').value = '09:02';
  await byLabel(timeEditor, 'Save').onclick();
  await startEdit;
  rightClick(planBox('p-a'));
  const endEdit = byLabel(timeline.body.children.at(-1), '0920').onclick();
  timeEditor = timeline.body.children.at(-1);
  find(timeEditor, e => e.tag === 'input').value = '09:25';
  await byLabel(timeEditor, 'Save').onclick();
  await endEdit;
  assert.deepEqual(spans(), [[542,565],[570,580]]);
  const lane = planLane();
  const strip = find(lane, e => e.cls === 'sb-create-strip');
  const timeLabel = () => dragLabel(timeline.root);
  lane.onpointerdown(pointer(strip, 559));
  lane.onpointermove(pointer(strip, 569));
  assert.equal(timeLabel().textContent, '09:20–09:30');
  lane.onpointermove(pointer(strip, 541));
  assert.equal(timeLabel().textContent, '09:02–09:20');
  const creating = lane.onpointerup(pointer(strip, 541));
  assert(!timeLabel());
  const dialog = timeline.body.children.at(-1);
  find(dialog, e => e.tag === 'input').value = 'Call';
  await byLabel(dialog, 'Save').onclick();
  await creating;
  assert.deepEqual(spans(), [[542,565],[570,580],[542,560]]);
  const call = planBox(S.planIntervals(timeline.files.get(notePath)).at(-1).entry.id);
  assert.equal(planBox('p-a').style.left, '0%');
  assert.equal(planBox('p-a').style.width, '50%');
  assert.equal(call.style.left, '50%');
  assert.equal(call.style.width, '50%');
  assert.equal(planBox('p-b').style.width, '100%');
  assert(timeline.files.get(notePath).includes('### Current\n\n- 0902'));
  assert(timeline.files.get(notePath).endsWith('## Actual\n- 0900-0905 Observed ^a-observed\n'));
  assert.deepEqual(timeline.notices, []);
  await byLabel(timeline.root, 'Undo').onclick();
  assert.deepEqual(spans(), [[542,565],[570,580]]);
  const staleBox = planBox('p-a');
  timeline.files.set(notePath, timeline.files.get(notePath).replace('### Current','### Current\n- 0830-0840 External edit ^p-external'));
  staleBox.onclick();
  await drag(staleBox, 550, 555);
  assert(timeline.notices.includes('The Daily Note changed. Refresh and retry.'));
  assert(timeline.files.get(notePath).includes('External edit'));

  const backfillText = timelineText + '- 1200- Ongoing ^a-ongoing\n';
  const backfill = await setup(false, backfillText);
  const actualStrip = find(backfill.root, e => e.title === 'Drag to log a completed block');
  const actualLane = actualStrip.parent;
  const observed = find(actualLane, e => e['data-id'] === 'a-observed');
  actualLane.onpointerdown(pointer(observed, 541));
  await actualLane.onpointerup(pointer(observed, 541));
  observed.onclick();
  assert.equal(observed['aria-pressed'], 'true', 'Clicking an Actual block selects it');
  assert.equal(backfill.files.get(notePath), backfillText);
  const touch = (target, minute) => ({ ...pointer(target, minute), pointerType: 'touch' });
  actualLane.onpointerdown(touch(actualLane, 547));
  actualLane.onpointermove(touch(actualLane, 534));
  assert(!find(actualLane, e => e.cls === 'sb-range-preview'), 'Actual background still scrolls on touch');
  actualLane.onpointerdown(touch(actualStrip, 547));
  actualLane.onpointermove(touch(actualStrip, 534));
  assert.equal(dragLabel(backfill.root).textContent, '08:55–09:05');
  const logging = actualLane.onpointerup(touch(actualStrip, 534));
  assert(!find(actualLane, e => e.cls === 'sb-range-preview'));
  const logDialog = backfill.body.children.at(-1);
  find(logDialog, e => e.tag === 'input').value = 'Caught up on notes';
  await byLabel(logDialog, 'Save').onclick();
  await logging;
  const logged = backfill.files.get(notePath);
  assert(logged.startsWith(backfillText));
  assert.match(logged, /- 0855-0905 Caught up on notes \^a-\w+/);
  assert.deepEqual(S.activeOccurrences(logged).map(e => e.id), ['a-ongoing']);
  const loggedId = S.actualIntervals(logged).at(-1).entry.id;
  assert.equal(find(backfill.root, e => e['data-id'] === loggedId).style.width, '50%');
  await byLabel(backfill.root, 'Undo').onclick();
  assert.equal(backfill.files.get(notePath), backfillText);

  const sinceText = '## Plan\n- 0902-0930 Reading ^p-reading\n## Actual\n- 0900-0915 Observed ^a-observed\n';
  const since = await setup(false, sinceText);
  const sinceGrid = () => find(since.root, e => e.cls === 'sb-axis-row sb-day');
  const sinceSelector = () => find(since.root, e => e.cls === 'sb-block-selector');
  byLabel(since.root, 'Add since…').onclick();
  find(since.root, e => e['data-id'] === 'p-reading').onclick();
  assert.equal(find(since.root, e => e.cls === 'sb-since-line').style.top, '1140px');
  find(since.root, e => e['data-id'] === 'a-observed').onclick();
  assert.equal(find(since.root, e => e.cls === 'sb-since-line').style.top, '1110px');
  const changeSince = byLabel(since.root, '09:15').onclick();
  const sinceDialog = since.body.children.at(-1);
  find(sinceDialog, e => e.tag === 'input').value = '09:07';
  await byLabel(sinceDialog, 'Save').onclick();
  await changeSince;
  assert.equal(find(since.root, e => e.cls === 'sb-since-line').style.top, '1094px');
  await byLabel(since.root, 'Choose block →').onclick();
  assert(find(sinceSelector(), e => e.text === 'Start at 09:07'));
  await byLabel(sinceSelector(), 'Start').onclick();
  assert.match(since.files.get(notePath), /0907- Reading \^a-reading-1/);
  assert.equal(S.actualIntervals(since.files.get(notePath)).at(-1).end, null);
  await byLabel(since.root, 'Calendar').onclick();
  byLabel(since.root, 'Add since…').onclick();
  find(since.root, e => e['data-id'] === 'a-reading-1').onclick();
  assert(byLabel(since.root, '12:00'), 'Open blocks use the current time as their displayed end');
  sinceGrid().onclick(pointer(sinceGrid(), 601));
  assert(byLabel(since.root, '10:00'));
  byLabel(since.root, 'Now').onclick();
  assert(byLabel(since.root, '12:00'));
  await byLabel(since.root, 'Choose block →').onclick();
  find(sinceSelector(), e => e['aria-label'] === 'Unplanned block description').value = 'Another activity';
  await byLabel(sinceSelector(), 'Start new block').onclick();
  assert.match(since.files.get(notePath), /1200- Another activity/);
  assert.deepEqual(since.notices, []);

  const actualEditText = '## Actual\n- 0900-0930 First ^a-first\n- 0920-0940 Second ^a-second\n- 1000- Active ^a-active\n';
  const actualEdit = await setup(false, actualEditText);
  const actualEditBox = id => find(actualEdit.root, e => e['data-id'] === id);
  const actualEditLane = () => actualEditBox('a-first').parent.parent;
  const actualDrag = async (target, from, to) => {
    const lane = actualEditLane();
    target.closest('[data-id]')?.onclick();
    lane.onpointerdown(pointer(target, from));
    lane.onpointermove(pointer(target, to));
    await lane.onpointerup(pointer(target, to));
  };
  const actualTimes = () => S.actualIntervals(actualEdit.files.get(notePath)).map(i => [i.start, i.end]);
  await actualDrag(find(actualEditBox('a-first'), e => e['data-edge'] === 'end'), 570, 580);
  assert.deepEqual(actualTimes(), [[540, 580], [560, 580], [600, null]]);
  await actualDrag(find(actualEditBox('a-first'), e => e['data-edge'] === 'start'), 540, 535);
  assert.deepEqual(actualTimes(), [[535, 580], [560, 580], [600, null]]);
  assert(!find(actualEditBox('a-active'), e => e['data-edge'] === 'end'));
  const activeStart = find(actualEditBox('a-active'), e => e['data-edge'] === 'start');
  const activeLane = actualEditLane();
  actualEditBox('a-active').onclick();
  activeLane.onpointerdown(pointer(activeStart, 600));
  activeLane.onpointermove(pointer(activeStart, 597));
  assert.equal(dragLabel(actualEdit.root).textContent, '09:55–active');
  await activeLane.onpointerup(pointer(activeStart, 597));
  assert.deepEqual(actualTimes(), [[535, 580], [560, 580], [595, null]]);
  byLabel(actualEdit.root, 'Select region').onclick();
  await actualDrag(actualEditLane(), 530, 585);
  assert.equal(actualEditBox('a-first')['aria-pressed'], 'true');
  assert.equal(actualEditBox('a-second')['aria-pressed'], 'true');
  await actualDrag(actualEditBox('a-first'), 545, 549);
  assert.deepEqual(actualTimes(), [[540, 585], [565, 585], [595, null]]);
  await byLabel(actualEdit.root, 'Undo time change').onclick();
  assert.deepEqual(actualTimes(), [[535, 580], [560, 580], [595, null]]);
  await byLabel(actualEdit.root, 'Log').onclick();
  await byLabel(actualEdit.root, 'Select activity 2026-09-29 08:55').onclick();
  const firstDetails = find(actualEdit.root, e => e.cls === 'sb-row' && find(e, x => x.text === 'First') && byLabel(e, 'Edit tags and comment'));
  rightClick(actualEditBox('a-first'));
  const firstMenu = actualEdit.body.children.at(-1);
  for (const label of ['0855', '0940', 'Edit tags and comment', 'Continue now', 'Delete']) {
    assert.equal(byLabel(firstDetails, label).disabled, byLabel(firstMenu, label).disabled);
  }
  byLabel(firstMenu, 'Cancel').onclick();
  const editCompletedEnd = byLabel(firstDetails, '0940').onclick();
  let completedTimeDialog = actualEdit.body.children.at(-1);
  find(completedTimeDialog, e => e.tag === 'input').value = '09:35';
  await byLabel(completedTimeDialog, 'Save').onclick();
  await editCompletedEnd;
  assert.deepEqual(actualTimes(), [[535, 575], [560, 580], [595, null]]);
  await byLabel(actualEdit.root, 'Undo time change').onclick();
  assert.deepEqual(actualTimes(), [[535, 580], [560, 580], [595, null]]);

  const continuationText = '## Plan\n- 0900-0930 Focus ^p-focus\n## Actual\n- 0900-0915 Focus details ^a-focus-1\n- 0930-1000 Reading ^a-reading\n';
  const continued = await setup(false, continuationText);
  const actionFor = id => {
    find(continued.root, e => e['data-id'] === id).onclick();
    rightClick(find(continued.root, e => e['data-id'] === id));
    return continued.body.children.at(-1);
  };
  await byLabel(actionFor('p-focus'), 'Continue now').onclick();
  assert(continued.files.get(notePath).startsWith(continuationText));
  assert.equal(S.activeOccurrences(continued.files.get(notePath)).at(-1).id, 'a-focus-2');
  const alreadyActive = actionFor('a-focus-1');
  assert(byLabel(alreadyActive, 'Continue now').disabled);
  byLabel(alreadyActive, 'Cancel').onclick();
  await byLabel(continued.root, 'Undo').onclick();
  await byLabel(actionFor('a-focus-1'), 'Continue now').onclick();
  const focus = S.activeOccurrences(continued.files.get(notePath)).at(-1);
  assert.equal(focus.id, 'a-focus-2');
  assert.equal(focus.body, 'Focus details');
  await byLabel(actionFor('a-reading'), 'Continue now').onclick();
  assert.deepEqual(S.activeOccurrences(continued.files.get(notePath)).map(e => e.id), ['a-focus-2', 'a-reading-c2']);
  const activeMenu = actionFor('a-focus-2');
  for (const label of ['1200', 'Edit tags and comment', 'Choose tasks', 'Switch', 'End', 'Delete']) {
    assert.equal(byLabel(activeMenu, label).disabled, false, `${label} is available on the active Actual block`);
  }
  assert(!byLabel(activeMenu, 'Continue now'));
  await byLabel(activeMenu, 'End').onclick();
  assert.deepEqual(S.activeOccurrences(continued.files.get(notePath)).map(e => e.id), ['a-reading-c2']);
  assert.equal(continued.body.children.length, 0);

  const taskSource = '- [ ] Morning -- private comment ⏱️ 5:00 ➕ 2026-09-27 ^morning';
  const linked = await setup(false, `${taskSource}\n- [ ] Later ^later\n## Plan\n- 0900 p [[#^morning]] ^p-morning\n- 1100 q [[#^later]] ^p-later\n## Actual\n- 0900 p [[#^morning]] ^a-morning-1\n`);
  const sharedLabel = E.model(taskSource, 0).root.display;
  assert.equal(sharedLabel, 'Morning');
  assert(find(linked.root, x => x.tag === 'strong' && x.text === `p ${sharedLabel}`), 'Schedule card must use the shared task tree label');
  assert(linked.routineOptions.some(options => options.canStart === true), 'Tasks in a started time block can be started');
  assert(!linked.routineOptions.some(options => options.canStart === false), 'Routine selection happens after entering a time block');
  const { root, body, files } = await setup();
  assert(!byLabel(root, 'Pause'));
  assert(byLabel(root, 'End'));
  assert(byLabel(root, 'Restart'));
  assert(!byLabel(root, 'Select time block'), 'The redundant picker shortcut is removed');
  const blockSelector = () => find(root, x => x.cls === 'sb-block-selector');
  const calendarPanel = find(root, x => x.cls === 'sb-timeline').parent;
  assert.equal(calendarPanel.hidden, false);
  assert.equal(blockSelector().parent.hidden, true);
  byLabel(root, 'Block details').onclick();
  assert.equal(calendarPanel.hidden, true);
  assert.equal(blockSelector().parent.hidden, false);
  const activeTime = byLabel(blockSelector().parent, '1000');
  const editingTime = activeTime.onclick();
  const timeDialog = body.children.at(-1);
  find(timeDialog, e => e.tag === 'input').value = '10:05';
  await byLabel(timeDialog, 'Save').onclick();
  await editingTime;
  assert.equal(blockSelector().parent.hidden, false);
  assert.match(files.get(notePath), /1005 Break/);
  await byLabel(root, 'Undo time change').onclick();
  assert.equal(files.get(notePath), initial);
  byLabel(root, 'Calendar').onclick();
  assert.equal(find(root, x => x.cls === 'sb-timeline').parent.hidden, false);
  assert(!blockSelector().hidden && find(blockSelector(), x => x.text === 'Start a block'));
  assert(!byLabel(root, 'Start alongside'));
  assert.equal(byLabel(root, 'Switch').disabled, false, 'Switch is available when the routine timer is paused');
  await byLabel(root, 'Switch').onclick();
  assert.equal(files.get(notePath), initial, 'Opening chooser must not end current block');
  const selector = blockSelector();
  assert(!selector.hidden && find(selector, x => x.text === 'Switch from Break'));
  assert.equal(body.children.length, 0, 'Block selection must not open a popup');
  assert(find(selector, x => x.text === 'Ended blocks'));
  assert(byLabel(selector, 'Restart'));
  await byLabel(selector, 'Cancel').onclick();
  assert(!blockSelector().hidden && find(blockSelector(), x => x.text === 'Start a block'));
  assert(!byLabel(blockSelector(), 'Cancel'));
  assert.equal(files.get(notePath), initial);
  await byLabel(root, 'Switch').onclick();
  await byLabel(blockSelector(), 'Restart').onclick();
  assert.equal(S.activeOccurrences(files.get(notePath)).at(-1).id, 'a-work-2');
  assert.doesNotMatch(files.get(notePath), /scheduled-block-paused| — /);
  await byLabel(root, 'Undo').onclick();
  assert.equal(files.get(notePath), initial);
  const guarded = await setup(true);
  assert.equal(byLabel(guarded.root, 'Switch').disabled, true, 'Pause the routine timer before opening Switch');
  assert(find(guarded.root, x => x.text === 'Pause the routine timer before switching or ending this scheduled block.'));
  rightClick(find(guarded.root, e => e['data-id'] === 'a-break-1'));
  const guardedMenu = guarded.body.children.at(-1);
  assert.equal(byLabel(guardedMenu, 'Switch').disabled, true);
  assert.equal(byLabel(guardedMenu, 'End').disabled, true);
  assert.equal(byLabel(guardedMenu, 'Delete').disabled, true);
  const guardedCard = find(guarded.root, e => e.cls === 'sb-card sb-active');
  assert.equal(byLabel(guardedCard, 'Delete').disabled, true);
  assert.equal(byLabel(guardedCard, 'End').disabled, true);
  assert.equal(byLabel(guardedMenu, 'Choose tasks').disabled, false);
  byLabel(guardedMenu, 'Cancel').onclick();
  assert.equal(byLabel(guarded.root, 'Start new block').disabled, false);
  find(guarded.root, x => x.placeholder === 'Block description').value = 'Call a friend';
  await byLabel(guarded.root, 'Start new block').onclick();
  const guardedContext = S.actualState(guarded.files.get(notePath));
  assert.equal(guardedContext.mainLeaf.id, 'a-break-1', 'The running block keeps going');
  assert.equal(guardedContext.contexts[0].body, 'Call a friend');
  await byLabel(guarded.root, 'Undo').onclick();
  assert.equal(guarded.files.get(notePath), initial);
  const unplanned = await setup();
  await byLabel(unplanned.root, 'Switch').onclick();
  find(unplanned.root, x => x.placeholder === 'Block description').value = 'Unexpected work';
  await byLabel(unplanned.root, 'Start new block').onclick();
  assert.equal(S.activeOccurrences(unplanned.files.get(notePath)).at(-1).body, 'Unexpected work');
  assert.doesNotMatch(unplanned.files.get(notePath), /scheduled-block-paused| — /);
  await byLabel(unplanned.root, 'Undo').onclick();
  assert.equal(unplanned.files.get(notePath), initial);
  find(unplanned.root, x => x.placeholder === 'Block description').value = 'Coworking';
  await byLabel(unplanned.root, 'Start new block').onclick();
  const withContext = S.actualState(unplanned.files.get(notePath));
  assert.equal(withContext.mainLeaf.id, 'a-break-1');
  assert.equal(withContext.contexts[0].body, 'Coworking');
  assert.equal(unplanned.body.children.length, 0);
  // The same actions are visible on active cards and in the calendar menu.
  const workCard = find(unplanned.root, e => e.cls === 'sb-card sb-active' && find(e, x => x.tag === 'strong' && x.text === 'Break'));
  rightClick(find(unplanned.root, e => e['data-id'] === 'a-break-1'));
  const workMenu = unplanned.body.children.at(-1);
  const sharedActions = ['1000', 'Edit tags and comment', 'Choose tasks', 'Switch', 'End', 'Delete'];
  for (const label of sharedActions) assert.equal(byLabel(workCard, label).disabled, byLabel(workMenu, label).disabled);
  byLabel(workMenu, 'Cancel').onclick();
  const editingBody = byLabel(workCard, 'Edit tags and comment').onclick();
  const editor = unplanned.body.children.at(-1);
  const fields = findAll(editor, e => e.tag === 'input');
  assert.equal(fields.length, 1);
  assert.equal(fields[0].value, 'Break');
  fields[0].value = 'Break went for a walk';
  await byLabel(editor, 'Save').onclick();
  await editingBody;
  const renamed = S.actualState(unplanned.files.get(notePath));
  assert.equal(renamed.mainLeaf.id, 'a-break-1');
  assert.equal(renamed.mainLeaf.body, 'Break went for a walk');
  assert.equal(unplanned.body.children.length, 0);
  const idle = await setup(false, initial.split('## Actual')[0]);
  assert(byLabel(idle.root, 'Add since…'), 'Idle runner retains its timeline entry point');
  assert(!byLabel(idle.root, 'Switch'));

  const editablePlan = '## Plan\n- 0800 Old ^p-focus\n### Latest\n- 0900-0930 Focus ^p-focus\n';
  const prepared = await setup(false, editablePlan, [['Tasks.md', '- [ ] Reporting ^reporting\n  - [ ] Prepare report\n  - [ ] Publish report ^publish']]);
  const plannedBox = find(prepared.root, e => e['data-id'] === 'p-focus');
  plannedBox.onclick({ detail: 0 });
  const timelineHost = find(prepared.root, e => e.cls === 'sb-timeline');
  rightClick(plannedBox);
  const planMenu = prepared.body.children.at(-1);
  for (const label of ['0900', '0930', 'Edit tags and comment', 'Start', 'Move plan to now', 'Choose tasks', 'Delete']) {
    assert.equal(byLabel(planMenu, label).disabled, byLabel(timelineHost, label).disabled);
  }
  await byLabel(planMenu, 'Choose tasks').onclick();
  const planPicker = find(planMenu, e => e.cls === 'sb-task-picker');
  await chooseNote(planPicker, 'Tasks.md');
  const parentToggle = find(treeRow(planPicker, 'Reporting'), e => e.cls === 'rr-enable-switch');
  assert.equal(parentToggle.checked, false);
  const planSearch = taskSearch(planPicker);
  planSearch.value = 'Prepare report'; planSearch.events.input();
  const leafToggle = find(treeRow(planPicker, 'Prepare report'), e => e.cls === 'rr-enable-switch');
  assert.equal(leafToggle.checked, false);
  assert.equal(leafToggle.disabled, false);
  selectTask(planPicker, 'Prepare report');
  await byLabel(planPicker, 'Use selected tasks').onclick();
  assert.equal(prepared.body.children.length, 0);
  const savedPlan = prepared.files.get(notePath);
  assert(savedPlan.startsWith(editablePlan.split('###')[0]));
  assert.match(savedPlan, /### Latest\n- 0900-0930 Focus \[\[Tasks.md#\^task-/);
  assert.equal(S.activeOccurrences(savedPlan).length, 0);
  const retainedTimeline = find(prepared.root, e => e.cls === 'sb-timeline');
  await byLabel(prepared.root, 'Done').onclick();
  assert.match(prepared.files.get('Tasks.md'), /- \[x\] Prepare report/);
  assert(byLabel(prepared.root, 'Done').disabled);
  await prepared.rerun();
  assert.strictEqual(find(prepared.root, e => e.cls === 'sb-timeline'), retainedTimeline);
  assert.deepEqual(prepared.notices, []);
  rightClick(find(prepared.root, e => e['data-id'] === 'p-focus'));
  const editPlanBody = byLabel(prepared.body.children.at(-1), 'Edit tags and comment').onclick();
  const planBodyDialog = prepared.body.children.at(-1);
  assert.equal(findAll(planBodyDialog, e => e.tag === 'input').length, 1);
  const planBodyField = find(planBodyDialog, e => e.tag === 'input');
  assert.equal(planBodyField.value, 'Focus');
  planBodyField.value = 'w Revised focus';
  await byLabel(planBodyDialog, 'Save').onclick();
  await editPlanBody;
  const revisedPlan = S.planIntervals(prepared.files.get(notePath))[0].entry;
  assert.match(revisedPlan.body, /^w Revised focus \[\[/);
  assert.deepEqual(S.taskLinks(revisedPlan.body), S.taskLinks(S.planIntervals(savedPlan)[0].entry.body));
  assert.equal(revisedPlan.id, 'p-focus');
  assert(prepared.files.get(notePath).startsWith(editablePlan.split('###')[0]));

  const activeTasks = await setup(false,
    '- [ ] First ^first\n## Plan\n- 0900 Focus [[#^first]] ^p-focus\n## Actual\n- 0900- Focus [[#^first]] ^a-focus-1\n');
  const activeTimeline = find(activeTasks.root, e => e.cls === 'sb-timeline');
  const session = activeTasks.routineOptions.at(-1);
  await session.onComplete(0, { elapsedMs: 1000 });
  await session.onRefresh();
  assert.match(activeTasks.files.get(notePath), /- \[x\] First/);
  assert.strictEqual(find(activeTasks.root, e => e.cls === 'sb-timeline'), activeTimeline);
  assert.match(activeTasks.routineOptions.at(-1).content, /- \[x\] First/);
  await activeTasks.rerun();
  assert.strictEqual(find(activeTasks.root, e => e.cls === 'sb-timeline'), activeTimeline);

  // A planned block offers its linked tasks, and search can replace them without editing Plan.
  const plannedNote = '- [ ] Suggested ^suggested\n## Plan\n- 0900 Focus [[#^suggested]] ^p-focus\n';
  const picked = await setup(false, plannedNote, [['Tasks.md', '- [ ] Write report\n- [x] Finished report ^finished\n'], ['Other.md', '- [ ] Review report ^review']]);
  await byLabel(picked.root, 'Start').onclick();
  let panel = find(picked.root, x => x.cls === 'sb-task-picker');
  assert.equal(panel.hidden, false, 'Entering a block opens its task picker');
  assert(find(panel, x => x.text === 'Suggested from the plan'));
  assert(byLabel(panel, 'Remove'), 'Planned task trees are selected initially');
  await byLabel(panel, 'Remove').onclick();
  assert(!byLabel(panel, 'Remove'), 'A planned task tree can be removed');
  assert(find(panel, x => x.cls?.includes('rr-note-results')).hidden, 'No notes are suggested before typing');
  assert(!taskSearch(panel), 'Task trees appear only after choosing a note');
  picked.reads.length = 0;
  const noteInput = find(panel, x => x.placeholder === 'Type a note name…');
  noteInput.events.focus();
  assert(find(panel, x => x.cls?.includes('rr-note-results')).hidden, 'Focusing an empty search does not suggest notes');
  noteInput.value = 'Tasks'; noteInput.events.input();
  assert.deepEqual(picked.reads, [], 'Searching note names reads no note contents');
  await chooseNote(panel, 'Tasks.md');
  assert.deepEqual(picked.reads, ['Tasks.md'], 'Only the selected note is read');
  let search = taskSearch(panel);
  search.value = 'report'; await search.events.input();
  let results = find(panel, x => x.cls === 'sb-task-results');
  assert(treeRow(panel, 'Write report'), 'Search shows tasks in the selected note');
  assert(!treeRow(panel, 'Finished report') && !treeRow(panel, 'Review report'), 'Completed tasks and other notes are excluded');
  assert.deepEqual(picked.reads, ['Tasks.md'], 'Filtering tasks reuses the selected note');
  selectTask(panel, 'Write report');
  await chooseNote(panel, 'Other.md');
  search = taskSearch(panel);
  search.value = 'review'; await search.events.input();
  results = find(panel, x => x.cls === 'sb-task-results');
  selectTask(panel, 'Review report');
  await byLabel(panel, 'Use selected tasks').onclick();
  assert.deepEqual(picked.notices, []);
  const pickedText = picked.files.get(notePath);
  assert.equal(pickedText.split('## Actual')[0].trim(), plannedNote.trim(), 'Task selection preserves Plan');
  const actual = S.activeOccurrences(pickedText)[0];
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
  assert.equal(byLabel(guardedNotes.root, 'Switch').disabled, true);
  assert.equal(byLabel(guardedNotes.root, 'Choose tasks').disabled, false, 'Tasks can be added while a routine runs');
  assert.equal(byLabel(guardedNotes.root, 'Start new block').disabled, false);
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
  await chooseNote(livePanel, 'Tasks.md');
  let liveSearch = taskSearch(livePanel);
  liveSearch.value = 'Next'; await liveSearch.events.input();
  selectTask(livePanel, 'Next');
  await byLabel(livePanel, 'Use selected tasks').onclick();
  let latest = live.routineOptions.at(-1).state;
  assert.equal(latest.screen, 'run');
  assert.equal(latest.activeLeafKey, 'Linked tasks\u0000Current');
  assert.deepEqual(latest.sessions[latest.focusKey], liveState.sessions.Current, 'The task timer and count are retained');
  assert.equal(latest.processedCount, 1);
  assert.equal(latest.actionHistory.length, 1);
  assert.equal(latest.totalLeafCount, 3);
  assert(require('../routine-runner.js').default.flatten(latest.runTree).some(node => node.display === 'Next'), 'Added tasks join the live queue');
  assert.equal(E.lineForKeys(liveContent, [0, 1], latest.activeLeafKey), 0, 'The current task still resolves for completion');
  await byLabel(live.root, 'Choose tasks').onclick();
  livePanel = find(live.root, x => x.cls === 'sb-task-picker');
  await chooseNote(livePanel, 'Other.md');
  liveSearch = taskSearch(livePanel);
  liveSearch.value = 'Outside'; await liveSearch.events.input();
  selectTask(livePanel, 'Outside');
  await byLabel(livePanel, 'Use selected tasks').onclick();
  const liveOptions = live.routineOptions.filter(options => options.sourcePath === 'Tasks.md').at(-1);
  assert.deepEqual(liveOptions.state.sessions[liveOptions.state.focusKey], liveState.sessions.Current, 'Adding a second note keeps the original clock');
  assert.equal(liveOptions.state.screen, 'run');
  assert.equal(byLabel(live.root, 'Switch').disabled, true);
  assert(live.routineOptions.some(options => options.sourcePath === 'Other.md'));
  assert.deepEqual(live.notices, []);

  // Unplanned work uses the same picker, and detects stale source lines.
  const stale = await setup(false, initial, [['Tasks.md', '- [ ] Draft proposal']]);
  find(stale.root, x => x.placeholder === 'Block description').value = 'Writing';
  await byLabel(stale.root, 'Start new block').onclick();
  panel = find(stale.root, x => x.cls === 'sb-task-picker');
  assert.equal(panel.hidden, false);
  await chooseNote(panel, 'Tasks.md');
  search = taskSearch(panel);
  search.value = 'proposal'; await search.events.input();
  selectTask(panel, 'Draft proposal');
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

  // Planned contexts use the same picker and keep the main activity running.
  const contextNote = initial.replace('- 1100 Later ^p-later', '- 1100 Later ^p-later\n- 1000-1100 Cowork [[Tasks.md#^current]] ^p-cowork');
  const context = await setup(false, contextNote, [['Tasks.md', liveContent]]);
  const contextChoice = find(context.root, x => x.cls === 'sb-card sb-indent' && find(x, y => y.tag === 'strong' && y.text === 'Cowork Current'));
  await byLabel(contextChoice, 'Start').onclick();
  let contextState = S.actualState(context.files.get(notePath));
  assert.equal(contextState.mainLeaf.id, 'a-break-1');
  assert.equal(contextState.contexts.length, 1);
  let contextCard = find(context.root, x => x.cls === 'sb-card sb-active' && find(x, y => y.tag === 'strong' && y.text?.startsWith('Cowork')));
  let contextPanel = find(contextCard, x => x.cls === 'sb-task-picker');
  assert.equal(contextPanel.hidden, false);
  assert(find(contextPanel, x => x.text === 'Suggested from the plan'));
  await chooseNote(contextPanel, 'Tasks.md');
  const contextSearch = taskSearch(contextPanel);
  contextSearch.value = 'Next'; contextSearch.events.input();
  selectTask(contextPanel, 'Next');
  await byLabel(contextPanel, 'Use selected tasks').onclick();
  contextState = S.actualState(context.files.get(notePath));
  assert.equal(contextState.mainLeaf.id, 'a-break-1');
  assert.equal(S.taskLinks(contextState.contexts[0].body).length, 2);
  const contextRoutine = context.routineOptions.filter(options => options.rootBlockId === 'current+next').at(-1);
  assert(contextRoutine?.canStart, 'A context can run its selected tasks');
  contextRoutine.state.running = true;
  await byLabel(context.root, 'Refresh').onclick();
  contextCard = find(context.root, x => x.cls === 'sb-card sb-active' && find(x, y => y.tag === 'strong' && y.text?.startsWith('Cowork')));
  assert(byLabel(contextCard, 'End').disabled, 'Pause a context routine before ending the context');
  assert.equal(byLabel(contextCard, 'Choose tasks').disabled, false, 'A running context can add tasks');
  contextRoutine.state.running = false;
  await contextRoutine.onRefresh();
  assert.equal(byLabel(contextCard, 'End').disabled, false, 'Pausing re-enables End on the same card');
  assert.deepEqual(context.notices, []);

  // Newly entered contexts also accept task selection from a note.
  const newContext = await setup(false, initial, [['Tasks.md', liveContent]]);
  find(newContext.root, x => x.placeholder === 'Block description').value = 'New context';
  await byLabel(newContext.root, 'Start new block').onclick();
  contextCard = find(newContext.root, x => x.cls === 'sb-card sb-active' && find(x, y => y.tag === 'strong' && y.text === 'New context'));
  contextPanel = find(contextCard, x => x.cls === 'sb-task-picker');
  await chooseNote(contextPanel, 'Tasks.md');
  selectTask(contextPanel, 'Current');
  await byLabel(contextPanel, 'Use selected tasks').onclick();
  const withTasks = S.actualState(newContext.files.get(notePath));
  assert.equal(withTasks.mainLeaf.id, 'a-break-1');
  assert.equal(S.taskLinks(withTasks.contexts[0].body)[0].blockId, 'current');
  assert(newContext.routineOptions.some(options => options.canStart && options.sourcePath === 'Tasks.md'));
  assert.deepEqual(newContext.notices, []);

  // The shared selector retains tree structure and lets users select branches
  // or only individual descendants, without duplicating parent/child links.
  const treeContent = '- [ ] Morning ^morning\n  - [ ] Stretch ^stretch\n  - [ ] Read ^read\n  - [x] Finished ^finished\n';
  const branch = await setup(false, initial, [['Trees.md', treeContent]]);
  await byLabel(branch.root, 'Choose tasks').onclick();
  const branchPanel = find(branch.root, x => x.cls === 'sb-task-picker');
  await chooseNote(branchPanel, 'Trees.md');
  assert(treeRow(branchPanel, 'Morning') && treeRow(branchPanel, 'Stretch') && treeRow(branchPanel, 'Read'));
  assert(!treeRow(branchPanel, 'Finished'));
  assert(byLabel(branchPanel, 'Expand') && byLabel(branchPanel, 'Collapse') && byLabel(branchPanel, 'Enable'), 'Uses Routine Runner tree controls');
  selectTask(branchPanel, 'Morning');
  await byLabel(branchPanel, 'Use selected tasks').onclick();
  assert.deepEqual(S.taskLinks(S.actualState(branch.files.get(notePath)).mainLeaf.body), [{ path: 'Trees.md', blockId: 'morning' }]);
  await byLabel(branch.root, 'Choose tasks').onclick();
  const partialPanel = find(branch.root, x => x.cls === 'sb-task-picker');
  await chooseNote(partialPanel, 'Trees.md');
  selectTask(partialPanel, 'Read', false);
  await byLabel(partialPanel, 'Use selected tasks').onclick();
  assert.deepEqual(S.taskLinks(S.actualState(branch.files.get(notePath)).mainLeaf.body), [{ path: 'Trees.md', blockId: 'stretch' }], 'A partial branch links only enabled subtrees');
  assert.deepEqual(branch.notices, []);

  const nestedContent = '- [ ] Work ^work\n  - [ ] Current ^current\n  - [ ] Next ^next\n';
  const nestedRoot = E.model(nestedContent, 1).root;
  nestedRoot._runKey = 'Current';
  const nested = await setup(false, liveNote, [['Tasks.md', nestedContent]], {
    'p-focus': { ...liveState, runTree: [nestedRoot], initialRunTree: [nestedRoot] },
  });
  await byLabel(nested.root, 'Choose tasks').onclick();
  const nestedPanel = find(nested.root, x => x.cls === 'sb-task-picker');
  await chooseNote(nestedPanel, 'Tasks.md');
  const parentSelection = find(treeRow(nestedPanel, 'Work'), x => x.cls === 'rr-checkbox-cell');
  assert(find(parentSelection, x => x.type === 'checkbox').disabled, 'An ancestor cannot disable the current task');
  selectTask(nestedPanel, 'Next');
  await byLabel(nestedPanel, 'Use selected tasks').onclick();
  assert.deepEqual(S.taskLinks(S.actualState(nested.files.get(notePath)).mainLeaf.body).map(link => link.blockId), ['current', 'next'], 'Adding a sibling preserves the running root rather than replacing it with its parent');
  const nestedSession = nested.routineOptions.at(-1).state;
  assert.deepEqual(nestedSession.sessions[nestedSession.focusKey], liveState.sessions.Current);
  assert.deepEqual(nested.notices, []);

  const linkNote = '## Plan\n- 0900 Work [[Tasks.md#^work|^work]] ^p-work\n- 1000 Break [[#^here]] ^p-break\n\n## Actual\n';
  const linkView = await setup(false, linkNote);
  const linkedBox = find(linkView.root, e => e['data-id'] === 'p-work');
  const caption = find(linkedBox, e => e.cls === 'sb-note-text');
  assert.deepEqual(caption.children.slice(0, 2).map(e => [e.tag, e.text]), [['span', 'Work '], ['a', '^work']], 'Calendar captions render task links as links');
  const taskLink = find(linkedBox, e => e.tag === 'a');
  assert.equal(taskLink.cls, 'internal-link');
  assert.equal(taskLink['data-href'], 'Tasks.md#^work');
  let stopped = false;
  taskLink.onclick({ preventDefault() {}, stopPropagation() { stopped = true; } });
  assert(stopped, 'Clicking a link does not select the block');
  assert.deepEqual(linkView.opened.at(-1), { linktext: 'Tasks.md#^work', sourcePath: notePath, newLeaf: false });
  assert.equal(find(find(linkView.root, e => e['data-id'] === 'p-break'), e => e.tag === 'a').text, '^here', 'Same-note links show their block id');
  console.log('schedule-runner switch UI: all tests passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
