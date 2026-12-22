# Runrail Mobile (Tauri 2)

Lightweight standalone Tauri 2 wrapper for iOS and Android that loads the existing `dist/phone.html` companion app (`src/phone/`).

It is intentionally kept separate from `src-tauri/` because the desktop crate depends on macOS/desktop-only features (`macos-private-api`, `unstable` child webviews, `tray-icon`, `tauri-plugin-global-shortcut`, `cpal`, `whisper-rs`, `security-framework`, `objc2-*`).

## One-time prerequisites

### iOS (macOS only)
1. Install **Xcode** from the App Store and run `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`.
2. Add Rust iOS targets:
   ```sh
   rustup target add aarch64-apple-ios aarch64-apple-ios-sim
   ```
3. Initialize the Xcode project from `mobile/`:
   ```sh
   cd mobile
   bunx @tauri-apps/cli@2.13.1 ios init
   ```

### Android
1. Install **Android Studio** (or command-line tools) with Android SDK (API 34+), NDK, and OpenJDK 17.
2. Export `ANDROID_HOME` and `NDK_HOME` in your shell profile.
3. Add Rust Android targets:
   ```sh
   rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
   ```
4. Initialize the Gradle project from `mobile/`:
   ```sh
   cd mobile
   bunx @tauri-apps/cli@2.13.1 android init
   ```

## Build & Run

From the repository root, build the web bundle first so `dist/phone.html` is up to date:

```sh
bun run build
cd mobile
bunx @tauri-apps/cli@2.13.1 ios dev      # or: ios build
bunx @tauri-apps/cli@2.13.1 android dev  # or: android build
```
