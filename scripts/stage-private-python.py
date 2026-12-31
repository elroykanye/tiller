#!/usr/bin/env python3
"""Stage a hash-pinned Python runtime at build time; the installed app never downloads it."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import posixpath
import shutil
import stat
import tarfile
import tempfile
import urllib.parse
import urllib.request
import zipfile

VERSION = '3.12.16'
RELEASE = '20261215'
ARCHIVES = {
    ('linux', 'x86_64'): ('x86_64-unknown-linux-gnu', 31010528, '482ab7e324d42b0701f9ae88a8a86e9591b84a9a89d69e91d760796474609aad'),
    ('linux', 'aarch64'): ('aarch64-unknown-linux-gnu', 27197460, '377068f63325422b75679c9c1b3f9a73d5630ea545b289cfe4bc6b969dfd1c20'),
    ('macos', 'x86_64'): ('x86_64-apple-darwin', 22298272, 'c6383b7e07bfda82bde259e716b1a66b57e794601bc883c4a60a14d5685fa995'),
    ('macos', 'aarch64'): ('aarch64-apple-darwin', 22754654, '608715a9847420a9928bdf8d2fb8138b85fdd688880a5f957c25513160597255'),
    ('windows', 'x86_64'): ('x86_64-pc-windows-msvc', 22404750, '51ce1061f62891598a63d3adefd55d4e6381ac82f2d2dbc7fe352511789831da'),
    ('windows', 'aarch64'): ('aarch64-pc-windows-msvc', 21431264, '64477f2573a4acc1c61310ea50e5d02320da04c0529a61e1f93bc52325b53fcc'),
}
VINCE_SHA256 = '957b434b800808c773212d989ffac92b15b7688c57bac8831d657743fc3a3cfe'


def excluded_python(name):
    return (name.startswith('python/lib/python3.12/site-packages/')
            or name in ('python/bin/pip', 'python/bin/pip3', 'python/bin/pip3.12'))


def verify(path, size, digest):
    if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
        raise ValueError('Python runtime archive has an unexpected size or path')
    with path.open('rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != digest:
            raise ValueError('Python runtime archive failed its pinned SHA-256 check')


def stage(platform, arch, output, source=None):
    target, size, digest = ARCHIVES[(platform, arch)]
    output = Path(output)
    if output.is_symlink():
        raise ValueError('Refusing a linked runtime archive destination')
    output.parent.mkdir(parents=True, exist_ok=True)
    if output.is_file():
        verify(output, size, digest)
        return
    filename = f'cpython-{VERSION}+{RELEASE}-{target}-install_only_stripped.tar.gz'
    url = f'https://github.com/astral-sh/python-build-standalone/releases/download/{RELEASE}/{urllib.parse.quote(filename)}'
    with tempfile.NamedTemporaryFile(prefix='.python-download-', dir=output.parent, delete=False) as tmp:
        temp = Path(tmp.name)
        try:
            if source:
                verify(Path(source), size, digest)
                with Path(source).open('rb') as src:
                    shutil.copyfileobj(src, tmp)
            else:
                with urllib.request.urlopen(url, timeout=120) as src:
                    if urllib.parse.urlparse(src.geturl()).scheme != 'https':
                        raise ValueError('Python runtime download did not use HTTPS')
                    total = 0
                    while chunk := src.read(1024 * 1024):
                        total += len(chunk)
                        if total > size:
                            raise ValueError('Python runtime download is larger than expected')
                        tmp.write(chunk)
            tmp.flush()
            verify(temp, size, digest)
            os.replace(temp, output)
        finally:
            temp.unlink(missing_ok=True)


def manifest(python_archive, gate_archive, output):
    """Record every trusted file and link so an installed version can be checked before use."""
    with Path(gate_archive).open('rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != VINCE_SHA256:
            raise ValueError('Vince Gate archive failed its pinned SHA-256 check')
    entries = {}

    def add(name, info):
        if name in entries:
            raise ValueError('Duplicate runtime archive path')
        if name.startswith('/') or any(part in ('', '.', '..') for part in name.split('/')):
            raise ValueError('Unsafe runtime archive path')
        entries[name] = info

    with tarfile.open(python_archive, 'r:gz') as archive:
        for item in archive:
            name = item.name.rstrip('/')
            if name != 'python' and not name.startswith('python/'):
                raise ValueError('Unexpected Python archive root')
            if excluded_python(name):
                continue
            if item.isdir():
                continue
            if item.isfile():
                digest = hashlib.sha256()
                with archive.extractfile(item) as f:
                    while chunk := f.read(1024 * 1024): digest.update(chunk)
                add(name, {'kind':'file', 'sha256':digest.hexdigest(), 'size':item.size})
            elif item.issym():
                target = posixpath.normpath(posixpath.join(posixpath.dirname(name), item.linkname))
                if item.linkname.startswith('/') or (target != 'python' and not target.startswith('python/')):
                    raise ValueError('Unsafe Python runtime link')
                add(name, {'kind':'symlink', 'target':item.linkname})
            else:
                raise ValueError('Unsupported Python archive entry')
    with zipfile.ZipFile(gate_archive) as archive:
        for item in archive.infolist():
            if item.is_dir():
                continue
            mode = item.external_attr >> 16
            if stat.S_IFMT(mode) not in (0, stat.S_IFREG):
                raise ValueError('Unsupported Vince archive entry')
            name = 'gate/' + item.filename
            with archive.open(item) as f:
                digest = hashlib.file_digest(f, 'sha256').hexdigest()
            add(name, {'kind':'file', 'sha256':digest, 'size':item.file_size})
    Path(output).write_text(json.dumps(entries, sort_keys=True, separators=(',', ':')) + '\n')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--platform', required=True)
    p.add_argument('--arch', required=True)
    p.add_argument('--output', required=True)
    p.add_argument('--source', default=os.environ.get('TILLER_PYTHON_ARCHIVE'))
    p.add_argument('--gate')
    p.add_argument('--manifest')
    a = p.parse_args()
    stage(a.platform, a.arch, a.output, a.source)
    if bool(a.gate) != bool(a.manifest):
        p.error('--gate and --manifest must be supplied together')
    if a.gate:
        manifest(a.output, a.gate, a.manifest)


if __name__ == '__main__':
    main()
