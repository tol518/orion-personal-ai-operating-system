import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";

const run = promisify(execFile);
const intervalMs = 15 * 60_000;
const providerModelsPath = "models.providers.openai.models";

export function visibleModels(catalog) {
  if (!Array.isArray(catalog?.models) || !catalog.models.every(m =>
    typeof m?.slug === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(m.slug) &&
    typeof m.visibility === "string")) throw new Error("Invalid CLI model catalog");
  const models = catalog.models.filter(m => m.visibility === "list").sort((a, b) => a.priority - b.priority);
  if (!models.length || new Set(models.map(m => m.slug)).size !== models.length)
    throw new Error("Empty or inconsistent CLI model catalog");
  return models.map(({ slug, display_name, input_modalities, supported_reasoning_levels, context_window }) =>
    ({ slug, display_name, input_modalities, supported_reasoning_levels, context_window }));
}

async function readCatalog(binary) {
  // The CLI can fall back to its bundled catalog when offline. Require a
  // recent account cache that agrees before changing the gateway allowlist.
  const { stdout } = await run(binary, ["debug", "models"], { timeout: 30_000, maxBuffer: 12 * 1024 * 1024 });
  const dir = process.env.CODEX_HOME || path.join(homedir(), ".codex");
  const cache = JSON.parse(await readFile(path.join(dir, "models_cache.json"), "utf8"));
  const age = Date.now() - Date.parse(cache.fetched_at);
  const rows = visibleModels(JSON.parse(stdout));
  if (!(age >= -60_000 && age <= intervalMs) || !isDeepStrictEqual(rows, visibleModels(cache)))
    throw new Error("Waiting for a fresh signed-in CLI model catalog");
  return rows;
}

export function catalogPatch(config, rows) {
  const existing = config.models?.providers?.openai?.models ?? [];
  const definitions = rows.map(m => {
    const old = existing.find(entry => entry.id === m.slug);
    return { ...old, id: m.slug, name: m.display_name || m.slug,
      reasoning: Boolean(m.supported_reasoning_levels?.some(level => level.effort !== "none")),
      input: m.input_modalities?.filter(kind => ["text", "image"].includes(kind)) || ["text"],
      ...(m.context_window > 0 && { contextWindow: m.context_window }),
      ...(old?.contextTokens && m.context_window > 0 && { contextTokens: m.context_window }),
      agentRuntime: { ...old?.agentRuntime, id: "codex" } };
  });
  const ids = new Set(rows.map(m => "openai/" + m.slug));
  const retired = id => typeof id === "string" && id.startsWith("openai/") && !ids.has(id);
  const fallback = "openai/" + rows[0].slug;
  const defaults = config.agents?.defaults ?? {};
  const patch = {};
  const replacePaths = [];
  if (!isDeepStrictEqual(existing, definitions)) {
    patch.models = { providers: { openai: { models: definitions } } };
    if (existing.length) replacePaths.push(providerModelsPath);
  }
  function agentPatch(agent, isDefault) {
    const update = {};
    const options = agent.models ?? {};
    const changes = Object.fromEntries(Object.keys(options).filter(retired).map(id => [id, null]));
    if (isDefault) for (const entry of definitions) {
      const id = "openai/" + entry.id;
      if (!options[id] || options[id].agentRuntime?.id !== "codex")
        changes[id] = { alias: options[id]?.alias || entry.name, agentRuntime: { id: "codex" } };
    }
    if (Object.keys(changes).length) update.models = changes;
    if (retired(agent.model)) update.model = fallback;
    if (agent.model && typeof agent.model === "object") {
      const change = {};
      if (retired(agent.model.primary)) change.primary = fallback;
      if (agent.model.fallbacks?.some(retired)) {
        change.fallbacks = agent.model.fallbacks.filter(id => !retired(id));
        replacePaths.push(isDefault ? "agents.defaults.model.fallbacks" : "agents.list[].model.fallbacks");
      }
      if (Object.keys(change).length) update.model = change;
    }
    return update;
  }
  const defaultPatch = agentPatch(defaults, true);
  const list = (config.agents?.list ?? []).flatMap(agent => {
    const update = agentPatch(agent, false);
    return Object.keys(update).length ? [{ id: agent.id, ...update }] : [];
  });
  if (Object.keys(defaultPatch).length || list.length) patch.agents = {
    ...(Object.keys(defaultPatch).length && { defaults: defaultPatch }), ...(list.length && { list }),
  };
  return { patch, replacePaths: [...new Set(replacePaths)] };
}

export function startCliModelSync(gateway, binary) {
  if (!binary) return undefined;
  let pending;
  let confirmed;
  async function sync() {
    const rows = await readCatalog(binary);
    const { config, hash } = await gateway.request("config.get", {});
    if (!config || !hash) throw new Error("Gateway configuration unavailable");
    const { patch, replacePaths } = catalogPatch(config, rows);
    if (Object.keys(patch).length) {
      await gateway.request("config.patch", { baseHash: hash, raw: JSON.stringify(patch),
        ...(replacePaths.length && { replacePaths }), note: "Sync Orion models from the signed-in Codex CLI." });
      console.info("[orion-models] Updated CLI models:", rows.map(m => m.slug).join(", "));
    }
    confirmed = rows.map(m => "openai/" + m.slug);
  }
  function refresh() {
    if (!gateway.connected || pending) return;
    pending = sync().catch(err => {
      console.warn("[orion-models] Keeping previous catalog:", String(err.message).split("\n")[0]);
    }).finally(() => { pending = undefined; });
  }
  gateway.on("status", status => { if (status.connected) refresh(); });
  setInterval(refresh, intervalMs).unref();
  refresh();
  return async preferred => {
    if (!preferred.startsWith("openai/")) return preferred;
    await pending;
    const enabled = confirmed ?? Object.keys((await gateway.request("config.get", {})).config?.agents?.defaults?.models ?? {}).filter(id => id.startsWith("openai/"));
    if (!enabled.length) throw new Error("No OpenAI models available for the CV editor");
    return enabled.includes(preferred) ? preferred : enabled[0];
  };
}
