import { Type } from "typebox";
import { buildJsonPluginConfigSchema, definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import {
  createFilesClient,
  DEFAULT_SERVICE_URL,
  listDevices,
  listFolder,
  READ_LIMIT,
  readFile,
  saveFile,
  TOOL_NAMES,
  toolError,
  toolResult,
} from "./client.js";

const ConfigSchema = Type.Object(
  {
    serviceUrl: Type.Optional(Type.String({ format: "uri", default: DEFAULT_SERVICE_URL })),
    serviceToken: Type.Optional(Type.String({ minLength: 64, pattern: "^[A-Fa-f0-9]{64,}$" })),
    requestTimeoutMs: Type.Optional(Type.Integer({ minimum: 1000, maximum: 600000, default: 30000 })),
  },
  { additionalProperties: false },
);

const Device = Type.Optional(
  Type.String({ maxLength: 200, description: 'A device id from orion_files_devices. Defaults to "local", the Orion server.' }),
);
const Root = Type.String({ pattern: "^[a-zA-Z0-9_-]{1,64}$", description: "A shared folder id from orion_files_list." });
const Path = Type.String({ maxLength: 2048, description: 'A path inside the shared folder, with "/" between names. "" is the folder itself.' });

const ABOUT =
  "Orion Files: the folders the user shares through Orion's Files view, on the Orion server and on paired computers, " +
  "plus Dropped files (files the user sent to Orion). Shared folders are read-only.";

export default definePluginEntry({
  id: "orion-files",
  name: "Orion Files",
  description: "Browse, read, and save files through Orion's Files view.",
  configSchema: buildJsonPluginConfigSchema(ConfigSchema),
  register(api) {
    api.registerTool(
      (context) => {
        const config = api.pluginConfig ?? {};
        const serviceToken = config.serviceToken ?? process.env.ORION_AGENT_FILES_TOKEN;
        if (!context.agentId || !serviceToken) return null;
        const client = createFilesClient({
          serviceUrl: config.serviceUrl ?? process.env.ORION_AGENT_FILES_URL ?? DEFAULT_SERVICE_URL,
          serviceToken,
          agentId: context.agentId,
          timeoutMs: config.requestTimeoutMs ?? 30_000,
        });
        return [
          tool(
            "orion_files_devices",
            `${ABOUT} Lists the devices whose folders can be browsed and whether each is available now.`,
            Type.Object({}),
            (_params, signal) => listDevices(client, signal),
          ),
          tool(
            "orion_files_list",
            `${ABOUT} Without root, lists a device's shared folders (Dropped files is on "local"). With root, lists one ` +
              "page of up to 100 entries in that folder; pass nextOffset as offset for the next page. .env files are listed; other hidden files are not.",
            Type.Object({
              device: Device,
              root: Type.Optional(Root),
              path: Type.Optional(Path),
              offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 5000 })),
            }),
            (params, signal) => listFolder(client, params, signal),
          ),
          tool(
            "orion_files_read",
            `${ABOUT} Reads a file, ${READ_LIMIT / 1024} KiB at most per call; continue from nextOffset for more. Binary files need encoding "base64".`,
            Type.Object({
              device: Device,
              root: Root,
              path: Path,
              offset: Type.Optional(Type.Integer({ minimum: 0 })),
              maxBytes: Type.Optional(Type.Integer({ minimum: 1, maximum: READ_LIMIT })),
              encoding: Type.Optional(Type.Union([Type.Literal("text"), Type.Literal("base64")])),
            }),
            (params, signal) => readFile(client, params, signal),
          ),
          tool(
            "orion_files_save",
            `${ABOUT} Saves a file into Dropped files on the Orion server, where the user can open and download it from any device. ` +
              'Folders in the path are created; an existing file is never replaced (a repeat becomes "name (2)"). Up to 10 MB.',
            Type.Object({
              path: Type.String({ minLength: 1, maxLength: 2048, description: "Where to save inside Dropped files, such as reports/summary.md" }),
              content: Type.String({ description: "The file's contents: text, or base64 with encoding \"base64\"." }),
              encoding: Type.Optional(Type.Union([Type.Literal("utf8"), Type.Literal("base64")])),
            }),
            (params, signal) => saveFile(client, params, signal),
          ),
        ];
      },
      { names: TOOL_NAMES },
    );
  },
});

function tool(name, description, parameters, run) {
  return {
    name,
    label: name.replaceAll("_", " "),
    description,
    parameters,
    async execute(_toolCallId, params, signal) {
      try {
        return toolResult(await run(params ?? {}, signal));
      } catch (error) {
        return toolError(error);
      }
    },
  };
}
