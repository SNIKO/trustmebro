---
"@nikosv/trustmebro": patch
---

Fix YouTube startup on Windows by checking `yt-dlp --version` directly. Warn when enabled YouTube channels are skipped because `yt-dlp` is missing or cannot run.
