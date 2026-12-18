#!/bin/bash
# InstaChat macOS launcher
cd "$(dirname "$0")"
echo ""
echo "Starting InstaChat for macOS..."
echo "Keep this Terminal window open while InstaChat is running."
echo ""
node "scripts/dev-launcher.mjs"
status=$?
if [ "$status" -ne 0 ]; then
  echo ""
  echo "InstaChat could not start. Review the error above."
  read -r -p "Press Enter to close this window..."
fi
exit "$status"
