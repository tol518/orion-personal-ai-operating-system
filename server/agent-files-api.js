import { createHash, timingSafeEqual } from "node:crypto";
import express from "express";
import { createDeviceFilesApi } from "./device-files-api.js";

const digest = (value) => createHash("sha256").update(value).digest();

/** The agents' Files credential: a generated hexadecimal secret, or null when agent access is off. */
export function parseAgentFilesToken(value = "") {
  const token = String(value).trim();
  if (!token) return null;
  if (!/^[a-f0-9]{64,}$/i.test(token))
    throw new Error("ORION_AGENT_FILES_TOKEN must be a generated hexadecimal secret of at least 64 characters.");
  return token;
}

/**
 * Files for Orion's agents: the same shared folders, previews and Dropped files the dashboard
 * sees, through the same router and read helpers. It sits in front of the browser gate because
 * the gateway's tool plugin has no browser session; it accepts only the configured token.
 * Agents can save into Dropped files but never remove anything there, and with no token
 * configured every request is refused.
 */
export function createAgentFilesApi({ files, token, log = console.log }) {
  const expected = token ? digest(token) : null;
  const router = express.Router();
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!expected) {
      res.status(503).json({ ok: false, error: "Agent file access is off. Set ORION_AGENT_FILES_TOKEN on the Orion server." });
      return;
    }
    const offered = /^Bearer (\S+)$/.exec(req.get("authorization") ?? "")?.[1] ?? "";
    if (!timingSafeEqual(digest(offered), expected)) {
      res.status(401).json({ ok: false, error: "Agent file access needs the configured token." });
      return;
    }
    if (req.method === "DELETE") {
      res.status(403).json({ ok: false, error: "Agents can add to Dropped files but cannot remove anything." });
      return;
    }
    const agent = req.get("x-orion-agent") ?? "";
    req.orionAgent = /^[A-Za-z0-9_.:-]{1,64}$/.test(agent) ? agent : "unknown";
    next();
  });
  // Like the desktop audit: who did what and how it ended, never a file name or path.
  const audit = (req, action, outcome) => log(`[jarvis-bff] agent ${req.orionAgent} ${action} ${outcome}`);
  router.use(createDeviceFilesApi({ files, audit }));
  return router;
}
