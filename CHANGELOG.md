# @nikosv/trustmebro

## 1.6.0

### Minor Changes

- d8892ed: Discover YouTube videos with paginated, date-filtered YouTube Data API requests and resume from saved raw Markdown instead of index-youtube.yaml. YouTube indexing now requires YOUTUBE_API_KEY; yt-dlp remains required for video details and transcripts.

  Fetch and save videos oldest first, stopping on video errors so newer saves do not advance the checkpoint past a failed video. Preserve existing members-only skips.

## 1.5.3

### Patch Changes

- 7db97df: Report the package version for `trustmebro --version` and `trustmebro -v` instead of a hardcoded version.

## 1.5.2

### Patch Changes

- c946343: Fix Telegram imports retaining memory between fetch cycles.

## 1.5.1

### Patch Changes

- d5b1b1a: Fix YouTube startup on Windows by checking `yt-dlp --version` directly. Warn when enabled YouTube channels are skipped because `yt-dlp` is missing or cannot run.

## 1.5.0

### Minor Changes

- fe77c83: Replace the interactive `trustmebro index` terminal UI with a local browser dashboard. Open the URL printed by the command to monitor per-publisher fetches, enrichment progress, and errors. Non-interactive runs remain console-only.

## 1.4.0

### Minor Changes

- dff1f9a: Persist enriching queue to minimize memory usage

## 1.3.0

### Minor Changes

- c7e3d44: Add continuous source polling

### Patch Changes

- baf8457: Fix memroy leak by removing TUI spinner

## 1.2.0

### Minor Changes

- 396f95e: Implement OAuth authentication and token management for Reddit integration

### Patch Changes

- df1a9be: Minor UI fix

## 1.1.0

### Minor Changes

- 961ebc7: Better TUI ui with detailed progress and stats per domain and source

## 1.0.0

### Major Changes

- 8f10a63: Added support of mulitple domains and changed indexed files directory structure

## 0.3.0

### Minor Changes

- be6de6e: Improve handling telegram posts by fetching urls content mentioned in the posts and ignoring short posts with low value
- 9454493: Add integration with Telegram
- e007497: replace AI SDK retries with escalating rate-limit backoff to minimize "too many requests" responses

## 0.2.1

### Patch Changes

- de278b4: readme update

## 0.2.0

### Minor Changes

- 211e234: Initial release
