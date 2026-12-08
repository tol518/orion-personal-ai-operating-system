# Files Across Devices

The **Files** view is available in the web dashboard and native Mac app. It browses the Orion
server and paired OpenClaw computers, previews supported files, and downloads originals. Shared
folders are read-only. The one write is **Dropped files**: copies of files and folders you choose
to send to the Orion server from the Mac app or web dashboard. There is no rename, background
synchronization, or agent execution, and nothing is deleted except a dropped copy you remove.

## Connect a computer

The Orion server appears even when no execution nodes are paired. Other computers must be
paired OpenClaw Node hosts running macOS or Linux, connected to the gateway, advertise `system.run`,
and have `node` and Python 3.8+ available. macOS uses `/usr/bin/python3`; Linux uses `python3`
on the host's executable search path. Python must support descriptor-relative opens, non-following
stat, descriptor directory scans, and positioned reads. Missing capabilities fail closed. Existing
node execution policy still applies; Orion does not approve commands or weaken that policy
automatically.

A Node host inside WSL shares its Windows folders through a separate Windows helper, run with
Python 3.8+ **for Windows**. The worker uses `python.exe` from the Node host's `PATH` when WSL
added the Windows path to it; a Node host started by systemd has no Windows path, so the worker
asks Windows for its Python through `cmd.exe` on the drive WSL mounted as `C:`. Linux paths inside
WSL, such as the Linux home, stay with the POSIX helper. A native
Windows Node host (not WSL) remains unsupported until the launcher is tested end to end there.

WSL's mounted Windows drives (`/mnt/c`, filesystem type `9p`) do not keep a held directory
descriptor pinned: the Windows side resolves it again by pathname. Renaming a held folder and
planting a Windows junction at its old name redirects the next descriptor-relative open to the
junction's target. This was reproduced deterministically on WSL2. The POSIX helper therefore refuses
any descriptor on a `9p`, `drvfs`, `cifs`, or `smb3` mount, checked per descriptor through
`/proc/self/fdinfo`. Configure Windows folders by their Windows path (`C:\...`), never as
`/mnt/c/...`.

Pairing Orion.app to the server makes the Mac a client. To share that Mac's own folders back
through Orion, also connect an OpenClaw Node host on it. A remote desktop address alone does
not provide file access. macOS may separately require permission to read Desktop, Documents,
Downloads, or removable volumes in the process hosting the server or Node host.

If roots and metadata work but a preview or download times out, inspect **System Settings >
Privacy & Security > Files and Folders on the device owning those files**. Approve only the
folders intended for sharing for the responsible server or Node-host process (often `node`).
A background service can be unable to complete the permission prompt. The helper stops after
15 seconds instead of waiting indefinitely; restart the owning service after approval and retry.
Or configure an explicit shared directory outside protected Desktop/Documents/Downloads folders.
Orion never grants OS privacy permission, edits the privacy database, or disables this gate.

## Shared folders

By default, each host user's whole **Home** folder is available to authenticated Orion clients,
followed by shortcuts to the existing Desktop, Documents, Downloads, Pictures, Music, and Movies
(macOS) or Videos (Linux, Windows) folders. On WSL, the defaults are the Windows user's profile and
its known folders (following OneDrive folder redirection), plus **Linux home** for the WSL user.

Files does not expose a whole drive, hidden files, or links. Hidden means a leading dot
everywhere, the hidden flag on macOS (so `~/Library` is not shared), and the hidden or system
attribute on Windows (so `AppData` and `NTUSER.DAT` are not shared). The one exception is a
project's settings file: a regular file named `.env` or `.env.<anything>` (`.env.local`,
`.env.production`, and the `.env (2)` copies Files makes) is listed, previewed as text, and
downloadable. A folder with such a name, such as a Python virtualenv called `.env`, stays hidden,
as do `.envrc`, `.git`, `.ssh`, and every other dot-name.

Orion's own settings files never appear, though: `.env` files in the server folder, its install
folder, and that folder's direct subfolders (so backups such as `server.backup.<date>` are covered)
hold the gateway token and dashboard password. They are matched by device and inode on every
request, so a hard link to one inside a shared folder is refused too, and a file an editor saves
by replacing it stays protected. A copy made elsewhere is a different file and is shared like any
other `.env`; keep such copies out of shared folders. Symbolic links, Windows
junctions, and mount points are refused, including in configured roots and their ancestors:
configure the actual directory path, not an alias. Linked default folders are omitted rather than
followed. Everything else under Home is visible to anyone who can sign in to Orion, including
project folders and app data stored outside hidden folders.

To replace the defaults, set `ORION_FILE_ROOTS_JSON` **only in the server's private environment**.
It maps `local` and gateway node IDs to arrays of `{id, label, path}`. Paths are resolved on the
device that owns them; they are never returned to the client. An empty array disables sharing
for that device. Devices absent from this object keep the defaults.

Sanitized example:

