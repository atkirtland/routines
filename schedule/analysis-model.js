/* Schedule Runner analysis model. */
(function (factory) {
  if (typeof module === "object" && module.exports) module.exports = factory;
  return factory;
})(function (dependencies) {
  "use strict";
  const { actualIntervals, entryTags, overnightEnd, splitTags, matchingModes } = dependencies;

  function analysisRecords(text, date, openEnd = null, nextDay) {
    return actualIntervals(text, nextDay).flatMap(({ entry, start, end }) => {
      const provisional = end == null;
      const finish = provisional ? openEnd : overnightEnd(start, end);
      if (finish == null || finish < start) return [];
      const tags = entryTags(entry);
      const notes = tags ? entry.body.trim().slice(tags.length).trim() : entry.body;
      return [{ date, start, end: finish, duration: finish - start, tags, notes, category: entry.category, provisional, line: entry.line }];
    }).sort((a, b) => a.start - b.start);
  }
  function filterAnalysisRecords(records, query) {
    const terms = splitTags(query).map(tag => tag.toLowerCase());
    return terms.length ? records.filter(record => splitTags(record.tags).some(tag =>
      terms.some(term => tag.toLowerCase().includes(term)))) : records;
  }
  function summarizeModes(compiled, records) {
    const totals = new Map(compiled.modes.map(mode => [mode.name, { mode, count: 0, duration: 0 }]));
    for (const record of records) {
      for (const mode of matchingModes(compiled, record.tags)) {
        const row = totals.get(mode.name);
        row.count++;
        row.duration += record.duration;
      }
    }
    return [...totals.values()].filter(row => row.count || row.mode.alwaysShow);
  }
  function analysisRows(records, dates) {
    const byDate = new Map(dates.map(date => [date, []]));
    for (const record of records) byDate.get(record.date)?.push(record);
    return [...byDate].map(([date, items]) => {
      const ends = [];
      const blocks = items.sort((a, b) => a.start - b.start).map(record => {
        let lane = ends.findIndex(end => end <= record.start);
        if (lane < 0) lane = ends.length;
        ends[lane] = Math.max(record.end, record.start + 1);
        return { ...record, lane };
      });
      return { date, blocks, lanes: Math.max(1, ends.length) };
    });
  }

  return { analysisRecords, filterAnalysisRecords, summarizeModes, analysisRows };
})
