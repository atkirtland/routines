const assert = require("assert");
const E = require("./modules.cjs").embed;
const createCache = require("../routine/standalone-cache.js").default;

for (const name of ["routine-runner-state.yaml", "schedule-runner-state.yaml"]) {
  assert.equal(E.cachePath(undefined, "Runner", name), `Runner/cache/${name}`);
  assert.equal(E.cachePath(undefined, "", name), `cache/${name}`);
  assert.equal(E.cachePath("private/runner-cache", "Runner", name), `private/runner-cache/${name}`);
  assert.equal(E.cachePath("", "Runner", name), name);
  assert.equal(E.cachePath("/private//cache/", "Runner", name), `private/cache/${name}`);
  assert.throws(() => E.cachePath("../outside", "Runner", name), /inside the vault/);
  assert.throws(() => E.cachePath("C:\\outside", "Runner", name), /inside the vault/);
}

(async () => {
  const folders = new Set();
  const created = [];
  const app = { vault: {
    getAbstractFileByPath: path => folders.has(path) ? { path } : null,
    createFolder: async path => {
      const parent = path.slice(0, path.lastIndexOf("/"));
      if (path.includes("/")) assert(folders.has(parent));
      folders.add(path); created.push(path);
    },
  } };
  await E.ensureCacheFolder(app, "private/cache/routine-runner-state.yaml");
  await E.ensureCacheFolder(app, "private/cache/schedule-runner-state.yaml");
  assert.deepEqual(created, ["private", "private/cache"]);
  await E.ensureCacheFolder(app, "routine-runner-state.yaml");
  assert.equal(created.length, 2, "Vault root requires no folder creation");
  app.vault.createFolder = async path => { folders.add(path); throw new Error("Already exists"); };
  await E.ensureCacheFolder(app, "synced/cache/schedule-runner-state.yaml");
  app.vault.createFolder = async () => { throw new Error("Permission denied"); };
  await assert.rejects(E.ensureCacheFolder(app, "blocked/state.yaml"), /Permission denied/);
  const cacheName = "routine-runner-state.yaml";
  const state = { sessionLedger: [], runTasks: [], cacheWritable: true };
  const coordinator = { actionTail: Promise.resolve(), saveTail: Promise.resolve(), diagnostics: [] };
  let cacheText = null;
  const cache = createCache({
    CACHE_NAME: cacheName, CACHE_PATH: cacheName, CACHE_VERSION: 1, RRE: E,
    state, coordinator, isCurrentView: () => true, render() {},
    app: { vault: {
      getAbstractFileByPath: path => cacheText === null ? null : { path },
      read: async () => cacheText,
      create: async (_path, text) => { cacheText = text; },
      modify: async (_file, text) => { cacheText = text; },
    } },
  });
  await cache.initializeFromCache();
  assert.deepEqual(JSON.parse(cacheText), { "routine-runner-state-version": 1, routine: null, sessions: [] });
  await cache.initializeFromCache();
  assert.equal(state.cacheWritable, true);
  cacheText = '{"routine-runner-state-version": 999}';
  await cache.initializeFromCache();
  assert.equal(state.cacheWritable, false);
  await cache.queueSave();
  assert.equal(cacheText, '{"routine-runner-state-version": 999}', "An unsupported cache must survive a save attempt");
  console.log("runner cache paths, folder creation, and standalone persistence: all tests passed");
})().catch(error => { console.error(error); process.exitCode = 1; });