```dotenv
ORION_FILE_ROOTS_JSON={"local":[{"id":"shared","label":"Shared","path":"/Users/example/Shared"}],"node-example":[{"id":"work","label":"Work","path":"/home/example/Shared"}],"node-wsl-example":[{"id":"docs","label":"Documents","path":"C:\\Users\\example\\Documents"},{"id":"linux","label":"Linux","path":"/home/example"}]}
```

Keep real root paths and node IDs out of Git. Use this setting for actual canonical folder paths,
network mounts, or a smaller set of folders. Restart the BFF after changing it. Invalid root
configuration fails startup rather than silently enabling a different share.

## Dropped files

Send selected files and folders from any client to the Orion server: drag them onto the Files
view in the Mac app or web dashboard, or use **Send Files to Orion** in the Mac app (files or
folders) or **Send files** and **Send a folder** in the web dashboard. Only what you choose is
copied, and nothing else on the sending computer becomes visible. Files then appears open at
**Dropped files**, listed last among the Orion server's folders, where every client can preview
and download them. Removing a file or folder deletes the server's copy only; the original stays
where it was.

A folder keeps its structure, including empty subfolders (the web folder picker cannot see empty
ones; dragging can). Its `.env` files go with it; other hidden files and folders inside it (`.git`,
`.DS_Store`, a virtualenv folder named `.env`) stay on the sending computer, and the Mac app never follows a link inside a folder, since it could point
anywhere on the Mac. Dropping a folder whose name is already taken creates `Photos (2)` instead of
mixing the two. One drop may carry at most 5,000 files, checked before anything is sent; folders
can be up to 32 levels deep.

