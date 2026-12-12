"""Build the production NSIS bundle, or two independently signed local fixtures."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / ".tools"
CLI = ["node", "node_modules/@tauri-apps/cli/tauri.js"]
NSIS = ROOT / "src-tauri/target/release/bundle/nsis"


def make(version, key, dest, fixture=False):
    pub = key.with_suffix(".key.pub").read_text().strip()
    if not fixture:
        config = json.loads(Path("src-tauri/tauri.windows.conf.json").read_text())
        if pub != config["plugins"]["updater"]["pubkey"]:
            raise RuntimeError("Signing key does not match the production public key")
    # Tauri includes the GNU WebView2Loader.dll automatically. Keep the
    # downloaded NSIS cache on the same volume as the bundle.
    override = {"build": {"beforeBuildCommand": None}, "bundle": {"useLocalToolsDir": True}}
    product = "SquadHub"
    if fixture:
        product = "SquadHubUpdateTest"
        override.update(productName=product, identifier="dev.squadhub.updatetest",
                        mainBinaryName=product, version=version,
                        plugins={"updater": {"pubkey": pub, "dangerousInsecureTransportProtocol": True}})
    cfg = TOOLS / "nsis-build.json"
    cfg.write_text(json.dumps(override))
    env = dict(os.environ, TAURI_SIGNING_PRIVATE_KEY=str(key), TAURI_SIGNING_PRIVATE_KEY_PASSWORD="")
    cmd = CLI + ["build", "--ci", "--bundles", "nsis", "--config", str(cfg), "--", "--locked", "--offline"]
    with subprocess.Popen(cmd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as proc:
        for line in proc.stdout:
            text = line.decode("utf-8", "replace").rstrip()
            if "signature" not in text.lower() and "pubkey" not in text.lower():
                print(re.sub(r"[A-Za-z0-9_+/=-]{40,}", "[redacted]", text), flush=True)
        if proc.wait():
            raise SystemExit("Tauri NSIS build failed")
    matches = list(NSIS.glob(f"{product}_{version}_*-setup.exe"))
    if len(matches) != 1:
        raise RuntimeError("NSIS output missing or ambiguous")
    script = (NSIS.parents[1]/"nsis/x64/installer.nsi").read_text(encoding="utf-8")
    if "WebView2Loader.dll" not in script or product not in script:
        raise RuntimeError("NSIS executable or WebView2 loader missing")
    dest.mkdir(parents=True, exist_ok=True)
    for ext in ["", ".sig"]:
        shutil.copyfile(str(matches[0])+ext, dest/("SquadHub-setup.exe"+ext))
    print("Signed", product, version)


if __name__ == "__main__":
    os.chdir(ROOT)
    parser = argparse.ArgumentParser()
    parser.add_argument("--fixtures", action="store_true")
    args = parser.parse_args()
    if args.fixtures:
        with tempfile.TemporaryDirectory(prefix="SquadHubSigningTest-") as temp:
            key = Path(temp) / "test.key"
            subprocess.run(CLI + ["signer", "generate", "--ci", "-w", str(key)],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
            for v in ("0.4.2", "0.5.1"):
                make(v, key, TOOLS / ("nsis-" + v), True)
    else:
        make(json.loads(Path("package.json").read_text())["version"],
             Path.home()/".squadhub-keys/windows-updater.key", TOOLS/"nsis-production")
