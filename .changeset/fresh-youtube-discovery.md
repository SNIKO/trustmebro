---
"@nikosv/trustmebro": minor
---

Discover YouTube videos with paginated, date-filtered YouTube Data API requests and resume from saved raw Markdown instead of index-youtube.yaml. YouTube indexing now requires YOUTUBE_API_KEY; yt-dlp remains required for video details and transcripts.

Fetch and save videos oldest first, stopping on video errors so newer saves do not advance the checkpoint past a failed video. Preserve existing members-only skips.
