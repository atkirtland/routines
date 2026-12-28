/* Schedule Runner analysis component. */
export default function ({
  SB, modes, isSleep, viewState, analysisStorageKey, app, config, moment, button, addAnalysisDays,
  analysisClock, analysisDuration, validAnalysisDate, analysisTable, openSource, openMinute,
  pathForDate, stamp, updateRoutineControls, renderTimeMap,
}) {
  function renderTimeViews({ controls, calendar, calendarTools, log, map, report, changeDate, selectRecord, renderRecordActions }) {
    viewState.analysisFilters ??= { from: viewState.selectedDate, to: viewState.selectedDate, tags: "" };
    const rangeButton = controls.appendChild(button("", () => setRangeOpen(rangeOptions.hidden)));
    rangeButton.setAttribute("aria-label", "Date range");
    const tags = controls.createEl("input", { type: "search", value: viewState.analysisFilters.tags, placeholder: "Filter tags…", attr: { "aria-label": "Filter activity tags" } });
    tags.title = "Match tag text, ignoring case. Use commas for alternatives.";
    const rangeOptions = controls.createDiv({ cls: "sb-row sb-disclosure" });
    const setRangeOpen = open => {
      rangeOptions.hidden = !open;
      rangeButton.setAttribute("aria-expanded", String(open));
    };
    setRangeOpen(false);
    const presets = rangeOptions.createDiv({ cls: "sb-row" });
    const singleDateRow = rangeOptions.createDiv({ cls: "sb-row" });
    const dateInput = singleDateRow.createEl("label", { text: "Date " }).createEl("input", { type: "date", value: viewState.selectedDate, attr: { "aria-label": "Daily note date" } });
    const rangeFields = rangeOptions.createDiv({ cls: "sb-row" });
    const from = rangeFields.createEl("label", { text: "From " }).createEl("input", { type: "date", value: viewState.analysisFilters.from, attr: { "aria-label": "Analysis start date" } });
    const to = rangeFields.createEl("label", { text: "To " }).createEl("input", { type: "date", value: viewState.analysisFilters.to, attr: { "aria-label": "Analysis end date" } });
    const today = () => moment().format("YYYY-MM-DD");
    const weekStart = date => addAnalysisDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
    const updateRangeLabel = () => {
      const date = today();
      const first = from.value < to.value ? from.value : to.value;
      const last = from.value < to.value ? to.value : from.value;
      const label = viewState.activeTab === "Block details" ? viewState.selectedDate === date ? "Today" : viewState.selectedDate : first === date && last === date ? "Today" : last === date && first === addAnalysisDays(date, -6) ? "Last 7 days" : last === date && first === weekStart(date) ? "This week" : first === last ? first : `${first} – ${last}`;
      rangeButton.textContent = label + " ▾";
      rangeButton.title = viewState.activeTab === "Block details" ? viewState.selectedDate : `${first} – ${last}`;
    };
    viewState.paintDateSelector = () => {
      const details = viewState.activeTab === "Block details";
      tags.hidden = presets.hidden = rangeFields.hidden = details;
      updateRangeLabel();
    };
    viewState.paintDateSelector();
    rangeOptions.appendChild(button("Close", () => setRangeOpen(false)));
    const content = report;
    const overview = calendar.createDiv();
    const logContent = log.createDiv();
    const mapContent = map.createDiv({ cls: "sb-time-map" });
    let dates = [], records = [], loaded = false, updateLogActions;
    updateRoutineControls.push(() => updateLogActions?.());
    const setFilters = () => {
      Object.assign(viewState.analysisFilters, { from: from.value, to: to.value, tags: tags.value });
      updateRangeLabel();
      try { sessionStorage.setItem(analysisStorageKey, JSON.stringify(viewState.analysisFilters)); } catch (_) {}
    };
    function draw() {
      if (!loaded) return;
      content.empty(); overview.empty(); logContent.empty(); updateLogActions = null;
      const filtered = SB.filterAnalysisRecords(records, tags.value);
      viewState.paintTimeMap = () => {
        if (!loaded) return;
        const rangeKey = `${dates[0]}:${dates.at(-1)}`;
        if (viewState.mapSelection.rangeKey !== rangeKey && !dates.includes(viewState.mapSelection.date)) viewState.mapSelection.date = dates[0];
        viewState.mapSelection.rangeKey = rangeKey;
        renderTimeMap(mapContent, dates, records, filtered, viewState.mapSelection, setRange, record => selectRecord(record, draw));
      };
      if (viewState.timeView === "Map") viewState.paintTimeMap();
      const reportRecords = config.analysisIncludeOpenBlocks ? filtered : filtered.filter(record => !record.provisional);
      const displayGroups = modes.groups.filter(group => group.analysisRow);
      const tracks = displayGroups.map(group => ({ group, label: group.label, records: [] }));
      const other = { label: "Other", records: [] };
      for (const record of records) {
        const categories = SB.groupCategories(modes, record.tags, record.category, displayGroups);
        const assigned = tracks.filter(track => Object.hasOwn(categories, track.group.name));
        for (const track of assigned.length ? assigned : [other]) track.records.push(record);
      }
      tracks.push(other);
      for (const track of tracks) track.rows = SB.analysisRows(track.records, dates);
      const last = records.reduce((end, record) => Math.max(end, record.end), SB.DAY_MINUTES);
      const extent = Math.ceil(last / 180) * 180;
      const singleDay = dates.length === 1 && dates[0] === viewState.selectedDate;
      overview.hidden = singleDay;
      calendarTools.hidden = !singleDay;
      for (const child of calendar.children) if (child !== overview) child.hidden = !singleDay;
      viewState.paintCalendarFilter();
      overview.createEl("h3", { text: "Daily timeline" });
      const details = overview.createDiv({ cls: "sb-analysis-detail", text: "UTC clocks on each Daily Note. Select a line to see activity details.", attr: { role: "status" } });
      let selectedBar;
      const overviewActions = overview.createDiv({ cls: "sb-row" });
      const scroll = overview.createDiv({ cls: "sb-analysis-scroll" });
      const chart = scroll.createDiv({ cls: "sb-analysis-chart" });
      chart.style.minWidth = `${13 + 36 * extent / SB.DAY_MINUTES}em`;
      chart.style.setProperty("--sb-analysis-grid", `${180 / extent * 100}%`);
      chart.createEl("strong", { text: "Date" });
      chart.createDiv();
      const axis = chart.createDiv({ cls: "sb-analysis-axis" });
      for (let minute = 0; minute <= extent; minute += 180) {
        const tick = axis.createSpan({ cls: "sb-analysis-tick", text: analysisClock(minute) });
        tick.style.left = `${minute / extent * 100}%`;
      }
      function drawTrack(row, label) {
        chart.createDiv({ cls: "sb-analysis-lane-label", text: label });
        const track = chart.createDiv({ cls: "sb-analysis-track" });
        track.style.height = `${row.lanes * 20 + 4}px`;
        track.setAttribute("aria-label", `${row.date}: ${label}, ${row.blocks.length} recorded activities`);
        for (const record of row.blocks) {
          const description = `${record.date} · ${analysisClock(record.start)}–${analysisClock(record.end)} · ${analysisDuration(record.duration)}${record.provisional ? " (open)" : ""} · ${[record.tags, record.notes].filter(Boolean).join(" ")}`;
          const bar = track.appendChild(button("", () => {
            selectedBar?.setAttribute("aria-pressed", "false");
            selectedBar = bar;
            bar.setAttribute("aria-pressed", "true");
            details.textContent = description;
            overviewActions.empty();
            overviewActions.appendChild(button("Edit block", () => selectRecord(record, draw)));
            overviewActions.appendChild(button("Close", () => {
              selectedBar?.setAttribute("aria-pressed", "false");
              selectedBar = null;
              details.textContent = "UTC clocks on each Daily Note. Select a line to see activity details.";
              overviewActions.empty();
            }));
          }));
          bar.addClass("sb-analysis-bar");
          bar.title = description;
          bar.setAttribute("aria-label", description);
          bar.setAttribute("aria-pressed", "false");
          bar.setAttribute("data-provisional", String(record.provisional));
          bar.setAttribute("data-filtered", String(!SB.filterAnalysisRecords([record], tags.value).length));
          bar.style.setProperty("--sb-mode-color", SB.modeColor(modes, record.tags, record.category));
          bar.style.left = `${record.start / extent * 100}%`;
          bar.style.width = `${record.duration / extent * 100}%`;
          bar.style.top = `${record.lane * 20 + 2}px`;
        }
      }
      for (let index = 0; index < dates.length; index++) {
        const dateLabel = chart.createDiv({ text: dates[index] });
        dateLabel.style.gridRow = `span ${tracks.length}`;
        for (const track of tracks) drawTrack(track.rows[index], track.label);
      }
      if (!filtered.length) overview.createDiv({ cls: "sb-muted", text: "No matching records in the selected date range." });
      if (records.some(record => record.provisional)) overview.createDiv({ cls: "sb-muted", text: "Dashed lines mark open blocks, with elapsed time through the last refresh." });
      const actionHost = logContent.createDiv({ cls: "sb-log-actions" });
      const actions = actionHost.createDiv({ cls: "sb-row" });
      const body = analysisTable(logContent, ["Date", "Start", "End", "Duration", "Tags", "Notes"]);
      const chosen = records.find(record => viewState.selectedRecord?.date === record.date && viewState.selectedRecord?.line === record.line);
      actionHost.hidden = !chosen;
      if (chosen) {
        actions.createSpan({ text: chosen.date, cls: "sb-muted" });
        actions.createSpan({ text: [chosen.tags, chosen.notes].filter(Boolean).join(" ") });
        updateLogActions = renderRecordActions(actions, chosen);
        if (!updateLogActions) actions.createSpan({ cls: "sb-error", text: "Block editing is unavailable for this record." });
        actions.appendChild(button("Open source", () => openSource(chosen.path, chosen.line)));
        actions.appendChild(button("Close", () => { viewState.selectedRecord = null; draw(); }));
      }
      const ordered = [...filtered].sort((a, b) => b.date.localeCompare(a.date) || b.start - a.start);
      for (const record of ordered) {
        const row = body.createEl("tr", { cls: "sb-log-row" });
        const selected = viewState.selectedRecord?.date === record.date && viewState.selectedRecord?.line === record.line;
        row.setAttribute("aria-selected", String(selected));
        row.onclick = () => selectRecord(record, draw);
        const dateButton = row.createEl("td").appendChild(button(record.date, event => {
          event?.stopPropagation(); return selectRecord(record, draw);
        }));
        dateButton.setAttribute("aria-label", "Select activity " + record.date + " " + analysisClock(record.start));
        dateButton.setAttribute("aria-pressed", String(selected));
        for (const value of [analysisClock(record.start), analysisClock(record.end) + (record.provisional ? " (open)" : ""), analysisDuration(record.duration), record.tags, record.notes])
          row.createEl("td", { text: value });
      }
      if (!ordered.length) logContent.createDiv({ cls: "sb-muted", text: "No matching activities." });
      // Set by the o / co quick commands: show the opened block's actions.
      if (chosen && viewState.scrollToBlock) { viewState.scrollToBlock = null; actionHost.scrollIntoView?.({ block: "start", behavior: "smooth" }); }
      content.createEl("h3", { text: "Summary" });
      const summary = analysisTable(content, ["Mode", "Count", "Total time"]);
      for (const total of SB.summarizeModes(modes, reportRecords)) {
        const row = summary.createEl("tr"), label = row.createEl("td");
        const swatch = label.createSpan({ cls: "sb-analysis-swatch" });
        swatch.style.backgroundColor = total.mode.color;
        label.createSpan({ text: total.mode.label });
        row.createEl("td", { text: String(total.count) });
        row.createEl("td", { text: analysisDuration(total.duration) });
      }
      content.createDiv({ cls: "sb-muted", text: "Overlapping activities and activities matching multiple modes can contribute to more than one total." });
    }
    async function load() {
      const revision = ++viewState.analysisRevision;
      setFilters();
      loaded = false;
      content.empty(); overview.empty(); logContent.empty();
      viewState.analysisDependencies.clear();
      if (!validAnalysisDate(from.value) || !validAnalysisDate(to.value)) {
        content.createDiv({ cls: "sb-muted", text: "Choose valid start and end dates." });
        return;
      }
      const first = from.value < to.value ? from.value : to.value;
      const last = from.value < to.value ? to.value : from.value;
      content.createDiv({ cls: "sb-muted", text: "Loading activity records…" });
      const range = [], data = [], paths = new Map(), notes = new Map();
      const readDay = async date => {
        if (!notes.has(date)) {
          const path = pathForDate(date), target = app.vault.getAbstractFileByPath(path);
          paths.set(path, stamp(path));
          notes.set(date, target ? await app.vault.read(target) : null);
        }
        return notes.get(date);
      };
      const today = moment().format("YYYY-MM-DD"), now = new Date();
      try {
        for (let date = first; ; date = addAnalysisDays(date, 1)) {
          if (revision !== viewState.analysisRevision) return;
          range.push(date);
          const path = pathForDate(date), text = await readDay(date);
          if (text != null) {
            const nextDay = { text: await readDay(addAnalysisDays(date, 1)), isSleep };
            const openEnd = openMinute(date, nextDay, now, today);
            for (const record of SB.analysisRecords(text, date, openEnd, nextDay)) data.push({ ...record, path, sourceStamp: paths.get(path) });
          }
          if (date === last) break;
        }
        if (revision !== viewState.analysisRevision) return;
        for (const [path, value] of paths) viewState.analysisDependencies.set(path, value);
        dates = range; records = data; loaded = true; draw();
      } catch (error) {
        if (revision !== viewState.analysisRevision) return;
        content.empty();
        content.createDiv({ cls: "sb-error", text: `Could not load activity records: ${error.message}` });
      }
    }
    const updateRange = () => {
      setFilters(); viewState.selectedRecord = null;
      if (validAnalysisDate(from.value) && from.value === to.value) return changeDate(from.value);
      return load();
    };
    const setRange = (start, end) => { from.value = start; to.value = end; setRangeOpen(false); return updateRange(); };
    dateInput.onchange = () => {
      const value = dateInput.value;
      if (!validAnalysisDate(value)) { dateInput.value = viewState.selectedDate; return; }
      dateInput.disabled = true;
      return setRange(value, value);
    };
    presets.appendChild(button("Today", () => setRange(today(), today())));
    presets.appendChild(button("Last 7 days", () => setRange(addAnalysisDays(today(), -6), today())));
    presets.appendChild(button("This week", () => setRange(weekStart(today()), today())));
    from.onchange = to.onchange = updateRange;
    tags.oninput = () => { setFilters(); viewState.selectedRecord = null; draw(); };
    viewState.refreshAnalysis = load;
    return load();
  }
  return renderTimeViews;
}
