import { App, normalizePath, requestUrl } from "obsidian";
import type { GranolaDoc, GranolaAttachment } from "./granolaTypes";
import { resolveFilenamePattern } from "../utils/filenameUtils";
import { log } from "../utils/logger";

import type { GranolaSyncSettings } from "../settings";
const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/heic": "heic",
  "image/heif": "heif",
};
const EXTENSIONS = [...new Set(Object.values(IMAGE_EXTENSIONS))];
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

/** Downloads Granola images once and records vault-relative paths for embeds. */
export class AttachmentSyncService {
  constructor(
    private app: App,
    private settings: Pick<GranolaSyncSettings, "customAttachmentBaseFolder"> = {},
    private refreshAttachments?: (doc: GranolaDoc) => Promise<GranolaAttachment[]>
  ) {}

  private getAttachmentBaseFolder(): string {
    return normalizePath(this.settings.customAttachmentBaseFolder?.trim() || "Granola Attachments");
  }

  async sync(doc: GranolaDoc): Promise<GranolaDoc> {
    if (!doc.attachments?.length) return doc;

    const attachments: GranolaAttachment[] = [];
    for (const attachment of doc.attachments) {
      const localPath = await this.saveAttachment(doc, attachment);
      attachments.push({ ...attachment, local_path: localPath ?? undefined });
    }
    return { ...doc, attachments };
  }

  private async saveAttachment(
    doc: GranolaDoc,
    attachment: GranolaAttachment
  ): Promise<string | null> {
    if (
      !["photo", "screenshot"].includes(attachment.type) ||
      !SAFE_ID.test(doc.id) ||
      !SAFE_ID.test(attachment.id)
    ) return null;

    const folder = normalizePath(`${this.getAttachmentBaseFolder()}/${resolveFilenamePattern(doc, "{date}, {title}").slice(0, -3)}`);
    const stem = `${folder}/${attachment.id}`;
    for (const ext of EXTENSIONS) {
      const path = `${stem}.${ext}`;
      if (this.app.vault.getAbstractFileByPath(path)) return path;
    }

    try {
      // Signed URLs can expire while other notes/transcripts are hydrated.
      // Refresh only this attachment, at most once, and match by stable ID.
      let current = attachment;
      let refreshed = false;
      const refresh = async (): Promise<void> => {
        if (!this.refreshAttachments) throw new Error("Attachment refresh unavailable");
        refreshed = true;
        const candidates = await this.refreshAttachments(doc);
        const match = candidates.find((item) => item.id === attachment.id);
        if (!match || match.type !== attachment.type) {
          throw new Error("Attachment no longer available");
        }
        current = match;
      };
      if (current.url_expires_at && Date.parse(current.url_expires_at) <= Date.now() + 5000) {
        await refresh();
      }
      const download = () => {
        // Capability URLs must never receive the Granola API key.
        const url = new URL(current.url);
        if (url.protocol !== "https:") throw new Error("Attachment URL must use HTTPS");
        return requestUrl({ url: url.href, method: "GET", throw: false });
      };
      let response = await download();
      if (!refreshed && this.refreshAttachments && [401, 403].includes(response.status)) {
        await refresh();
        response = await download();
      }
      if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
      const contentType = Object.entries(response.headers).find(
        ([name]) => name.toLowerCase() === "content-type"
      )?.[1].split(";", 1)[0].trim().toLowerCase();
      const ext = contentType && IMAGE_EXTENSIONS[contentType];
      if (!ext) throw new Error(`Unsupported image type: ${contentType ?? "missing"}`);

      // Create each parent so a new nested base folder works on the first sync.
      let parent = "";
      for (const part of folder.split("/")) {
        parent = parent ? `${parent}/${part}` : part;
        if (!this.app.vault.getAbstractFileByPath(parent)) {
          await this.app.vault.createFolder(parent);
        }
      }
      const path = `${stem}.${ext}`;
      await this.app.vault.createBinary(path, response.arrayBuffer);
      return path;
    } catch {
      // Network errors can contain signed URLs; log IDs only.
      log.warn(`Could not save attachment ${attachment.id} for note ${doc.id}; retry with Full sync.`);
      return null;
    }
  }
}
