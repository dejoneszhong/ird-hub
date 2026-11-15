#!/bin/sh
# 校验两处页面样式含 shared/theme-tokens.css 全部令牌行
set -eu
cd /opt/docker/ird-hub
for f in gst/static/style.css payroll/src/server/page.ts; do
  sed "1d" shared/theme-tokens.css | while IFS= read -r line; do grep -qF -- "$line" "$f" || { echo "不同步: $f"; exit 1; }; done
done
echo "theme tokens in sync"
