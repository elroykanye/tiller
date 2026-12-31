"""Build the shared read-only project namespace from already opened files, then exec Bubblewrap."""
import hashlib
from contextlib import ExitStack
import json
import os
import re
import stat
import sys
import tarfile

root, *arguments = sys.argv[1:]
fingerprint_only = arguments == ["--tiller-fingerprint"]
expected = os.environ.pop("TILLER_EXPECT_TREE", None)
extra_roots = os.environ.pop("TILLER_COMMAND_ROOTS", "[]")
command_cache = os.environ.pop("TILLER_COMMAND_CACHE", None)
npm_downloads = os.environ.pop("TILLER_NPM_DOWNLOADS", None)
local_git = os.environ.pop("TILLER_LOCAL_GIT", None)
git_source = os.environ.pop("TILLER_GIT_SOURCE", None)
archive = tarfile.open(fileobj=sys.stdout.buffer, mode="w|") if arguments == ["--tiller-archive"] else None
archive_size = 0
split = 0 if fingerprint_only or archive else arguments.index("--tiller-project")
digest = hashlib.sha256()
mounts = []
private = os.environ.pop("TILLER_PRIVATE_ROOT", None)
private_id = None
if private:
    info = os.stat(private)
    private_id = info.st_dev, info.st_ino
reserved = {
    ".git", ".pi", ".secrets", ".elivo-secrets", ".credentials", ".ssh", ".aws",
    ".gnupg", ".npmrc", ".netrc", ".env", ".venv", "node_modules", "target",
    ".next", "__pycache__", ".codex-work", ".codex-worktrees", "auth.json",
    "credentials.json", "credentials.db", ".credentials.json",
}
directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
file_flags = os.O_PATH | os.O_NOFOLLOW
opened = 0

def private_name(name):
    name = name.lower()
    return name in reserved or name.startswith(".env.") or name.endswith((".key", ".pem", ".pfx", ".p12"))

def mount_id(fd):
    with open("/proc/self/fdinfo/" + str(fd)) as info:
        for line in info:
            if line.startswith("mnt_id:"):
                return line.split()[1]
    raise ValueError("Could not verify the project mount boundary.")

def visit(directory, parent, filesystem):
    global opened, archive_size
    with os.scandir(directory) as entries:
        for entry in sorted(entries,key=lambda e:os.fsencode(e.name)):
            if private_name(entry.name):
                continue
            target = parent + "/" + entry.name
            try:
                fd = os.open(entry.name, file_flags, dir_fd=directory)
            except FileNotFoundError:
                continue
            try:
                item = os.fstat(fd)
                if (item.st_dev, item.st_ino) == private_id or mount_id(fd) != filesystem:
                    continue
                if stat.S_ISDIR(item.st_mode):
                    if fingerprint_only or expected:
                        digest.update(b"D" + os.fsencode(target) + b"\0")
                    child = os.open(".", directory_flags, dir_fd=fd)
                    try:
                        if archive:
                            record = tarfile.TarInfo(target.removeprefix("/work/"))
                            record.type = tarfile.DIRTYPE
                            record.mode = 0o755
                            archive.addfile(record)
                        else:
                            mounts.extend(["--dir", target])
                        visit(child, target, filesystem)
                    finally:
                        os.close(child)
                elif stat.S_ISREG(item.st_mode) and item.st_nlink == 1:
                    if opened >= 50000:
                        raise ValueError("This command scope exceeds 50,000 project files.")
                    opened += 1
                    if archive:
                        archive_size += item.st_size
                        if archive_size > 256 * 1024 * 1024:
                            raise ValueError("Docker input exceeds 256 MiB of eligible project files.")
                        record = tarfile.TarInfo(target.removeprefix("/work/"))
                        record.size = item.st_size
                        record.mode = 0o755 if item.st_mode & 0o111 else 0o644
                        with open("/proc/self/fd/"+str(fd), "rb") as source:
                            archive.addfile(record, source)
                        continue
                    if fingerprint_only or expected:
                        header = b"F" + os.fsencode(target) + b"\0" + str(item.st_mode & 0o111).encode() + b"\0"
                        digest.update(header)
                        content = hashlib.sha256()
                        with open("/proc/self/fd/"+str(fd),"rb") as source:
                            while chunk := source.read(65536):
                                content.update(chunk)
                        digest.update(content.digest())
                        if fingerprint_only:
                            continue
                    os.set_inheritable(fd, True)
                    mounts.extend(["--ro-bind-fd", str(fd), target])
                    fd = None   # Bubblewrap consumes the pinned descriptor.
            finally:
                if fd is not None:
                    os.close(fd)

