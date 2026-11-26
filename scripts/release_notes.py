"""Rewrite a GitHub release's notes into a per-platform download table.

Usage: python scripts/release_notes.py <tag>   (needs the `gh` CLI, authenticated)
"""

from __future__ import annotations

import json
import subprocess
import sys

REPO = "Kingvic300/Deck"

ROWS = [
    # (match, label, how to install)
    (lambda n: n.endswith(".deb"), "Debian, Ubuntu, Kali, Linux Mint", "`sudo apt install ./{name}`"),
    (lambda n: n.endswith(".AppImage"), "Any distribution", "`chmod +x {name}` then run it"),
    (lambda n: n.endswith(".rpm"), "Fedora, openSUSE", "`sudo dnf install ./{name}`"),
]


def gh(*args: str) -> str:
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout


def main(tag: str) -> None:
    release = json.loads(gh("release", "view", tag, "-R", REPO, "--json", "assets,url"))
    assets = {a["name"]: a for a in release["assets"]}
    base = f"https://github.com/{REPO}/releases/download/{tag}"
    lines = [
        f"## Download Deck {tag.lstrip('v')}",
        "",
        "Easiest: use the [download page](https://kingvic300.github.io/Deck/), which picks the right file for your computer.",
        "",
        "| For | File | How to install |",
        "| --- | --- | --- |",
    ]
    for match, label, how in ROWS:
        for name in sorted(n for n in assets if match(n)):
            mb = assets[name]["size"] / 1048576
            lines.append(f"| **{label}** | [{name}]({base}/{name}) ({mb:.0f} MB) | {how.format(name=name)} |")
    lines += [
        "",
        "**Already have Deck?** It updates itself. The new version downloads in the background and you'll be asked to restart.",
        "",
        "You don't need the `.sig`, `.tar.gz` or `latest.json` files; the automatic updater uses them.",
        "",
    ]
    gh("release", "edit", tag, "-R", REPO, "--notes", "\n".join(lines))
    print("\n".join(lines))


if __name__ == "__main__":
    main(sys.argv[1])
