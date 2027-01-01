#!/bin/zsh
set -eu
umask 077
cd "${0:A:h}"
if ! command -v node >/dev/null; then
  print "请先安装 Node.js 22 或更新版本。"
  exit 1
fi
exec node mac/safari-guide.mjs
