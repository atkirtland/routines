/* Schedule Runner time-map component. */
export default function ({ SB, addAnalysisDays, analysisClock, analysisDuration, button, modes }) {
  // Absolute day numbers keep the weekly phase continuous through year boundaries.
  const mapDayNumber = date => Date.parse(`${date}T00:00:00Z`) / 86400000;
  const mapTurn = Math.PI * 2;
  const mapYearPitch = 85;
  function mapFrame(date, offset = 0) {
    const year = Number(date.slice(0, 4));
    const start = mapDayNumber(`${year}-01-01`);
    const length = mapDayNumber(`${year + 1}-01-01`) - start;
    const day = mapDayNumber(date) + offset;
    const fraction = (day - start) / length;
    const angle = mapTurn * fraction - Math.PI / 2;
    const phase = mapTurn * (day % 7) / 7;
    const radius = 225 + 15 * Math.cos(phase);
    const point = [radius * Math.cos(angle), radius * Math.sin(angle), mapYearPitch * fraction + 15 * Math.sin(phase)];
    const normal = [Math.cos(phase) * Math.cos(angle), Math.cos(phase) * Math.sin(angle), Math.sin(phase)];
    // A stable moving frame: the radial normal and the tangent of the weekly coil.
    const annualRate = mapTurn / 365.2425, weeklyRate = mapTurn / 7;
    const tangent = [
      -radius * Math.sin(angle) * annualRate - 15 * Math.sin(phase) * Math.cos(angle) * weeklyRate,
      radius * Math.cos(angle) * annualRate - 15 * Math.sin(phase) * Math.sin(angle) * weeklyRate,
      mapYearPitch / 365.2425 + 15 * Math.cos(phase) * weeklyRate
    ];
    const parallel = tangent.reduce((sum, value, axis) => sum + value * normal[axis], 0);
    const direction = tangent.map((value, axis) => value - parallel * normal[axis]);
    const lengthwise = direction.map(value => value / Math.hypot(...direction));
    const binormal = [lengthwise[1] * normal[2] - lengthwise[2] * normal[1], lengthwise[2] * normal[0] - lengthwise[0] * normal[2], lengthwise[0] * normal[1] - lengthwise[1] * normal[0]];
    return { point, lengthwise, normal, binormal };
  }
  const mapHourRadius = 4.5;
  function mapHourPoint(date, offset, radius = mapHourRadius, phase = mapTurn * ((offset * 2) % 1)) {
    const { point, normal, binormal } = mapFrame(date, offset);
    return point.map((value, axis) => value + radius * (Math.cos(phase) * normal[axis] + Math.sin(phase) * binormal[axis]));
  }
  // Orthographic camera: all geometry is defined in world coordinates before projection.
  function mapCamera(camera, center, width, height, scale) {
    const azimuth = camera.azimuth * Math.PI / 180, tilt = camera.tilt * Math.PI / 180;
    const cosA = Math.cos(azimuth), sinA = Math.sin(azimuth), cosT = Math.cos(tilt), sinT = Math.sin(tilt);
    return point => {
      const [x, y, z] = point.map((value, axis) => value - center[axis]);
      const side = x * cosA - y * sinA, forward = x * sinA + y * cosA;
      return [width / 2 + scale * side, height / 2 + scale * (forward * cosT - z * sinT), forward * sinT + z * cosT];
    };
  }
  function mapOrbit(svg, camera, update) {
    svg.setAttribute("class", "sb-map-orbit");
    let drag = null, moved = false;
    svg.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      moved = false;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, azimuth: camera.azimuth, tilt: camera.tilt };
    });
    svg.addEventListener("pointermove", event => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) svg.setPointerCapture(event.pointerId);
      moved = true;
      svg.setAttribute("data-dragging", "true");
      camera.azimuth = ((drag.azimuth + dx * .6) % 360 + 360) % 360;
      camera.tilt = Math.max(0, Math.min(180, drag.tilt - dy * .6));
      update();
    });
    const finish = event => {
      if (!drag || drag.id !== event.pointerId) return;
      if (moved) svg.releasePointerCapture(event.pointerId);
      drag = null;
      svg.setAttribute("data-dragging", "false");
    };
    svg.addEventListener("pointerup", finish);
    svg.addEventListener("pointercancel", finish);
    svg.addEventListener("pointerleave", () => { if (!moved) drag = null; });
    svg.addEventListener("click", event => {
      if (moved) { event.stopPropagation(); event.preventDefault(); moved = false; }
    }, true);
  }
  function mapSvg(host, width, height, label) {
    const svg = mapElement(host, "svg", { viewBox: `0 0 ${width} ${height}`, role: "group", "aria-label": label });
    return svg;
  }
  function mapElement(host, tag, attributes, label) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
    if (label != null) node.textContent = label;
    host.appendChild(node);
    return node;
  }
  const mapPath = points => points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
  function mapAction(node, label, action, selected = false) {
    node.setAttribute("role", "button");
    node.setAttribute("aria-label", label);
    node.setAttribute("aria-pressed", String(selected));
    node.setAttribute("tabindex", "0");
    mapElement(node, "title", {}, label);
    node.onclick = action;
    node.onkeydown = event => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); action(); }
    };
  }
  function renderTimeMap(host, dates, records, filtered, selection, setRange, selectRecord) {
    host.empty();
    const date = selection.date, level = selection.level;
    const year = Number(date.slice(0, 4)), decade = Math.floor(year / 10) * 10;
    const first = `${year}-01-01`, following = `${year + 1}-01-01`;
    const monthStart = date.slice(0, 7) + "-01";
    const nextMonth = day => {
      const value = new Date(`${day.slice(0, 7)}-01T00:00:00Z`);
      value.setUTCMonth(value.getUTCMonth() + 1);
      return value.toISOString().slice(0, 10);
    };
    const monthEnd = addAnalysisDays(nextMonth(monthStart), -1);
    const yearEnd = addAnalysisDays(following, -1);
    const monthName = day => new Date(`${day}T00:00:00Z`).toLocaleString("en", { month: "long", timeZone: "UTC" });
    const matching = new Set(filtered), loadedDays = new Set(dates);
    const dayRecords = new Map();
    for (const record of records) {
      for (let offset = Math.floor(record.start / SB.DAY_MINUTES); offset * SB.DAY_MINUTES < record.end; offset++) {
        const day = addAnalysisDays(record.date, offset);
        const portions = dayRecords.get(day) || [];
        portions.push({ record, start: Math.max(0, record.start - offset * SB.DAY_MINUTES), end: Math.min(SB.DAY_MINUTES, record.end - offset * SB.DAY_MINUTES) });
        dayRecords.set(day, portions);
      }
    }
    const redraw = () => renderTimeMap(host, dates, records, filtered, selection, setRange, selectRecord);
    const chooseDay = day => {
      selection.date = day; selection.level = "Day";
      if (!loadedDays.has(day)) return setRange(day, day);
      redraw();
    };
    const chooseYear = value => {
      if (value !== year) selection.date = `${value}-01-01`;
      selection.level = "Year";
      const start = `${value}-01-01`, end = `${value}-12-31`;
      if (!dates.some(day => day >= start && day <= end)) return setRange(start, end);
      redraw();
    };
    const chooseMonth = start => {
      const end = addAnalysisDays(nextMonth(start), -1);
      selection.level = "Month";
      if (selection.date < start || selection.date > end) selection.date = dates.find(day => day >= start && day <= end) || start;
      if (!dates.some(day => day >= start && day <= end)) return setRange(start, end);
      redraw();
    };
    const shift = direction => {
      if (level === "Years") {
        selection.date = `${year + direction * 10}-01-01`;
        return redraw();
      }
      if (level === "Year") return chooseYear(year + direction);
      if (level === "Month") return chooseMonth(direction > 0 ? nextMonth(monthStart) : addAnalysisDays(monthStart, -1).slice(0, 7) + "-01");
      return chooseDay(addAnalysisDays(date, direction));
    };
    const toolbar = host.createDiv({ cls: "sb-row sb-view-header" });
    const levels = toolbar.createDiv({ cls: "sb-segments" });
    for (const name of ["Years", "Year", "Month", "Day"]) {
      const control = levels.appendChild(button(name, () => {
        if (name === "Day") return chooseDay(selection.date);
        selection.level = name; redraw();
      }));
      control.setAttribute("aria-selected", String(level === name));
      control.setAttribute("aria-pressed", String(level === name));
    }
    const navigation = toolbar.createDiv({ cls: "sb-row" });
    const previous = navigation.appendChild(button("‹", () => shift(-1)));
    previous.setAttribute("aria-label", `Previous ${level.toLowerCase()}`);
    const heading = level === "Years" ? `${decade}–${decade + 9}` : level === "Year" ? String(year) : level === "Month" ? `${monthName(date)} ${year}` : `${date} · ${new Date(`${date}T00:00:00Z`).toLocaleString("en", { weekday: "long", timeZone: "UTC" })} · UTC`;
    navigation.createEl("strong", { text: heading });
    const next = navigation.appendChild(button("›", () => shift(1)));
    next.setAttribute("aria-label", `Next ${level.toLowerCase()}`);
    if (level === "Year" || level === "Month") {
      const start = level === "Year" ? first : monthStart, end = level === "Year" ? yearEnd : monthEnd;
      if (!loadedDays.has(start) || !loadedDays.has(end)) toolbar.appendChild(button(`Load ${level.toLowerCase()}`, () => setRange(start, end)));
    }
    const clockLayout = level === "Day" && selection.dayLayout === "Clock";
    if (level === "Day") {
      const layouts = toolbar.createDiv({ cls: "sb-segments", attr: { role: "group", "aria-label": "Day layout" } });
      for (const name of ["Clock", "Helix"]) {
        const control = layouts.appendChild(button(name, () => { selection.dayLayout = name; redraw(); }));
        control.setAttribute("aria-pressed", String(selection.dayLayout === name));
      }
    }
    const camera = level === "Day" ? (clockLayout ? selection.clockCamera : selection.dayCamera) : selection.camera;
    const initialCamera = level === "Day" ? (clockLayout ? { azimuth: 0, tilt: 0 } : { azimuth: 25, tilt: 55 }) : { azimuth: 0, tilt: 50 };
    const cameraControls = host.createDiv({ cls: "sb-row sb-map-camera" });
    const azimuthInput = cameraControls.createEl("label", { text: "Rotate " }).createEl("input", { type: "range", value: String(camera.azimuth), attr: { min: "0", max: "360", "aria-label": "Map rotation" } });
    const tiltInput = cameraControls.createEl("label", { text: "Tilt " }).createEl("input", { type: "range", value: String(camera.tilt), attr: { min: "0", max: "180", "aria-label": "Map tilt" } });
    cameraControls.appendChild(button("Reset view", () => { Object.assign(camera, initialCamera); updateCamera(); }));
    const width = 600, height = level === "Day" ? 330 : 540;
    const svg = mapSvg(host, width, height, `Time map ${level.toLowerCase()}`);
    const shapes = [], labels = [], bounds = [];
    function path(points, attributes, action, description, selected = false) {
      const node = mapElement(svg, "path", attributes);
      if (action) mapAction(node, description, action, selected);
      shapes.push({ node, points, selected });
      bounds.push(...points.flat());
      return node;
    }
    function label(point, text, action, description = text, offset = 0, attributes = {}) {
      const node = mapElement(svg, "g", { class: action ? "sb-map-select" : "" });
      const leader = action ? mapElement(node, "line", { stroke: "var(--text-muted)", "stroke-width": .7, "pointer-events": "none", opacity: .5 }) : null;
      const textNode = mapElement(node, "text", { "text-anchor": "middle", class: "sb-map-label", ...attributes }, text);
      if (action) mapAction(node, description, action);
      labels.push({ node, textNode, leader, point, offset, text, action });
      bounds.push(point);
    }
    function dayHelix(day, showLabel) {
      const frame = mapFrame(day, .5);
      const portions = dayRecords.get(day) || [];
      const mode = portions.filter(item => matching.has(item.record)).sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
      const color = mode ? SB.modeColor(modes, mode.record.tags, mode.record.category) : "var(--text-muted)";
      const points = Array.from({ length: 49 }, (_, index) => mapHourPoint(day, index / 48));
      const node = path([points], { fill: "none", stroke: color, "stroke-width": day === date ? 2 : 1.2, class: `sb-map-select${day === date ? " sb-map-active" : ""}${!loadedDays.has(day) || portions.length && !mode ? " sb-map-dim" : ""}` }, () => chooseDay(day), day, day === date);
      node.setAttribute("tabindex", day === date ? "0" : "-1");
      if (showLabel) label(frame.point, String(Number(day.slice(-2))), () => chooseDay(day), `Day ${day}`, -11);
    }
    function coil(start, count) {
      for (let index = 0; index < count; index++) {
        const points = Array.from({ length: 7 }, (_, sample) => mapFrame(start, index + sample / 6).point);
        path([points], { class: "sb-map-guide", "stroke-width": 1.2 });
      }
    }
    // Constant clock phases run lengthwise along the weekly coil, intersecting each 12-hour turn.
    function hourGuides(start, count, transform = point => point) {
      for (let hour = 0; hour < 12; hour += 3) {
        const phase = mapTurn * hour / 12;
        const points = Array.from({ length: count * 12 + 1 }, (_, index) => transform(mapHourPoint(start, index / 12, mapHourRadius, phase)));
        path([points], { class: "sb-map-guide sb-map-hour-guide", "stroke-width": .8, "stroke-dasharray": "2 3", "pointer-events": "none" });
      }
    }
    if (level === "Years") {
      const yearPoint = t => [225 * Math.cos(mapTurn * t - Math.PI / 2), 225 * Math.sin(mapTurn * t - Math.PI / 2), mapYearPitch * t];
      for (let index = 0; index < 10; index++) {
        const value = decade + index, start = `${value}-01-01`;
        const count = mapDayNumber(`${value + 1}-01-01`) - mapDayNumber(start);
        // Keep the same continuous weekly geometry, sampled as one path per year at this scale.
        const points = Array.from({ length: count * 2 + 1 }, (_, sample) => {
          const point = mapFrame(start, sample / 2).point;
          point[2] += index * mapYearPitch;
          return point;
        });
        path([points], { class: "sb-map-guide", "stroke-width": .7 });
        path([Array.from({ length: 49 }, (_, sample) => yearPoint(index + sample / 48))], { class: "sb-map-guide", "stroke-width": 1.4 });
        label(yearPoint(index), String(value), () => chooseYear(value), String(value), -9);
      }
    } else if (level === "Year" || level === "Month") {
      const start = level === "Year" ? first : monthStart;
      const end = level === "Year" ? following : nextMonth(monthStart);
      const count = mapDayNumber(end) - mapDayNumber(start);
      coil(start, count);
      if (level === "Month") hourGuides(start, count);
      for (let index = 0; index < count; index++) dayHelix(addAnalysisDays(start, index), level === "Month");
      if (level === "Year") {
        const length = mapDayNumber(following) - mapDayNumber(first);
        for (let month = first; month < following; month = nextMonth(month)) {
          const fraction = (mapDayNumber(month) - mapDayNumber(first)) / length;
          const angle = mapTurn * fraction - Math.PI / 2;
          const point = [260 * Math.cos(angle), 260 * Math.sin(angle), mapYearPitch * fraction];
          label(point, monthName(month).slice(0, 3), () => chooseMonth(month), `${monthName(month)} ${year}`);
        }
      }
    } else {
      // Rotate the selected daily section into a local coordinate frame so both turns are visible.
      const frame = mapFrame(date, .5);
      const local = point => {
        const delta = point.map((value, axis) => value - frame.point[axis]);
        return [frame.lengthwise, frame.normal, frame.binormal].map(direction => delta.reduce((sum, value, axis) => sum + value * direction[axis], 0));
      };
      const clockRadius = clockLayout ? 2.5 : mapHourRadius;
      const clockPoint = clockLayout ? (half, minute, radius) => {
        const angle = mapTurn * minute / 720 - Math.PI / 2;
        return [(half ? 2.5 : -2.5) + radius * Math.cos(angle), radius * Math.sin(angle), 0];
      } : (half, minute, radius) => local(mapHourPoint(date, (half * 720 + minute) / 1440, radius));
      if (!clockLayout) {
        path([Array.from({ length: 49 }, (_, index) => local(mapFrame(date, index / 48).point))], { class: "sb-map-guide", "stroke-width": 1 });
        hourGuides(date, 1, local);
      }
      for (let half = 0; half < 2; half++) {
        path([Array.from({ length: 97 }, (_, index) => clockPoint(half, index * 720 / 96, clockRadius))], { class: "sb-map-guide", "stroke-width": 1.5 });
        const center = clockLayout ? [half ? 2.5 : -2.5, 0, 0] : local(mapFrame(date, (half + .5) / 2).point);
        label(center, half ? "PM" : "AM", null, undefined, 5, { style: clockLayout ? "font-size:22px" : "font-size:18px" });
        const labelRadius = clockLayout ? 2.14 : clockRadius + 1.4;
        for (let hour = 0; hour < 12; hour++) label(clockPoint(half, hour * 60, labelRadius), String(hour || 12), null, undefined, 4, { style: "font-size:12px" });
      }
      const detail = host.createDiv({ cls: "sb-analysis-detail", text: "Select an activity arc to inspect it." });
      const actions = host.createDiv({ cls: "sb-row" });
      const portions = (dayRecords.get(date) || []).sort((a, b) => a.start - b.start || b.end - a.end);
      const laneEnds = [];
      let selectedArc;
      for (const { record, start, end } of portions) {
        let lane = laneEnds.findIndex(value => value <= start);
        if (lane < 0) lane = laneEnds.length;
        laneEnds[lane] = end;
        const radius = clockLayout ? Math.max(.6, clockRadius - lane * .17) : Math.max(1, clockRadius - lane * .45);
        for (let half = 0; half < 2; half++) {
          const a = Math.max(0, start - half * 720), b = Math.min(720, end - half * 720);
          if (b <= a) continue;
          const segments = Math.ceil((b - a) / 8);
          const description = `${record.date} · ${analysisClock(record.start)}–${analysisClock(record.end)} · ${analysisDuration(record.duration)}${record.provisional ? " (open)" : ""} · ${[record.tags, record.notes].filter(Boolean).join(" ")}`;
          const arc = path([Array.from({ length: segments + 1 }, (_, index) => clockPoint(half, a + (b - a) * index / segments, radius))], { fill: "none", stroke: SB.modeColor(modes, record.tags, record.category), "stroke-width": 6, "stroke-linecap": "round", class: `sb-map-select sb-map-arc${record.provisional ? " sb-map-open" : ""}${matching.has(record) ? "" : " sb-map-dim"}` }, () => {
            selectedArc?.setAttribute("aria-pressed", "false");
            selectedArc = arc;
            arc.setAttribute("aria-pressed", "true");
            detail.textContent = description;
            actions.empty();
            actions.appendChild(button("Edit block", () => selectRecord(record)));
            actions.appendChild(button("Close", () => {
              selectedArc?.setAttribute("aria-pressed", "false");
              selectedArc = null;
              actions.empty();
              detail.textContent = "Select an activity arc to inspect it.";
            }));
          }, description);
        }
      }
      if (!portions.length) host.createDiv({ cls: "sb-muted", text: "No activity records for this day in the selected range." });
    }
    function updateCamera() {
      azimuthInput.value = String(Math.round(camera.azimuth));
      tiltInput.value = String(Math.round(camera.tilt));
      const project = mapCamera(camera, [0, 0, 0], 0, 0, 1);
      // Fit the active section of the same spatial path to the shared viewport.
      const projectedBounds = bounds.map(project);
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const [x, y] of projectedBounds) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
      const padding = level === "Month" ? 42 : 34;
      const scale = Math.min((width - 2 * padding) / Math.max(1, maxX - minX), (height - 2 * padding) / Math.max(1, maxY - minY));
      const toScreen = point => {
        const [x, y, z] = project(point);
        return [width / 2 + scale * (x - (minX + maxX) / 2), height / 2 + scale * (y - (minY + maxY) / 2), z];
      };
      const layers = shapes.map(({ node, points, selected }) => {
        const projected = points.map(line => line.map(toScreen));
        node.setAttribute("d", projected.map(mapPath).join(" "));
        const all = projected.flat();
        const depth = all.reduce((sum, point) => sum + point[2], 0) / all.length;
        return { node, depth: selected ? Infinity : depth };
      });
      // Paint spatial paths back-to-front, then keep labels legible above the geometry.
      layers.sort((a, b) => a.depth - b.depth).forEach(({ node }) => svg.appendChild(node));
      const occupied = [];
      for (const { node, textNode, leader, point, offset, text, action } of labels) {
        const [x, y] = toScreen(point);
        let left = x, top = y + offset;
        if (action) {
          const halfWidth = Math.max(9, text.length * 3.5);
          const candidates = [[0, 0], [0, -16], [0, 16], [18, 0], [-18, 0], [18, -16], [-18, -16], [18, 16], [-18, 16], [0, -32], [0, 32]];
          for (const [dx, dy] of candidates) {
            const cx = x + dx, cy = y + offset + dy;
            if (cx - halfWidth < 2 || cx + halfWidth > width - 2 || cy < 12 || cy > height - 2) continue;
            if (occupied.some(box => Math.abs(box.x - cx) < box.halfWidth + halfWidth + 3 && Math.abs(box.y - cy) < 14)) continue;
            left = cx; top = cy; break;
          }
          occupied.push({ x: left, y: top, halfWidth });
          leader.setAttribute("x1", x); leader.setAttribute("y1", y);
          leader.setAttribute("x2", left); leader.setAttribute("y2", top - (top > y ? 9 : 0));
          leader.setAttribute("visibility", Math.hypot(left - x, top - y) > 5 ? "visible" : "hidden");
        }
        textNode.setAttribute("x", left); textNode.setAttribute("y", top);
        svg.appendChild(node);
      }
    }
    azimuthInput.oninput = () => { camera.azimuth = Number(azimuthInput.value); updateCamera(); };
    tiltInput.oninput = () => { camera.tilt = Number(tiltInput.value); updateCamera(); };
    mapOrbit(svg, camera, updateCamera);
    updateCamera();
  }
  return renderTimeMap;
}
