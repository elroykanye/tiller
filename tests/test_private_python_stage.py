import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('stage_private_python', ROOT / 'scripts/stage-private-python.py')
stage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stage)


class PrivatePythonStageTest(unittest.TestCase):
    def test_only_the_pinned_archive_is_staged(self):
        with tempfile.TemporaryDirectory(prefix='tiller-python-stage-') as scratch:
            root = Path(scratch)
            good, bad, out = root / 'good', root / 'bad', root / 'out'
            good.write_bytes(b'fixture archive')
            bad.write_bytes(b'fixture altered')
            stage.ARCHIVES[('fixture', 'cpu')] = ('fixture-cpu', good.stat().st_size, hashlib.sha256(good.read_bytes()).hexdigest())
            with self.assertRaises(ValueError):
                stage.stage('fixture', 'cpu', out, bad)
            self.assertFalse(out.exists())
            stage.stage('fixture', 'cpu', out, good)
            self.assertEqual(out.read_bytes(), good.read_bytes())
            out.write_bytes(b'tampered archive')
            with self.assertRaises(ValueError):
                stage.stage('fixture', 'cpu', out, good)

    def test_manifest_excludes_pip_and_rejects_escaping_links(self):
        with tempfile.TemporaryDirectory(prefix='tiller-python-manifest-') as scratch:
            root = Path(scratch)
            python, gate, output = root / 'python.tar.gz', root / 'gate.zip', root / 'manifest.json'
            with tarfile.open(python, 'w:gz') as archive:
                for name in ('python/bin/python3.12', 'python/bin/pip', 'python/lib/python3.12/site-packages/pip/a.py'):
                    item = tarfile.TarInfo(name); item.size = 1; archive.addfile(item, io.BytesIO(b'x'))
            with zipfile.ZipFile(gate, 'w') as archive:
                archive.writestr('scripts/mcp_server.py', 'fixture')
            original = stage.VINCE_SHA256
            try:
                stage.VINCE_SHA256 = hashlib.sha256(gate.read_bytes()).hexdigest()
                stage.manifest(python, gate, output)
                data = json.loads(output.read_text())
                self.assertIn('python/bin/python3.12', data)
                self.assertIn('gate/scripts/mcp_server.py', data)
                self.assertNotIn('python/bin/pip', data)
                self.assertNotIn('python/lib/python3.12/site-packages/pip/a.py', data)
                with tarfile.open(python, 'w:gz') as archive:
                    item = tarfile.TarInfo('python/escape'); item.type = tarfile.SYMTYPE; item.linkname = '../../outside'; archive.addfile(item)
                with self.assertRaises(ValueError):
                    stage.manifest(python, gate, output)
            finally:
                stage.VINCE_SHA256 = original


if __name__ == '__main__':
    unittest.main()
