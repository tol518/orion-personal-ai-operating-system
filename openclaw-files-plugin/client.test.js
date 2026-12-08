import assert from "node:assert/strict";
import test from "node:test";
import { createFilesClient, readFile, saveFile, SAVE_LIMIT, toolError, toolResult } from "./client.js";

const TOKEN = "c".repeat(64);

function fake(routes) {
  const seen = [];
  const fetch = async (url, init) => {
    seen.push({ url: new URL(url), init });
    const answer = routes(new URL(url), init);
    return answer instanceof Response ? answer : Response.json(answer);
  };
  return { seen, client: createFilesClient({ serviceToken: TOKEN, agentId: "main", fetch }) };
}

test("the client talks only to a local Orion with a generated token and a known agent", () => {
  const make = (options) => () => createFilesClient({ serviceToken: TOKEN, agentId: "main", ...options });
  assert.throws(make({ serviceUrl: "https://files.example.com/api/v1/agent/files" }), /local host/);
  assert.throws(make({ serviceUrl: "ftp://127.0.0.1/files" }), /HTTP/);
  assert.throws(make({ serviceUrl: "http://user:pass@127.0.0.1/files" }), /credentials/);
  assert.throws(make({ serviceToken: "short" }), /hexadecimal/);
  assert.throws(make({ agentId: "" }), /agent ID/);
  assert.doesNotThrow(make({ serviceUrl: "http://host.docker.internal:4820/api/v1/agent/files" }));
});

test("reads send the token, the agent and a bounded range, and keep binary out of the reply", async () => {
  const { client, seen } = fake((url) =>
    url.pathname.endsWith("/stat")
      ? { ok: true, name: "photo.png", sizeBytes: 300_000, mimeType: "image/png", revision: "r1" }
      : new Response(Buffer.from([137, 80, 78, 71, 0, 1]), { status: 206 }),
  );
  const result = await readFile(client, { root: "docs", path: "photo.png", maxBytes: 1_000_000 });
  assert.equal(result.binary, true);
  assert.equal(result.base64, undefined);
  const content = seen[1];
  assert.equal(content.url.pathname, "/api/v1/agent/files/local/content");
  assert.equal(content.url.searchParams.get("revision"), "r1");
  assert.equal(content.init.headers.Range, "bytes=0-262143", "one read is capped at 256 KiB");
  assert.equal(content.init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(content.init.headers["X-Orion-Agent"], "main");
  assert.equal(result.nextOffset, 6);
});

test("saving refuses oversize content before anything is sent", async () => {
  const { client, seen } = fake(() => ({ ok: true }));
  await assert.rejects(saveFile(client, { path: "big.bin", content: "x".repeat(SAVE_LIMIT + 1) }), /10 MB/);
  await assert.rejects(saveFile(client, { path: " ", content: "x" }), /Name the file/);
  assert.equal(seen.length, 0);
});

test("server refusals become tool errors with the server's reason", async () => {
  const { client } = fake(() => Response.json({ ok: false, error: "Only visible files inside shared folders are available." }, { status: 403 }));
  const error = await readFile(client, { root: "docs", path: ".git/config" }).catch((cause) => cause);
  const reply = toolError(error);
  assert.equal(reply.isError, true);
  assert.match(reply.content[0].text, /Only visible files/);
  const text = toolResult({ name: "a.txt", text: "hello" });
  assert.match(text.content[0].text, /---\nhello$/);
  assert.deepEqual(text.details, { name: "a.txt" });
});
