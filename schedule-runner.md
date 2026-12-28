---
aliases: [Schedule Runner, Scheduled Block Runner]
created: 2026-09-27
---

# Schedule Runner

```dataviewjs
const config = {
  cacheDir: "cache/routines", // Vault-relative; may be elsewhere in the vault.
  analysisIncludeOpenBlocks: false, // Include elapsed time for open blocks in the mode summary.
  commandHotkey: "Mod+K", // Opens quick commands while this tab is focused.
  registry: {
    version: 1,
    projects: {
      w: { label: "Work", parents: [], aliases: [] },
      甲: { label: "Project A", parents: ["w"], aliases: [] },
      p: { label: "Personal", parents: [], aliases: [] },
      運: { label: "Exercise", parents: [], aliases: [] },
    },
    "exclusive-groups": [],
    settings: {
      "warning-level": "conflicts-only",
      "undo-seconds": 10,
      "new-scope-style": "compact",
    },
  },
};
const uiPath = `${dv.current().file.folder}/schedule-runner-ui.js`;
const { default: run } = await import(app.vault.adapter.getResourcePath(uiPath));
await run({ dv, app, moment, Notice, config });
```
