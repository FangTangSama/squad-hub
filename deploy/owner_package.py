"""Prepare a one-time Mac owner handover. No private material in the ZIP."""
import argparse
import hashlib
import re
from pathlib import Path
from zipfile import ZipFile, ZipInfo

from publish import bundle, origin, public_code, publisher_key


def build(update, out, code):
    with update.open("rb") as source:
        version = bundle(source)
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    if version != "0.5.1" or not re.fullmatch("SH1-[0-9a-f]{64}", code):
        raise ValueError("Wrong migration version or public code")
    instructions = f"""SquadHub 0.4.2 升级到 0.5.1

请在原有 Mac 上操作。保留现有启动器、配置、数据库和文件盘。不要重复运行 Setup.command。
只接受你信任的发布者提供的包。先核对整个外层 ZIP 的 SHA-256，再解压到新目录。
本次安装会在当前 Mac 服务账户下运行新版程序。若 macOS 拦截脚本，请先核对来源及内容，不要关闭系统安全防护。

一、升级
保持原服务运行。双击 Update.command，或在该目录的终端运行 /bin/bash ./Update.command。
脚本只与本机服务通信。核对下面的内部更新包 SHA-256，输入 YES，再输入现任房主的成员密钥。输入不显示，不要发给任何人。
{digest}
安装可能短暂中断通话。直播和文件传输可能延迟安装。脚本等待三分钟，超时不代表失败，不要重复上传。
核对服务和 Windows 更新清单都变成 0.5.1。Windows 用户在本机设置检查更新，挂断后自行点击安装。

二、单独确认权限交接
升级本身不会改变房主。刷新小队网页，现任房主打开「用户设置 → 本机 → 小队权限」。
选择你同意接任的成员，与本人通过可靠渠道核对下面的公开校验码。只复制下一行，也可从 publisher-code.txt 复制。
{code}
选择「绑定发布者并交接房主」，认真检查姓名和完整校验码后再确认。
对方会取得房主权限并能访问全部私密频道。校验码对应的凭据持有人以后可在这台 Mac 上发布并运行服务程序。
应用内不能更换发布者。将来转让房主不转移发布权。若不同意或校验码不符，请勿确认。
"""
    files = {
        "Update.command": Path(__file__).with_name("Update.command").read_bytes(),
        "version.txt": version.encode(),
        "sha256": digest.encode(),
        "publisher-code.txt": code.encode(),
        "README.txt": instructions.encode("utf-8"),
        "release.zip": update.read_bytes(),
    }
    if hashlib.sha256(files["release.zip"]).hexdigest() != digest:
        raise ValueError("Package changed while reading")
    with ZipFile(out, "x") as z:
        for name, data in files.items():
            entry = ZipInfo("SquadHub-Owner-0.5.1/" + name)
            entry.create_system = 3
            entry.external_attr = (0o100755 if name == "Update.command" else 0o100644) << 16
            z.writestr(entry, data)
    with ZipFile(out) as z:
        if z.testzip() is not None:
            raise ValueError("Owner ZIP failed verification")
    with out.open("rb") as f:
        print("Owner ZIP SHA256", hashlib.file_digest(f, "sha256").hexdigest())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("hub")
    parser.add_argument("update", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    build(args.update, args.out, public_code(publisher_key(origin(args.hub))))
