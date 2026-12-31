"""Exercise release signatures against a disposable GnuPG home and D-Bus keyring."""
from pathlib import Path
import os
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class ReleaseSigningTest(unittest.TestCase):
    def test_key_creation_signing_and_tamper_rejection(self):
        with tempfile.TemporaryDirectory(prefix='tiller-signing-test-') as scratch:
            base = Path(scratch)
            home, runtime = base / 'home', base / 'runtime'
            home.mkdir(mode=0o700)
            runtime.mkdir(mode=0o700)
            env = dict(os.environ, HOME=str(home), XDG_RUNTIME_DIR=str(runtime),
                       XDG_DATA_HOME=str(home / 'data'), XDG_CONFIG_HOME=str(home / 'config'),
                       XDG_CACHE_HOME=str(home / 'cache'), GNOME_KEYRING_CONTROL=str(runtime / 'keyring'),
                       TILLER_SIGNING_HOME=str(home / 'signing'))
            env.pop('SSH_AUTH_SOCK', None)
            script = r'''
set -eu
printf %s fixture-passphrase | gnome-keyring-daemon --unlock --components=secrets --control-directory "$GNOME_KEYRING_CONTROL" >/dev/null
python3 scripts/release-signing.py --public-key "$HOME/public.asc" init
printf %s valid > "$HOME/package.deb"
python3 scripts/release-signing.py --public-key "$HOME/public.asc" sign "$HOME/package.deb" "$HOME/package.deb.asc"
gpg --batch --homedir "$TILLER_SIGNING_HOME" --verify "$HOME/package.deb.asc" "$HOME/package.deb" >/dev/null 2>&1
if python3 scripts/release-signing.py --public-key "$HOME/public.asc" init >/dev/null 2>&1; then exit 1; fi
if python3 scripts/release-signing.py --public-key "$HOME/public.asc" sign "$HOME/package.deb" "$HOME/package.deb.asc" >/dev/null 2>&1; then exit 1; fi
printf %s tampered > "$HOME/package.deb"
if gpg --batch --homedir "$TILLER_SIGNING_HOME" --verify "$HOME/package.deb.asc" "$HOME/package.deb" >/dev/null 2>&1; then exit 1; fi
gpgconf --homedir "$TILLER_SIGNING_HOME" --kill gpg-agent
'''
            result = subprocess.run(['dbus-run-session', '--', 'sh', '-c', script], cwd=ROOT,
                                    env=env, text=True, capture_output=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