def validate_stage_paths(rootfd, paths):
    filesystem = mount_id(rootfd)
    if not isinstance(paths, list) or len(paths) > 128:
        raise ValueError("List up to 128 project-relative file paths.")
    for path in paths:
        parts = path.split("/")
        if (len(os.fsencode(path)) > 4096 or any(
                part in ("", ".", "..") or private_name(part) for part in parts)):
            raise ValueError("Git staging requires project-relative paths to individual files.")
        with ExitStack() as opened_paths:
            directory = rootfd
            for index, part in enumerate(parts):
                final = index == len(parts) - 1
                try:
                    descriptor = os.open(part, file_flags if final else directory_flags, dir_fd=directory)
                except FileNotFoundError:
                    break  # Git checks that an absent path is a tracked deletion.
                opened_paths.callback(os.close, descriptor)
                info = os.fstat(descriptor)
                if (mount_id(descriptor) != filesystem
                        or (info.st_dev, info.st_ino) == private_id
                        or final and (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1)):
                    raise ValueError("Git staging cannot use linked, private, or mounted paths.")
                directory = descriptor

def validate_git_mounts(*directories):
    roots = [os.readlink("/proc/self/fd/" + str(fd)) for fd in directories]
    if private:
        private_path = os.path.realpath(private)
        if any(os.path.commonpath((root, private_path)) in (root, private_path) for root in roots):
            raise ValueError("Git metadata overlaps private Tiller storage.")
    with open("/proc/self/mountinfo") as table:
        for row in table:
            destination = re.sub(r"\\([0-7]{3})", lambda match: chr(int(match[1], 8)), row.split()[4])
            if any(destination.startswith(root + "/") for root in roots):
                raise ValueError("Git metadata contains a separate mounted folder.")

def git_view(folder, rootfd, target, repositories, operation=None, scopefd=None):
    filesystem = mount_id(rootfd)
    privacy_folders = [os.path.realpath(root) if scopefd is not None else folder]
    def git_file(directory, name, destination):
        try:
            fd = os.open(name, file_flags, dir_fd=directory)
        except FileNotFoundError:
            return
        info = os.fstat(fd)
        if stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and mount_id(fd) == filesystem:
            os.set_inheritable(fd, True)
            mounts.extend(["--ro-bind-fd", str(fd), destination + "/" + name])
        else:
            os.close(fd)

    def git_dir(directory, name):
        try:
            fd = os.open(name, directory_flags, dir_fd=directory)
        except (FileNotFoundError, NotADirectoryError):
            return None
        info = os.fstat(fd)
        if mount_id(fd) == filesystem and (info.st_dev, info.st_ino) != private_id:
            return fd
        os.close(fd)
        return None

    def control_file(directory, name):
        try:
            fd = os.open(name, file_flags, dir_fd=directory)
        except FileNotFoundError:
            return ""
        try:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                    or info.st_size > 4096 or mount_id(fd) != filesystem):
                return ""
            with open("/proc/self/fd/" + str(fd), "rb") as stream:
                return os.fsdecode(stream.read(4097).rstrip(b"\r\n"))
        finally:
            os.close(fd)

    with ExitStack() as handles:
        metadata = git_dir(rootfd, ".git")
        common = metadata
        if metadata is not None:
            handles.callback(os.close, metadata)
        else:
            prefix = "gitdir: "
            pointer = control_file(rootfd, ".git")
            if not pointer.startswith(prefix):
                return
            location = os.path.abspath(os.path.join(folder, pointer[len(prefix):]))
            entry = os.path.basename(location)
            if not entry or "\n" in entry or "\0" in entry:
                return
            for source, sourcefd, _ in repositories:
                source_git = os.path.join(source, ".git")
                if location != os.path.join(source_git, "worktrees", entry):
                    continue
                common = git_dir(sourcefd, ".git")
                if common is None:
                    return
                handles.callback(os.close, common)
                slots = git_dir(common, "worktrees")
                if slots is None:
                    return
                handles.callback(os.close, slots)
                metadata = git_dir(slots, entry)
                if metadata is None:
                    return
                handles.callback(os.close, metadata)
                backlink = control_file(metadata, "gitdir")
                shared_path = control_file(metadata, "commondir")
                if (os.path.abspath(os.path.join(location, backlink)) != os.path.join(folder, ".git")
                        or os.path.abspath(os.path.join(location, shared_path)) != source_git):
                    return
                privacy_folders.append(source)
                break
            else:
                return
        mounts.extend(["--dir", target, "--dir", target + "/refs", "--dir", target + "/objects"])
        for name in ("HEAD", "index"):
            git_file(metadata, name, target)
        for name in ("packed-refs", "shallow"):
            git_file(common, name, target)
        refs = git_dir(common, "refs")
        if refs is not None:
            try:
                visit(refs, target + "/refs", filesystem)
            finally:
                os.close(refs)
        if operation:
            validate_stage_paths(scopefd if scopefd is not None else rootfd, operation["paths"])
            private_path = os.path.realpath(private) if private else None
            private_prefixes = [os.path.relpath(private_path, base) for base in privacy_folders
                                if private_path and os.path.commonpath([base, private_path]) == base]
            if any(path == prefix or path.startswith(prefix + "/")
                   for path in operation["paths"] for prefix in private_prefixes):
                raise ValueError("Git cannot use paths inside private Tiller storage.")
            objects = git_dir(common, "objects")
            if objects is None:
                raise ValueError("The Git object directory is unavailable.")
            handles.callback(os.close, objects)
            validate_git_mounts(metadata, common, objects)
            index = os.dup(metadata)
            shared = os.dup(common)
            objects = os.dup(objects)
            os.set_inheritable(index, True)
            os.set_inheritable(shared, True)
            os.set_inheritable(objects, True)
            real_git = "/tiller-git-common"
            if common != metadata:
                real_git += "/worktrees/" + entry
            inspect = operation["name"] == "git_inspect"
            bind = "--ro-bind" if inspect else "--bind"
            if inspect:
                os.close(index)
                os.close(shared)
                metadata_mounts = []
            else:
                metadata_mounts = [
                    bind, "/proc/self/fd/" + str(index), "/tiller-git-index",
                    bind, "/proc/self/fd/" + str(shared), "/tiller-git-common",
                ]
            return [
                *metadata_mounts,
                bind, "/proc/self/fd/" + str(objects), "/tiller-git-objects",
                "--setenv", "TILLER_REAL_GIT_DIR", real_git,
                "--setenv", "GIT_DIR", target,
                "--setenv", "GIT_INDEX_FILE", target + "/index" if inspect else "/tiller-git-index/index",
                "--setenv", "GIT_OBJECT_DIRECTORY", "/tiller-git-objects",
                "--setenv", "TILLER_LOCAL_GIT", local_git,
                "--setenv", "TILLER_GIT_PRIVATE_NAMES", json.dumps(sorted(reserved)),
                "--setenv", "TILLER_GIT_PRIVATE_PREFIXES", json.dumps(private_prefixes),
                "--ro-bind", os.path.join(os.path.dirname(__file__), "local_git.py"), "/run/tiller-local-git.py",
            ]

