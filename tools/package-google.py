"""生成 GitHub 的 Google Drive 脚本版附件。仅使用临时构建，保留已加载的扩展目录。"""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import stat
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent.parent
EXTENSION = """app.js audit-html.mjs background.js bridge.svg client.mjs compact.mjs
engine.mjs gdrive.mjs icon-128.png icon-16.png icon-32.png icon-48.png index.html
manifest.json native-check.mjs native-diff.mjs native-io.mjs native-panel.js
native-project.mjs native.mjs records.mjs store.mjs style.css""".split()
GUIDES = """README.md AGENTS.md docs/google-drive.md docs/store-readiness.md
只读对比.html extension/audit-data.mjs extension/compare.mjs extension/audit-html.mjs
fixtures/audit.html""".split()
DRIVE = """google/Code.gs google/appsscript.json google/compact.mjs google/migrate.mjs
shared/public/engine.mjs shared/public/records.mjs shared/public/gdrive.mjs
shared/public/store.mjs""".split()


def read(root, name):
    path = root / name
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or path.resolve() != path:
        raise ValueError(f"请检查发行文件路径 {name}")
    return path.read_bytes()


def archive(files):
    output = BytesIO()
    with ZipFile(output, "w") as z:
        for name, data in sorted(files.items()):
            item = ZipInfo(name, (2020, 1, 1, 0, 0, 0))
            item.create_system = 3
            item.external_attr = 0o100644 << 16
            z.writestr(item, data, compress_type=ZIP_DEFLATED, compresslevel=9)
    with ZipFile(output) as z:
        if z.namelist() != sorted(files) or any(z.read(n) != files[n] for n in files):
            raise ValueError("ZIP 回读校验失败")
    return output.getvalue()


def build(temp):
    subprocess.run(["node", "--input-type=module", "-e",
                    "import {buildGoogle} from './build-google.mjs';await buildGoogle(process.argv[1]);",
                    str(temp)], cwd=ROOT, check=True)
    extension = temp / "Chromium"
    if sorted(p.name for p in extension.iterdir()) != sorted(EXTENSION):
        raise ValueError("扩展清单与构建文件不一致")
    files = {"Chromium/" + n: read(extension, n) for n in EXTENSION}
    manifest = json.loads(files["Chromium/manifest.json"])
    version = manifest["version"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("请检查版本号")
    if (manifest["permissions"] != ["storage", "alarms", "bookmarks"]
            or manifest["host_permissions"] != ["https://script.google.com/*",
                                                 "https://script.googleusercontent.com/*"]
            or {"key", "oauth2", "content_scripts", "externally_connectable"} & manifest.keys()):
        raise ValueError("检查脚本版的权限和构建配置")
    guides = {n: read(ROOT, n) for n in GUIDES}
    files.update(guides)
    files.update({n: read(ROOT, n) for n in DRIVE})
    return {f"bookmark-bridge-google-drive-{version}.zip": archive(files),
            f"bookmark-bridge-docs-{version}.zip": archive(guides)}


def main():
    dest = ROOT / "dist"
    dest.mkdir(exist_ok=True)
    if not stat.S_ISDIR(dest.lstat().st_mode) or dest.resolve() != dest:
        raise ValueError("dist 必须为独立的实际目录")
    with TemporaryDirectory(prefix="bookmark-bridge-") as tmp:
        artifacts = build(Path(tmp).resolve())
    checksums = "".join(f"{sha256(data).hexdigest()}  {name}\n" for name, data in artifacts.items())
    artifacts["SHA256SUMS.txt"] = checksums.encode("ascii")
    with TemporaryDirectory(dir=dest) as staging:
        for name, data in artifacts.items():
            (Path(staging) / name).write_bytes(data)
        for name, data in artifacts.items():
            (Path(staging) / name).replace(dest / name)
            if read(dest, name) != data:
                raise ValueError(f"写入后校验失败 {name}")
    print(checksums, end="")


if __name__ == "__main__":
    main()