Each file is streamed to a hidden temporary name in the drop folder and then given its own name,
never replacing an existing file (a repeat becomes `name (2).ext`). Every level of a dropped
folder must be a real folder inside the drop folder: a link planted there is refused, never
followed, for uploads and removals alike. A name starting with a dot is
refused because Files would hide it, except a settings file name for a file (never for a folder), and characters the reader refuses (`/`, `\`, `:`, control
characters) become dashes. Files are stored with owner-only permissions and are read back
through the same hardened helper as every other shared folder. Uploads require the dashboard
session or a desktop token, and the desktop audit records the action without the file name.

The folder defaults to `server/data/dropped-files`, which Git ignores. Set `ORION_DROP_DIR` to
keep it elsewhere and `ORION_DROP_MAX_MB` to change the per-file limit (2048 MB by default).
Interrupted uploads leave nothing behind, and leftovers from a restart are cleared at startup.

## Files for agents

Orion's agents use Files through the `orion-files` OpenClaw plugin in `openclaw-files-plugin/`:
`orion_files_devices`, `orion_files_list`, `orion_files_read`, and `orion_files_save`. They see
exactly what a signed-in person sees, `.env` files included and Orion's own excluded, through the
same router, read helpers, and limits. Reads return at most 256 KiB per call, as text, or as base64
only when asked. Saving writes into Dropped files only, never replaces a file, and is capped at
10 MB per call. Agents cannot remove dropped files.

The plugin calls `/api/v1/agent/files`, which sits in front of the browser session gate like the
native and node routers and accepts only `ORION_AGENT_FILES_TOKEN`. With no token configured it
answers 503 to everything. The plugin only talks to a loopback or `host.docker.internal` address.
The BFF logs each call as `agent <id> <action> <outcome>`, never with a file name or path. Setup is
in the README under "Files for agents".

## Browse, preview, download

- Select a computer, then a shared folder. The web view has clickable breadcrumbs; the Mac app
  opens folders on double-click and includes an Up action.
- Listings show folders first, 100 entries per page, with a filter for the current page. A scan
  stops at 5,000 visible entries and says so; browse a subfolder to narrow it.
- Text, code, Markdown, HTML, and SVG preview as inert text, bounded to the first 256 KiB. The
  download contains the complete original. Raster images, PDF, and supported audio/video have
  browser previews; playback depends on browser codec support.
- The Mac app downloads a preview to a private temporary directory and opens Quick Look. Text
  previews receive a `.txt` extension so scripts and markup cannot become active content.
  Preview files are removed when closed, cancelled, or when leaving Files. Media previews may
  need to finish downloading before Quick Look opens.
- Download uses the browser's download handling or the Mac's Save dialog. The native app
  streams to a temporary file before replacing the user-selected destination. It never opens a
  downloaded executable automatically.

## Transport and access boundary

Both clients use one `DeviceFiles` service and the same read-only worker. Browser routes live
under `/api/files` after the dashboard session gate. Native routes live under
`/api/v1/desktop/files` after desktop bearer-token verification. Clients receive no gateway
credentials and cannot supply shell code or an arbitrary absolute path.

For remote hosts, Orion runs its fixed worker through the existing authenticated `node.invoke`
channel. The Node launcher embeds the same fixed Python helper used locally. Python runs in
isolated mode without site startup hooks or bytecode writes, with bounded output and a 15-second
helper lifetime. File parameters are encoded as data in a separate argument. Listings and
metadata answer through the Node host's captured output (at most 200,000 characters), so a
fallback read is at most 64 KiB per request. The BFF stores no file bytes.

### Streamed downloads

Downloads and previews stream a whole byte range in one go. On the Orion server the helper's output is piped straight into the HTTP response. For a
paired computer, set `ORION_NODE_STREAM_URL` in the server's private environment to an address the
computers can reach, normally the server's Tailscale Serve HTTPS name and port:

```dotenv
ORION_NODE_STREAM_URL=https://orion-host.example.ts.net:8443
```

Each download then issues a one-time 256-bit ticket bound to that request and its exact byte
count, and runs the worker once through `node.invoke`. The worker opens the file with the same
hardened helper, which writes one JSON header line and then the range's raw bytes from the
already-open handle, and uploads them to `POST /api/v1/node/files` with the ticket. That router sits
in front of the browser session gate, like the native client's, and accepts nothing but a live
ticket: unknown, expired (30 seconds to start), reused, wrong-length, and oversized uploads are
refused, and bytes go to the waiting response without touching disk. A file that changes during
the transfer, or a closed browser, ends both the upload and the helper. A stream may run for up to
two hours.

Without `ORION_NODE_STREAM_URL`, or when a computer cannot reach it in time, Orion falls back to
64 KiB requests for that computer and tries streaming again after ten minutes. The ticket travels
to the computer inside the `node.invoke` request and is briefly visible in that computer's process
list, so keep the address on the tailnet rather than the open internet. Measured between WSL on a
Windows PC and a Mac on the same network: 5.5 MiB/s for Windows folders and 11 MiB/s for the WSL
Linux home, against about 0.3 MiB/s with 64 KiB requests.

Root acquisition and every child traversal open one component relative to an already-open
directory descriptor with `O_NOFOLLOW`. Directory scans and child metadata remain descriptor-relative;
file metadata and bytes come from the same open file handle. Replacing a pathname with a link
cannot redirect an operation outside the acquired directory capability. A renamed directory
already acquired during a request remains that request's capability; this is not a guarantee that
its pathname stays beneath the root for the whole request. Hard-link provenance and privileged
mount or kernel changes are outside this boundary. Configure only folders whose contents you
intend to share, and retain normal OS access controls.

The Windows helper keeps the same guarantee with NT handles: every component is opened with
`NtCreateFile` relative to the already-open parent handle and with `FILE_OPEN_REPARSE_POINT`, so
NTFS resolves the name inside that directory object and never follows a reparse point. Junctions,
symbolic links, and mount points are refused; non-link reparse points such as OneDrive
placeholders are allowed. Directory listings, metadata, and reads all come from handles opened that
way. `server/device-file-windows-test.py` swaps folders for junctions before and after each open
and runs in CI on Windows.

`content` supports HTTP byte ranges, suffix ranges, HEAD requests, and seekable media. Revision
checks reject files changed during a transfer. Offline, revoked, or incapable nodes return a
specific error. Cancelling a request stops further reads; a worker already executing can finish
its current bounded read. Each router permits three simultaneous content transfers per device.

Text responses use `text/plain`, MIME sniffing is disabled, content has a restrictive sandbox
policy, and every response is uncached. Desktop audit events record actor, action, and outcome,
without filenames, absolute paths, credentials, or file contents. Downloaded files and preview
material remain private user content and must never be committed or bundled in a release.

## API

The following routes exist under both prefixes:

| Method and Path                                               | Result                                                                              |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `GET /devices`                                                | Server plus paired computer availability; `gatewayUnavailable` if discovery failed. |
| `GET /:deviceId/roots`                                        | Shared root IDs and labels only.                                                    |
| `GET /:deviceId/list?root=id&path=relative&offset=0`          | Entries, `nextOffset`, and `scanTruncated`.                                         |
| `GET /:deviceId/stat?root=id&path=relative&revision=value`    | File metadata, MIME type, and preview kind.                                         |
| `GET /:deviceId/content?root=id&path=relative&revision=value` | Original bytes; supports `Range` and `HEAD`.                                        |
| `POST /local/drops?path=folder/file`                          | Body is one file's raw bytes with `Content-Length`; answers the stored path.         |
| `POST /local/drops/folders?path=folder`                       | Makes a dropped folder; a taken top-level name comes back as `name (2)`.            |
| `DELETE /local/drops?path=folder/file`                        | Removes one dropped file, or a dropped folder and everything in it.                 |

The same routes, except `DELETE`, exist under `/api/v1/agent/files` for the agents' plugin.

`preview=1` bounds text previews; `download=1` forces attachment disposition. File locations
consist of device ID, root ID, and a slash-separated relative path. No route writes to a source
computer; the drop routes write only into the Orion server's drop folder. Requests outside a
share, hidden segments, symlinks, or Windows alternate data streams are refused.

## Public source promotion

Promote only reviewed source, tests, placeholder examples, and documentation. Keep the private
running deployment separate. Run the existing server tests, client build, native tests, and
`node scripts/verify-public-release.mjs` before publication, with the private denylist when one
is configured. Exclude build output, downloaded files, root mappings, temporary previews,
screenshots, databases, `.env`, and all runtime state.

The native addition is limited to Files. Hunting, extraction, Finance Lab, workflow learning,
broker controls, arbitrary terminal execution, and screen control remain outside its API.
