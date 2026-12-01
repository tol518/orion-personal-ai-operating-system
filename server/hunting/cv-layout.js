import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export async function documentLayout(format, source, edits) {
  if (format === "txt" || format === "md") {
    const lines = source.toString("utf8").split("\n");
    if (!edits) return { slots: lines.flatMap((text, i) => text.trim() ? [{ id: String(i), text }] : []) };
    for (const [id, value] of Object.entries(edits)) {
      const prefix = lines[id].match(/^\s*(?:[-*•]\s+|#+\s+|\d+[.)]\s+)?/u)[0];
      lines[id] = prefix + (value.startsWith(prefix) ? value.slice(prefix.length) : value).trimStart();
    }
    return { file: Buffer.from(lines.join("\n")).toString("base64") };
  }
  const bundled = fileURLToPath(new URL("../data/cv-layout-venv/bin/python", import.meta.url));
  const command = process.env.ORION_CV_PYTHON || (existsSync(bundled) ? bundled : "python3");
  const child = spawn(command, [fileURLToPath(new URL("./cv-layout.py", import.meta.url))], {
    stdio: ["pipe", "pipe", "ignore"], timeout: 30000,
  });
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    child.on("error", () => reject(new Error("The Orion CV layout interpreter is unavailable.")));
    child.stdin.on("error", () => {}); // Process exit reports worker failures.
    child.stdout.on("data", chunk => {
      bytes += chunk.length;
      if (bytes > 24_000_000) { child.kill(); return; }
      chunks.push(chunk);
    });
    child.on("close", code => {
      try {
        if (code !== 0) throw new Error("The CV layout worker could not finish.");
        const result = JSON.parse(Buffer.concat(chunks).toString());
        if (result.error) throw new Error(result.error);
        resolve(result);
      } catch (error) { reject(error); }
    });
    child.stdin.end(JSON.stringify({ format, source: source.toString("base64"), edits }));
  });
}
