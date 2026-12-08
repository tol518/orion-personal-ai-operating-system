"""Read-only operations anchored to directory descriptors, including root traversal."""

import base64
import datetime
import errno
import json
import os
import signal
import stat
import sys


class FileAccessError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


class StreamInterrupted(Exception):
    """Bytes already went out, so the only honest answer left is to cut the transfer short."""


# A stream ends when its consumer stops reading; this bounds one that never does.
STREAM_SECONDS = 2 * 60 * 60


# These re-resolve a held directory by pathname on the server side. Verified on WSL's Windows
# drives: rename a folder and plant a Windows junction, and a later openat follows the junction.
PATHNAME_FILESYSTEMS = {"9p", "drvfs", "cifs", "smb3"}
mounts = None


def safe_name(name):
    return bool(name) and not name.startswith(".") and not any(
        ord(char) < 32 or char in "\\/:" for char in name
    )


def env_name(name):
    # A project's settings file (.env, .env.local, or a .env (2) copy) is shared although every
    # other dot-name stays hidden. Only as a file: a folder with such a name (a Python virtualenv)
    # stays hidden.
    return (name == ".env" or name.startswith((".env.", ".env ("))) and safe_name("e" + name[1:])


def identity(info):
    return "{}:{}".format(info.st_dev, info.st_ino)


def directory_flags():
    access = os.O_SEARCH if sys.platform == "darwin" else os.O_PATH
    return access | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC


def hidden(info):
    # macOS hides ~/Library and similar folders with a flag rather than a leading dot.
    return bool(getattr(info, "st_flags", 0) & getattr(stat, "UF_HIDDEN", 0))


def pinned(descriptor):
    if sys.platform != "linux":
        return descriptor
    global mounts
    try:
        if mounts is None:
            with open("/proc/self/mountinfo") as table:
                mounts = {fields[0]: fields[fields.index("-") + 1] for fields in map(str.split, table)}
        with open("/proc/self/fdinfo/%d" % descriptor) as info:
            mount = next((line.split()[1] for line in info if line.startswith("mnt_id:")), None)
    except (OSError, ValueError, IndexError):
        mount = None
    filesystem = mounts.get(mount) if mounts else None
    if filesystem is None or filesystem in PATHNAME_FILESYSTEMS:
        raise FileAccessError("Windows and network folders mounted into Linux are not shared from Linux. "
                              "On WSL, share Windows folders by their Windows path instead.", 501)
    return descriptor


def open_root(path):
    if not isinstance(path, str) or not os.path.isabs(path) or "\x00" in path:
        raise FileAccessError("Invalid shared folder.")
    # Open ONE component relative to each pinned parent, including the root's ancestors.
    descriptor = os.open("/", directory_flags())
    try:
        pinned(descriptor)
        for name in os.path.normpath(path).split("/"):
            if not name:
                continue
            child = os.open(name, directory_flags(), dir_fd=descriptor)
            os.close(descriptor)
            descriptor = child
            pinned(descriptor)
        return descriptor
    except BaseException:
        os.close(descriptor)
        raise


def open_target(root, parts, directory):
    descriptor = os.dup(root)
    try:
        for index, name in enumerate(parts):
            flags = directory_flags() if directory or index < len(parts) - 1 else (
                os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK
            )
            child = os.open(name, flags, dir_fd=descriptor)
            os.close(descriptor)
            descriptor = child
            pinned(descriptor)
            if sys.platform == "darwin" and hidden(os.fstat(descriptor)):
                raise FileAccessError("Only visible files inside shared folders are available.", 403)
        return descriptor
    except BaseException:
        os.close(descriptor)
        raise


def describe(name, info):
    return {
        "name": name,
        "kind": "directory" if stat.S_ISDIR(info.st_mode) else "file",
        "sizeBytes": info.st_size if stat.S_ISREG(info.st_mode) else 0,
        "modifiedAt": datetime.datetime.fromtimestamp(
            info.st_mtime, datetime.timezone.utc
        ).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "revision": "{}:{}:{}:{}:{}".format(info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns),
    }


