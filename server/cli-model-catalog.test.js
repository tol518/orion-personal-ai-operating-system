import assert from "node:assert/strict";
import test from "node:test";
import { visibleModels, catalogPatch } from "./cli-model-catalog.js";

const rows = visibleModels({ models: [
  { slug: "preview", visibility: "hide" },
  { slug: "released", display_name: "Released", visibility: "list", priority: 1, input_modalities: ["text"] },
] });
test("uses visible CLI entries and rejects incomplete catalogs", () => {
  assert.deepEqual(rows.map(m => m.slug), ["released"]);
  for (const bad of [[], [{ slug: "hidden", visibility: "hide" }], [{ slug: "bad/id", visibility: "list" }]])
    assert.throws(() => visibleModels({ models: bad }));
});
test("adds releases, removes retired choices and repairs only affected defaults", () => {
  const config = { agents: { defaults: { models: { "anthropic/other": {}, "openai/retired": {} } }, list: [
    { id: "one", model: { primary: "openai/retired", fallbacks: ["anthropic/other", "openai/retired"] } },
    { id: "two", model: "anthropic/other" },
  ] }, models: { providers: { openai: { models: [{ id: "retired" }] } } } };
  const { patch, replacePaths } = catalogPatch(config, rows);
  assert.deepEqual(patch.agents.defaults.models, {
    "openai/retired": null, "openai/released": { alias: "Released", agentRuntime: { id: "codex" } },
  });
  assert.deepEqual(patch.agents.list, [{ id: "one", model: { primary: "openai/released", fallbacks: ["anthropic/other"] } }]);
  assert.deepEqual(replacePaths, ["models.providers.openai.models", "agents.list[].model.fallbacks"]);
  assert.deepEqual(catalogPatch({ models: patch.models, agents: { defaults: { models: {
    "openai/released": { agentRuntime: { id: "codex" } },
  } } } }, rows).patch, {});
});
