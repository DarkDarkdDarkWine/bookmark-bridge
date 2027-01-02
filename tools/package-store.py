"""在仓库根目录使用 python3 tools/package-store.py chrome offline。"""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import stat
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

LOCALE_FILE = "_locales/zh_CN/messages.json"
PACKAGE_FILES = frozenset("""
    app.js background.js bridge.svg client-core.mjs client.mjs compact.mjs consent.mjs drive.mjs engine.mjs
    icon-16.png icon-32.png icon-48.png icon-128.png identity.mjs index.html manifest.json
    native-check.mjs native-diff.mjs native-io.mjs native-panel.js native-project.mjs native.mjs
    privacy.html records.mjs store.mjs style.css
""".split()) | {LOCALE_FILE}


def package_files(build, relay):
    expected = PACKAGE_FILES | ({"edge-auth.mjs"} if relay else set())
    folders = ("", "_locales", "_locales/zh_CN")
    paths = {}
    for folder in folders:
        directory = build / folder
        if not stat.S_ISDIR(directory.lstat().st_mode):
            raise ValueError("构建目录无效。")
        for path in directory.iterdir():
            name = path.relative_to(build).as_posix()
            info = path.lstat()
            if getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                raise ValueError("构建目录包含链接。")
            if stat.S_ISDIR(info.st_mode) and name in folders:
                continue
            if name not in expected or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError("构建目录包含未知文件或链接。")
            paths[name] = path
    if paths.keys() != expected:
        raise ValueError("构建文件不完整。")
    return paths


def package(browser, mode):
    root = Path(__file__).resolve().parent.parent
    subprocess.run(["node", "build-store.mjs", browser, mode], cwd=root, check=True)
    build = root / "store-build" / f"{browser}-{mode}"
    files = package_files(build, browser == "edge" and mode in ("test", "release"))
    manifest = json.loads(files["manifest.json"].read_text(encoding="utf-8"))
    messages = json.loads(files[LOCALE_FILE].read_text(encoding="utf-8"))
    fields = {"extensionName": manifest["name"], "extensionDescription": manifest["description"],
              "actionTitle": manifest["action"]["default_title"]}
    if manifest.get("default_locale") != "zh_CN" or any(
        placeholder != f"__MSG_{key}__" or not messages[key]["message"].strip()
        for key, placeholder in fields.items()
    ):
        raise ValueError("扩展语言配置无效。")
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
            for name, path in sorted(files.items()):
                info = ZipInfo(name)
                info.external_attr = 0o100644 << 16
                archive.writestr(info, path.read_bytes(), compress_type=ZIP_DEFLATED)
        with ZipFile(draft) as archive:
            if (archive.testzip() or archive.namelist() != sorted(files) or
                    json.loads(archive.read("manifest.json")) != manifest or
                    json.loads(archive.read(LOCALE_FILE)) != messages):
                raise ValueError("未通过压缩包校验。")
        draft.replace(output)
    print(sha256(output.read_bytes()).hexdigest(), filename)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="打包并回读直连扩展")
    parser.add_argument("browser", choices=("chrome", "edge"))
    parser.add_argument("mode", choices=("offline", "draft", "test", "release"), default="offline", nargs="?")
    args = parser.parse_args()
    package(args.browser, args.mode)
