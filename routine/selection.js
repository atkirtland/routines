/* Selection for the routine runners. */
export default function (dependencies) {
  "use strict";
  const { requireCore, enabledLeaves } = dependencies;

  function durationPicker(initialMs) {
    return new Promise(resolve => {
      let settled = false;
      const modal = document.createElement("dialog");
      modal.createEl("h3", { text: "Estimated duration" });
      const input = modal.createEl("input", { attr: { type: "time", step: "1", "aria-label": "Estimated duration" } });
      const seconds = Math.max(0, Math.round(Number(initialMs) / 1000));
      input.value = `${String(Math.floor(seconds / 3600)).padStart(2, "0")}:${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
      input.style.width = "100%";
      const row = modal.createDiv({ cls: "rr-tools-row" });
      const finish = value => { if (settled) return; settled = true; resolve(value); modal.close(); modal.remove(); };
      const cancel = row.createEl("button", { cls: "rr-tool-btn", text: "Cancel" });
      const save = row.createEl("button", { cls: "rr-tool-btn", text: "Save" });
      cancel.addEventListener("click", () => finish(null));
      save.addEventListener("click", () => {
        const parts = input.value.split(":").map(Number);
        finish(parts.length >= 2 && parts.every(Number.isFinite) ? ((parts[0] * 60 + parts[1]) * 60 + (parts[2] || 0)) * 1000 : null);
      });
      input.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); save.click(); } });
      modal.addEventListener("cancel", event => { event.preventDefault(); finish(null); });
      document.body.appendChild(modal); modal.showModal(); input.focus();
    });
  }

  function showTaskEditMenu(anchor, node, options) {
    const menu = document.body.createDiv({ cls: "rr-status-menu" });
    const item = (label, action, disabled = false) => {
      const button = menu.createEl("button", { cls: "rr-status-option", text: label });
      button.disabled = disabled;
      button.addEventListener("click", () => { menu.remove(); action(); });
    };
    if (options.onEstimate) item("Edit estimated time…", async () => {
      const value = await durationPicker(node.estimateMs);
      if (value != null) options.onEstimate(value);
    });
    item(node.children.length ? "Delete task and children…" : "Delete task…", options.onDelete, options.deleteDisabled);
    const rect = anchor.getBoundingClientRect(), box = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(4, Math.min(rect.left, innerWidth - box.width - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(rect.bottom + 4, innerHeight - box.height - 4))}px`;
    menu.tabIndex = -1; menu.focus();
    menu.addEventListener("keydown", event => { if (event.key === "Escape") menu.remove(); });
    menu.addEventListener("focusout", () => setTimeout(() => { if (!menu.contains(document.activeElement)) menu.remove(); }, 0));
  }

  // Renders task text with [[wikilinks]] and [markdown](links) as clickable
  // links; everything else stays plain text.
  const LINK_RE = /\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]|\[([^\]]+)\]\(([^)\s]+)\)/g;
  function renderLinkedText(container, text, sourcePath = "") {
    const value = String(text ?? "");
    let last = 0;
    for (const match of value.matchAll(LINK_RE)) {
      if (match.index > last) container.appendText(value.slice(last, match.index));
      const wiki = match[1] != null;
      const target = wiki ? match[1].trim() : match[4];
      const external = !wiki && /^[a-z][a-z0-9+.-]*:/i.test(target);
      const label = wiki ? (match[2] ?? target.replace(/#\^?/, " › ")).trim() : match[3];
      const link = container.createEl("a", { cls: external ? "external-link" : "internal-link", text: label,
        attr: external ? { href: target, target: "_blank", rel: "noopener" } : { href: target, "data-href": target } });
      link.addEventListener("click", event => {
        event.stopPropagation();
        if (external) return;
        event.preventDefault();
        globalThis.app?.workspace.openLinkText(wiki ? target : decodeURI(target), sourcePath, event.ctrlKey || event.metaKey);
      });
      last = match.index + match[0].length;
    }
    if (last < value.length) container.appendText(value.slice(last));
    return container;
  }

  function renderBreadcrumbs(container, path, currentLine, onFocus, buttonMode = true, onContext = null) {
    path.forEach((node, index) => {
      if (index) container.createSpan({ cls: "rr-crumb-sep", text: "→" });
      const current = node.line === currentLine;
      const actionable = buttonMode && node.checkable !== false;
      const crumb = actionable
        ? renderLinkedText(container.createEl("button", { cls: "rr-embedded-crumb" }), node.display)
        : renderLinkedText(container.createSpan({ cls: current ? "rr-crumb rr-crumb-current" : "rr-crumb" }), node.display);
      if (actionable) crumb.disabled = current;
      if (actionable && !current) crumb.addEventListener("click", () => onFocus?.(node.line, node));
      if (onContext && node.checkable !== false) {
        crumb.title = "Right-click to edit this task's comment";
        crumb.addEventListener("contextmenu", event => { event.preventDefault(); event.stopPropagation(); onContext(crumb, node); });
      }
    });
  }

  function renderPurgeCacheButton(container, options = {}) {
    const button = container.createEl("button", { cls: "rr-tool-btn rr-purge-btn", text: options.label || "Purge cache" });
    button.addEventListener("click", async () => {
      button.disabled = true;
      try { await options.onPurge?.(); }
      catch (error) { button.disabled = false; throw error; }
    });
    return button;
  }

  // Both hosts search filenames without reading notes. Contents are loaded by
  // onSelect only after an explicit choice; empty searches show no suggestions.
  function renderNotePicker(container, options) {
    const core = requireCore();
    const row = container.createDiv({ cls: "rr-note-row" });
    const input = row.createEl("input", { cls: "rr-input rr-note-search", attr: {
      type: "search", placeholder: "Type a note name…", "aria-label": "Search notes" } });
    input.value = options.file?.basename || options.file?.path || options.query || "";
    const list = container.createDiv({ cls: "rr-pick-list rr-note-results" });
    list.hidden = true;
    let matches = [];
    const select = async file => {
      list.hidden = true;
      input.value = file.basename || file.path.replace(/\.md$/, "").split("/").pop();
      await options.onSelect(file);
    };
    const search = () => {
      list.empty();
      const query = input.value.trim();
      list.hidden = !query;
      matches = [];
      if (!query) return;
      matches = options.app.vault.getMarkdownFiles()
        .filter(file => file.path !== options.excludePath)
        .map(file => ({ file, score: core.fuzzyScore(query, file.path) }))
        .filter(item => item.score >= 0)
        .sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path));
      for (const { file } of matches.slice(0, 25)) {
        const item = list.createEl("button", { cls: "rr-pick-item", text: file.path, attr: { type: "button" } });
        item.addEventListener("click", () => select(file));
      }
      if (!matches.length) list.createDiv({ cls: "rr-empty", text: "No matching notes." });
      else if (matches.length > 25) list.createDiv({ cls: "rr-empty", text: "Showing the first 25 notes. Type to narrow the list." });
    };
    input.addEventListener("input", () => { options.onQueryChange?.(input.value); search(); });
    input.addEventListener("focus", search);
    input.addEventListener("keydown", event => {
      if (event.key === "Enter") {
        event.preventDefault(); search();
        if (matches[0]) select(matches[0].file);
      } else if (event.key === "Escape") { list.hidden = true; input.blur(); }
    });
    const today = row.createEl("button", { cls: "rr-daily-btn", text: "Today",
      attr: { type: "button", title: "Use today's Daily Note" } });
    today.addEventListener("click", async () => {
      const dailyNotes = options.app.internalPlugins?.getPluginById?.("daily-notes");
      if (!dailyNotes?.enabled || !dailyNotes.instance) {
        options.onNotice?.("Enable Obsidian's Daily notes core plugin to use this shortcut.");
        return;
      }
      const settings = dailyNotes.instance.options ?? {};
      const folder = String(settings.folder || "").replace(/^\/+|\/+$/g, "");
      const datedPath = options.moment().format(settings.format || "YYYY-MM-DD").replace(/^\/+|\/+$/g, "");
      const path = [folder, datedPath].filter(Boolean).join("/") + ".md";
      const file = options.app.vault.getAbstractFileByPath(path);
      if (!file || file.extension !== "md") {
        options.onNotice?.(`Today's Daily Note was not found at ${path}.`);
        return;
      }
      await select(file);
    });
    options.renderActions?.(row, select);
    return { input, list, select };
  }

  // The setup tree is deliberately host-agnostic. Standalone supplies the
  // selected note/section tree; Schedule Runner supplies the linked root tree.
  // Both therefore get the same hierarchy, controls, and keyboard behavior.
  function renderSelection(container, options) {
    const core = requireCore();
    const state = options.state;
    const tasks = options.tasks || [];
    const keyOf = options.keyOf || (node => node.id);
    const processed = new Set(options.processed || []);
    const currentKey = options.currentKey || null;
    const locked = node => processed.has(keyOf(node)) || keyOf(node) === currentKey || Boolean(options.locked?.(node));
    state.taskQuery = state.taskQuery || "";
    state.collapsedIds = Array.isArray(state.collapsedIds) ? state.collapsedIds : [];
    state.setupCursorId = state.setupCursorId || null;
    // The first time a tree is shown, collapse it to its top level so the
    // full hierarchy only appears after Expand. A single wrapper root (e.g.
    // a linked/referenced task) stays open so its children form the top level.
    if (!state.treeCollapseInitialized && tasks.length) {
      let level = tasks;
      while (level.length === 1 && level[0].children.length) level = level[0].children;
      state.collapsedIds = [...new Set([...state.collapsedIds, ...level.filter(node => node.children.length).map(node => node.id)])];
      state.treeCollapseInitialized = true;
    }
    const redraw = focusSearch => {
      options.onChange?.(state);
      options.render();
      if (focusSearch && typeof requestAnimationFrame === "function") requestAnimationFrame(() => {
        const next = container.querySelector(".rr-task-search");
        if (next) { next.focus(); next.setSelectionRange(next.value.length, next.value.length); }
      });
    };
    const toggleSelection = (node, selected) => {
      if (options.independentSelection) {
        core.flatten([node]).filter(item => !locked(item)).forEach(item => { item.selected = selected; });
      } else core.setTaskSelected(node, selected);
    };
    const visibleRows = () => {
      const query = state.taskQuery.trim().toLowerCase();
      const collapsed = new Set(state.collapsedIds);
      const rows = [];
      function visit(node, siblings, idx, depth, ancestorsEnabled) {
        const selfMatches = !query || node.display.toLowerCase().includes(query);
        const descendantMatches = node.children.some(function hasMatch(child) {
          return child.display.toLowerCase().includes(query) || child.children.some(hasMatch);
        });
        if (!selfMatches && !descendantMatches) return;
        const effectiveHere = ancestorsEnabled && node.selected !== false;
        rows.push({ node, siblings, idx, depth, ancestorsEnabled, effectiveHere, selfMatches });
        if (query || !collapsed.has(node.id)) node.children.forEach((child, childIdx) => visit(child, node.children, childIdx, depth + 1, options.independentSelection || effectiveHere));
      }
      tasks.forEach((node, idx) => visit(node, tasks, idx, 0, true));
      return rows;
    };

    const tools = container.createDiv({ cls: "rr-setup-tools" });
    const top = tools.createDiv({ cls: "rr-tools-row" });
    const search = top.createEl("input", { cls: "rr-input rr-task-search", attr: { type: "search", placeholder: "Search tasks…  (Vim: /)" } });
    search.value = state.taskQuery;
    search.addEventListener("input", () => { state.taskQuery = search.value; redraw(true); });
    const leaves = enabledLeaves(tasks);
    top.createSpan({ cls: "rr-summary", text: `${leaves.length} leaf task${leaves.length === 1 ? "" : "s"} · ${core.formatDuration(leaves.reduce((sum, leaf) => sum + leaf.estimateMs, 0))}` });
    const actions = tools.createDiv({ cls: "rr-tools-row" });
    const matchingNodes = () => visibleRows().filter(row => row.selfMatches).map(row => row.node);
    const selectionNodes = () => (state.taskQuery.trim() ? matchingNodes() : core.flatten(tasks)).filter(node => node.checkable !== false && !locked(node));
    const structureNodes = () => state.taskQuery.trim() ? matchingNodes() : core.flatten(tasks);
    const action = (label, handler, cls = "rr-tool-btn") => {
      const button = actions.createEl("button", { cls, text: label });
      button.addEventListener("click", handler);
      return button;
    };
    action("Enable", () => { selectionNodes().forEach(node => { node.selected = true; }); redraw(); });
    action("Disable", () => { selectionNodes().forEach(node => { node.selected = false; }); redraw(); });
    action("Expand", () => { const ids = new Set(structureNodes().map(node => node.id)); state.collapsedIds = state.collapsedIds.filter(id => !ids.has(id)); redraw(); });
    action("Collapse", () => { state.collapsedIds = [...new Set([...state.collapsedIds, ...structureNodes().filter(node => node.children.length).map(node => node.id)])]; redraw(); });
    if (options.onCheck) {
      const statusToggle = action(state.showTaskStatus ? "Hide completion checkboxes" : "Show completion checkboxes", () => {
        state.showTaskStatus = !state.showTaskStatus; redraw();
      });
      statusToggle.setAttribute("aria-pressed", String(Boolean(state.showTaskStatus)));
    }
    action("Reset", () => { state.taskQuery = ""; state.collapsedIds = []; state.treeCollapseInitialized = false; state.setupCursorId = null; options.onReset?.(); redraw(); }, "rr-tool-btn rr-reset-btn");

    const list = container.createDiv({ cls: "rr-review-list" });
    list.tabIndex = 0;
    list.setAttribute("aria-label", "Task tree; use Vim keys j/k, h/l, x, Shift-J/Shift-K, gg/G, u (undo), and slash");
    const rows = visibleRows();
    if (!rows.some(row => row.node.id === state.setupCursorId)) state.setupCursorId = rows[0]?.node.id ?? null;
    if (!rows.length) { list.createDiv({ cls: "rr-empty", text: "No matching tasks." }); return; }
    rows.forEach(({ node, siblings, idx, depth, ancestorsEnabled, effectiveHere, selfMatches }) => {
      const row = list.createDiv({ cls: "rr-review-item" });
      const nodeKey = keyOf(node), isProcessed = processed.has(nodeKey), isCurrent = nodeKey === currentKey;
      if (!effectiveHere) row.addClass("rr-review-item-disabled");
      if (isProcessed) row.addClass("rr-review-item-processed");
      if (isCurrent) row.addClass("rr-review-item-current");
      if (locked(node)) row.addClass("rr-review-item-locked");
      if (state.taskQuery.trim() && !selfMatches) row.addClass("rr-review-item-context");
      if (node.id === state.setupCursorId) row.addClass("rr-review-item-active");
      const statusCell = row.createDiv({ cls: "rr-status-checkbox-cell" });
      const statusCheckbox = !state.showTaskStatus || !options.onCheck || node.checkable === false ? null : statusCell.createEl("input", { attr: { type: "checkbox", title: node.checked ? "Task already has a status" : "Mark task done", "aria-label": `${node.checked ? "Completed" : "Mark done"}: ${node.display}` } });
      if (statusCheckbox) statusCheckbox.style.transform = `translateX(${depth * 1.25}em)`;
      if (statusCheckbox) statusCheckbox.checked = Boolean(node.checked);
      if (statusCheckbox) statusCheckbox.disabled = Boolean(node.checked) || locked(node) || !options.onCheck;
      const markStatus = async status => {
        statusCheckbox.disabled = true;
        try {
          const updated = await options.onCheck(node, status);
          Object.assign(node, updated || { checked: true });
          redraw();
        } catch (error) { statusCheckbox.checked = false; statusCheckbox.disabled = false; options.onEditError?.(error); }
      };
      statusCheckbox?.addEventListener("change", () => { if (statusCheckbox.checked) markStatus(null); });
      statusCheckbox?.addEventListener("contextmenu", event => {
        if (locked(node) || !options.onCheck) return;
        event.preventDefault(); event.stopPropagation();
        showStatusMenu(options.app, statusCheckbox, markStatus).catch(error => options.onEditError?.(error));
      });
      const text = row.createSpan({ cls: "rr-review-text" });
      text.style.paddingLeft = `${depth * 1.25}em`;
      renderLinkedText(text.createSpan({ cls: "rr-review-label" }), node.display);
      if (node.children.length) {
        const disclosure = text.createEl("button", { cls: "rr-disclosure", text: state.collapsedIds.includes(node.id) && !state.taskQuery ? "▸" : "▾", attr: { "aria-label": state.collapsedIds.includes(node.id) ? "Expand branch" : "Collapse branch" } });
        disclosure.addEventListener("click", event => { event.stopPropagation(); state.collapsedIds = state.collapsedIds.includes(node.id) ? state.collapsedIds.filter(id => id !== node.id) : [...state.collapsedIds, node.id]; redraw(); });
      }
      text.addEventListener("click", () => {
        state.setupCursorId = node.id; redraw(); if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => container.querySelector(".rr-review-list")?.focus());
      });
      const editEstimate = async () => {
        const value = await durationPicker(node.estimateMs);
        if (value == null) return;
        try {
          const updated = await options.onEstimate?.(node, value);
          if (updated) Object.assign(node, updated);
          redraw();
        } catch (error) { options.onEditError?.(error); }
      };
      if ((node.checkable !== false && options.onEstimate) || options.onDelete) text.addEventListener("contextmenu", event => {
        event.preventDefault(); event.stopPropagation();
        showTaskEditMenu(text, node, {
          deleteDisabled: locked(node) || !options.onDelete,
          onEstimate: node.checkable === false ? null : async value => {
            try { const updated = await options.onEstimate?.(node, value); if (updated) Object.assign(node, updated); redraw(); }
            catch (error) { options.onEditError?.(error); }
          },
          onDelete: async () => {
            const label = node.children.length ? `Delete “${node.display}” and all of its child tasks?` : `Delete “${node.display}”?`;
            if (typeof confirm === "function" && !confirm(label)) return;
            try {
              await options.onDelete?.(node);
              siblings.splice(idx, 1);
              if (state.setupCursorId === node.id) state.setupCursorId = siblings[Math.min(idx, siblings.length - 1)]?.id || null;
              redraw();
            } catch (error) { options.onEditError?.(error); }
          },
        });
      });
      const badges = row.createDiv({ cls: "rr-badge-group" });
      if (node.checkable !== false && node.goalCount != null) badges.createSpan({ cls: "rr-badge", text: `🎯 ${node.goalCount}` });
      const estimate = node.checkable === false ? null : options.onEstimate
        ? badges.createEl("button", { cls: "rr-badge rr-badge-button", text: core.formatDuration(node.estimateMs), attr: { title: "Edit estimated time", "aria-label": `Edit estimated time for ${node.display}` } })
        : badges.createSpan({ cls: "rr-badge", text: core.formatDuration(node.estimateMs) });
      if (estimate && options.onEstimate) estimate.addEventListener("click", event => { event.stopPropagation(); editEstimate(); });
      const checkboxCell = row.createDiv({ cls: "rr-checkbox-cell" });
      const checkbox = node.checkable === false ? null : checkboxCell.createEl("input", { cls: "rr-enable-switch", attr: {
        type: "checkbox", role: "switch", title: "Include task in this run", "aria-label": `Include in run: ${node.display}` } });
      if (checkbox) checkbox.checked = node.selected !== false;
      if (checkbox) checkbox.disabled = !ancestorsEnabled || locked(node);
      checkbox?.addEventListener("change", () => { toggleSelection(node, checkbox.checked); redraw(); });
      const reorder = row.createDiv({ cls: "rr-reorder" });
      const rewindTitle = isProcessed ? options.rewindTitle?.(node, nodeKey) : null;
      if (rewindTitle) {
        const undo = reorder.createEl("button", { cls: "rr-reorder-btn rr-undo-btn", text: "↶ Undo", attr: { title: rewindTitle, "aria-label": rewindTitle } });
        undo.addEventListener("click", event => { event.stopPropagation(); options.onRewind(node, nodeKey); });
        return;
      }
      const move = async delta => {
        const target = idx + delta; if (target < 0 || target >= siblings.length) return;
        try {
          if (options.onMove) await options.onMove(node, delta);
          [siblings[idx], siblings[target]] = [siblings[target], siblings[idx]]; redraw();
        } catch (error) { options.onEditError?.(error); }
      };
      if (options.allowReorder !== false) {
        const up = reorder.createEl("button", { cls: "rr-reorder-btn", text: "↑" }); up.disabled = !ancestorsEnabled || locked(node) || idx === 0; up.addEventListener("click", () => move(-1));
        const down = reorder.createEl("button", { cls: "rr-reorder-btn", text: "↓" }); down.disabled = !ancestorsEnabled || locked(node) || idx === siblings.length - 1; down.addEventListener("click", () => move(1));
      }
      if (isCurrent && typeof row.scrollIntoView === "function") setTimeout(() => row.scrollIntoView({ block: "center", inline: "nearest" }), 0);
    });
    if (options.onAdd) {
      const add = container.createDiv({ cls: "rr-add-task" });
      const input = add.createEl("input", { cls: "rr-input", attr: { type: "text", placeholder: "New task…", "aria-label": "New task description" } });
      const button = add.createEl("button", { cls: "rr-tool-btn", text: "Add after selected" });
      const submit = async () => {
        const selected = core.flatten(tasks).find(node => node.id === state.setupCursorId);
        if (!selected || !input.value.trim()) return;
        button.disabled = true;
        try {
          const added = await options.onAdd(selected, input.value.trim());
          if (added) {
            const parent = selected.parentId ? core.flatten(tasks).find(node => node.id === selected.parentId) : null;
            const siblings = parent ? parent.children : tasks;
            const at = siblings.indexOf(selected);
            added.parentId = parent?.id ?? (selected.parentId === null && options.addRootAsChild ? selected.id : selected.parentId);
            added.children = added.children || []; added.selected = true;
            if (selected.parentId === null && options.addRootAsChild) selected.children.push(added);
            else siblings.splice(at + 1, 0, added);
            state.setupCursorId = added.id; input.value = ""; redraw();
          }
        } catch (error) { options.onEditError?.(error); }
        finally { button.disabled = false; }
      };
      button.addEventListener("click", submit);
      input.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); submit(); } });
    }
    let pendingG = false;
    list.addEventListener("keydown", event => {
      if (["INPUT", "BUTTON"].includes(event.target.tagName)) return;
      const current = rows.findIndex(row => row.node.id === state.setupCursorId); let next = current;
      if (event.key === "j") next = Math.min(rows.length - 1, current + 1);
      else if (event.key === "k") next = Math.max(0, current - 1);
      else if (event.key === "G") next = rows.length - 1;
      else if (event.key === "g") { if (pendingG) next = 0; pendingG = !pendingG; event.preventDefault(); if (next !== current) { state.setupCursorId = rows[next].node.id; redraw(); } return; }
      else if (event.key === "/") { event.preventDefault(); container.querySelector(".rr-task-search")?.focus(); return; }
      else if ([" ", "x"].includes(event.key)) { const item = rows[current]; if (item && item.node.checkable !== false && item.ancestorsEnabled && !locked(item.node)) toggleSelection(item.node, item.node.selected === false); }
      else if (event.key === "u") { const item = rows[current]; if (item && options.rewindTitle?.(item.node, keyOf(item.node))) { event.preventDefault(); options.onRewind(item.node, keyOf(item.node)); } return; }
      else if (event.key === "h") { const item = rows[current]; if (item?.node.children.length && !state.collapsedIds.includes(item.node.id)) state.collapsedIds.push(item.node.id); }
      else if (event.key === "l") state.collapsedIds = state.collapsedIds.filter(id => id !== rows[current]?.node.id);
      else if (["K", "J"].includes(event.key) && options.allowReorder !== false) { const item = rows[current], target = item ? item.idx + (event.key === "K" ? -1 : 1) : -1; if (item?.ancestorsEnabled && !locked(item.node) && target >= 0 && target < item.siblings.length) [item.siblings[item.idx], item.siblings[target]] = [item.siblings[target], item.siblings[item.idx]]; }
      else return;
      pendingG = false; event.preventDefault(); if (next !== current && rows[next]) state.setupCursorId = rows[next].node.id; redraw();
    });
  }

  async function configuredTaskStatuses(app) {
    const defaults = [{ symbol: " ", name: "Todo", type: "TODO" }, { symbol: "x", name: "Done", type: "DONE" }];
    const fallback = [{ symbol: "/", name: "In Progress", type: "IN_PROGRESS" }, { symbol: "-", name: "Cancelled", type: "CANCELLED" }];
    let settings = null;
    try { settings = await app.plugins?.plugins?.["obsidian-tasks-plugin"]?.loadData?.(); } catch (_) {}
    const values = [...(settings?.statusSettings?.coreStatuses ?? defaults), ...(settings?.statusSettings?.customStatuses ?? fallback)];
    const seen = new Set();
    return values.filter(value => typeof value?.symbol === "string" && value.symbol.length === 1 && !seen.has(value.symbol) && seen.add(value.symbol));
  }

  async function showStatusMenu(app, anchor, choose) {
    const menu = document.body.createDiv({ cls: "rr-status-menu" });
    for (const status of await configuredTaskStatuses(app)) {
      const option = menu.createEl("button", { cls: "rr-status-option" });
      option.createSpan({ cls: "rr-status-symbol", text: `[${status.symbol}]` });
      option.createSpan({ text: status.name || "Unnamed" });
      if (status.type) option.createSpan({ cls: "rr-status-type", text: status.type.replaceAll("_", " ") });
      option.addEventListener("click", () => { menu.remove(); choose(status.symbol === "x" ? null : status); });
    }
    const rect = anchor.getBoundingClientRect(), box = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(4, Math.min(rect.right - box.width, innerWidth - box.width - 4))}px`;
    menu.style.top = `${Math.max(4, rect.top >= box.height + 6 ? rect.top - box.height - 6 : rect.bottom + 6)}px`;
    menu.tabIndex = -1; menu.focus();
    menu.addEventListener("keydown", event => { if (event.key === "Escape") menu.remove(); });
    menu.addEventListener("focusout", () => setTimeout(() => { if (!menu.contains(document.activeElement)) menu.remove(); }, 0));
  }

  return {
    durationPicker, showTaskEditMenu, renderBreadcrumbs, renderLinkedText, renderPurgeCacheButton, renderNotePicker,
    renderSelection, configuredTaskStatuses, showStatusMenu,
  };
}
