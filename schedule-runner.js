/* Schedule Runner core. */
import registry from "./schedule/registry.js";
import modes from "./schedule/modes.js";
import blocks from "./schedule/blocks.js";
import blockEditing from "./schedule/block-editing.js";
import commands from "./schedule/commands.js";
import analysisModel from "./schedule/analysis-model.js";

const components = {};
for (const factory of [registry, modes, blocks, blockEditing, commands, analysisModel]) {
  Object.assign(components, factory(components));
}
const { TIME, splitTags, isSleepEntry, categoryMap, randomUniqueId, editedBlockBody, nextOccurrence, lineEnding, ...api } = components;
export default api;
