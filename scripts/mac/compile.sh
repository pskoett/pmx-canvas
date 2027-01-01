#!/bin/bash
# CodeQL must trace the actual compiler, not the system swiftc shim.
set -euo pipefail
"$(xcrun --find swiftc)" -sdk "$(xcrun --sdk macosx --show-sdk-path)" \
  -target arm64-apple-macos26.2 scripts/mac/*.swift -o "$1"
