# Granola API review — December 10, 2026

## Documented changes since November 26

[Changelog](https://docs.granola.ai/api-reference/changelog), [OpenAPI](https://docs.granola.ai/api-reference/openapi.json), and all API pages in [the index](https://docs.granola.ai/llms.txt) were compared with the saved v1.7.0 snapshot. v1.8.0 adds transcript import/status, note/transcript deletion, optional attachment `url_expires_at`, and approved note `links` (also added to the November changelog). Other existing operations have no structural changes. Page rendering/format changes are not API changes.

## Implemented: reliable attachment downloads

The pipeline hydrates all notes/transcripts before downloading images. Signed URLs now last 60 seconds, so large syncs can reach downloads after expiry. Keep local image reuse and refresh only when needed: an expired/near-expiry timestamp or HTTP 401/403 causes one metadata-only Get Note through the existing throttled, validated API client, matching the attachment by ID and retrying once. Never send API authorization to download hosts, retain signed URLs in Markdown, or loop on failed refreshes. Removed attachments and failed downloads produce no broken embeds; a later Full sync retries missing files. Validation diagnostics also omit raw issue inputs so malformed metadata cannot leak signed URLs through logging. No settings or migration required. Refreshing every image would cost unnecessary requests; moving downloads into hydration alone would not address a long transcript fetch or later images expiring.

Implementation plan: add failing expiry/retry/schema regressions; preserve optional expiry in validation; inject a domain-document metadata refresher into attachment sync; wire it to Get Note without transcript; verify focused tests, full suite, build and diff. Review bounded retries, reused files, removed IDs, unsafe refreshed URLs, and failures.

## Product proposal: import a past transcript from Obsidian (idea, not shipped)

**User need.** People with older transcripts in their vault could obtain Granola summaries and then sync the resulting note back without recording the meeting again.

**Documented behavior.** [Import transcript](https://docs.granola.ai/api-reference/import-transcript.md) creates private notes from speaker/timestamp text or WebVTT/SRT, using a personal key with Personal notes scope. A stable `source` supports idempotent retries and duplicate detection can skip an existing meeting. [Get transcript import](https://docs.granola.ai/api-reference/get-transcript-import.md) exposes asynchronous status; only after completion should the client fetch the note. Workspace keys are unsupported. This is separate from deletion permissions.

**Proposed experience and data flow.** An explicit “Import selected transcript into Granola” command previews the selected text, title, meeting date, and destination account before upload. Persist the import source and returned job/note ID locally before polling. Resume polling after restart, fetch the completed note through ordinary sync, and link the original transcript using frontmatter. Never automatically upload vault content during sync.

**Settings and migration.** Opt-in command; no changes to existing one-way sync. Check key scope and explain Personal notes requirements. Store stable import identity independently of paths, so a renamed file does not become a duplicate. Keep source transcript intact. Credentials stay in the existing key setting; local job state should contain IDs/status, not another transcript copy.

**Edge cases.** Respect documented input limits/format errors, explicit timezone, accidental wrong-file selection, duplicate/skipped outcomes (do not poll a skipped match), pending/failed jobs, deleted/unavailable imports, network ambiguity after POST, revoked credentials, restarts, and source edits while a job runs. Display terminal failure instead of endless polling. Imported notes can be unavailable to ordinary sync until summary generation completes.

**Alternatives and tradeoffs.** Manual import in Granola avoids plugin write scope and job storage. An automatic watched folder is convenient but risks uploading private material and creating duplicates. A manual preview/upload command offers control while retaining repeatable retries.

**Recommended first slice.** One selected supported transcript, metadata preview, durable source/job identity, bounded resumable status checks, explicit completion/failure, then ordinary note download. No bulk upload, automatic folder watching, or remote deletion.

**Assumptions and open questions.** Users want occasional historical imports rather than continuous bidirectional sync (assumption). Decide where stable IDs live, how much source text the preview shows, and whether original files should link to the generated note. Test actual supported size limits against documented constraints with fixtures before implementing; do not use private APIs.

## Named watch: Granola Agent Briefs

[Agent Brief help](https://docs.granola.ai/help-center/customising-granola/agent-brief.md) is byte-identical to the previous audit. [MCP help](https://docs.granola.ai/help-center/sharing/integrations/mcp.md) still documents `get_agent_brief`, OAuth access and admin controls. Public OpenAPI paths/schemas still expose no Agent Brief endpoint. These are personal cross-meeting context for connected AI agents, distinct from pre-meeting briefs. The [announcement](https://x.com/meetgranola/status/2120551910789046391) does not establish REST access. The announcement URL could not be retrieved during this run. No endpoint inferred or private API inspected.

The prior OAuth/MCP feasibility proposal remains applicable: separately authenticated, opt-in manual preview/export, with explicit handling of personal context and possible Gmail-derived material. New MCP connector instructions and write-tool documentation do not supply REST access or justify adding an OAuth lifecycle to this API-key sync fix.

## Deferred API surfaces

Delete note/transcript are destructive upstream write operations, not necessary for reliable one-way sync; local file deletion must not imply remote deletion. Approved links are a possible later metadata enhancement, separate from image reliability. Existing analytics, audit and legal holds serve enterprise administration/compliance and add no note/transcript sync value. No additional administration UI proposed.
