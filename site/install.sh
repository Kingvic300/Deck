#!/bin/sh
# Installs or updates Deck from its latest GitHub release.
#
#   curl -fsSL https://kingvic300.github.io/Deck/install.sh | sh
#
# Debian, Ubuntu, Kali and Mint get the .deb through apt, Fedora and openSUSE the .rpm, and
# every other distribution the AppImage in ~/.local/bin with a menu entry. Set DECK_DRY_RUN=1
# to print what would happen without downloading or installing anything.
#
# Everything sits inside main() so a download cut off half way never runs a partial script.

main() {
  set -eu
  repo="Kingvic300/Deck"
  base="https://github.com/$repo/releases/latest/download"
  dry="${DECK_DRY_RUN:-}"

  say() { printf '\033[1m%s\033[0m\n' "$*"; }
  fail() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }
  has() { command -v "$1" >/dev/null 2>&1; }
  run() { if [ -n "$dry" ]; then echo "would run: $*"; else "$@"; fi; }

  [ "$(uname -s)" = "Linux" ] || fail "Deck runs on Linux only."
  case "$(uname -m)" in
    x86_64 | amd64) ;;
    *) fail "Deck is built for 64-bit Intel and AMD processors (x86_64); this machine is $(uname -m)." ;;
  esac
  has curl || fail "curl is needed. Install it with your package manager and run this again."

  # Root runs commands directly; everyone else goes through sudo.
  if [ "$(id -u)" -eq 0 ]; then
    sudo=""
  elif has sudo; then
    sudo="sudo"
  else
    sudo=""
  fi

  # latest.json is published with every release for the in-app updater; it names the version,
  # which gives the file names without calling the rate-limited GitHub API.
  version=$(curl -fsSL "$base/latest.json" | sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"v\{0,1\}\([^"]*\)".*/\1/p' | head -n1)
  [ -n "$version" ] || fail "Couldn't find the latest version. Check your connection, or download Deck from https://kingvic300.github.io/Deck/"

  if has apt-get && has dpkg; then
    kind="deb"
    file="Deck_${version}_amd64.deb"
  elif has dnf || has zypper || has yum; then
    kind="rpm"
    file="Deck-${version}-1.x86_64.rpm"
  else
    kind="appimage"
    file="Deck_${version}_amd64.AppImage"
  fi

  say "Installing Deck $version ($kind)"

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT INT TERM
  # apt reads the package as its own unprivileged user, so the folder must be readable.
  chmod 755 "$tmp"

  if [ -n "$dry" ]; then
    echo "would download: $base/$file"
  else
    curl -fL --progress-bar -o "$tmp/$file" "$base/$file" || fail "Download failed: $base/$file"
    chmod 644 "$tmp/$file"
  fi

  case "$kind" in
    deb)
      [ -n "$sudo" ] || [ "$(id -u)" -eq 0 ] || fail "Installing a .deb needs sudo. Run this again as root."
      run $sudo apt-get install -y "$tmp/$file"
      ;;
    rpm)
      [ -n "$sudo" ] || [ "$(id -u)" -eq 0 ] || fail "Installing an .rpm needs sudo. Run this again as root."
      if has dnf; then
        run $sudo dnf install -y "$tmp/$file"
      elif has zypper; then
        run $sudo zypper --non-interactive install --allow-unsigned-rpm "$tmp/$file"
      else
        run $sudo yum install -y "$tmp/$file"
      fi
      ;;
    appimage)
      bin="$HOME/.local/bin"
      apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
      icons="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/scalable/apps"
      run mkdir -p "$bin" "$apps" "$icons"
      run install -m 755 "$tmp/$file" "$bin/Deck.AppImage"
      run curl -fsSL -o "$icons/deck.svg" "https://kingvic300.github.io/Deck/logo.svg"
      if [ -z "$dry" ]; then
        cat >"$apps/deck.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Deck
Comment=Linux control center
Exec=$bin/Deck.AppImage
Icon=deck
Categories=System;Monitor;
Terminal=false
EOF
      else
        echo "would write: $apps/deck.desktop"
      fi
      if ! ldconfig -p 2>/dev/null | grep -q libfuse.so.2; then
        say "Note: AppImages need FUSE 2 (often packaged as libfuse2 or fuse2). Install it if Deck doesn't start."
      fi
      ;;
  esac

  if [ -n "$dry" ]; then
    say "Dry run finished. Nothing was downloaded or installed."
  else
    say "Done. Open Deck from your applications menu. It keeps itself up to date from now on."
  fi
}

main "$@"
