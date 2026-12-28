/* Schedule Runner timeline component. */
export default function ({
  SB, app, viewState, moment, Notice, minuteOnDate, openMinute, clockLabel, button, utcPicker,
  updateRoutineControls, modes, categoryLabel, addTaskPicker, textPicker, isSleep,
}) {
  function renderTimeline({ panel, toolbar, text, nextDay, openPicker, save, recordActual, saveActualRanges, plannedFor, addBlockActions }) {
    const plans = SB.planIntervals(text, nextDay), actuals = SB.actualIntervals(text, nextDay);
    let today = viewState.selectedDate === moment().format("YYYY-MM-DD");
    const minuteNow = () => minuteOnDate(viewState.selectedDate);
    const hasOpenBlocks = actuals.some(item => item.end == null);
    const liveMinute = () => today || hasOpenBlocks ? openMinute(viewState.selectedDate, nextDay) : null;
    let live = today || liveMinute() != null;
    const scale = 2, day = SB.DAY_MINUTES;
    const clock = m => clockLabel(SB.clockMinute(m));
    const endMinute = item => item.end == null ? null : SB.overnightEnd(item.start, item.end);
    const host = panel.createDiv({ cls: "sb-timeline" });
    let clickedId = null, choosingSince = false, sinceMinute = null;
    let region = false, selected = new Set(), selectedLane;
    const regionButton = button("Select region", () => {
      cancelSince();
      region = !region; clearSelection();
      for (const lane of [planLane, actualLane]) lane.setAttribute("data-region", String(region));
      regionButton.setAttribute("aria-pressed", String(region));
      regionButton.textContent = region ? "Finish selecting" : "Select region";
    });
    toolbar.appendChild(regionButton);
    const sinceRow = host.createDiv({ cls: "sb-row" });
    sinceRow.hidden = true;
    const sinceHint = sinceRow.createSpan({ text: "Select a start time on the timeline" });
    const sinceTime = sinceRow.appendChild(button("", async () => {
      const value = await utcPicker(SB.clockMinute(sinceMinute));
      if (value != null && choosingSince) chooseSince(SB.timeMinutes(value));
    }));
    const sinceContinue = sinceRow.appendChild(button("Choose block →", () => {
      const minute = sinceMinute;
      cancelSince();
      return openPicker(minute);
    }));
    sinceRow.appendChild(button("Cancel", () => cancelSince()));
    const detail = host.createDiv({ cls: "sb-row" });
    const detailTime = detail.createEl("strong", { cls: "sb-detail-time" });
    const inspectedTime = detailTime.createSpan();
    const dragTime = detailTime.createSpan({ cls: "sb-drag-time" });
    dragTime.hidden = true;
    const detailActions = detail.createDiv({ cls: "sb-detail-actions" });
    const showDragTime = (start, end, actual) => {
      inspectedTime.style.visibility = "hidden";
      dragTime.textContent = clock(start) + "–" + (end != null ? clock(end) : actual ? "active" : "?");
      dragTime.hidden = false;
    };
    const clearDragTime = () => {
      dragTime.hidden = true;
      inspectedTime.style.visibility = "";
    };
    let updateDetailActions, updateMenuActions, closeMenu;
    updateRoutineControls.push(() => {
      updateDetailActions?.();
      updateMenuActions?.();
    });
    const view = host.createDiv({ cls: "sb-time-scroll" });
    const headings = view.createDiv({ cls: "sb-axis-row sb-time-head" });
    for (const label of ["UTC", "Plan", "Actual"]) headings.createEl("strong", { text: label });
    const grid = view.createDiv({ cls: "sb-axis-row sb-day" });
    const sinceLine = grid.createDiv({ cls: "sb-since-line" });
    sinceLine.hidden = true;
    let sinceButton;
    function cancelSince() {
      choosingSince = false;
      sinceMinute = null;
      sinceRow.hidden = sinceLine.hidden = true;
      grid.setAttribute("data-since", "false");
      if (sinceButton) sinceButton.textContent = "Add since…";
    }
    function chooseSince(minute) {
      if (!today || viewState.selectedDate !== moment().format("YYYY-MM-DD") || !Number.isInteger(minute) || minute < 0 || minute > Math.min(minuteNow(), SB.MAX_CLOCK_MINUTE)) {
        new Notice("Choose a start time at or before now");
        return;
      }
      sinceMinute = minute;
      sinceHint.textContent = "Start time";
      sinceTime.hidden = sinceContinue.hidden = false;
      sinceTime.textContent = clock(minute);
      sinceLine.hidden = false;
      sinceLine.style.top = minute * scale + "px";
      if (minute >= viewEnd) extendTimeline(minute + 60);
    }
    function beginSince() {
      choosingSince = true;
      sinceRow.hidden = false;
      sinceHint.textContent = "Select a start time on the timeline";
      sinceTime.hidden = sinceContinue.hidden = true;
      grid.setAttribute("data-since", "true");
      sinceButton.textContent = "Now";
      if (region) {
        region = false; regionButton.textContent = "Select region";
        regionButton.setAttribute("aria-pressed", "false");
        for (const lane of [planLane, actualLane]) lane.setAttribute("data-region", "false");
      }
      clearSelection();
    }
    const axis = grid.createDiv(), planLane = grid.createDiv({ cls: "sb-lane" }), actualLane = grid.createDiv({ cls: "sb-lane" });
    const planNotes = planLane.createDiv({ cls: "sb-lane-notes" });
    const actualNotes = actualLane.createDiv({ cls: "sb-lane-notes" });
    const planStrip = planLane.createDiv({ cls: "sb-create-strip" });
    planStrip.title = "Drag to add a planned block at any time";
    const actualStrip = actualLane.createDiv({ cls: "sb-create-strip" });
    actualStrip.title = "Drag to log a completed block";
    let viewEnd = 0, nextTick = 0;
    function extendTimeline(end) {
      viewEnd = Math.min(SB.MAX_CLOCK_MINUTE, Math.max(viewEnd, end));
      grid.style.height = viewEnd * scale + "px";
      while (nextTick <= viewEnd) {
        const tick = axis.createDiv({ cls: "sb-hour", text: clock(nextTick) });
        tick.style.top = nextTick * scale + "px";
        nextTick += 60;
      }
    }
    const latest = [...plans, ...actuals].reduce((end, item) => Math.max(end, endMinute(item) ?? item.start), live ? minuteNow() : 0);
    extendTimeline(Math.max(viewState.requestedTimelineEnd, day + 360, Math.ceil((latest + 60) / 60) * 60));
    const place = (el, start, end) => {
      el.style.top = start * scale + "px";
      el.style.height = Math.max(3, (end - start) * scale) + "px";
    };
    const label = (item, actual) => {
      const { start, end, entry } = item;
      let timing = clock(start) + "–" + (end == null ? actual ? "active" : "?" : clock(end));
      const until = endMinute(item) ?? (actual ? liveMinute() : null);
      if (until != null) {
        const minutes = until - start;
        if (minutes >= 0) {
          const hours = Math.floor(minutes / 60), rest = minutes % 60;
          const duration = hours ? hours + "h" + (rest ? rest + "m" : "") : rest + "m";
          timing += " (" + duration + ")";
        }
      }
      const category = categoryLabel(entry);
      return timing + " " + entry.body + (category ? " · " + category : "");
    };
    const setBlockLabel = (box, title) => {
      if (box.title === title) return;
      box.title = title;
      box.setAttribute("aria-label", title);
    };
    const linked = new Map();
    for (const a of actuals) {
      const id = plannedFor(a.entry)?.id;
      if (!id) continue;
      if (!linked.has(id)) linked.set(id, []);
      linked.get(id).push(a);
    }
    function timingStatus(item) {
      const matches = linked.get(item.entry.id) || [];
      const current = Math.max(0, minuteNow());
      if (!matches.length) return item.start < current ? "Missed start" : "";
      const notes = [];
      for (const a of matches) {
        if (a.start < item.start) notes.push("Started " + (item.start - a.start) + " min early");
        if (a.start > item.start) notes.push("Started " + (a.start - item.start) + " min late");
        const end = endMinute(a) ?? current;
        if (a.end != null && item.end != null && end < item.end) notes.push("Ended " + (item.end - end) + " min early");
        if (item.end != null && end > item.end) notes.push((end - item.end) + " min over");
      }
      return notes.join(" · ");
    }
    // Block captions render [[wikilinks]] as Obsidian internal links.
    const captions = new WeakMap();
    const WIKILINK_RE = /\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/gu;
    const linkText = (target, alias) => alias?.trim() || target.split("#").filter(Boolean).join(" > ") || target;
    function renderCaption(box, body, suffix = "") {
      const caption = captions.get(box);
      const key = body + "\0" + suffix;
      if (!caption || caption.key === key) return;
      caption.key = key;
      caption.el.empty();
      let last = 0;
      for (const match of String(body).matchAll(WIKILINK_RE)) {
        if (match.index > last) caption.el.createSpan({ text: body.slice(last, match.index) });
        const target = match[1].trim();
        const link = caption.el.createEl("a", { cls: "internal-link", text: linkText(target, match[2]), attr: { href: target, "data-href": target } });
        const sourcePath = viewState.dailyPath || viewState.file?.path || "";
        link.onclick = event => {
          event.preventDefault(); event.stopPropagation();
          app.workspace.openLinkText(target, sourcePath, !!(event.ctrlKey || event.metaKey));
        };
        link.onmouseover = event => app.workspace.trigger("hover-link", { event, source: "preview", hoverParent: caption, targetEl: link, linktext: target, sourcePath });
        last = match.index + match[0].length;
      }
      const rest = body.slice(last) + suffix;
      if (rest) caption.el.createSpan({ text: rest });
    }
    function markTiming(item, box) {
      const status = timingStatus(item);
      renderCaption(box, item.entry.body, status ? " · " + status : "");
      setBlockLabel(box, label(item, false) + (status ? " · " + status : ""));
      box.setAttribute("data-mismatch", String(!!status));
    }
    function layout(items, lane, actual) {
      const columns = [], boxes = new Map(), mirrors = new Map(), activeBoxes = [];
      let cluster = [], clusterEnd = -1, maxColumns = 1;
      const finishCluster = () => {
        maxColumns = Math.max(maxColumns, columns.length);
        for (const [box, col] of cluster) {
          box.style.left = (100 * col / columns.length) + "%";
          box.style.width = (100 / columns.length) + "%";
        }
        columns.length = 0; cluster = [];
      };
      const segments = items.flatMap(item => {
        const end = endMinute(item) ?? (actual ? Math.max(item.start, liveMinute() ?? day) : item.start + 1);
        const segments = [{ item, start: item.start, end }];
        // Older wrapped ranges still appear alongside their early-morning neighbors.
        if (actual && item.end > 0 && item.end < item.start && item.start < day)
          segments.push({ item, start: 0, end: item.end, mirror: true });
        return segments;
      });
      for (const { item, start, end, mirror } of segments.sort((a, b) => a.start - b.start)) {
        if (start >= clusterEnd) { finishCluster(); clusterEnd = -1; }
        let col = columns.findIndex(min => min <= start);
        if (col < 0) col = columns.length;
        clusterEnd = Math.max(clusterEnd, end, start + 1);
        columns[col] = Math.max(end, start + 1);
        const box = lane.createEl("button", { cls: "sb-note" });
        box.style.setProperty("--sb-mode-color", SB.modeColor(modes, SB.entryTags(item.entry), item.entry.category));
        captions.set(box, { el: box.createSpan({ cls: "sb-note-text" }), key: null, hoverPopover: null });
        renderCaption(box, item.entry.body);
        if (actual) setBlockLabel(box, label(item, true));
        box.setAttribute("data-id", item.entry.id);
        box.setAttribute("data-tags", SB.entryTags(item.entry));
        box.setAttribute("data-filtered", String(!SB.filterAnalysisRecords([{ tags: SB.entryTags(item.entry) }], viewState.analysisFilters?.tags || "").length));
        if (actual && item.end == null) activeBoxes.push({ box, item, start });
        box.onclick = event => {
          if (choosingSince) {
            event?.stopPropagation();
            const boundary = item.end != null ? end : actual ? Math.max(item.start, minuteNow()) : item.start;
            chooseSince(boundary);
            return;
          }
          selectBlock(item, actual ? actualLane : planLane);
        };
        box.oncontextmenu = event => {
          event.preventDefault(); event.stopPropagation();
          if (choosingSince) return;
          showBlockActions(item, actual);
        };
        if (!actual) markTiming(item, box);
        const edges = mirror ? ["end"] : actual && item.end == null ? ["start"] : ["start", "end"];
        for (const edge of edges) {
          const handle = box.createEl("span", { cls: "sb-edge sb-edge-" + edge });
          handle.setAttribute("data-edge", edge);
        }
        (mirror ? mirrors : boxes).set(item.entry.id, box);
        cluster.push([box, col]); place(box, start, end);
      }
      finishCluster();
      return { boxes, mirrors, maxColumns, activeBoxes };
    }
    const { boxes: planBoxes, maxColumns: planColumns } = layout(plans, planNotes, false);
    view.style.setProperty("--sb-plan-width", planColumns + "fr");
    const renderActuals = () => {
      actualNotes.empty();
      const layoutResult = layout(actuals, actualNotes, true);
      const { maxColumns: actualColumns } = layoutResult;
      view.style.setProperty("--sb-actual-width", actualColumns + "fr");
      // Let dense days scroll horizontally so concurrent blocks keep readable labels.
      const width = planColumns > 1 || actualColumns > 1 ? (4 + 8 * (planColumns + actualColumns)) + "em" : "";
      grid.style.minWidth = headings.style.minWidth = width;
      return layoutResult;
    };
    let actualLayout = renderActuals();
    viewState.paintCalendarFilter = () => {
      for (const box of [...planBoxes.values(), ...actualLayout.boxes.values(), ...actualLayout.mirrors.values()])
        box.setAttribute("data-filtered", String(!SB.filterAnalysisRecords([{ tags: box.getAttribute("data-tags") }], viewState.analysisFilters?.tags || "").length));
    };
    function paintSelection() {
      for (const [id, box] of planBoxes) box.setAttribute("aria-pressed", String(selectedLane === planLane && selected.has(id)));
      for (const [id, box] of [...actualLayout.boxes, ...actualLayout.mirrors])
        box.setAttribute("aria-pressed", String(selectedLane === actualLane && selected.has(id)));
    }
    function clearSelection() {
      clickedId = null; selected.clear(); paintSelection();
      detailActions.empty(); inspectedTime.textContent = ""; updateDetailActions = null;
    }
    function selectBlock(item, lane) {
      clickedId = item.entry.id;
      if (selectedLane !== lane || !selected.has(item.entry.id)) selected = new Set([item.entry.id]);
      selectedLane = lane;
      paintSelection();
      inspect(item, lane === actualLane);
    }
    const setEnd = async item => {
      const value = await utcPicker(SB.clockMinute(item.start));
      return value == null ? null : SB.overnightEnd(item.start, SB.timeMinutes(value));
    };
    function showBlockActions(item, actual) {
      closeMenu?.();
      const modal = document.createElement("dialog");
      modal.createEl("h3", { text: label(item, actual) });
      const actions = modal.createDiv({ cls: "sb-row" });
      const close = () => {
        closeMenu = updateMenuActions = null;
        modal.close(); modal.remove();
      };
      closeMenu = close;
      updateMenuActions = addTimelineActions(actions, modal, item, actual, close);
      actions.appendChild(button("Cancel", close));
      modal.addEventListener("cancel", event => { event.preventDefault(); close(); });
      document.body.appendChild(modal);
      modal.showModal();
    }
    function addTimelineActions(row, panel, item, actual, dismiss) {
      if (actual) return addBlockActions(row, panel, item, true, { dismiss });
      let tasks;
      const update = addBlockActions(row, panel, item, false, { dismiss, chooseTasks: async () => (await tasks)() });
      tasks = addTaskPicker(panel.createDiv(), item.entry, null, null, false, true, false);
      return update;
    }
    function inspect(item, actual) {
      detailActions.empty();
      inspectedTime.textContent = label(item, actual);
      const status = actual ? "" : timingStatus(item);
      if (status) detailActions.createSpan({ text: status });
      updateDetailActions = addTimelineActions(detailActions, detailActions, item, actual);
      detailActions.appendChild(button("Close", clearSelection));
    }
    let gesture = null;
    const minuteAt = event => Math.max(0, Math.min(viewEnd, Math.round((event.clientY - grid.getBoundingClientRect().top) / scale)));
    const edgesOf = items => items.flatMap(p => [p.start, p.end, endMinute(p)]).filter(Number.isFinite).sort((a, b) => a - b);
    const withNow = edges => liveMinute() != null && live ? [...edges, minuteNow()] : edges;
    function nearbyEdge(minute, edges, min, max) {
      let match, closest = 3;
      for (const edge of edges) {
        const distance = Math.abs(edge - minute);
        if (edge >= min && edge <= max && distance < closest) { match = edge; closest = distance; }
      }
      return match;
    }
    function snap(minute, edges, min = 0, max = viewEnd) {
      const bounded = Math.max(min, Math.min(max, minute));
      const edge = nearbyEdge(bounded, edges, min, max);
      if (edge != null) return edge;
      const firstMark = Math.ceil(min / 5) * 5, lastMark = Math.floor(max / 5) * 5;
      if (firstMark > lastMark) return bounded;
      return Math.max(firstMark, Math.min(lastMark, Math.round(bounded / 5) * 5));
    }
    grid.onclick = event => {
      if (!choosingSince || event.target.closest("[data-id]")) return;
      const minute = minuteAt(event);
      if (minute > minuteNow()) { chooseSince(minute); return; }
      chooseSince(snap(minute, withNow([...edgesOf(plans), ...edgesOf(actuals)]), 0, Math.min(minuteNow(), viewEnd)));
    };
    function moveDelta(g, group, delta, edges) {
      if (!delta) return 0;
      const min = -Math.min(...group.map(p => p.start));
      const max = viewEnd - Math.max(...group.map(p => endMinute(p) ?? p.start + 1));
      const bounded = Math.max(min, Math.min(max, delta));
      let correction, closest = 3;
      for (const item of [g.item, ...group.filter(p => p !== g.item)]) {
        for (const endpoint of [item.start, endMinute(item)]) {
          if (endpoint == null) continue;
          const edge = nearbyEdge(endpoint + bounded, edges, endpoint + min, endpoint + max);
          if (edge != null && Math.abs(edge - endpoint - bounded) < closest) {
            correction = edge - endpoint - bounded;
            closest = Math.abs(correction);
          }
        }
      }
      const anchor = g.item.start;
      return correction == null ? snap(anchor + bounded, [], anchor + min, anchor + max) - anchor : bounded + correction;
    }
    function previewBlock(item, start, end, actual) {
      const boxes = actual ? actualLayout.boxes : planBoxes;
      const displayedEnd = end ?? (actual ? Math.max(start, liveMinute() ?? day) : start + 1);
      place(boxes.get(item.entry.id), start, displayedEnd);
      const mirror = actual && actualLayout.mirrors.get(item.entry.id);
      if (mirror) {
        const mirrorEnd = displayedEnd - day;
        mirror.hidden = start >= day || mirrorEnd <= 0 || mirrorEnd >= start;
        if (!mirror.hidden) place(mirror, 0, mirrorEnd);
      }
    }
    function preview(event) {
      const g = gesture;
      if (!g || g.pointer !== event.pointerId) return;
      const edges = withNow(g.edges);
      const at = g.mode === "create" ? snap(minuteAt(event), edges) : minuteAt(event);
      g.moved ||= Math.abs(event.clientY - g.y) >= 3;
      if (!g.moved) return;
      const low = Math.min(at, g.origin), high = Math.max(at, g.origin);
      if (g.mode === "region" || g.mode === "create") {
        g.overlay ??= g.lane.createDiv({ cls: "sb-range-preview" });
        g.range = { start: low, end: high };
        place(g.overlay, low, high);
        if (g.mode === "create") showDragTime(low, high, g.actual);
        else {
          selectedLane = g.lane;
          selected = new Set(g.items.filter(p => p.end != null && p.start >= low && endMinute(p) <= high).map(p => p.entry.id));
          paintSelection();
        }
      } else {
        const group = g.items.filter(p => selected.has(p.entry.id));
        let delta = at - g.origin;
        if (g.mode === "move") delta = moveDelta(g, group, delta, edges);
        g.changes = group.flatMap(p => {
          const originalEnd = endMinute(p);
          let start = p.start, end = originalEnd;
          if (g.mode === "move") { start += delta; if (end != null) end += delta; }
          else if (g.mode === "start" && delta) {
            const latestStart = end != null ? end - 1 : g.actual && live ? Math.max(start, minuteNow()) : viewEnd - 1;
            start = snap(start + delta, edges, 0, latestStart);
          } else if (g.mode === "end" && delta) end = snap(originalEnd == null ? at : originalEnd + delta, edges, start + 1);
          previewBlock(p, start, end, g.actual);
          if (p === g.item) showDragTime(start, end, g.actual);
          return start === p.start && end === originalEnd ? [] : [{ id: p.entry.id, start, end }];
        });
      }
    }
    for (const [lane, items] of [[planLane, plans], [actualLane, actuals]]) {
      const actual = lane === actualLane;
      const resetPreview = () => { for (const p of items) previewBlock(p, p.start, endMinute(p), actual); };
      lane.onpointerdown = event => {
        if (choosingSince || gesture || event.button !== 0 || event.target.closest("a")) return;
        const box = event.target.closest("[data-id]");
        const id = box?.getAttribute("data-id");
        const item = items.find(p => p.entry.id === id);
        const edge = event.target.getAttribute("data-edge");
        if (actual && !edge && item?.end === null && (!region || selectedLane === lane && selected.has(id))) return;
        if (!region && !item && event.pointerType === "touch" && event.target !== actualStrip && event.target !== planStrip) return;
        const isSelected = selectedLane === lane && selected.has(id);
        if (item && (!isSelected || clickedId !== id)) return;
        if (!item) {
          clickedId = null; detailActions.empty(); inspectedTime.textContent = "";
          updateDetailActions = null;
        }
        const mode = edge || (region && !isSelected ? "region" : item ? "move" : "create");
        if (mode !== "region") {
          if (!isSelected || edge) selected.clear();
          if (item) selected.add(id);
          selectedLane = lane;
          paintSelection();
        }
        const minute = minuteAt(event);
        // Prefer the current column when two endpoints are equally close.
        const edges = [...edgesOf(items.filter(p => !item || !selected.has(p.entry.id))), ...edgesOf(actual ? plans : actuals)];
        gesture = { lane, actual, items, pointer: event.pointerId, origin: mode === "create" ? snap(minute, withNow(edges)) : minute,
          y: event.clientY, mode, item, edges, moved: false, changes: [] };
        lane.setPointerCapture(event.pointerId);
        event.preventDefault();
      };
      lane.onpointermove = preview;
      lane.onlostpointercapture = () => {
        if (gesture?.lane !== lane) return;
        gesture.overlay?.remove(); gesture = null;
        clearDragTime();
        resetPreview();
      };
      lane.onpointerup = async event => {
        if (gesture?.lane !== lane || gesture.pointer !== event.pointerId) return;
        preview(event);
        const g = gesture;
        gesture = null; g.overlay?.remove(); lane.releasePointerCapture(event.pointerId);
        clearDragTime();
        resetPreview();
        if (!g.moved) { if (g.item) selectBlock(g.item, lane); return; }
        if (g.mode === "create" && g.range.start < g.range.end) {
          const body = await textPicker(lane === actualLane ? "Log completed block" : "New planned block");
          if (!body) return;
          if (actual) await recordActual({ body, ...g.range });
          else await save([], { body, ...g.range });
        } else if (g.changes.length) {
          if (actual) { await saveActualRanges(g.changes); return; }
          for (const change of g.changes.filter(c => c.end == null)) {
            if (isSleep(g.items.find(item => item.entry.id === change.id).entry)) continue;
            change.end = await setEnd(change);
            if (change.end == null) return;
          }
          await save(g.changes);
        }
      };
    }
    const position = (minute) => { view.scrollTop = minute * scale - view.clientHeight / 2; };
    if (live) {
      const line = grid.createDiv({ cls: "sb-now" });
      sinceButton = button("Add since…", event => {
        event?.stopPropagation();
        if (choosingSince) chooseSince(minuteNow());
        else beginSince();
      });
      line.onclick = event => {
        if (choosingSince) { event.stopPropagation(); chooseSince(minuteNow()); }
      };
      line.appendChild(sinceButton);
      sinceButton.hidden = !today;
      const goToNow = button("Go to now", () => position(minuteNow()));
      toolbar.appendChild(goToNow);
      let previousMinute, timer, observer;
      const stopClock = () => {
        if (timer == null) return;
        window.clearInterval(timer);
        timer = null;
      };
      const tick = () => {
        if (!host.isConnected) { stopClock(); return; }
        if (today && viewState.selectedDate !== moment().format("YYYY-MM-DD")) {
          today = false;
          cancelSince();
          sinceButton.hidden = true;
        }
        if (liveMinute() == null) {
          live = false;
          line.remove();
          goToNow.remove();
          actualLayout = renderActuals();
          paintSelection();
          for (const p of plans) markTiming(p, planBoxes.get(p.entry.id));
          stopClock();
          return;
        }
        const now = minuteNow();
        if (now === previousMinute) return;
        if (now + 60 > viewEnd) extendTimeline(now + 360);
        if (previousMinute != null) {
          const previousCenter = Math.max(0, previousMinute * scale - view.clientHeight / 2);
          if (view.clientHeight && Math.abs(view.scrollTop - previousCenter) < 4) position(now);
        }
        previousMinute = now;
        line.style.top = now * scale + "px";
        for (const p of plans) markTiming(p, planBoxes.get(p.entry.id));
        for (const { box, item, start } of actualLayout.activeBoxes) {
          if (gesture?.mode !== "start" || gesture.item !== item) place(box, start, Math.max(start, now));
          setBlockLabel(box, label(item, true));
        }
      };
      const resumeClock = () => {
        if (!live || !host.isConnected) return;
        tick();
        if (live && timer == null && typeof window.setInterval === "function") timer = window.setInterval(tick, 15000);
      };
      const restoreNowIfReset = () => {
        if (live && view.clientHeight && view.scrollTop === 0) position(minuteNow());
      };
      let wasVisible = view.clientHeight > 0;
      if (wasVisible) position(minuteNow());
      resumeClock();
      // Obsidian can hide an inactive tab without detaching or rerendering it.
      if (typeof window.ResizeObserver === "function") {
        observer = new window.ResizeObserver(([entry]) => {
          if (!view.isConnected) { observer.disconnect(); stopClock(); return; }
          const visible = entry.contentRect.height > 0;
          if (visible && !wasVisible) { resumeClock(); restoreNowIfReset(); }
          wasVisible = visible;
        });
        observer.observe(view);
      }
      viewState.restoreNowAfterAttach = () => {
        observer?.observe(view);
        resumeClock();
        restoreNowIfReset();
      };
      viewState.disposeTimeline = () => { closeMenu?.(); observer?.disconnect(); stopClock(); };
    } else {
      viewState.disposeTimeline = () => closeMenu?.();
      if (viewState.timelinePosition?.path === viewState.dailyPath) view.scrollTop = viewState.timelinePosition.top;
      else position(plans[0]?.start ?? actuals[0]?.start ?? 720);
    }
    view.onscroll = () => {
      if (!live) viewState.timelinePosition = { path: viewState.dailyPath, top: view.scrollTop };
      if (view.clientHeight && viewEnd < SB.MAX_CLOCK_MINUTE && view.scrollHeight - view.scrollTop - view.clientHeight <= 60 * scale) {
        extendTimeline(viewEnd + day);
        viewState.requestedTimelineEnd = viewEnd;
      }
    };
  }
  return renderTimeline;
}
