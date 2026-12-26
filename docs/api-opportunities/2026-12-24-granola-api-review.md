# Granola API review — December 24, 2026

Audit completed December 25 after the scheduled December 24 start. Compared against the successful December 10 snapshot, not just the version number.

## Documented changes and implemented maintenance

The [changelog](https://docs.granola.ai/api-reference/changelog) and [OpenAPI](https://docs.granola.ai/api-reference/openapi.json) remain v1.8.0 with 17 paths. The only OpenAPI differences are the descriptions of `Note.links` and `NoteDetail.links`: links may also come from shared screens, and linked pages are not checked by Granola. No paths, parameter definitions, field shapes, required fields, or permissions changed. New documentation frontmatter advertises site search; it is site metadata, not a Granola meeting API change.

The [introduction](https://docs.granola.ai/introduction#get-a-personal-api-key) moves personal key creation to **Connect → Personal API keys**. README, settings guidance, upgrade notice, and missing-key notices still pointed to the former location. This PR corrects those directions and states the documented Business/Enterprise plan requirement; existing keys, scopes, storage and sync behavior need no migration. This is onboarding maintenance, not a new sync feature.

The previously released HTTP 413 fallback remains implemented on main: fetch note metadata, then every validated transcript page; fail instead of returning a partial transcript. Signed attachment URL recovery remains in [PR #157](https://github.com/og-sync/obsidian-granola-sync/pull/157); the stale bot closed it unmerged on December 25. This audit reopens it and removes the stale label; this PR neither duplicates nor merges it.

## Product proposal: keep a meeting's resource links (idea, not implemented)

**User need and assumption.** A synced summary can lose the slide deck, document or other resource attached to the Granola note. The assumption is that users want those references available alongside the local meeting, without copying entire external pages into the vault.

**Documented API behavior.** [Get Note](https://docs.granola.ai/api-reference/get-note) supplies optional `links` entries containing `url` and `label`, in their stored order. They can come from chat, calendar invites or shared screens. Omission means none are returned. Granola does not check the linked pages. The API supplies no link provenance field or content-safety guarantee. This plugin currently drops `links` in response validation; ignoring an additive field does not break summary/transcript sync, so expanding export is deferred rather than bundled into onboarding maintenance.

**Proposed Obsidian experience.** An opt-in **Sync meeting links** setting, initially off, would add a compact “Meeting links” list to individual notes, combined notes and each daily-note meeting section. For example: `- [Quarterly plan](https://example.com/plan)`. Preserve labels and ordering; do not fetch, preview or execute referenced content. Leave the summary text intact.

**Data flow.** Validate the optional array, map it into the domain document, then use one formatter shared by all note modes. Format labels as literal text and destinations as safe Markdown URLs; only render HTTP(S) destinations as clickable links. Unsupported destinations should be retained as inert text with a debug reason, never silently dropped or followed. No additional API calls, permissions or credentials are required.

**Settings and migration.** No automatic rewrite of existing files. Turning the option on affects subsequent writes; offer Full sync to backfill older meetings with the existing warning that it rewrites synced content. Daily-note sections must retain meeting boundaries and their existing update behavior. Turning the option off removes the generated section when the note is next regenerated, not user-authored text outside managed content.

**Edge cases.** Omitted/empty arrays, empty labels, duplicate URLs, Unicode, multiline labels, Markdown/HTML characters, parentheses in URLs, fragments, unsupported schemes and link-only records. Preserve duplicates in the first slice because separate labels can carry meaning. Define malformed-item handling so optional link data cannot discard an otherwise valid meeting. Test standalone, combined and daily exports plus unchanged output when disabled.

**Alternatives and tradeoffs.** A frontmatter array preserves structured data and fits people-plugin metadata patterns, but is awkward in daily-note sections and less readable. Always-on body export avoids a setting but unexpectedly rewrites notes and surfaces automatically collected links. Opt-in visible lists give consistent reading across existing sync modes while keeping control with the user.

**Recommended first slice.** Validation and domain mapping, one formatter, the opt-in setting, all three note modes, focused integrity tests, and documented Full sync behavior. Exclude link previews, crawling, enrichment and remote edits.

**Open questions.** Should unsupported schemes be rendered as inert text or omitted with a visible count? Is a structured frontmatter companion useful enough to justify a second representation? Should link-only records be exported if the ordinary summary eligibility rules allow them? These are product choices, not claims about API behavior.

## Named watch: Granola Agent Briefs

[Agent Brief help](https://docs.granola.ai/help-center/customising-granola/agent-brief.md) has no behavior changes after removing the new site frontmatter. It still documents personal cross-meeting context for connected AI agents, distinct from older pre-meeting briefs. [MCP help](https://docs.granola.ai/help-center/sharing/integrations/mcp.md) continues to support `get_agent_brief` for Business/Enterprise, subject to the Enterprise **Read About Me profiles** control. Public OpenAPI still has no Brief path or schema. The [product announcement](https://x.com/meetgranola/status/2120551910789046391) was inaccessible during the audit and establishes no REST endpoint.

MCP documentation now describes an Enterprise option to allow only enterprise-managed connections, including blocking individual-sign-in tool calls from admins, and separate [OpenAI managed access](https://docs.granola.ai/help-center/sharing/integrations/mcp-ema-openai.md), [Claude auto-connect](https://docs.granola.ai/help-center/sharing/integrations/mcp-ema-claude.md) and [Okta](https://docs.granola.ai/help-center/sharing/integrations/mcp-ema-okta.md) setup guides. These are meaningful future authentication constraints, not new API-key access to Agent Briefs.

The recommended future slice remains an OAuth/MCP feasibility spike before building a separately authenticated, opt-in manual brief preview/export. Any proposal must account for enterprise-managed-only workspaces rather than assume browser OAuth always works. A local export could include sensitive personal and Gmail-derived context; show a preview and explicit destination, do not auto-upload it or place it in every meeting note, omit raw context from diagnostics, and explain that disconnecting cannot retract existing local copies. Handle unavailable briefs before ten meetings, admin denial, plan changes and reauthentication. A custom desktop client's enterprise authorization feasibility remains an open question; do not infer private endpoints or automatically enroll enterprise issuers. The existing API-key note sync remains independent.

## Deferred surfaces and verification scope

Enterprise analytics, audit and legal-hold endpoints remain administration/compliance tools with no direct note/transcript sync need. The webhook overview is expanded/reorganized into a full setup and delivery guide; API operation definitions are unchanged. Webhooks still require a hosted receiver. Transcript import and destructive remote deletion are unchanged from the December 10 review; the historical import proposal remains in PR #157. No new administration UI or upstream writes are warranted.

This PR changes onboarding copy only. Existing main/settings/API/schema tests pass (4 suites, 90 tests), as do the production build (lint, type check and bundle) and diff whitespace check. No static-string tests were added. No personal Granola key or live meeting API was used. Unrelated changes were preserved by using an isolated worktree. No automation PR was merged.
