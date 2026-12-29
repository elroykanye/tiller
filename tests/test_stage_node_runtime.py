import hashlib
import importlib.util
import io
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile

MODULE = Path(__file__).resolve().parents[1] / 'scripts' / 'stage-node-runtime.py'
spec = importlib.util.spec_from_file_location('tiller_stage_node_runtime', MODULE)
stage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stage)


class Response(io.BytesIO):
    def geturl(self):
        return 'https://nodejs.org/dist/fixture'


class Opener:
    def __init__(self, data):
        self.data = data

    def open(self, _url, timeout):
        return Response(self.data)


def archive(platform, duplicate=False):
    root = f'node-v{stage.VERSION}-{platform}-x64'
    binary = f'{root}/node.exe' if platform == 'win' else f'{root}/bin/node'
    entries = [(binary, b'node binary'), (f'{root}/LICENSE', b'license')]
    if duplicate:
        entries.append((binary, b'duplicate'))
    output = io.BytesIO()
    if platform == 'win':
        with zipfile.ZipFile(output, 'w') as z:
            for name, value in entries:
                z.writestr(name, value)
    else:
        with tarfile.open(fileobj=output, mode='w:gz') as t:
            for name, value in entries:
                info = tarfile.TarInfo(name)
                info.size = len(value)
                t.addfile(info, io.BytesIO(value))
    return output.getvalue()


class StageNodeTest(unittest.TestCase):
    def run_stage(self, root, platform, content, digest=None):
        expected = digest or hashlib.sha256(content).hexdigest()
        extension = 'zip' if platform == 'win' else 'tar.gz'
        with patch.dict(stage.ARCHIVES, {(platform, 'x64'): (extension, expected)}), \
             patch.object(stage.urllib.request, 'build_opener', return_value=Opener(content)):
            return stage.stage_node(root, platform, 'x64')

    def test_stages_only_the_exact_binary_and_license(self):
        for platform in ('win', 'darwin'):
            with self.subTest(platform=platform), tempfile.TemporaryDirectory() as tmp:
                (Path(tmp) / 'node_modules').mkdir()
                result = self.run_stage(tmp, platform, archive(platform))
                binary = Path(result['binary'])
                self.assertEqual(binary.read_bytes(), b'node binary')
                self.assertEqual((binary.parent.parent / 'LICENSE').read_bytes(), b'license')
                self.assertEqual(result['binary_sha256'], hashlib.sha256(b'node binary').hexdigest())
                with self.assertRaises(FileExistsError):
                    self.run_stage(tmp, platform, archive(platform))
                self.assertEqual(binary.read_bytes(), b'node binary')

    def test_rejects_wrong_digest_before_creating_a_package(self):
        with tempfile.TemporaryDirectory() as tmp:
            modules = Path(tmp) / 'node_modules'
            modules.mkdir()
            with self.assertRaisesRegex(ValueError, 'checksum'):
                self.run_stage(tmp, 'darwin', archive('darwin'), '0' * 64)
            self.assertFalse((modules / 'node-darwin-x64').exists())

    def test_rejects_duplicate_binary_entries(self):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / 'node_modules').mkdir()
            with self.assertRaisesRegex(ValueError, 'Invalid Node archive member'):
                self.run_stage(tmp, 'darwin', archive('darwin', duplicate=True))


if __name__ == '__main__':
    unittest.main()
