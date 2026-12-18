#!/bin/bash
# InstaChat macOS one-click development launcher
cd "$(dirname "$0")" || exit 1

echo ""
echo "  InstaChat · macOS"
echo "  Preparing your local development environment..."
echo ""

NODE_OK=0
if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
  node -e 'const [major,minor]=process.versions.node.split(".").map(Number);process.exit(major>22||(major===22&&minor>=12)?0:1)' && NODE_OK=1
fi

if [ "$NODE_OK" -ne 1 ]; then
  echo "Node.js 24 LTS is required. Attempting to install it..."
  if command -v brew >/dev/null 2>&1; then
    brew install node@24 || {
      echo "Automatic Node.js installation failed."
      open "https://nodejs.org/en/download" 2>/dev/null || true
      read -r -p "Install Node.js 24 LTS, then press Enter to retry..."
    }
    if command -v brew >/dev/null 2>&1; then
      BREW_PREFIX="$(brew --prefix node@24 2>/dev/null || true)"
      if [ -n "$BREW_PREFIX" ] && [ -x "$BREW_PREFIX/bin/node" ]; then
        export PATH="$BREW_PREFIX/bin:$PATH"
      fi
    fi
  else
    echo "Homebrew is not installed, so Node.js cannot be installed automatically."
    open "https://nodejs.org/en/download" 2>/dev/null || true
    read -r -p "Install Node.js 24 LTS, then press Enter to continue..."
  fi
fi

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "Node.js/npm still could not be found. Install Node.js 24 LTS and run this file again."
  read -r -p "Press Enter to close..."
  exit 1
fi

node "scripts/dev-launcher.mjs"
status=$?
if [ "$status" -ne 0 ]; then
  echo ""
  echo "InstaChat could not start. Review the error above."
  read -r -p "Press Enter to close this window..."
fi
exit "$status"
