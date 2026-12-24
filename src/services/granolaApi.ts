import { requestUrl } from "obsidian";
import * as v from "valibot";
import {
  ListNotesResponseSchema,
  ListFoldersResponseSchema,
  NoteDetailSchema,
  GetTranscriptResponseSchema,
} from "./validationSchemas";
import { log } from "../utils/logger";

export type {
  GranolaDoc,
  TranscriptEntry,
  GranolaFolder,
  NoteSummaryV1,
  NoteDetailV1,
} from "./granolaTypes";
import type {
  TranscriptEntry,
  GranolaDoc,
  GranolaFolder,
  NoteSummaryV1,
  NoteDetailV1,
} from "./granolaTypes";

const API_BASE = "https://public-api.granola.ai/v1";
const PAGE_SIZE = 30;
const MAX_RETRIES = 3;

/** Sustained public-API budget is 5 req/s; stay under it between calls. */
let requestDelayMs = 220;
/** Test hook: disable throttling in unit tests. */
export function __setRequestDelayMs(ms: number): void {
  requestDelayMs = ms;
}

export class GranolaAuthError extends Error {
  constructor() {
    super("Granola API rejected the API key (401)");
    this.name = "GranolaAuthError";
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function apiGet(apiKey: string, pathAndQuery: string): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    if (requestDelayMs > 0) await sleep(requestDelayMs);
    const response = await requestUrl({
      url: `${API_BASE}${pathAndQuery}`,
      method: "GET",
      throw: false,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
        "User-Agent": `GranolaApiSyncObsidian/${PLUGIN_VERSION}`,
        "X-Client-Version": `GranolaApiSyncObsidian/${PLUGIN_VERSION}`,
      },
    });

    // 429 is rate limiting; 5xx is a server-side failure that is often
    // transient — both deserve a backoff and retry before giving up.
    if (
      (response.status === 429 || response.status >= 500) &&
      attempt < MAX_RETRIES
    ) {
      const backoff = Math.pow(2, attempt) * 1000;
      log.debug(
        `${response.status} from Granola API, retrying in ${backoff}ms (${pathAndQuery})`
      );
      await sleep(backoff);
      continue;
    }
    if (response.status === 401) throw new GranolaAuthError();
    if (response.status >= 400) {
      const error = new Error(
        `Granola API error ${response.status} for ${pathAndQuery}`
      );
      (error as Error & { status: number }).status = response.status;
      throw error;
    }
    return response.json as unknown;
  }
}

function parseOrThrow<TSchema extends v.GenericSchema>(
  schema: TSchema,
  data: unknown,
  label: string
): v.InferOutput<TSchema> {
  const result = v.safeParse(schema, data);
  if (!result.success) {
    log.error(`Validation failed for ${label}:`);
    log.error(JSON.stringify(result.issues, null, 2));
    throw new Error(`Invalid response from Granola API (${label})`);
  }
  return result.output;
}

/** Maps a v1 note detail into the internal GranolaDoc domain shape. */
export function noteDetailToGranolaDoc(detail: NoteDetailV1): GranolaDoc {
  return {
    id: detail.id,
    title: detail.title ?? null,
    created_at: detail.created_at,
    updated_at: detail.updated_at,
    web_url: detail.web_url ?? undefined,
    people: {
      attendees: (detail.attendees ?? []).map((attendee) => ({
        name: attendee.name ?? undefined,
        email: attendee.email ?? undefined,
      })),
    },
    calendar_event: detail.calendar_event
      ? {
          calendar_event_id: detail.calendar_event.calendar_event_id ?? undefined,
          event_title: detail.calendar_event.event_title ?? undefined,
          scheduled_start_time:
            detail.calendar_event.scheduled_start_time ?? undefined,
        }
      : undefined,
    summary_markdown: detail.summary_markdown,
    summary_text: detail.summary_text ?? undefined,
    private_notes_markdown: detail.private_notes_markdown ?? null,
    private_notes_text: detail.private_notes_text ?? null,
    folder_ids: (detail.folder_membership ?? []).map((folder) => folder.id),
    attachments: detail.attachments,
    transcript: detail.transcript ?? null,
  };
}

/** Lists note summaries, following cursors; folderId limits it to that folder and its subfolders. */
async function listNoteSummaries(
  apiKey: string,
  createdAfter: string | null,
  folderId?: string
): Promise<NoteSummaryV1[]> {
  const params = new URLSearchParams({ page_size: String(PAGE_SIZE) });
  if (createdAfter) params.set("created_after", createdAfter);
  if (folderId) params.set("folder_id", folderId);

  const notes: NoteSummaryV1[] = [];
  let cursor: string | null | undefined = undefined;
  do {
    if (cursor) params.set("cursor", cursor);
    const json = await apiGet(apiKey, `/notes?${params.toString()}`);
    const page = parseOrThrow(
      ListNotesResponseSchema,
      json,
      "ListNotesResponseSchema"
    );
    notes.push(...page.notes);
    cursor = page.hasMore ? page.cursor : null;
  } while (cursor);

  log.debug(`Listed ${notes.length} note summary/ies`);
  return notes;
}

export type FolderFilterMode = "disabled" | "include" | "exclude";

/** A folder selected in the folder filter could not be listed (deleted, or not visible to this API key). */
export class GranolaFolderError extends Error {
  constructor(folderId: string) {
    super(`Granola folder ${folderId} could not be listed`);
    this.name = "GranolaFolderError";
  }
}