def operate(request, out=None):
    if (sys.version_info < (3, 8) or sys.platform not in ("darwin", "linux")
            or os.open not in os.supports_dir_fd or os.stat not in os.supports_dir_fd
            or os.stat not in os.supports_follow_symlinks or os.scandir not in os.supports_fd
            or not all(hasattr(os, flag) for flag in ("O_NOFOLLOW", "O_DIRECTORY", "O_CLOEXEC", "O_NONBLOCK", "pread", "O_SEARCH" if sys.platform == "darwin" else "O_PATH"))):
        raise FileAccessError("This device lacks hardened filesystem support.", 501)
    configured = request.get("roots")
    if configured is None:
        home = os.path.expanduser("~")
        if "microsoft" in os.uname().release.lower():
            # WSL's Windows folders come from the Windows handle helper; Linux shares only its own home.
            configured = [{"id": "linux-home", "label": "Linux home", "path": home}]
        else:
            names = ["Desktop", "Documents", "Downloads", "Pictures", "Music", "Movies" if sys.platform == "darwin" else "Videos"]
            configured = [{"id": "home", "label": "Home", "path": home}] + [
                {"id": name.lower(), "label": name, "path": os.path.join(home, name)} for name in names]
    operation = request.get("operation")
    if operation == "roots":
        roots = []
        for candidate in configured:
            try:
                descriptor = open_root(candidate["path"])
                os.close(descriptor)
                roots.append({"id": candidate["id"], "label": candidate["label"]})
            except OSError as error:
                if error.errno not in (errno.ENOENT, errno.ENOTDIR, errno.ELOOP, errno.EACCES, errno.EPERM):
                    raise
            except FileAccessError as error:
                if error.status != 501:
                    raise
        return {"ok": True, "roots": roots}
    root = next((root for root in configured if root["id"] == request.get("rootId")), None)
    if root is None:
        raise FileAccessError("This folder is not shared by the device.", 404)
    relative = request.get("path", "")
    if not isinstance(relative, str) or len(relative) > 2048:
        raise FileAccessError("Invalid file path.")
    parts = relative.split("/") if relative else []
    if operation not in ("list", "stat", "read", "stream") or (operation == "stream" and out is None):
        raise FileAccessError("Unknown file operation.")
    # The last part may name a settings file when a file is being opened, never a folder.
    if any(not safe_name(part) for part in parts[:-1]) or (parts and not (
            safe_name(parts[-1]) or (operation != "list" and env_name(parts[-1])))):
        raise FileAccessError("Only visible files inside shared folders are available.", 403)
    guarded = request.get("protected") or []
    if not isinstance(guarded, list) or not all(isinstance(item, str) for item in guarded):
        raise FileAccessError("Invalid file request.")
    guarded = set(guarded)
    if operation == "stat" and not parts:
        raise FileAccessError("Only regular files can be opened.")
    root_fd = open_root(root["path"])
    try:
        target = open_target(root_fd, parts[:-1] if operation == "stat" else parts, operation in ("list", "stat"))
    finally:
        os.close(root_fd)
    try:
        if operation == "list":
            # Enumeration needs read permission only on this already-pinned directory.
            readable = os.open(".", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=target)
            os.close(target)
            target = readable
        info = os.stat(parts[-1], dir_fd=target, follow_symlinks=False) if operation == "stat" else os.fstat(target)
        if stat.S_ISLNK(info.st_mode):
            raise FileAccessError("Linked files and folders are not shared.", 403)
        if operation == "stat" and hidden(info):
            raise FileAccessError("Only visible files inside shared folders are available.", 403)
        if operation != "list" and identity(info) in guarded:
            raise FileAccessError("Orion's own settings file is not shared.", 403)
        if operation == "list":
            offset = request.get("offset", 0)
            if type(offset) is not int or not 0 <= offset <= 5000:
                raise FileAccessError("Invalid folder page.")
            names = []
            truncated = False
            with os.scandir(target) as directory:
                for entry in directory:
                    if not (safe_name(entry.name) or (env_name(entry.name) and entry.is_file(follow_symlinks=False))) or not (
                            entry.is_dir(follow_symlinks=False) or entry.is_file(follow_symlinks=False)):
                        continue
                    try:
                        if sys.platform == "darwin" and hidden(entry.stat(follow_symlinks=False)):
                            continue
                    except OSError:
                        continue
                    if len(names) == 5000:
                        truncated = True
                        break
                    names.append((entry.name, entry.is_dir(follow_symlinks=False)))
            names.sort(key=lambda entry: (not entry[1], entry[0].casefold(), entry[0]))
            entries = []
            for name, _ in names[offset:offset + 100]:
                try:
                    item = os.stat(name, dir_fd=target, follow_symlinks=False)
                    if (stat.S_ISREG(item.st_mode) or (stat.S_ISDIR(item.st_mode) and not name.startswith("."))) \
                            and not hidden(item) and identity(item) not in guarded:
                        entries.append(describe(name, item))
                except OSError as error:
                    if error.errno not in (errno.ENOENT, errno.EACCES, errno.EPERM):
                        raise
            return {"ok": True, "rootId": root["id"], "path": relative, "entries": entries,
                    "nextOffset": offset + 100 if offset + 100 < len(names) else None, "scanTruncated": truncated}
        if not stat.S_ISREG(info.st_mode):
            raise FileAccessError("Only regular files can be opened.")
        result = describe(parts[-1], info)
        revision = request.get("revision")
        if revision and revision != result["revision"]:
            raise FileAccessError("This file changed. Refresh the folder and open it again.", 409)
        if operation == "stat":
            return {"ok": True, **result}
        offset, length = request.get("offset"), request.get("length")
        limit = 2 ** 53 - 1 if operation == "stream" else 65536
        if type(offset) is not int or not 0 <= offset <= 2 ** 53 - 1 or type(length) is not int or not 1 <= length <= limit:
            raise FileAccessError("Invalid file range.")
        size = min(length, max(0, info.st_size - offset))
        if operation == "stream":
            # One header line, then the range's raw bytes from this same descriptor.
            out.write(json.dumps({"ok": True, "offset": offset, "length": size}).encode("ascii") + b"\n")
            try:
                sent = 0
                while sent < size:
                    chunk = os.pread(target, min(size - sent, 1 << 20), offset + sent)
                    if not chunk:
                        break
                    out.write(chunk)
                    sent += len(chunk)
                out.flush()
                if sent != size or describe(result["name"], os.fstat(target))["revision"] != result["revision"]:
                    raise FileAccessError("This file changed while it was being sent.", 409)
            except BaseException as error:
                raise StreamInterrupted(str(error)) from error
            return None
        data = bytearray()
        while len(data) < size:
            chunk = os.pread(target, size - len(data), offset + len(data))
            if not chunk:
                break
            data.extend(chunk)
        if describe(result["name"], os.fstat(target))["revision"] != result["revision"]:
            raise FileAccessError("This file changed. Refresh the folder and open it again.", 409)
        return {"ok": True, "offset": offset, "base64": base64.b64encode(data).decode("ascii")}
    finally:
        os.close(target)


def respond(request, out=None):
    try:
        return operate(request, out)
    except FileAccessError as error:
        return {"ok": False, "statusCode": error.status, "error": str(error)}
    except OSError as error:
        status = {errno.ENOENT: 404, errno.ENOTDIR: 403, errno.ELOOP: 403, errno.EACCES: 403, errno.EPERM: 403}.get(error.errno, 500)
        message = "This file or folder is no longer available." if status == 404 else (
            "The device has not allowed access to this folder or a path component changed." if status == 403 else "The device could not read this file or folder.")
        return {"ok": False, "statusCode": status, "error": message}


if __name__ == "__main__":
    request = json.loads(base64.b64decode(sys.argv[1]))
    # An outer Node host can be terminated independently. Bound the helper's lifetime too.
    signal.alarm(STREAM_SECONDS if request.get("operation") == "stream" else 15)
    try:
        result = respond(request, sys.stdout.buffer)
    except StreamInterrupted as error:
        sys.stderr.write(str(error)[:200])
        os._exit(3)
    if result is not None:
        print(json.dumps(result, ensure_ascii=True), flush=True)