def package_lock_digest(rootfd, filesystem):
    try:
        descriptor = os.open("package-lock.json", file_flags, dir_fd=rootfd)
    except OSError:
        return None
    try:
        item = os.fstat(descriptor)
        limit = 8 * 1024 * 1024
        if (not stat.S_ISREG(item.st_mode) or item.st_nlink != 1
                or item.st_size > limit or mount_id(descriptor) != filesystem):
            return None
        with open("/proc/self/fd/" + str(descriptor), "rb") as source:
            lock = source.read(limit + 1)
        if len(lock) <= limit:
            return hashlib.sha256(lock).hexdigest()
    except OSError:
        return None
    finally:
        os.close(descriptor)
    return None

repositories = []
npm_batches = []
git_mounts = []
cwd = "/work"
try:
    operation = json.loads(local_git) if local_git and command_cache and not expected else None
    if operation and operation["root"] is not None:
        if not re.fullmatch("[a-f0-9]{32}", operation["root"]):
            raise ValueError("The Git folder is outside the project scope.")
        cwd = "/roots/" + operation["root"]
    mount_downloads = (not operation and npm_downloads and command_cache and not fingerprint_only
                       and not expected and os.path.isdir(npm_downloads))
    rootfd = os.open(root, directory_flags)
    try:
        if private and os.path.commonpath([os.path.realpath(root), os.path.realpath(private)]) == os.path.realpath(private):
            raise ValueError("The project folder is inside private Tiller storage.")
        filesystem = mount_id(rootfd)
        # Preserve the project folder's path inside a parent
        # repository without exposing any of its siblings. Linked worktrees
        # still require an explicitly authorized common repository.
        nested_git = None
        if operation and operation["root"] is None:
            current = os.dup(rootfd)
            current_path = os.path.realpath(root)
            prefix = []
            try:
                while True:
                    try:
                        metadata = os.open(".git", directory_flags, dir_fd=current)
                    except (FileNotFoundError, NotADirectoryError):
                        metadata = None
                    if metadata is not None:
                        os.close(metadata)
                        if prefix:
                            nested_git = (current_path, os.dup(current), list(reversed(prefix)))
                        break
                    try:
                        os.stat(".git", dir_fd=current, follow_symlinks=False)
                    except FileNotFoundError:
                        pass
                    else:
                        # A linked worktree or other control file is a boundary,
                        # never a reason to select an unrelated parent repository.
                        if prefix:
                            nested_git = (current_path, os.dup(current), list(reversed(prefix)))
                        break
                    parent = os.open("..", directory_flags, dir_fd=current)
                    info, parent_info = os.fstat(current), os.fstat(parent)
                    if ((info.st_dev, info.st_ino) == (parent_info.st_dev, parent_info.st_ino)
                            or mount_id(parent) != filesystem
                            or (parent_info.st_dev, parent_info.st_ino) == private_id):
                        os.close(parent)
                        break
                    prefix.append(os.path.basename(current_path))
                    current_path = os.path.dirname(current_path)
                    os.close(current)
                    current = parent
            finally:
                os.close(current)
        project_target = "/work"
        if nested_git:
            for component in nested_git[2]:
                project_target += "/" + component
                mounts.extend(["--dir", project_target])
            cwd = project_target
        visit(rootfd, project_target, filesystem)
        if mount_downloads:
            npm_batches.append((None, package_lock_digest(rootfd, filesystem)))
        if operation:
            repositories.append((root, os.dup(rootfd), project_target))
            if nested_git:
                nested_scopefd = os.dup(rootfd)
    finally:
        os.close(rootfd)
    if archive:
        archive.close()
        sys.exit(0)
    if fingerprint_only:
        print(digest.hexdigest())
        sys.exit(0)
    if expected and expected != digest.hexdigest():
        sys.exit("The remote project differs from the open project. Synchronize the runner checkout before verifying.")
    additional = json.loads(extra_roots)
    if not isinstance(additional, list) or len(additional) > 16 or (expected and additional):
        raise ValueError("Invalid additional project folders.")
    for grant in additional:
        name = grant["id"]
        folder = grant["path"]
        if not re.fullmatch("[a-f0-9]{32}", name) or os.path.realpath(folder) != folder:
            raise ValueError("An additional project folder changed.")
        if private and os.path.commonpath([folder, os.path.realpath(private)]) in (folder, os.path.realpath(private)):
            raise ValueError("Additional folders must be outside private Tiller storage.")
        handle = os.open(folder, directory_flags)
        try:
            info = os.fstat(handle)
            if (str(info.st_dev), str(info.st_ino)) != (grant["device"], grant["inode"]):
                raise ValueError("An additional project folder changed.")
            target = "/roots/" + name
            mounts.extend(["--dir", target])
            filesystem = mount_id(handle)
            visit(handle, target, filesystem)
            if mount_downloads:
                npm_batches.append((name, package_lock_digest(handle, filesystem)))
            if operation:
                repositories.append((folder, os.dup(handle), target))
        finally:
            os.close(handle)
    # This source is supplied by the team policy for a Tiller-owned worktree.
    # It is used only to locate and verify Git metadata, never mounted as a
    # command root. git_view still checks the linked worktree's backlink.
    if operation and git_source and operation["root"] is None:
        source = os.path.realpath(git_source)
        if private and os.path.commonpath((source, os.path.realpath(private))) in (source, os.path.realpath(private)):
            raise ValueError("The Git source overlaps private Tiller storage.")
        handle = os.open(source, directory_flags)
        try:
            source_mount = mount_id(handle)
            while True:
                try:
                    metadata = os.open(".git", directory_flags, dir_fd=handle)
                except (FileNotFoundError, NotADirectoryError):
                    metadata = None
                if metadata is not None:
                    os.close(metadata)
                    repositories.append((source, os.dup(handle), None))
                    break
                try:
                    os.stat(".git", dir_fd=handle, follow_symlinks=False)
                except FileNotFoundError:
                    pass
                else:
                    break
                parent = os.open("..", directory_flags, dir_fd=handle)
                current_info, parent_info = os.fstat(handle), os.fstat(parent)
                if ((current_info.st_dev, current_info.st_ino) == (parent_info.st_dev, parent_info.st_ino)
                        or mount_id(parent) != source_mount
                        or (parent_info.st_dev, parent_info.st_ino) == private_id):
                    os.close(parent)
                    break
                os.close(handle)
                handle = parent
                source = os.path.dirname(source)
        finally:
            os.close(handle)
    try:
        if nested_git:
            folder, parentfd, prefix = nested_git
            try:
                git_mounts = git_view(folder, parentfd, "/work/.git", repositories,
                                      operation, scopefd=nested_scopefd)
            finally:
                os.close(parentfd)
                os.close(nested_scopefd)
            if git_mounts:
                git_mounts.extend(["--setenv", "GIT_WORK_TREE", "/work",
                                   "--setenv", "TILLER_GIT_SCOPE", "/".join(prefix)])
        for folder, handle, target in repositories:
            if operation and not nested_git and target == cwd:
                git_mounts = git_view(folder, handle, target + "/.git", repositories, operation)
                break
    finally:
        for _, handle, _ in repositories:
            os.close(handle)
    if operation and not git_mounts:
        raise ValueError("This Git operation requires a repository in the authorized command folders.")
    if npm_batches and private:
        private_path = os.path.realpath(private)
        if (os.path.realpath(npm_downloads) != npm_downloads
                or os.path.commonpath([private_path, npm_downloads]) != private_path
                or npm_downloads == private_path):
            raise ValueError("npm downloads are outside the session storage.")
        with ExitStack() as handles:
            downloads = os.open(npm_downloads, directory_flags)
            handles.callback(os.close, downloads)
            filesystem = mount_id(downloads)
            for scope, batch in npm_batches:
                if not batch:
                    continue
                with ExitStack() as batch_handles:
                    try:
                        directory = downloads
                        if scope:
                            directory = os.open(scope, directory_flags, dir_fd=downloads)
                            batch_handles.callback(os.close, directory)
                            if mount_id(directory) != filesystem:
                                continue
                        packages = os.open(batch, directory_flags, dir_fd=directory)
                    except FileNotFoundError:
                        continue
                    batch_handles.callback(os.close, packages)
                    if mount_id(packages) == filesystem:
                        target = "/tiller-packages/" + (scope + "/" if scope else "") + batch
                        mounts.extend(["--dir", target])
                        visit(packages, target, filesystem)
    # Bubblewrap limits individual argument files. Keep each mount operation together.
    argument_files = []
    block = bytearray()
    def emit_block():
        fd = os.memfd_create("tiller-project-mounts", flags=0)
        with os.fdopen(fd, "wb", closefd=False) as stream:
            stream.write(block)
        os.lseek(fd, 0, os.SEEK_SET)
        os.set_inheritable(fd, True)
        argument_files.extend(["--args", str(fd)])
        block.clear()

    pos = 0
    while pos < len(mounts):
        width = 2 if mounts[pos] == "--dir" else 3
        operation = b"".join(os.fsencode(arg) + b"\0" for arg in mounts[pos:pos+width])
        if block and len(block) + len(operation) > 32768:
            emit_block()
        block.extend(operation)
        pos += width
    if block:
        emit_block()
    supplemental = ["--tmpfs", "/roots"] if additional else []
    read_only = ["--remount-ro", "/roots"] if additional else []
    build_mounts = []
    if command_cache and not git_mounts:
        if not private or expected:
            raise ValueError("The writable command cache requires a managed session.")
        private_path = os.path.realpath(private)
        if (os.path.realpath(command_cache) != command_cache
                or os.path.commonpath([private_path, command_cache]) != private_path
                or command_cache == private_path):
            raise ValueError("The command cache is outside the session storage.")
        os.makedirs(command_cache, mode=0o700, exist_ok=True)
        cachefd = os.open(command_cache, directory_flags)
        try:
            caches = [("npm", "/tiller-build/npm"), ("cargo", "/tiller-build/cargo"),
                      ("node_modules", "/work/node_modules")]
            caches.extend(("root-" + grant["id"], "/roots/" + grant["id"] + "/node_modules")
                          for grant in additional)
            for name, destination in caches:
                try:
                    os.mkdir(name, mode=0o700, dir_fd=cachefd)
                except FileExistsError:
                    pass
                fd = os.open(name, directory_flags, dir_fd=cachefd)
                os.set_inheritable(fd, True)
                supplemental.extend(["--dir", destination])
                build_mounts.extend(["--bind", "/proc/self/fd/" + str(fd), destination])
        finally:
            os.close(cachefd)
    os.execv("/usr/bin/bwrap", ["bwrap", *arguments[:split], "--tmpfs", "/work", *supplemental,
        *argument_files, "--remount-ro", "/work", *read_only, *build_mounts, *git_mounts,
        "--chdir", cwd, *arguments[split+1:]])
except (OSError, ValueError, RecursionError, TypeError, KeyError) as exc:
    print("Could not prepare the isolated project command: " + str(exc), file=sys.stderr)
    sys.exit(125)
