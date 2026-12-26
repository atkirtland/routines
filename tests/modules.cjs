const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const sharedCSS = fs.readFileSync(path.join(root, "routine/shared.css"), "utf8");
exports.embed = require("../routine-runner-embed.js").default(sharedCSS);

exports.loadUI = async (globals, mocks = {}) => {
  const context = vm.createContext(globals);
  const modules = new Map();
  const load = filename => {
    if (modules.has(filename)) return modules.get(filename);
    const mock = mocks[path.relative(root, filename)];
    const module = mock
      ? new vm.SyntheticModule(["default"], function () { this.setExport("default", mock); }, { context })
      : new vm.SourceTextModule(fs.readFileSync(filename, "utf8"), { context, identifier: filename });
    modules.set(filename, module);
    return module;
  };
  const entry = load(path.join(root, "schedule-runner-ui.js"));
  await entry.link((specifier, parent) => load(path.resolve(path.dirname(parent.identifier), specifier)));
  await entry.evaluate();
  return entry.namespace.default(globals.__scheduleRunnerEntry);
};
