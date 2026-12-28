const assert = require("node:assert/strict");
const S = require("../schedule-runner.js").default;
const times = text => S.planIntervals(text).map(i => [i.entry.id, i.start, i.end]);
const at = hhmm => new Date("2026-12-15T" + hhmm + ":00Z");
const old = "## Plan\n- 0700 Old\n### Revised\n- 0800-0900 Earlier ^p-old\n";
const note = old + "### Final\n- 0900 A ^p-a\n- 0930 B ^p-b\n  - 0935 Child ^p-child\n- 1000 —\n- 1100 C ^p-c\n## Actual\n- 0750-0820 Earlier ^a-old-1\n";
const actual = note.slice(note.indexOf("## Actual"));
assert.deepEqual(times(note), [["p-a",540,570],["p-b",570,600],["p-child",575,600],["p-c",660,null]]);
assert(S.ensurePlanIds(note).text.startsWith(old));
const moved = S.editPlan(note, [{id:"p-b",start:602,end:632}]);
assert.deepEqual(times(moved), [["p-a",540,570],["p-b",602,632],["p-child",575,600],["p-c",660,null]]);
assert(moved.startsWith(old) && moved.endsWith(actual));
assert.throws(() => S.editPlan(note,[{id:"p-old",start:700,end:720}]), /current plan/);
const deletedPlan = S.deleteBlock(note, "p-b", false);
assert.deepEqual(times(deletedPlan), times(note).filter(([id]) => id !== "p-b"));
assert(deletedPlan.startsWith(old) && deletedPlan.endsWith(actual));
assert.throws(() => S.deleteBlock(note, "p-old", false), /no longer exists/);
const grouped = S.editPlan(moved, [{id:"p-a",start:600,end:630},{id:"p-b",start:662,end:692}]);
assert.deepEqual(times(grouped).slice(0,2), [["p-a",600,630],["p-b",662,692]]);
assert.throws(() => S.editPlan(note,[{id:"p-c",start:700,end:null}]), /end later/);
const added = S.editPlan(grouped,[],{body:"Call",start:590,end:615,category:"w"});
assert.equal(S.planIntervals(added).at(-1).entry.category, "w");
assert(added.startsWith(old) && added.endsWith(actual));
assert.equal(S.planIntervals(S.editPlan("## Notes\r\n",[],{body:"Call",start:590,end:615})).length,1);

