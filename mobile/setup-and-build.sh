#!/usr/bin/env bash
set -euo pipefail

# One-shot setup & build script for Runrail Mobile (Tauri 2 wrapping dist/phone.html).
# Run from your normal Terminal (outside any restricted sandbox) where Xcode & Android SDK live.
#
# Usage:
#   ./mobile/setup-and-build.sh              # init & build both iOS and Android
#   ./mobile/setup-and-build.sh ios          # init & build iOS only
#   ./mobile/setup-and-build.sh android      # init & build Android only
#   ./mobile/setup-and-build.sh dev-ios      # init & launch iOS dev simulator
#   ./mobile/setup-and-build.sh dev-android  # init & launch Android dev emulator

MODE="${1:-all}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MOBILE_DIR="$REPO_ROOT/mobile"
TAURI_CLI="bunx @tauri-apps/cli@2.13.1"

export PATH="/opt/homebrew/opt/rustup/bin:/opt/homebrew/opt/openjdk/bin:/opt/homebrew/bin:/opt/homebrew/sbin:$HOME/.cargo/bin:$HOME/.bun/bin:$PATH"

# Auto-detect common SDK locations if unset.
if [[ -z "${DEVELOPER_DIR:-}" && -d "/Applications/Xcode.app/Contents/Developer" ]]; then
  export DEVELOPER_DIR="/Applications/Xcode.app/Contents/Developer"
fi
if [[ -z "${ANDROID_HOME:-}" && -d "$HOME/Library/Android/sdk" ]]; then
  export ANDROID_HOME="$HOME/Library/Android/sdk"
fi
if [[ -n "${ANDROID_HOME:-}" && -z "${NDK_HOME:-}" && -d "$ANDROID_HOME/ndk" ]]; then
  LATEST_NDK="$(ls -1 "$ANDROID_HOME/ndk" | sort -V | tail -n 1 || true)"
  if [[ -n "$LATEST_NDK" ]]; then
    export NDK_HOME="$ANDROID_HOME/ndk/$LATEST_NDK"
  fi
fi

echo "==> Repo:         $REPO_ROOT"
echo "==> Mode:         $MODE"
echo "==> DEVELOPER_DIR: ${DEVELOPER_DIR:-<default>}"
echo "==> ANDROID_HOME:  ${ANDROID_HOME:-<unset>}"
echo "==> NDK_HOME:      ${NDK_HOME:-<unset>}"

echo "==> Building web bundle (dist/phone.html)..."
cd "$REPO_ROOT"
bun run build

need_ios=false
need_android=false
case "$MODE" in
  all) need_ios=true; need_android=true ;;
  ios|dev-ios) need_ios=true ;;
  android|dev-android) need_android=true ;;
  *) echo "Unknown mode: $MODE (expected: all|ios|android|dev-ios|dev-android)" >&2; exit 1 ;;
esac

cd "$MOBILE_DIR"

if $need_ios; then
  echo "==> Checking iOS Rust targets..."
  rustup target add aarch64-apple-ios aarch64-apple-ios-sim
  if [[ ! -d "$MOBILE_DIR/gen/apple" ]]; then
    echo "==> Initializing Tauri iOS project (mobile/gen/apple)..."
    $TAURI_CLI ios init
  fi
  if [[ "$MODE" == "dev-ios" ]]; then
    echo "==> Launching iOS dev build..."
    $TAURI_CLI ios dev
  else
    echo "==> Building iOS app..."
    $TAURI_CLI ios build
  fi
fi

if $need_android; then
  if [[ -z "${ANDROID_HOME:-}" ]]; then
    echo "ERROR: ANDROID_HOME is not set and ~/Library/Android/sdk was not found." >&2
    exit 1
  fi
  echo "==> Checking Android Rust targets..."
  rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
  if [[ ! -d "$MOBILE_DIR/gen/android" ]]; then
    echo "==> Initializing Tauri Android project (mobile/gen/android)..."
    $TAURI_CLI android init
  fi
  if [[ "$MODE" == "dev-android" ]]; then
    echo "==> Launching Android dev build..."
    $TAURI_CLI android dev
  else
    echo "==> Building Android app..."
    $TAURI_CLI android build
  fi
fi

echo "==> Done."
