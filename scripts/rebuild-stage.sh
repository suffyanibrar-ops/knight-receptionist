#!/usr/bin/env bash
# Rebuild the .zcode-site/stage directory from the production build:
# standalone server + static assets + public + start.sh, sanitized for the
# ZCode Sites package contract (no data/, no .env, no foreign-arch binaries).
set -euo pipefail
cd /home/z/my-project

STAGE=.zcode-site/stage

# 1. Fresh production build (standalone output).
rm -f tsconfig.tsbuildinfo
npm run build

# 2. Assemble the stage.
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -r .next/standalone/. "$STAGE/"
mkdir -p "$STAGE/.next/static"
cp -r .next/static/. "$STAGE/.next/static/"
[ -d public ] && cp -r public "$STAGE/public"

# 3. start.sh (LF line endings).
cat > "$STAGE/start.sh" << 'EOF'
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
export NODE_ENV=production
export PORT="${PORT:-3000}"
export HOST=0.0.0.0 HOSTNAME=0.0.0.0
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=768}"
export KNIGHT_DEMO_MODE=1
export APP_URL="${APP_URL:-https://knight-receptionist-aiub.zai-ai.site}"
exec node server.js
EOF
chmod +x "$STAGE/start.sh"

# 4. Sanitize — the stage must never carry private data or env files.
rm -rf "$STAGE/data" "$STAGE/.env" "$STAGE/.env.local"
find "$STAGE" -name "*.env" -delete 2>/dev/null || true

# 5. Remove foreign-arch native prebuilds (darwin/win32/musl) — contract
#    requires every binary to be linux x86-64. Keep the linux-x64 builds.
find "$STAGE" \( -name "*.node" -o -name "*.wasm" \) -type f | while read -r f; do
  if file "$f" | grep -qv "x86-64"; then
    case "$f" in
      *darwin*|*win32*|*musl*|*freebsd*) rm -f "$f" ;;
    esac
  fi
done
# Known foreign prebuild trees by directory name + traced standalone copies.
find "$STAGE" -type f \( -name "win32-x64.node" -o -name "*darwin*.node" -o -name "*win32*.node" \) -delete 2>/dev/null || true
find "$STAGE/node_modules" -type d \( -name "linux-x64-musl" -o -name "darwin-*" -o -name "win32-*" \) -prune -exec rm -rf {} + 2>/dev/null || true

echo "stage assembled:"
du -sh "$STAGE"
find "$STAGE" -type f | wc -l
