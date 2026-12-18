# Linux build and test image (scripts/linux.ts). Ubuntu 22.04 has the oldest glibc and WebKitGTK
# the Linux builds target, so what builds and passes here also runs on newer distributions.
FROM oven/bun:1.4.2@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895 AS bun
FROM rust:1.99.0-bookworm@sha256:114c7a4425406451c2866b6aafe69fe29b1b298832db1277d411ac73c82d04d6 AS rust

FROM ubuntu:22.04@sha256:f8094bc50f643efc04935a4bc01e4050c7e117cfaefc6653c8215aa876f7762f
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential ca-certificates clang cmake curl file git pkg-config unzip xz-utils \
      libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev \
      xvfb xauth weston dbus dbus-x11 gnome-keyring libsecret-tools dunst xclip libasound2-dev \
    && rm -rf /var/lib/apt/lists/*
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY --from=rust /usr/local/rustup /usr/local/rustup
COPY --from=rust /usr/local/cargo /usr/local/cargo
ENV RUSTUP_HOME=/usr/local/rustup CARGO_HOME=/usr/local/cargo PATH=/usr/local/cargo/bin:$PATH
RUN git config --global user.email linux@example.invalid && git config --global user.name linux
# Browser preview e2e: real clicks and keys into the app under Xvfb.
RUN apt-get update && apt-get install -y --no-install-recommends xdotool && rm -rf /var/lib/apt/lists/*
# Computer use e2e: a window manager to raise and focus windows, and xev to see the input.
RUN apt-get update && apt-get install -y --no-install-recommends openbox x11-utils && rm -rf /var/lib/apt/lists/*
