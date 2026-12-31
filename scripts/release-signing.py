#!/usr/bin/python3
"""Create and use the local Tiller release key without putting its passphrase in arguments."""
import argparse
import fcntl
import os
from pathlib import Path
import secrets
import subprocess
import sys

import gi
gi.require_version('Secret', '1')
from gi.repository import Secret

REPO = Path(__file__).resolve().parents[1]
PUBLIC_KEY = REPO / 'packaging' / 'release-signing-key.asc'
HOME = Path(os.environ.get('TILLER_SIGNING_HOME', Path.home() / '.local/share/tiller-release-signing/gnupg')).expanduser().resolve()
SCHEMA = Secret.Schema.new('io.github.elroykanye.tiller.ReleaseSigning', Secret.SchemaFlags.NONE,
                           {'home': Secret.SchemaAttributeType.STRING})
ATTRS = {'home': str(HOME)}


def run_gpg(*args, secret=None):
    command = ['gpg', '--homedir', str(HOME), '--batch', '--no-tty', *map(str, args)]
    result = subprocess.run(command, input=None if secret is None else (secret + '\n').encode(),
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    if result.returncode:
        raise RuntimeError('GPG could not complete the signing operation. Check the Tiller release key and keyring.')
    return result.stdout


def fingerprint(*args):
    rows = run_gpg('--with-colons', '--fingerprint', *args).decode().splitlines()
    fingerprints = [row.split(':')[9] for row in rows if row.startswith('fpr:')]
    if len(fingerprints) != 1 or len(fingerprints[0]) != 40:
        raise RuntimeError('Expected exactly one Tiller release signing key.')
    return fingerprints[0]


def init(public_key):
    if HOME.exists() or public_key.exists():
        raise RuntimeError('A signing home or public key already exists; refusing to replace it.')
    HOME.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    HOME.mkdir(mode=0o700)
    phrase = secrets.token_urlsafe(48)
    if not Secret.password_store_sync(SCHEMA, ATTRS, Secret.COLLECTION_DEFAULT,
                                      'Tiller release signing key', phrase, None):
        raise RuntimeError('Could not store the signing passphrase in the system keyring.')
    run_gpg('--pinentry-mode', 'loopback', '--passphrase-fd', '0', '--quick-generate-key',
            'Tiller Releases <68631069+elroykanye@users.noreply.github.com>', 'ed25519', 'sign', '0', secret=phrase)
    key_id = fingerprint('--list-secret-keys')
    public = run_gpg('--armor', '--export', key_id)
    public_key.parent.mkdir(parents=True, exist_ok=True)
    with public_key.open('xb') as out:
        out.write(public)
    print(f'Created Tiller release signing key {key_id}.')
    print('Back up the private signing home and its keyring passphrase securely before publishing.')


def sign(package, signature, public_key):
    if not package.is_file() or not public_key.is_file() or not HOME.is_dir():
        raise RuntimeError('The package, public key or dedicated signing home is missing.')
    expected = fingerprint('--show-keys', public_key)
    if fingerprint('--list-secret-keys') != expected:
        raise RuntimeError('The dedicated private key does not match the checked-in public key.')
    phrase = Secret.password_lookup_sync(SCHEMA, ATTRS, None)
    if not phrase:
        raise RuntimeError('Unlock the system keyring containing the Tiller release passphrase.')
    if signature.exists():
        raise RuntimeError('The signature output already exists; refusing to replace it.')
    run_gpg('--pinentry-mode', 'loopback', '--passphrase-fd', '0', '--local-user', expected,
            '--armor', '--detach-sign', '--output', signature, package, secret=phrase)
    run_gpg('--verify', signature, package)
    print(f'Signed and verified {package.name} with {expected}.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--public-key', type=Path, default=PUBLIC_KEY)
    sub = parser.add_subparsers(dest='action', required=True)
    sub.add_parser('init')
    signer = sub.add_parser('sign')
    signer.add_argument('package', type=Path)
    signer.add_argument('signature', type=Path)
    args = parser.parse_args()
    HOME.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    lock_path = HOME.parent / '.release-signing.lock'
    with lock_path.open('a') as lock:
        os.chmod(lock_path, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        if args.action == 'init':
            init(args.public_key)
        else:
            sign(args.package, args.signature, args.public_key)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(f'Tiller release signing: {error}', file=sys.stderr)
        sys.exit(1)
