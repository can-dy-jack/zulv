#!/usr/bin/env bash
# 由 assets/logo/zulv-mark.svg 生成网页和桌面端用到的全部图标。
# 依赖(macOS):rsvg-convert(brew install librsvg)、magick(brew install imagemagick)、iconutil(系统自带)。
# 用法:bash scripts/build-icons.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT/assets/logo/zulv-mark.svg"
WEB="$ROOT/apps/web/public"
DESKTOP="$ROOT/apps/desktop/public"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

for tool in rsvg-convert magick iconutil; do
  command -v "$tool" >/dev/null || { echo "缺少 $tool" >&2; exit 1; }
done

# 先渲染一张大图并裁掉四周透明边,后面所有尺寸都从这张紧凑的图缩放,图形在各尺寸里居中且占比一致。
rsvg-convert -w 2048 "$SRC" -o "$TMP/full.png"
magick "$TMP/full.png" -trim +repage "$TMP/mark.png"
BBOX="$(magick "$TMP/full.png" -format '%@' info:)" # 图形外框:宽x高+x+y(2048 画布上的像素)

# icon <边长> <图形占边长的比例> <输出文件>
icon() {
  local size="$1" ratio="$2" out="$3" inner
  inner="$(awk -v s="$size" -v r="$ratio" 'BEGIN { printf "%d", s * r }')"
  magick "$TMP/mark.png" -filter Lanczos -resize "${inner}x${inner}" \
    -background none -gravity center -extent "${size}x${size}" "PNG32:$out"
}

# ---- 网页 ----
icon 32 0.96 "$WEB/favicon-32x32.png"
icon 16 0.96 "$TMP/16.png"
icon 48 0.96 "$TMP/48.png"
magick "$TMP/16.png" "$WEB/favicon-32x32.png" "$TMP/48.png" "$WEB/favicon.ico"
icon 180 0.80 "$WEB/apple-touch-icon.png"
icon 192 0.86 "$WEB/icon-192.png"
icon 512 0.86 "$WEB/icon-512.png"

# SVG 版 favicon:viewBox 收到图形外框(留 2% 边),任何缩放下都清晰。
awk -v bbox="$BBOX" '
  BEGIN {
    split(bbox, a, /[x+]/); w = a[1]; h = a[2]; x = a[3]; y = a[4]
    k = 1024 / 2048; w *= k; h *= k; x *= k; y *= k
    side = (w > h ? w : h) * 1.04
    vx = x + w / 2 - side / 2; vy = y + h / 2 - side / 2
    printf "%.1f %.1f %.1f %.1f", vx, vy, side, side > "/dev/stdout"
  }' >"$TMP/viewbox"
sed -E "s|viewBox=\"0 0 1024 1024\" width=\"1024\" height=\"1024\"|viewBox=\"$(cat "$TMP/viewbox")\" width=\"64\" height=\"64\"|" \
  "$SRC" >"$WEB/favicon.svg"

# ---- 桌面 ----
icon 32 0.96 "$DESKTOP/favicon-32x32.png"
cp "$WEB/favicon.ico" "$DESKTOP/favicon.ico"

# macOS Dock 图标(打包后的 icon.icns、开发时 main.ts 设的 icon.png)用带底板的版本,
# 其余场合都是上面不带底板的图形。带底板版从 zulv-mark.svg 派生:去掉描边、套一个圆角方块底板。
APP_SVG="$ROOT/assets/logo/zulv-app.svg"
SQUIRCLE="$(awk 'BEGIN {
  n = 5; a = 412; c = 512; steps = 240; pi = 3.14159265358979
  for (i = 0; i < steps; i++) {
    t = i / steps * 2 * pi; co = cos(t); si = sin(t)
    x = c + a * (co < 0 ? -1 : 1) * exp(log((co < 0 ? -co : co) + 1e-12) * 2 / n)
    y = c + a * (si < 0 ? -1 : 1) * exp(log((si < 0 ? -si : si) + 1e-12) * 2 / n)
    printf "%s%.1f %.1f", (i ? "L" : "M"), x, y
  }
  printf "Z"
}')"
DEFS='<linearGradient id="appBg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3a5a9c"/><stop offset="1" stop-color="#0f1a38"/></linearGradient>
    <radialGradient id="appGlow" cx="512" cy="470" r="440" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#6aaeff" stop-opacity=".5"/><stop offset="1" stop-color="#6aaeff" stop-opacity="0"/></radialGradient>
    <linearGradient id="appRim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".5"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <filter id="appShadow" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="12" stdDeviation="14" flood-color="#050a1a" flood-opacity=".45"/></filter>
    <filter id="appMarkShadow" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="12" stdDeviation="14" flood-color="#050a1a" flood-opacity=".4"/></filter>'
BASE="<path d=\"$SQUIRCLE\" fill=\"url(#appBg)\" filter=\"url(#appShadow)\"/>
  <path d=\"$SQUIRCLE\" fill=\"url(#appGlow)\"/>
  <path d=\"$SQUIRCLE\" fill=\"none\" stroke=\"url(#appRim)\" stroke-width=\"3\"/>"
DEFS="$DEFS" BASE="$BASE" perl -0pe '
  s{\s*<!-- 外描边.*?</g>}{}s;                                  # 去掉描边(底板自己提供对比)
  s{</defs>}{  $ENV{DEFS}\n  </defs>};
  s{(<g transform="translate\(512 512\) )scale\(\.95\)}{$ENV{BASE}\n  $1scale(.64)}; # 图形缩到底板里
  s{(<g transform="translate\(512 512\) scale\(\.64\)[^>]*?)>}{$1 filter="url(#appMarkShadow)">};
' "$SRC" >"$APP_SVG"
rsvg-convert -w 1024 "$APP_SVG" -o "$TMP/app-1024.png"
cp "$TMP/app-1024.png" "$DESKTOP/icon.png"

ICONSET="$TMP/zulv.iconset"
mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  magick "$TMP/app-1024.png" -filter Lanczos -resize "${s}x${s}" "PNG32:$ICONSET/icon_${s}x${s}.png"
  magick "$TMP/app-1024.png" -filter Lanczos -resize "$((s * 2))x$((s * 2))" "PNG32:$ICONSET/icon_${s}x${s}@2x.png"
done
iconutil -c icns "$ICONSET" -o "$DESKTOP/icon.icns"

echo "已生成图标:"
echo "  $WEB"
echo "  $DESKTOP"
