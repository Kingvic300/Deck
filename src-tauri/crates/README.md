# Vendored file engines

These crates come from [rustyfiles](https://github.com/Kingvic300/rustyfiles) (a fork of
[gelenmedya/rustyfiles](https://github.com/gelenmedya/rustyfiles)), MIT licensed,
copyright (c) 2026 Özer Güzel (gelenmedya). The licence text is in `LICENSE-rustyfiles`.

| Crate | What Deck uses it for |
| --- | --- |
| `rf-archive` | reading, extracting, creating and editing archives |
| `rf-convert` | the Convert command: pictures, audio, tables, text, documents |
| `rf-jxl` | JPEG XL encoder used by `rf-convert` |
| `rf-nearby` | sending files to devices on the same network |

Changes made for Deck: messages are in English, archive member names are matched
case-sensitively, the Opus decoder (a git-only dependency) is left out, and the
Windows dependencies, the examples and the integration tests are removed.
