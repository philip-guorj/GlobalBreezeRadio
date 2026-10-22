#!/bin/sh
REPO=$(cd "${PROJECT_DIR}" 2>/dev/null && pwd)
while [ -n "$REPO" ] && [ "$REPO" != "$(dirname "$REPO")" ] && [ ! -f "$REPO/capacitor.config.json" ] && [ ! -f "$REPO/capacitor.config.ts" ]; do
  REPO=$(dirname "$REPO")
done
if [ -f "$REPO/ios/sync-www.sh" ]; then
  sh "$REPO/ios/sync-www.sh"
else
  echo 'sync-www: script not found, skip'
fi
exit 0

