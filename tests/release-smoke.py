"""Loopback-only release rehearsal. Usage: python -B tests/release-smoke.py OLD_HUB NEW_HUB UPDATE_ZIP
Use two native test service builds and a staged update. No installer runs.
Requires cryptography for independent Ed25519 verification.
"""
from base64 import b64decode
from contextlib import contextmanager
from hashlib import blake2b, sha256
from http.client import HTTPConnection
import json
from pathlib import Path
import secrets
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from zipfile import ZipFile

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

ROOT = Path(__file__).resolve().parents[1]
INSTALLER = 'SquadHub-setup.exe'


def verify(data, signature, version):
    cfg = json.loads((ROOT / 'src-tauri/tauri.windows.conf.json').read_text())
    key = b64decode(b64decode(cfg['plugins']['updater']['pubkey']).splitlines()[1])
    _, raw, trusted, global_sig = b64decode(signature).splitlines()
    signed = b64decode(raw)
    assert signed[:2] == b'ED' and signed[2:10] == key[2:10]
    pub = Ed25519PublicKey.from_public_bytes(key[10:])
    pub.verify(signed[10:], blake2b(data).digest())
    assert trusted.startswith(b'trusted comment: ')
    pub.verify(b64decode(global_sig), signed[10:] + trusted[len(b'trusted comment: '):])
    assert ('version:' + version).encode() in trusted.split(b'\t')


def request(port, method, path, status=200, body=None, token=None, **headers):
    if token:
        headers['Authorization'] = 'Bearer ' + token
    conn = HTTPConnection('127.0.0.1', port, timeout=15)
    try:
        conn.request(method, path, body=body, headers=headers)
        response = conn.getresponse()
        result = response.read()
        assert response.status == status, (method, path, response.status)
        return result
    finally:
        conn.close()


@contextmanager
def service(exe, state, release):
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    child = subprocess.Popen([exe, '-data', state, '-release', release, '-listen',
                              '127.0.0.1:' + str(port)], stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL)
    try:
        for _ in range(80):
            if child.poll() is not None:
                raise RuntimeError('Test service exited')
            try:
                ready = json.loads(request(port, 'GET', '/health/ready'))
                break
            except ConnectionRefusedError:
                time.sleep(.1)
        else:
            raise RuntimeError('No health response')
        yield port, ready['version']
    finally:
        if child.poll() is None:
            child.terminate()
        child.wait(timeout=10)


def main(old, new, package):
    if not __debug__:
        raise RuntimeError('Assertions must be enabled')
    version = json.loads((ROOT / 'package.json').read_text())['version']
    payload = package.read_bytes()
    digest = sha256(payload).hexdigest()
    with ZipFile(package) as z:
        assert z.testzip() is None
        assert z.read('version.txt').decode().strip() == version
        exe = z.read(INSTALLER)
        sig = z.read(INSTALLER + '.sig').decode().strip()
        verify(exe, sig, version)
    print('Verified update signature and trusted version', version, flush=True)
    with TemporaryDirectory(dir=ROOT / '.tools') as folder:
        state = Path(folder)
        release = state / 'fixture'
        release.mkdir()
        subprocess.run([old, '-data', state, '-init', 'Owner,Peer'], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        member = json.loads((state / 'hub.json').read_text())['Members']['Owner']
        publisher = secrets.token_hex(32)
        with service(old, state, release) as (port, previous):
            assert previous != version
            bind = dict(action='bind', target='Owner', confirm=True,
                        code='SH1-' + sha256(publisher.encode()).hexdigest())
            request(port, 'POST', '/api/roles', 204, json.dumps(bind), member)
            request(port, 'POST', '/api/admin/updates/' + version, 202, payload, publisher,
                    **{'X-SHA256': digest, 'Content-Type': 'application/zip'})
            assert any((state / sub / 'sha256').read_text().strip() == digest
                       for sub in ('queued', 'pending') if (state / sub / 'sha256').is_file())
            print('Old service', previous, 'accepted staged package on loopback')
        # Simulate handoff without running the macOS launcher on Windows.
        for sub in ('queued', 'pending'):
            if (state / sub).exists():
                (state / sub).rename(state / 'staged-copy')
        (release / INSTALLER).write_bytes(exe)
        (release / (INSTALLER + '.sig')).write_text(sig)
        with service(new, state, release) as (port, current):
            assert current == version
            profile = json.loads(request(port, 'POST', '/api/join', token=member))
            assert profile['serverVersion'] == version and profile['user'] == 'Owner'
            directory = json.loads(request(port, 'GET', '/api/channels', token=member))
            assert directory['roles']['publisher'] == 'Owner'
            feed = json.loads(request(port, 'GET', '/updates/latest.json'))
            item = feed['platforms']['windows-x86_64']
            endpoint = '/updates/' + version + '/' + INSTALLER
            assert feed['version'] == version and item['signature'] == sig
            assert item['url'] == f'http://127.0.0.1:{port}' + endpoint
            assert request(port, 'GET', endpoint) == exe
            print('New service ready, existing identity, publisher, feed and installer verified')


if __name__ == '__main__':
    main(*(Path(arg).resolve() for arg in sys.argv[1:]))
