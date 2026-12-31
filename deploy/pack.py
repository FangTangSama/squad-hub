"""Package freshly built SquadHub binaries into a new local release directory."""
import argparse
import hashlib
import json
import os
import re
import subprocess
import tomllib
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / ".tools"
LK = TOOLS / "lkmac/livekit/1.14.0"
INSTALLER = "SquadHub-setup.exe"
MAC_MAGIC = bytes.fromhex("cffaedfe0c000001")
LIVEKIT_HASH = "6140a445515da1054c7811d68721e36ea0a4da37cda4abd515153f5329bc3fe6"


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def notices(dirs):
    found = {}
    for folder in dirs:
        if folder.is_dir():
            for p in sorted(folder.iterdir()):
                if (p.is_file() and p.name.upper().startswith(
                    ("LICENSE", "LICENCE", "COPYING", "NOTICE")
                ) and p.stat().st_size < 500_000):
                    found.setdefault((folder.name, p.name), p.read_text("utf-8", errors="replace"))
    return "\n\n".join(f"--- {a} / {b} ---\n{body}" for (a, b), body in sorted(found.items())).encode()


def archive(path, entries, executable=()):
    with ZipFile(path, "x", ZIP_DEFLATED, compresslevel=6) as z:
        for name, source in entries.items():
            data = source if isinstance(source, bytes) else source.read_bytes()
            mode = 0o755 if name.rsplit("/", 1)[-1] in executable else 0o644
            entry = ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = (0o100000 | mode) << 16
            if name.endswith(".command"):
                data = data.replace(b"\r\n", b"\n")
            z.writestr(entry, data, compress_type=ZIP_DEFLATED, compresslevel=6)
    with ZipFile(path) as z:
        if z.testzip() or set(z.namelist()) != set(entries):
            raise RuntimeError(f"Archive validation failed: {path.name}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True, help="A new directory for release output")
    args = parser.parse_args()
    win = TOOLS / "nsis-production"
    hub, launcher, livekit = TOOLS / "squadhub", TOOLS / "launcher", LK / "bin/livekit-server"
    version = json.loads((ROOT / "package.json").read_text("utf-8"))["version"]
    if not re.fullmatch(r"(0|[1-9][0-9]{0,7})(\.(0|[1-9][0-9]{0,7})){2}", version):
        raise RuntimeError("Invalid version")
    tauri = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text("utf-8"))
    npm = json.loads((ROOT / "package-lock.json").read_text("utf-8"))
    cargo = tomllib.loads((ROOT / "src-tauri/Cargo.toml").read_text("utf-8"))
    lock = tomllib.loads((ROOT / "src-tauri/Cargo.lock").read_text("utf-8"))
    hub_source = (ROOT / "server/main.go").read_text("utf-8")
    server = re.search(r'^var serverVersion = "([^"]+)"$', hub_source, re.MULTILINE)
    rust_versions = {p["version"] for p in lock["package"] if p["name"] == cargo["package"]["name"]}
    if (not server or any(v != version for v in (tauri["version"], npm["version"],
            npm["packages"][""]["version"], cargo["package"]["version"], server[1]))
            or rust_versions != {version}):
        raise RuntimeError("Source versions disagree")
    if digest(livekit) != LIVEKIT_HASH:
        raise RuntimeError("Unexpected LiveKit binary")
    for binary in (hub, launcher, livekit):
        with binary.open("rb") as f:
            if f.read(8) != MAC_MAGIC:
                raise RuntimeError(f"Not an arm64 Mach-O: {binary.name}")
    exe = win / INSTALLER
    sig = win / (INSTALLER + ".sig")
    named = ROOT / "src-tauri/target/release/bundle/nsis" / f"SquadHub_{version}_x64-setup.exe"
    with exe.open("rb") as f:
        if f.read(2) != b"MZ":
            raise RuntimeError("Invalid Windows installer")
    if digest(exe) != digest(named) or digest(sig) != digest(named.with_suffix(".exe.sig")):
        raise RuntimeError("NSIS artifacts do not match this version")
    if not 0 < sig.stat().st_size <= 8192:
        raise RuntimeError("Invalid updater signature size")

    out = args.out.resolve()
    out.mkdir(parents=True)
    version_file = (version + "\n").encode("ascii")
    update = out / f"SquadHub-{version}-update.zip"
    archive(update, {"version.txt": version_file, "squadhub": hub, "livekit-server": livekit,
                     INSTALLER: exe, INSTALLER + ".sig": sig}, ("squadhub", "livekit-server"))
    if update.stat().st_size > 192 << 20:
        raise RuntimeError("Update exceeds server limit")
    mac = out / "SquadHub-Mac-Server-arm64.zip"
    mac_dir = mac.stem
    packages = json.loads((ROOT / "package-lock.json").read_text("utf-8"))["packages"]
    goroot = Path(os.environ.get("GOROOT") or TOOLS / "go")
    gopath = Path((os.environ.get("GOPATH") or str(TOOLS / "gopath")).split(os.pathsep)[0])
    mac_files = {
        "launcher": launcher, "release.zip": update, "version.txt": version_file,
        "sha256": (digest(update) + "\n").encode("ascii"), "README.md": ROOT / "README.md",
        "licenses/LiveKit-LICENSE": LK / "LICENSE", "licenses/LiveKit-NOTICE": LK / "NOTICE",
        "licenses/RNNoise-LICENSE.txt": ROOT / "public/third-party/RNNoise-LICENSE.txt",
        "licenses/frontend.txt": notices(ROOT / d for d, pkg in packages.items() if d and not pkg.get("dev")),
        "licenses/Go.txt": notices([goroot, *(p.parent for p in
            (gopath / "pkg/mod").rglob("go.mod") if "@" in p.parent.name)]),
    }
    notes = ROOT / f"docs/{version}.md"
    if notes.is_file():
        mac_files[f"docs/{version}.md"] = notes
    for name in ("Setup.command", "Start.command", "InstallLogin.command"):
        mac_files[name] = ROOT / "deploy" / name
    archive(mac, {f"{mac_dir}/{name}": item for name, item in mac_files.items()},
            ("launcher", "Setup.command", "Start.command", "InstallLogin.command"))

    installer = out / f"SquadHub-{version}-Windows-x64-setup.exe"
    installer.write_bytes(exe.read_bytes())
    signature = installer.with_suffix(".exe.sig")
    signature.write_bytes(sig.read_bytes())
    # The source ZIP contains exactly the committed tree, never local credentials or build caches.
    source = out / "SquadHub-Source.zip"
    subprocess.run(["git", "archive", "--format=zip", "--prefix=SquadHub-Source/",
                    "-o", str(source), "HEAD"], cwd=ROOT, check=True)
    with ZipFile(source) as z:
        if z.testzip():
            raise RuntimeError("Source archive validation failed")
    (out / "README.md").write_bytes((ROOT / "README.md").read_bytes())
    files = [mac, installer, signature, update, source]
    (out / "SHA256SUMS.txt").write_text(
        "".join(f"{digest(f)}  {f.name}\n" for f in files), encoding="ascii", newline="\n")
    print(f"Packaged SquadHub {version}: {out}")


if __name__ == "__main__":
    main()
