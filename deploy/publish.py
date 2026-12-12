"""Queue a signed Windows + Mac SquadHub release on the squad's Tailscale hub."""
import argparse
import getpass
import json
import os
import secrets
import hashlib
import http.client
import re
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import BadZipFile, ZipFile

VERSION = re.compile(r"(0|[1-9][0-9]{0,7})(\.(0|[1-9][0-9]{0,7})){2}")
HOST = re.compile(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.ts\.net")
ENTRIES = {"version.txt", "squadhub", "livekit-server", "SquadHub-setup.exe", "SquadHub-setup.exe.sig"}
MAX_BYTES = 192 << 20


def origin(value):
    url = urlsplit(value)
    if (url.scheme != "https" or not HOST.fullmatch(url.netloc)
            or url.path not in ("", "/") or url.query or url.fragment):
        raise ValueError("Supply the hub's HTTPS .ts.net address without a path or port")
    return url.netloc


def bundle(stream):
    with ZipFile(stream) as z:
        names = z.namelist()
        if len(names) != len(ENTRIES) or set(names) != ENTRIES:
            raise ValueError("Expected the five-entry update ZIP, not the Mac install ZIP")
        info = z.getinfo("version.txt")
        if not 0 < info.file_size <= 64:
            raise ValueError("Invalid release version file")
        version = z.read(info).decode("ascii").strip()
        if not VERSION.fullmatch(version):
            raise ValueError("Invalid release version")
    stream.seek(0)
    return version


def queue(host, stream, version, size, sha, key):
    # HTTPSConnection validates TLS by default and does not follow redirects.
    conn = http.client.HTTPSConnection(host, timeout=120)
    try:
        conn.request("POST", f"/api/admin/updates/{version}", body=stream, headers={
            "Authorization": f"Bearer {key}", "Content-Type": "application/zip",
            "Content-Length": str(size), "X-SHA256": sha,
        })
        return conn.getresponse().status
    finally:
        conn.close()


def publisher_key(host, initialize=False):
    # Pin the destination at creation. Never send the bearer to another host.
    folder = Path.home() / ".squadhub-keys"
    path = folder / "server-publisher.json"
    if initialize:
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            pass
        else:
            with os.fdopen(fd, "w", encoding="ascii") as f:
                json.dump({"host": host, "secret": secrets.token_hex(32)}, f)
    if not path.is_file():
        raise SystemExit("Missing server-publisher.json. Recover the original or run --init only for first binding.")
    data = json.loads(path.read_text(encoding="ascii"))
    if not isinstance(data, dict) or data.get("host") != host:
        raise SystemExit("Publisher destination differs from the registered host.")
    key = data.get("secret")
    if not isinstance(key, str) or not re.fullmatch(r"[a-f0-9]{64}", key):
        raise SystemExit("Invalid publisher credential file.")
    return key


def public_code(key):
    return "SH1-" + hashlib.sha256(key.encode("ascii")).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("hub")
    parser.add_argument("zip", type=Path, nargs="?")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--init", action="store_true", help="Create or reuse a local credential and display its public binding code only")
    group.add_argument("--legacy-owner", action="store_true", help="First migration from 0.4.x only, using the current owner's own key")
    args = parser.parse_args()
    try:
        host = origin(args.hub)
        if args.init:
            if args.zip:
                parser.error("--init does not upload a ZIP")
            print(public_code(publisher_key(host, initialize=True)))
            return
        if not args.zip:
            parser.error("supply the update ZIP")
        with args.zip.open("rb") as f:
            size = f.seek(0, 2)
            if not 0 < size <= MAX_BYTES:
                raise ValueError("Invalid update size")
            f.seek(0)
            version = bundle(f)
            digest = hashlib.file_digest(f, "sha256").hexdigest()
            f.seek(0)
            print(f"Queue {version} on https://{host} (SHA-256 {digest})")
            if args.legacy_owner:
                # Refuse any getpass platform fallback that would display the key.
                import warnings
                with warnings.catch_warnings():
                    warnings.simplefilter("error", getpass.GetPassWarning)
                    key = getpass.getpass("SquadHub owner key (not shown): ").strip()
                if not key or not key.isascii() or not key.isprintable():
                    raise ValueError("Missing or invalid owner key")
            else:
                key = publisher_key(host)
            status = queue(host, f, version, size, digest, key)
    except (OSError, EOFError, ValueError, BadZipFile, http.client.HTTPException,
            getpass.GetPassWarning):
        raise SystemExit("Upload failed: check the local update ZIP, HTTPS address and terminal; no credentials logged.")
    if status != 202:
        raise SystemExit(f"Hub returned HTTP {status}. Check publisher authorization, version, or an existing pending update.")
    print(f"Queued {version} (HTTP 202). Check server health and the Windows update feed before declaring success.")


if __name__ == "__main__":
    main()
