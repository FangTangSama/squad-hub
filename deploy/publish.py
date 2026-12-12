"""Queue a signed Windows + Mac SquadHub release on the owner's Tailscale hub."""
import argparse
import getpass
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("hub")
    parser.add_argument("zip", type=Path)
    args = parser.parse_args()
    try:
        host = origin(args.hub)
        with args.zip.open("rb") as f:
            size = f.seek(0, 2)
            if not 0 < size <= MAX_BYTES:
                raise ValueError("Invalid update size")
            f.seek(0)
            version = bundle(f)
            digest = hashlib.file_digest(f, "sha256").hexdigest()
            f.seek(0)
            print(f"Queue {version} on https://{host} (SHA-256 {digest})")
            # Refuse any getpass platform fallback that would display the key.
            import warnings
            with warnings.catch_warnings():
                warnings.simplefilter("error", getpass.GetPassWarning)
                key = getpass.getpass("SquadHub owner key (not shown): ").strip()
            if not key or not key.isascii() or not key.isprintable():
                raise ValueError("Missing or invalid owner key")
            status = queue(host, f, version, size, digest, key)
    except (OSError, EOFError, ValueError, BadZipFile, http.client.HTTPException,
            getpass.GetPassWarning):
        raise SystemExit("Upload failed: check the local update ZIP, HTTPS address and terminal; no credentials logged.")
    if status != 202:
        raise SystemExit(f"Hub returned HTTP {status}. Check owner access, version, or an existing pending update.")
    print(f"Queued {version} (HTTP 202). Wait for the server to become idle and healthy.")


if __name__ == "__main__":
    main()
