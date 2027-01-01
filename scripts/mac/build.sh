#!/bin/bash
# Run from the repository root on Apple Silicon with Xcode, Bun and npm.
set -euo pipefail
bun run build
out=$(mktemp -d)
app="$out/PMX Canvas.app"
contents="$app/Contents"
r="$contents/Resources"
mkdir -p "$contents/MacOS" "$r/plugin" "$out/PMX.iconset"
bash scripts/mac/compile.sh "$contents/MacOS/PMX Canvas"
cat > "$contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.pskoett.pmx.canvas.prototype</string>
<key>CFBundleName</key><string>PMX Canvas</string>
<key>CFBundleExecutable</key><string>PMX Canvas</string>
<key>CFBundleIconFile</key><string>PMX</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>26.2</string>
<key>LSMultipleInstancesProhibited</key><true/>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
for n in 16 32 128 256 512; do
  for scale in 1 2; do
    suffix=''; if [ "$scale" = 2 ]; then suffix=@2x; fi
    sips -s format png -Z "$((n*scale))" docs/design/PluginLogo.svg --out "$out/PMX.iconset/icon_${n}x${n}${suffix}.png" >/dev/null
  done
done
iconutil -c icns "$out/PMX.iconset" -o "$r/PMX.icns"
cp scripts/mac/{launch,extract}.mjs LICENSE "$r/"
bun build src/shared/desktop.ts --format=cjs --outfile="$r/desktop.js"
cp -R hosted/skills/working-on-canvas "$r/"
cp plugins/pi-roam/*.{ts,tsx,css} plugins/pi-roam/{package.json,plugin.json,tsconfig.json,README.md} "$r/plugin/"
cp src/shared/canvas-node-kind.ts "$r/plugin/"
archive=$(npm pack --silent --ignore-scripts --pack-destination "$out")
# npm applies overrides only from the install root. Roam pins an older ws.
node -p 'JSON.stringify({private:true, overrides:require("./plugins/pi-roam/package.json").overrides})' > "$r/package.json"
npm install --prefix "$r" --ignore-scripts --no-audit --no-fund @earendil-works/pi-roam@1.12.0 "$out/$archive"
npm install --prefix "$r/extraction" --ignore-scripts --no-audit --no-fund @e965/xlsx@0.20.3 mammoth@1.11.0 pdfjs-dist@5.4.624
mv "$r/extract.mjs" "$r/extraction/"
mkdir -p "$r/node_modules/pmx-canvas/skills/pmx-canvas"
cp -R skills/pmx-canvas/{SKILL.md,references} "$r/node_modules/pmx-canvas/skills/pmx-canvas/"
test -s "$r/node_modules/pmx-canvas/skills/pmx-canvas/SKILL.md"
for asset in canvas/index.js canvas/mcp-app.html json-render/index.js json-render/index.css; do
  test -s "$r/node_modules/pmx-canvas/dist/$asset" || { echo "Missing packaged viewer asset: $asset" >&2; exit 1; }
done
(
  cd "$out"
  node=node-v26.15.1-darwin-arm64
  curl -fsSLO "https://nodejs.org/dist/v26.15.1/$node.tar.gz"
  curl -fsSL https://nodejs.org/dist/v26.15.1/SHASUMS256.txt | grep " $node.tar.gz$" | shasum -a 256 -c -
  tar xzf "$node.tar.gz" "$node/bin/node" "$node/LICENSE"
  cp "$node/bin/node" "$r/"
  cp "$node/LICENSE" "$r/Node-LICENSE"
  bun=$(npm pack --silent @oven/bun-darwin-aarch64@1.5.0)
  tar xzf "$bun" -C "$r" --strip-components=2 package/bin/bun
  curl -fsSL https://raw.githubusercontent.com/earendil-works/pi/v1.12.0/LICENSE -o "$r/Pi-LICENSE"
  curl -fsSL https://raw.githubusercontent.com/oven-sh/bun/bun-v1.5.0/LICENSE.md -o "$r/Bun-LICENSE.md"
)
# Roam bundles its own transports. Patching the standalone pi-ai package misses board chat.
"$r/node" scripts/mac/replace-bundled-ws.mjs "$r/node_modules"
for transport in "$r"/node_modules/@earendil-works/pi-roam/dist/chunks/openai-completions-*.js; do
  "$r/node" scripts/mac/protect-image-redirects.mjs "$transport"
done
"$r/node" "$r/node_modules/.bin/pi-roam" plugin check "$r/plugin"
# Resources includes both Mac targets for Pi's remote environments. The outer
# bundle signature seals their bytes but doesn't verify their code signatures.
for executable in "$r/node" "$r/bun" "$r/node_modules/@esbuild/darwin-arm64/bin/esbuild" \
  "$r"/node_modules/@earendil-works/pi-env/bin/pi-env-darwin-*/pi-env \
  "$r/extraction/node_modules/@napi-rs/canvas-darwin-arm64/skia.darwin-arm64.node"; do
  codesign -f -s - "$executable"
  codesign --verify --strict "$executable"
done
codesign -f -s - "$app"
codesign --verify --deep --strict "$app"
echo "$app"
ditto -c -k --keepParent "$app" "$out/PMX-Canvas-arm64.zip"
echo "$out/PMX-Canvas-arm64.zip"
