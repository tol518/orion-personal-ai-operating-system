import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import { createAgentFilesApi, parseAgentFilesToken } from "./agent-files-api.js";
import { createBrowserAuth } from "./browser-auth.js";
import { DeviceFiles } from "./device-files.js";
import { DROP_ROOT_ID, FileDrops } from "./file-drops.js";

const TOKEN = "a".repeat(64);

async function serve(t, token = TOKEN) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "orion-agent-files-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const shared = path.join(root, "shared");
  await fs.mkdir(path.join(shared, "app"), { recursive: true });
  await fs.writeFile(path.join(shared, "app", ".env"), "API_URL=https://example.test\n");
  await fs.writeFile(path.join(shared, "app", "notes.md"), "# Notes\n");
  const files = new DeviceFiles({
    gateway: { request: async () => ({ nodes: [] }) },
    roots: { local: [{ id: "docs", label: "Documents", path: shared }] },
    drops: new FileDrops({ directory: path.join(root, "dropped"), maxBytes: 1_000_000 }),
  });
  const logged = [];
  const auth = createBrowserAuth({ password: "test-dashboard-password", port: 4820 });
  const app = express();
  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  auth.mountRoutes(app);
  app.use("/api/v1/agent/files", createAgentFilesApi({ files, token, log: (line) => logged.push(line) }));
  app.use("/api", auth.gate);
  assert.deepEqual(auth.inspectGateOrder(app), [], "the agent router is a recognised self-authenticating mount");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1/agent/files`;
  const call = (route, init = {}, credential = token) =>
    fetch(`${base}${route}`, {
      ...init,
      headers: { Authorization: `Bearer ${credential}`, "X-Orion-Agent": "main", ...init.headers },
    });
  return { call, base, logged, root };
}

test("the agent token is a generated secret or absent", () => {
  assert.equal(parseAgentFilesToken(""), null);
  assert.equal(parseAgentFilesToken(` ${TOKEN} `), TOKEN);
  assert.throws(() => parseAgentFilesToken("password123"), /ORION_AGENT_FILES_TOKEN/);
});

test("agents browse and read shared folders, .env files included, with the configured token only", async (t) => {
  const { call, base, logged } = await serve(t);
  assert.equal((await fetch(`${base}/devices`)).status, 401);
  assert.equal((await call("/devices", {}, "b".repeat(64))).status, 401);
  const devices = await (await call("/devices")).json();
  assert.equal(devices.devices[0].id, "local");
  const roots = await (await call("/local/roots")).json();
  assert.deepEqual(roots.roots.map((root) => root.id), ["docs", DROP_ROOT_ID]);
  const listing = await (await call("/local/list?root=docs&path=app")).json();
  assert.deepEqual(listing.entries.map((entry) => entry.name), [".env", "notes.md"]);
  const settings = await call("/local/content?root=docs&path=app/.env&preview=1");
  assert.equal(await settings.text(), "API_URL=https://example.test\n");
  assert.ok(logged.length > 0);
  for (const line of logged) {
    assert.match(line, /agent main files\.\w+ completed/);
    assert.ok(!line.includes(".env") && !line.includes("notes"), "the log names the action, not the file");
  }
});

test("agents can save into Dropped files but never remove or overwrite anything", async (t) => {
  const { call, root } = await serve(t);
  const save = (name, body) =>
    call(`/local/drops?path=${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body,
    });
  const saved = await save("report.md", "# Report");
  assert.equal(saved.status, 201);
  assert.equal((await saved.json()).path, "report.md");
  assert.equal((await (await save("report.md", "# Again")).json()).name, "report (2).md");
  assert.equal((await call("/local/drops?path=report.md", { method: "DELETE" })).status, 403);
  assert.equal(await fs.readFile(path.join(root, "dropped", "report.md"), "utf8"), "# Report");
  assert.equal((await save("../escape.txt", "x")).status, 400);
});

test("with no token configured, agent file access is closed", async (t) => {
  const { call } = await serve(t, null);
  const refused = await call("/devices");
  assert.equal(refused.status, 503);
  assert.match((await refused.json()).error, /ORION_AGENT_FILES_TOKEN/);
});

test("the orion-files plugin client browses, reads .env files and saves through this router", async (t) => {
  const { base } = await serve(t);
  const { createFilesClient, listDevices, listFolder, readFile, saveFile } = await import("../openclaw-files-plugin/client.js");
  const client = createFilesClient({ serviceUrl: base, serviceToken: TOKEN, agentId: "codex" });
  assert.equal((await listDevices(client)).devices[0].id, "local");
  assert.deepEqual((await listFolder(client, {})).roots.map((root) => root.id), ["docs", DROP_ROOT_ID]);
  const folder = await listFolder(client, { root: "docs", path: "app" });
  assert.deepEqual(folder.entries.map((entry) => entry.name), [".env", "notes.md"]);
  const settings = await readFile(client, { root: "docs", path: "app/.env" });
  assert.equal(settings.text, "API_URL=https://example.test\n");
  assert.equal(settings.nextOffset, null);
  const part = await readFile(client, { root: "docs", path: "app/.env", offset: 4, maxBytes: 3 });
  assert.deepEqual([part.text, part.nextOffset], ["URL", 7]);
  const saved = await saveFile(client, { path: "codex/summary.md", content: "# Summary" });
  assert.deepEqual(saved, { device: "local", root: DROP_ROOT_ID, path: "codex/summary.md", name: "summary.md", sizeBytes: 9 });
  assert.equal((await readFile(client, { root: DROP_ROOT_ID, path: "codex/summary.md" })).text, "# Summary");
  await assert.rejects(readFile(client, { root: "docs", path: "../outside.txt" }), /visible files|valid path|available/);
});
