#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
rm -rf dist/pages
mkdir -p dist/pages/{docs,fonts}
cp site/docs.css dist/pages/docs/
cp site/site.css site/{story,plot,cabin,pine,plan,timber}.webp site/{cedar,larch}-{steel,zinc}.glb \
  site/{jazz-day,jazz-night,platform,room,sofa}.webp hosted/github.svg dist/canvas/global.css dist/pages/
cp dist/canvas/fonts/ibm-plex-*.woff2 dist/canvas/fonts/OFL.txt dist/pages/fonts/
bun site/build.ts
bun site/docs.ts
