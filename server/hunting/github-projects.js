// The credential is sent only to GitHub's hosted, read-only MCP endpoint.
const endpoint = "https://api.githubcopilot.com/mcp/";
export async function githubProjects({ token = process.env.GITHUB_MCP_TOKEN, fetchImpl = fetch } = {}) {
  if (!token) throw new Error("Set GITHUB_MCP_TOKEN on the Orion server to connect your GitHub projects.");
  let sequence = 0;
  const headers = {
    Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream",
    "Content-Type": "application/json", "X-MCP-Readonly": "true", "X-MCP-Tools": "get_me,search_repositories",
  };
  async function rpc(method, params, notify = false) {
    const id = notify ? undefined : ++sequence;
    const res = await fetchImpl(endpoint, {
      method: "POST", redirect: "error", headers, signal: AbortSignal.timeout(25000),
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    if (!res.ok) throw new Error(`GitHub MCP returned HTTP ${res.status}. Check the server token and repository access.`);
    if (method === "initialize" && res.headers.get("mcp-session-id")) headers["Mcp-Session-Id"] = res.headers.get("mcp-session-id");
    if (notify) { await res.body?.cancel(); return; }
    let reply;
    if (res.headers.get("content-type")?.includes("text/event-stream")) {
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      try {
        while (!reply) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          if (buffer.length > 4_000_000) throw new Error("GitHub MCP response was too large.");
          const events = buffer.split(/\r?\n\r?\n/);
          buffer = events.pop();
          for (const event of events) {
            const data = event.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
            if (data) { const packet = JSON.parse(data); if (packet.id === id) reply = packet; }
          }
        }
      } finally { await reader.cancel(); }
    } else reply = await res.json();
    if (reply?.id !== id || reply.error || !reply.result) throw new Error(`GitHub MCP could not complete ${method}.`);
    return reply.result;
  }
  async function tool(name, args) {
    const result = await rpc("tools/call", { name, arguments: args });
    if (result.isError) throw new Error(`GitHub MCP could not read ${name}. Check repository access.`);
    if (result.structuredContent) return result.structuredContent;
    return JSON.parse(result.content.find(item => item.type === "text").text);
  }
  try {
    const init = await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "orion-cv", version: "1" } });
    headers["MCP-Protocol-Version"] = init.protocolVersion;
    await rpc("notifications/initialized", {}, true);
    const me = await tool("get_me", {});
    if (!/^[a-z\d-]{1,39}$/i.test(me.login ?? "")) throw new Error("GitHub MCP did not return an account login.");
    const projects = [];
    for (let page = 1; page <= 5; page++) {
      const result = await tool("search_repositories", { query: `user:${me.login} fork:false archived:false`, perPage: 50, page, minimal_output: false });
      if (!Array.isArray(result.items)) throw new Error("GitHub MCP returned an unreadable repository list.");
      for (const repo of result.items) {
        const fullName = repo.full_name ?? repo.fullName;
        if (!fullName || fullName.split("/")[0].toLowerCase() !== me.login.toLowerCase() || repo.fork || repo.archived) continue;
        projects.push({ name: fullName, private: repo.private === true || repo.visibility === "private", url: `https://github.com/${fullName}`, description: String(repo.description ?? "").slice(0, 700),
          language: repo.language ?? null, topics: (repo.topics ?? []).slice(0, 15) });
      }
      if (result.items.length < 50 || page * 50 >= result.total_count) break;
    }
    return projects;
  } finally {
    if (headers["Mcp-Session-Id"]) await fetchImpl(endpoint, { method: "DELETE", headers, redirect: "error", signal: AbortSignal.timeout(3000) }).catch(() => {});
  }
}
