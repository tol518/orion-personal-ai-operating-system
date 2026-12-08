// Orion Files for agents: the plugin's whole behaviour, kept free of the OpenClaw runtime so it
// can be tested on its own. index.js only registers these as tools.

export const TOOL_NAMES = ["orion_files_devices", "orion_files_list", "orion_files_read", "orion_files_save"];
export const DEFAULT_SERVICE_URL = "http://127.0.0.1:4820/api/v1/agent/files";
/** Most bytes one read returns; read on from `nextOffset` for more. */
export const READ_LIMIT = 256 * 1024;
export const DEFAULT_READ_BYTES = 64 * 1024;
/** Largest file an agent may save into Dropped files in one call. */
export const SAVE_LIMIT = 10 * 1024 * 1024;

const LOCAL_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost", "host.docker.internal"]);

/** A client for the Orion server's agent Files API. Refuses anything but a local Orion address. */
export function createFilesClient({ serviceUrl = DEFAULT_SERVICE_URL, serviceToken, agentId, timeoutMs = 30_000, fetch = globalThis.fetch }) {
  const base = String(serviceUrl).replace(/\/+$/, "");
  const parsed = new URL(base);
  if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("Orion Files serviceUrl must be HTTP(S)");
  if (!LOCAL_HOSTS.has(parsed.hostname)) throw new Error("Orion Files serviceUrl must use a local host");
  if (parsed.username || parsed.password) throw new Error("Orion Files serviceUrl must not contain credentials");
  if (!/^[a-f0-9]{64,}$/i.test(serviceToken ?? "")) throw new Error("Orion Files serviceToken must be a generated hexadecimal secret");
  if (!agentId) throw new Error("Orion Files tools require a trusted OpenClaw agent ID");

  async function call(route, { method = "GET", headers = {}, body, signal } = {}) {
    const timeout = AbortSignal.timeout(timeoutMs);
    return fetch(`${base}${route}`, {
      method,
      body,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { Authorization: `Bearer ${serviceToken}`, "X-Orion-Agent": agentId, ...headers },
    });
  }
  async function failure(response) {
    const payload = await response.json().catch(() => null);
    return new Error(payload?.error ?? `Orion Files request failed (${response.status})`);
  }
  async function json(route, init) {
    const response = await call(route, init);
    if (!response.ok) throw await failure(response);
    const payload = await response.json();
    if (payload?.ok !== true) throw new Error(payload?.error ?? "Orion Files answered without a result");
    return payload;
  }
  return { call, json, failure };
}

const query = (params) =>
  new URLSearchParams(Object.entries(params).filter(([, value]) => value !== undefined && value !== "")).toString();
const at = (device) => encodeURIComponent(device || "local");

export async function listDevices(client, signal) {
  const { devices, gatewayUnavailable } = await client.json("/devices", { signal });
  return {
    devices: devices.map(({ id, name, platform, connected, available, local }) => ({
      id,
      name,
      platform,
      connected,
      available,
      local: Boolean(local),
    })),
    ...(gatewayUnavailable ? { gatewayUnavailable: true } : {}),
  };
}

/** A device's shared folders when no root is given, otherwise one page of a folder. */
export async function listFolder(client, { device = "local", root, path = "", offset } = {}, signal) {
  if (!root) {
    const { roots } = await client.json(`/${at(device)}/roots`, { signal });
    return { device, roots };
  }
  const listing = await client.json(`/${at(device)}/list?${query({ root, path, offset })}`, { signal });
  return {
    device,
    root,
    path: listing.path,
    entries: listing.entries.map(({ name, kind, sizeBytes, modifiedAt }) => ({ name, kind, sizeBytes, modifiedAt })),
    nextOffset: listing.nextOffset,
    ...(listing.scanTruncated ? { scanTruncated: true } : {}),
  };
}

/**
 * Up to READ_LIMIT bytes of one file from `offset`. Text comes back as text; a binary file comes
 * back as base64 only when asked for, so an image cannot flood the conversation by accident.
 */
export async function readFile(client, { device = "local", root, path, offset = 0, maxBytes = DEFAULT_READ_BYTES, encoding = "text" }, signal) {
  const info = await client.json(`/${at(device)}/stat?${query({ root, path })}`, { signal });
  const limit = Math.min(Math.max(1, Math.floor(maxBytes)), READ_LIMIT);
  const start = Math.max(0, Math.floor(offset));
  const about = { device, root, path, name: info.name, sizeBytes: info.sizeBytes, mimeType: info.mimeType, modifiedAt: info.modifiedAt, offset: start };
  if (start >= info.sizeBytes) return { ...about, bytesRead: 0, nextOffset: null, text: "" };
  const end = Math.min(info.sizeBytes, start + limit) - 1;
  const response = await client.call(`/${at(device)}/content?${query({ root, path, revision: info.revision })}`, {
    headers: { Range: `bytes=${start}-${end}` },
    signal,
  });
  if (!response.ok) throw await client.failure(response);
  const bytes = Buffer.from(await response.arrayBuffer());
  const read = { ...about, bytesRead: bytes.length, nextOffset: start + bytes.length < info.sizeBytes ? start + bytes.length : null };
  if (encoding === "base64") return { ...read, base64: bytes.toString("base64") };
  if (bytes.includes(0)) return { ...read, binary: true, note: "This is a binary file. Read it again with encoding \"base64\" for its bytes." };
  return { ...read, text: new TextDecoder("utf-8").decode(bytes) };
}

/** Saves one file into Dropped files on the Orion server. Never replaces: a repeat gets " (2)". */
export async function saveFile(client, { path, content, encoding = "utf8" }, signal) {
  if (typeof path !== "string" || !path.trim()) throw new Error("Name the file to save, such as reports/summary.md");
  const body = Buffer.from(String(content ?? ""), encoding === "base64" ? "base64" : "utf8");
  if (body.length > SAVE_LIMIT) throw new Error(`Agents can save files up to ${SAVE_LIMIT / 1024 / 1024} MB.`);
  const saved = await client.json(`/local/drops?${query({ path: path.trim() })}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body,
    signal,
  });
  return { device: "local", root: saved.rootId, path: saved.path, name: saved.name, sizeBytes: saved.sizeBytes };
}

/** What the model sees: file text as itself, everything else as JSON. */
export function toolResult(result) {
  if (typeof result?.text === "string") {
    const { text, ...about } = result;
    return { content: [{ type: "text", text: `${JSON.stringify(about)}\n---\n${text}` }], details: about };
  }
  return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: result };
}

export function toolError(error) {
  return {
    content: [{ type: "text", text: `Orion Files error: ${error?.message ?? error}` }],
    details: { error: String(error?.message ?? error) },
    isError: true,
  };
}
