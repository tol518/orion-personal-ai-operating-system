import https from "node:https";
import { lookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";

export function listingUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error("Enter a valid HTTPS job link."); }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") || url.hostname.startsWith("["))
    throw new Error("Use a public HTTPS job link.");
  return url;
}

async function readPage(url) {
  const { address } = await lookup(url.hostname, { family: 4 });
  if (ipaddr.parse(address).range() !== "unicast") throw new Error("The listing must be on a public website.");
  return new Promise((resolve, reject) => {
    // Connect to the checked address while keeping the hostname for TLS verification.
    const request = https.get(url, { agent: false, family: 4, lookup: (_host, _opts, cb) => cb(null, address, 4),
      signal: AbortSignal.timeout(10000), headers: { Accept: "text/html,text/plain", "User-Agent": "Orion job reader" } }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.destroy(); return resolve({ redirect: res.headers.location });
      }
      if (res.statusCode !== 200 || !/^text\/(html|plain)/i.test(res.headers["content-type"] ?? "")) {
        res.destroy(); return reject(new Error("The job site could not be read. Paste the job details instead."));
      }
      const chunks = [];
      let bytes = 0;
      res.on("error", reject);
      res.on("data", chunk => {
        bytes += chunk.length;
        if (bytes > 2_000_000) res.destroy(new Error("The listing is too large. Paste the job details instead."));
        else chunks.push(chunk);
      });
      res.on("end", () => resolve({ html: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
  });
}

export function listingText(html) {
  return html.replace(/<(script|style|noscript|svg|nav|footer)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&(nbsp|amp|quot|lt|gt|#39);/gi, (_, key) => ({ nbsp:" ", amp:"&", quot:'"', lt:"<", gt:">", "#39":"'" })[key.toLowerCase()])
    .replace(/\s+/g, " ").trim().slice(0, 24000);
}

export async function readListing(value, read = readPage) {
  let url = listingUrl(value);
  for (let hop = 0; hop < 5; hop++) {
    const page = await read(url);
    if (!page.redirect) {
      const text = listingText(page.html);
      if (text.length < 60) throw new Error("The job site did not provide readable details. Paste the job description.");
      return text;
    }
    url = listingUrl(new URL(page.redirect, url).href);
  }
  throw new Error("The job link redirected too many times. Paste the description.");
}
