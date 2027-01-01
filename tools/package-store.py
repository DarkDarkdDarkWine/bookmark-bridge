"""在仓库根目录使用 python3 tools/package-store.py chrome offline。"""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def package(browser, mode):
    root = Path(__file__).resolve().parent.parent
    subprocess.run(["node", "build-store.mjs", browser, mode], cwd=root, check=True)
    build = root / "store-build" / f"{browser}-{mode}"
    manifest = json.loads((build / "manifest.json").read_text(encoding="utf-8"))
    if mode in ("draft", "offline") and (manifest.get("oauth2") or manifest["host_permissions"] or manifest["permissions"]):
        raise ValueError("离线包不应包含权限或 OAuth 配置。")
    if mode == "release" and ("key" in manifest or "identity" not in manifest["permissions"] or
                              bool(manifest.get("oauth2")) != (browser == "chrome") or
                              (build / "edge-auth.mjs").exists() != (browser == "edge")):
        raise ValueError("正式包身份配置无效。")
    filename = f'bookmark-bridge-{browser}-{mode}-{manifest["version"]}.zip'
    output = build.parent / filename
    with TemporaryDirectory(dir=build.parent) as staging:
        draft = Path(staging) / filename
        with ZipFile(draft, "x") as archive:
            for path in sorted(build.iterdir()):
                if not path.is_file() or path.is_symlink() or path.stat().st_nlink != 1:
                    raise ValueError("构建文件无效。")
                info = ZipInfo(path.name)
                info.external_attr = 0o100644 << 16
                archive.writestr(info, path.read_bytes(), compress_type=ZIP_DEFLATED)
        with ZipFile(draft) as archive:
            if archive.testzip() or json.loads(archive.read("manifest.json")) != manifest:
                raise ValueError("未通过压缩包校验。")
        draft.replace(output)
    print(sha256(output.read_bytes()).hexdigest(), filename)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="打包并回读直连扩展")
    parser.add_argument("browser", choices=("chrome", "edge"))
    parser.add_argument("mode", choices=("offline", "draft", "test", "release"), default="offline", nargs="?")
    args = parser.parse_args()
    package(args.browser, args.mode)