/**
 * Lists the note summaries to sync, newest first, following cursors.
 *
 * daysBack > 0 adds created_after to limit server-side. The cutoff is the
 * start of that local day, so a day is always listed in full: daily notes
 * rebuild a day's section from the notes listed for it, and a partial day
 * would drop the notes created before the cutoff.
 *
 * The folder filter is applied by listing each selected folder through the
 * API (a folder includes its subfolders), so a filtered-out note is never
 * fetched in full: no body, transcript or attachment. A selected folder that
 * cannot be listed fails the sync rather than widening it.
 *
 * - "include": only notes in the selected folders; none selected, none synced.
 * - "exclude": every note except those in the selected folders.
 */
export async function listAllNoteSummaries(
  apiKey: string,
  daysBack: number,
  folderFilterMode: FolderFilterMode = "disabled",
  folderFilterIds: string[] = []
): Promise<NoteSummaryV1[]> {
  let createdAfter: string | null = null;
  if (daysBack > 0) {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - daysBack);
    cutoff.setHours(0, 0, 0, 0);
    createdAfter = cutoff.toISOString();
  }
  if (folderFilterMode === "disabled") {
    return listNoteSummaries(apiKey, createdAfter);
  }

  // Exclude lists everything first: a note filed into an excluded folder
  // while the sync runs is then still caught by the folder listings below.
  const all =
    folderFilterMode === "exclude"
      ? await listNoteSummaries(apiKey, createdAfter)
      : [];

  const inFolders = new Map<string, NoteSummaryV1>();
  for (const folderId of new Set(folderFilterIds)) {
    let notes: NoteSummaryV1[];
    try {
      notes = await listNoteSummaries(apiKey, createdAfter, folderId);
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 404 || status === 400) throw new GranolaFolderError(folderId);
      throw error;
    }
    for (const note of notes) inFolders.set(note.id, note);
  }

  if (folderFilterMode === "include") {
    log.debug(`Folder filter: ${inFolders.size} note(s) in the selected folders`);
    // Same newest-first order the API uses for a single listing
    return [...inFolders.values()].sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    );
  }

  const skipped = all.filter((note) => inFolders.has(note.id));
  log.debug(
    `Folder filter: skipping ${skipped.length} note(s) in excluded folders: ${skipped.map((note) => note.id).join(", ")}`
  );
  return all.filter((note) => !inFolders.has(note.id));
}

/** Fetches one note's full detail, optionally including the transcript. */
export async function fetchNoteDetail(
  apiKey: string,
  noteId: string,
  includeTranscript: boolean
): Promise<GranolaDoc> {
  const query = includeTranscript ? "?include=transcript" : "";
  let json: unknown;
  try {
    json = await apiGet(apiKey, `/notes/${noteId}${query}`);
  } catch (error) {
    // Get Note documents HTTP 413 as TRANSCRIPT_TOO_LARGE. Its error body
    // has no public schema, so use the status rather than inspecting text.
    if (!includeTranscript || (error as { status?: number }).status !== 413) {
      throw error;
    }
    log.debug(`Inline transcript too large for ${noteId}; fetching pages`);
    json = await apiGet(apiKey, `/notes/${noteId}`);
    const detail = parseOrThrow(NoteDetailSchema, json, "NoteDetailSchema");
    const transcript = await fetchCompleteTranscript(apiKey, noteId);
    return noteDetailToGranolaDoc({ ...detail, transcript });
  }
  const detail = parseOrThrow(NoteDetailSchema, json, "NoteDetailSchema");
  return noteDetailToGranolaDoc(detail);
}

/** Never return a partial transcript: page failures must reach the sync caller. */
async function fetchCompleteTranscript(
  apiKey: string,
  noteId: string
): Promise<TranscriptEntry[]> {
  const transcript: TranscriptEntry[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const params = new URLSearchParams({ page_size: String(PAGE_SIZE) });
    if (cursor) params.set("cursor", cursor);
    const json = await apiGet(
      apiKey,
      `/notes/${noteId}/transcript?${params.toString()}`
    );
    const page = parseOrThrow(
      GetTranscriptResponseSchema,
      json,
      "GetTranscriptResponseSchema"
    );
    // Avoid a large spread argument list; transcripts can contain many lines.
    for (const entry of page.transcript) transcript.push(entry);
    if (!page.hasMore) return transcript;
    if (!page.cursor || seenCursors.has(page.cursor)) {
      throw new Error(`Invalid transcript pagination cursor for ${noteId}`);
    }
    seenCursors.add(page.cursor);
    cursor = page.cursor;
  }
}

/** Lists all folders, following cursors. */
export async function listAllFolders(apiKey: string): Promise<GranolaFolder[]> {
  const folders: GranolaFolder[] = [];
  let cursor: string | null | undefined = undefined;
  do {
    const params = new URLSearchParams({ page_size: String(PAGE_SIZE) });
    if (cursor) params.set("cursor", cursor);
    const json = await apiGet(apiKey, `/folders?${params.toString()}`);
    const page = parseOrThrow(
      ListFoldersResponseSchema,
      json,
      "ListFoldersResponseSchema"
    );
    folders.push(...page.folders);
    cursor = page.hasMore ? page.cursor : null;
  } while (cursor);
  return folders;
}

/** Cheap connectivity/auth check used by the settings "Test connection" button. */
export async function verifyApiKey(
  apiKey: string
): Promise<{ ok: true } | { ok: false; status?: number; message: string }> {
  try {
    const json = await apiGet(apiKey, "/notes?page_size=1");
    parseOrThrow(ListNotesResponseSchema, json, "ListNotesResponseSchema");
    return { ok: true };
  } catch (error) {
    if (error instanceof GranolaAuthError) {
      return { ok: false, status: 401, message: "Invalid API key." };
    }
    const status = (error as { status?: number }).status;
    return {
      ok: false,
      status,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