const plan = "## Plan\n- 0900-1100 Work %%intent:w%% ^p-work\n- 1000-1100 Personal %%intent:p%% ^p-personal\n- 0930-0955 Pomodoro ^p-pom\n";
let log = S.beginOccurrence(plan, {planId:"p-work"},null,at("09:15"));
log = S.beginOccurrence(log,{planId:"p-pom"},null,at("09:30"));
assert.throws(() => S.beginOccurrence(log,{planId:"p-personal"}),/intentional category/);
log = S.beginOccurrence(log,{planId:"p-personal"},"a-work-1",at("10:08"));
assert.deepEqual(S.activeOccurrences(log).map(a=>a.id), ["a-pom-1","a-personal-1"]);
assert.match(log, /0915-1008 Work %%intent:w%%/);
const edit = S.editPlan(log,[{id:"p-personal",category:"misc"}]);
assert.equal(S.activeOccurrences(edit).at(-1).category,"p");
log = S.finishOccurrence(log,"a-pom-1",at("10:09"));
assert.deepEqual(S.activeOccurrences(log).map(a=>a.id), ["a-personal-1"]);
assert.throws(() => S.finishOccurrence(log,"a-pom-1"),/no longer active/);
assert.throws(() => S.beginOccurrence(note,{planId:"p-old"}),/current plan/);
const historical = "## Actual\n- 0900-1000 Work %%intent:w%% ^a-work\n- 1030- Personal %%intent:p%% ^a-personal\n";
assert.throws(() => S.beginOccurrence(historical, {body:"Work %%intent:w%%",category:"w"}, "a-personal", "0930", undefined, undefined, true), /after the conflicting block/);
assert.throws(() => S.beginOccurrence(historical, {body:"Work",category:"w"}, null, "0930", undefined, undefined, true), /active intentional category/);
const retroSwitch = S.beginOccurrence(historical, {body:"Work",category:"w"}, "a-personal", "1100", undefined, undefined, true);
assert.match(retroSwitch, /1030-1100 Personal/);
assert.match(retroSwitch, /1100- Work/);
const endedHistory = "## Actual\n- 0900-1000 Work %%intent:w%% ^a-work\n";
assert.throws(() => S.beginOccurrence(endedHistory, {body:"Personal",category:"p"}, null, "0930", undefined, undefined, true), /intervals overlap/);
assert.doesNotThrow(() => S.beginOccurrence(endedHistory, {body:"Personal",category:"p"}, null, "1000", undefined, undefined, true));
const legacy = "## Actual\n- 0800 First ^a-first\n- 0900 Work ^a-work\n  - 0905 Child ^a-child\n";
const deletedLegacy = S.deleteBlock(legacy, "a-work", true);
assert.deepEqual(S.actualIntervals(deletedLegacy).map(i => [i.entry.id, i.end]), [["a-first", 540], ["a-child", null]]);
assert.deepEqual(S.activeOccurrences(deletedLegacy).map(e => e.id), ["a-child"]);
const ended = S.finishOccurrence(legacy,"a-work",at("09:15"));
assert.deepEqual(S.activeOccurrences(ended).map(a=>a.id), ["a-child"]);
assert.deepEqual(S.actualIntervals(ended).map(a=>a.end), [540,555,null]);
const resizedLegacy = S.editActualRanges(legacy, [{id: "a-first", start: 485, end: 530}]);
assert.deepEqual(S.actualIntervals(resizedLegacy).map(a => [a.entry.id, a.start, a.end]), [["a-first",485,530], ["a-work",540,null], ["a-child",545,null]]);
const shiftedLegacyStart = S.editActualRanges(legacy, [{id: "a-work", start: 535, end: null}]);
assert.deepEqual(S.actualIntervals(shiftedLegacyStart).map(a => [a.entry.id, a.start, a.end]), [["a-first",480,540], ["a-work",535,null], ["a-child",545,null]]);
assert.throws(() => S.editActualRanges(legacy, [{id: "a-work", start: 540, end: 550}]), /Use End/);
const wrappedActual = "## Actual\n- 2300-0100 Late ^a-late\n";
assert.match(S.editActualRanges(wrappedActual, [{id: "a-late", start: 1380, end: 1515}]), /2300-0115 Late/);
const categorized = "## Actual\n- 0800-0900 w Work ^a-work\n- 0900-1000 p Call ^a-call\n";
assert.throws(() => S.editActualRanges(categorized, [{id: "a-work", start: 480, end: 545}], entry => entry.body[0]), /overlap/);
// Continuing an ended block clears its end, keeping the entry and anchor.
const byLetter = entry => entry.body[0];
assert.equal(S.resumeOccurrence("## Actual\n- 0800-0900 w Work ^a-work\n", "a-work", byLetter), "## Actual\n- 0800- w Work ^a-work\n");
assert.deepEqual(S.activeOccurrences(S.resumeOccurrence("## Actual\n- 2300-0100 w Late ^a-late\n", "a-late", byLetter)).map(e => e.id), ["a-late"]);
assert.throws(() => S.resumeOccurrence(categorized, "a-work", byLetter), /"p Call" comes later in intentional/);
assert.throws(() => S.resumeOccurrence("## Actual\n- 0800-0900 w Work ^a-work\n- 0905- w Work ^a-work-c1\n", "a-work", byLetter), /already active/);
assert.throws(() => S.resumeOccurrence("## Actual\n- 0800- w Work ^a-work\n", "a-work", byLetter), /already active/);
const withTimer = entry => entry.body[0] === "t" ? { timer: "t" } : byLetter(entry);
assert.match(S.resumeOccurrence("## Actual\n- 0800-0900 w Work ^a-work\n- 0905- t Timer ^a-pom\n", "a-work", withTimer), /- 0800- w Work/);
assert.throws(() => S.resumeOccurrence(legacy, "a-first"), /inline end/);
const midnight = S.editPlan("## Plan\r\n", [], {body:"Late",start:1410,end:1440});
assert.equal(S.planIntervals(midnight)[0].end,1440);
assert.match(midnight, /^## Plan\r\n\r\n- 2330-2400 Late/);
const second = S.editPlan(midnight, [], {body:"Call",start:1415,end:1430});
assert.match(second, /^## Plan\r\n\r\n- [^\r]+\r\n- 2335-2350 Call/);
const overnightPlan = S.editPlan(midnight, [{id: S.planIntervals(midnight)[0].entry.id, start: 1410, end: 1515}]);
assert.match(overnightPlan, /2330-2515 Late/);
assert.deepEqual(times(overnightPlan).map(i => i.slice(1)), [[1410, 1515]]);
const lateActual = S.recordOccurrence("## Actual\n", {body: "Late", start: 1500, end: 1560});
const lateEntry = S.actualIntervals(lateActual)[0].entry;
assert.equal(lateEntry.start, "2500");
assert.equal(lateEntry.end, "2600");
assert.match(S.editActualTime(lateActual, lateEntry.line, "start", "2515", "2620"), /2515-2620/);
assert.throws(() => S.recordOccurrence("## Actual\n- 2330-0115 Late %%intent:w%% ^a-late\n", {
  body: "Overlap", start: 1470, end: 1500,
}, entry => entry.category ?? "p"), /overlap/);
const timed = S.editPlan("## Plan\n- 0910 +25m Timer ^p-t\n", [{id:"p-t",start:555,end:580}]);
assert.equal(S.planIntervals(timed)[0].entry.duration,25);
assert.equal(S.planIntervals(timed)[0].entry.body,"Timer");
const token = "## Actual\n- 0900- w %%intent:w%% ^a-category";
const changedBody = S.editActualBody(token,1,{comment:"Writing"});
assert.equal(S.activeOccurrences(changedBody)[0].body,"w Writing");
assert.equal(S.activeOccurrences(changedBody)[0].category,"w");
assert.throws(() => S.editActualTime(log,S.actualIntervals(log).at(-1).entry.line,"start","0940"), /category intervals overlap/);
const recorded = S.recordOccurrence(plan, {body:"Call",start:1410,end:1440});
assert.match(recorded, /## Actual\n\n- 2330-2400 Call \^a-\w+/);
assert.deepEqual(S.activeOccurrences(recorded), []);
const categoryOf = entry => entry.body.split(" ")[0];
assert.throws(() => S.recordOccurrence("## Actual\n- 0800-0900 w Write ^a-work\n",
  {body:"p Call",start:530,end:560}, categoryOf), /category intervals overlap/);
const reading = "## Actual\n- 0800-0900 Reading [[#^book]] ^a-reading\n";
const resumed = S.beginOccurrence(reading, {actualId:"a-reading"}, null, at("10:00"));
assert(resumed.startsWith(reading));
assert.deepEqual(S.taskLinks(S.activeOccurrences(resumed)[0].body), [{path:"", blockId:"book"}]);
assert.throws(() => S.beginOccurrence(resumed, {actualId:"a-reading"}), /already active/);
const done = S.finishOccurrence(resumed, "a-reading-c2", at("10:25"));
const again = S.beginOccurrence(done, {actualId:"a-reading-c2"}, null, at("11:00"));
assert.deepEqual(S.activeOccurrences(again).map(e => e.id), ["a-reading-c3"]);
assert.equal(S.occurrenceRoot("a-reading-c3"), "a-reading");
const modeRules = S.compileModes({
  work: { label: "Work", pattern: "^w", color: "#123456" },
  personal: { pattern: "^p", color: "#abcdef" },
  exercise: { pattern: "^x", alwaysShow: true },
  default: { color: "#999999" },
});
assert.equal(S.modeColor(modeRules, "p,w"), "#123456");
assert.equal(S.modeColor(modeRules, "unknown"), "#999999");
assert.throws(() => S.compileModes({ broken: { pattern: "[" } }), /broken/);
const history = "## Actual\n- 2330-2515 w,p,w Overnight\n- 2400-2430 p Concurrent\n- 2600- w Open\n";
const data = S.analysisRecords(history, "2026-12-15");
assert.deepEqual(data.map(r => [r.date, r.start, r.end, r.duration]), [["2026-12-15", 1410, 1515, 105], ["2026-12-15", 1440, 1470, 30]]);
assert.deepEqual(S.summarizeModes(modeRules, data).map(r => [r.mode.name, r.count, r.duration]), [["work", 1, 105], ["personal", 2, 135], ["exercise", 0, 0]]);
assert.equal(S.filterAnalysisRecords(data, " W, X ").length, 1);
assert.equal(S.filterAnalysisRecords(data, "[").length, 0);
assert.equal(S.analysisRecords(history, "2026-12-15", 27 * 60).at(-1).duration, 60);
assert.equal(S.analysisRecords(history, "2026-12-15", 26 * 60).at(-1).duration, 0);
assert.deepEqual(S.analysisRows(data, ["2026-12-15", "2026-12-16"]).map(r => [r.date, r.lanes, r.blocks.map(b => b.lane)]), [["2026-12-15", 2, [0, 1]], ["2026-12-16", 1, []]]);
const groupedModes = S.compileModes({
  groups: {
    intentional: { members: ["w", "p"], exclusive: true, analysisRow: true, colorPriority: 1 },
    location: { members: ["desk", "chair"], exclusive: true, colorPriority: 2 },
    activity: { members: ["reading", "walking"], analysisRow: true },
  },
  modes: {
    reading: { pattern: "^r$", color: "#111111" },
    walking: { pattern: "^walk$", color: "#222222" },
    desk: { pattern: "^desk$", color: "#333333" },
    chair: { pattern: "^chair$", color: "#444444" },
    w: { pattern: "^w$", color: "#555555" },
    p: { pattern: "^p$", color: "#666666" },
    default: { color: "#999999" },
  },
});
const exclusiveGroups = groupedModes.groups.filter(group => group.exclusive);
const groupedCategory = entry => S.groupCategories(groupedModes, S.entryTags(entry), entry.category, exclusiveGroups);
assert.deepEqual(S.groupCategories(groupedModes, "r,desk,w"), { intentional: "w", location: "desk", activity: "reading" });
assert.equal(S.modeColor(groupedModes, "r,desk,w"), "#555555");
assert.equal(S.modeColor(groupedModes, "r,desk"), "#333333");
assert.equal(S.modeColor(groupedModes, "r"), "#111111");
assert.equal(S.modeColor(groupedModes, "unrecognized"), "#999999");
assert.deepEqual(groupedCategory({body:"Other", category:"w"}), {intentional:"w"});
assert.deepEqual(groupedCategory({body:"p,w"}), {intentional:"w"});
assert.deepEqual(S.categoryConflict({intentional:"w",location:"desk"}, {intentional:"w",location:"chair"}), {group:"location",first:"desk",second:"chair"});
assert.equal(S.categoryConflict({intentional:"w"}, {location:"chair"}), null);
assert.throws(() => S.compileModes({groups:{bad:{members:["missing"]}}}), /must list defined modes/);
const groupLog = "## Actual\n- 0800-0900 w,desk Work ^a-work\n- 0800-0900 r Read ^a-read\n";
assert(S.validateActualIntervals(groupLog, groupedCategory).ok);
assert.doesNotThrow(() => S.recordOccurrence(groupLog, {body:"w,walk",start:490,end:510}, groupedCategory));
assert.throws(() => S.recordOccurrence(groupLog, {body:"p,desk",start:490,end:510}, groupedCategory), /intentional category intervals overlap/);
assert.throws(() => S.recordOccurrence(groupLog, {body:"w,chair",start:490,end:510}, groupedCategory), /location category intervals overlap/);
assert.throws(() => S.editActualBody(groupLog, 2, {tags:"chair"}, groupedCategory), /location category intervals overlap/);
const activeGroupLog = "## Actual\n- 0800- w,desk Work ^a-work\n";
assert.throws(() => S.beginOccurrence(activeGroupLog, {body:"w,chair"}, null, at("08:30"), groupedCategory), /location category/);
assert.doesNotThrow(() => S.beginOccurrence(activeGroupLog, {body:"w,r"}, null, at("08:30"), groupedCategory));
// Open sleep ranges are resolved against the corresponding next-day section.
const bedtime = "## Plan\n- 2200-2300 p Prepare ^p-prepare\n- 2300- z Sleep ^p-sleep\n## Actual\n- 2330- z Sleep ^a-sleep-1\n";
const morning = { text: "## Plan\n- 0500 Obsolete\n### Revised\n- 0800-0900 w Work\n- 0700-0800 p Morning\n## Actual\n- 0900-1000 w Work\n- 0715- p Morning\n" };
const plannedSleep = S.planIntervals(bedtime, morning).at(-1);
assert.equal(plannedSleep.end, 31 * 60);
assert.equal(plannedSleep.inferredEnd, true);
assert.equal(S.actualIntervals(bedtime, morning)[0].end, 31 * 60 + 15);
assert.equal(S.actualIntervals(bedtime)[0].end, null);
assert.equal(S.planIntervals(bedtime, { text: "## Actual\n- 0700- p" }).at(-1).end, null);
assert.equal(S.actualIntervals(bedtime, { text: "## Plan\n- 0700- p" })[0].end, null);
assert.deepEqual(S.activeOccurrences(bedtime, morning), []);
assert.equal(S.activeOccurrences(bedtime).length, 1);
assert.throws(() => S.finishOccurrence(bedtime, "a-sleep-1", "3200", morning), /no longer active/);
const sleepRecords = S.analysisRecords(bedtime, "2026-12-15", null, morning);
assert.deepEqual(sleepRecords.map(r => [r.start, r.end, r.duration, r.provisional]), [[1410, 1875, 465, false]]);
assert.equal(S.actualIntervals(bedtime.replace("2330- z", "2330-3010 z"), morning)[0].end, 1810);
assert.equal(S.actualIntervals(bedtime.replace("2330- z", "2330- w"), morning)[0].end, null);
assert.equal(S.actualIntervals(bedtime.replace("2330- z", "2330 z"), morning)[0].end, 1875);
assert.equal(S.planIntervals(bedtime.replace("2300- z", "2300 z"), morning).at(-1).end, 1860);
assert.equal(S.actualIntervals(bedtime + "- 2350- p Later\n", morning)[0].end, null);
assert.equal(S.actualIntervals(bedtime.replace("2330- z", "3200- z"), morning)[0].end, null);
assert.equal(S.actualIntervals(bedtime, { ...morning, isSleep: entry => entry.body.includes("Sleep") })[0].end, 1875);
const reopenedPlan = S.editPlan(bedtime, [{ id: "p-sleep", start: 1395, end: null }]);
assert.match(reopenedPlan, /2315- z Sleep/);
assert.equal(S.planIntervals(reopenedPlan, morning).at(-1).end, 1860);
assert.match(S.editPlan("## Plan\n", [], { body: "z Sleep", start: 1395, end: null }), /2315- z Sleep/);
const adjustedSleep = S.editActualRanges(bedtime, [{ id: "a-sleep-1", start: 1410, end: 1860 }], undefined, morning);
assert.match(adjustedSleep, /2330-3100 z Sleep/);
assert.equal(S.actualIntervals(adjustedSleep, morning)[0].inferredEnd, undefined);
const sleepCategory = entry => S.entryTags(entry);
const afterWake = S.beginOccurrence(bedtime, { body: "p Morning" }, null, "3115", sleepCategory, morning);
assert.deepEqual(S.activeOccurrences(afterWake, morning).map(entry => entry.body), ["p Morning"]);
const recordedAfterWake = S.recordOccurrence(bedtime, { body: "p Morning", start: 1875, end: 1900 }, sleepCategory, morning);
assert.equal(S.actualIntervals(recordedAfterWake, morning)[0].end, 1875);

console.log("schedule timeline model: all tests passed");
