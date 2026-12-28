const assert = require("assert");
const S = require("../schedule-runner.js").default;

const modes = S.compileModes({
  groups: { intentional: { members: ["w", "p", "x"], exclusive: true } },
  modes: { w: { pattern: "^w" }, p: { pattern: "^p" }, x: { pattern: "^x" }, t: { pattern: "^t" } },
});
const exclusive = modes.groups.filter(group => group.exclusive);
const categoryOf = entry => S.groupCategories(modes, S.entryTags(entry), entry.category, exclusive);
const run = (text, input, now) => S.applyCommand(text, S.parseCommand(input), { now, categoryOf });
const actual = text => text.slice(text.indexOf("## Actual"));
const ids = text => text.replace(/ \^a-[\p{L}\p{N}_-]+/gu, "");

// Parsing
assert.deepEqual(S.parseCommand("w email"), { op: "start", body: "w email", time: null });
assert.deepEqual(S.parseCommand("  w   email  @-3 ").time, { kind: "relative", minutes: 3 });
assert.deepEqual(S.parseCommand("w @-1h30").time, { kind: "relative", minutes: 90 });
assert.deepEqual(S.parseCommand("w @1405").time, { kind: "clock", minute: 845 });
assert.deepEqual(S.parseCommand("w @9:05").time, { kind: "clock", minute: 545 });
assert.deepEqual(S.parseCommand("w @2530").time, { kind: "clock", minute: 1530 });
assert.deepEqual(S.parseCommand("x reddit @1405-1420"), { op: "log", body: "x reddit", time: { kind: "range", start: 845, end: 860 } });
assert.deepEqual(S.parseCommand("."), { op: "end", match: "", time: null });
assert.deepEqual(S.parseCommand(". dish @-2"), { op: "end", match: "dish", time: { kind: "relative", minutes: 2 } });
assert.deepEqual(S.parseCommand(".. @-2"), { op: "endAll", time: { kind: "relative", minutes: 2 } });
assert.equal(S.parseCommand("   "), null);
assert.equal(S.parseCommand("p mail user@example.com").body, "p mail user@example.com");
assert.throws(() => S.parseCommand("w @soon"), /Unrecognized time/);
assert.throws(() => S.parseCommand(". @1405-1420"), /single time/);
assert.throws(() => S.parseCommand(".. dish"), /alone/);
assert.throws(() => S.parseCommand("w [[Tasks#^x]]"), /links/);

// Starting switches away from conflicting blocks but keeps compatible ones.
const base = "## Plan\n\n## Actual\n- 0900- p dishes ^a-dish\n- 0905- t timer ^a-pom\n";
let result = run(base, "w email", 600);
assert.equal(ids(actual(result.text)), "## Actual\n- 0900-1000 p dishes\n- 0905- t timer\n- 1000- w email\n");
assert.deepEqual(result.ended.map(entry => entry.id), ["a-dish"]);
result = run(base, "w email @-3", 600);
assert.match(actual(result.text), /0900-0957 p dishes[\s\S]*- 0957- w email/);
result = run(base, "w email @0930", 600);
assert.match(actual(result.text), /0900-0930 p dishes[\s\S]*- 0930- w email/);
assert.throws(() => run(base, "w email @-61", 600), /started after 08:59/);
assert.throws(() => run(base, "w email @1100", 600), /in the future/);

// Several conflicting blocks all end at the switch time.
const two = "## Actual\n- 0900- p dishes ^a-dish\n- 0910- x reddit ^a-red\n";
result = run(two, "w email", 600);
assert.equal(ids(result.text), "## Actual\n- 0900-1000 p dishes\n- 0910-1000 x reddit\n- 1000- w email\n");

// Ending
assert.throws(() => run(base, ".", 600), /2 active blocks match/);
result = run(base, ". dish @-5", 600);
assert.equal(ids(actual(result.text)), "## Actual\n- 0900-0955 p dishes\n- 0905- t timer\n");
result = S.applyCommand(base, { op: "end", id: "a-pom", time: null }, { now: 600, categoryOf });
assert.match(result.text, /0905-1000 t timer/);
result = run(base, "..", 600);
assert.equal(ids(actual(result.text)), "## Actual\n- 0900-1000 p dishes\n- 0905-1000 t timer\n");
assert.throws(() => run(base, ". laundry", 600), /No active block matches "laundry"/);
assert.throws(() => run("## Actual\n", ".", 600), /Nothing is active/);

// Logging leaves active blocks running and refuses exclusive overlaps.
result = run(base, "t stretch @0915-0920", 600);
assert.match(result.text, /- 0915-0920 t stretch/);
assert.match(result.text, /- 0900- p dishes/);
assert.throws(() => run(base, "w email @0915-0920", 600), /overlap/);

// After midnight on the previous day's note, an early clock means the next day.
result = run("## Actual\n- 2300- p reading ^a-read\n", ". @0030", 1500);
assert.match(result.text, /2300-2430 p reading/);

// Recent activities and suggestions
const recent = S.recentActivities([
  { date: "2026-12-27", text: "## Actual\n- 0900-0910 w email ^a-1\n- 0910-0920 p dishes [[Tasks#^d|^d]] ^a-2\n" },
  { date: "2026-12-26", text: "## Actual\n- 0900-0910 w email ^a-3\n- 0910-0920 w report ^a-4\n" },
  { date: "2026-12-10", text: "## Actual\n- 0900-0910 w review ^a-5\n" },
], "2026-12-27");
assert.deepEqual(recent.map(item => item.body), ["w email", "p dishes", "w report", "w review"]);
let suggestions = S.commandSuggestions("w re @-2", { recent });
assert.deepEqual(suggestions.rows.map(row => [row.kind, row.body]), [["start", "w report"], ["start", "w review"], ["new", "w re"]]);
assert.deepEqual(S.commandForRow(suggestions.rows[0], suggestions.command), { op: "start", body: "w report", time: { kind: "relative", minutes: 2 } });
suggestions = S.commandSuggestions("w email", { recent });
assert.deepEqual(suggestions.rows.map(row => row.kind), ["start"]);
suggestions = S.commandSuggestions("x reddit @1405-1420", { recent });
assert.equal(S.commandForRow(suggestions.rows[0], suggestions.command).op, "log");
const active = S.activeOccurrences(base);
suggestions = S.commandSuggestions(". ti", { active });
assert.deepEqual(suggestions.rows.map(row => [row.kind, row.id, row.label]), [["end", "a-pom", "t timer"]]);
suggestions = S.commandSuggestions("..", { active });
assert.deepEqual(suggestions.rows.map(row => row.kind), ["endAll"]);
suggestions = S.commandSuggestions("w @bad", { recent });
assert.match(suggestions.error, /Unrecognized time/);
assert.equal(S.commandEntryLabel({ body: "p dishes [[Tasks#^d|^d]]" }), "p dishes ^d");
