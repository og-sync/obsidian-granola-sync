import { requestUrl } from "obsidian";
import { AttachmentSyncService } from "../../src/services/attachmentSyncService";
import type { GranolaDoc } from "../../src/services/granolaTypes";

// The network and vault write are external side effects; keep attachment
// naming, validation, and reuse in the real service.
jest.mock("obsidian", () => ({
  requestUrl: jest.fn(),
  normalizePath: (path: string) => path,
}));
jest.mock("../../src/utils/logger", () => ({
  log: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const image = { id: "att_photo", object: "attachment" as const, type: "photo", url: "https://cdn.example/photo", width: 100, height: 50 };
const screenshot = { id: "att_screen", object: "attachment" as const, type: "screenshot", url: "https://cdn.example/screen", width: 1200, height: 800 };
const doc: GranolaDoc = { id: "not_a", title: "Test", created_at: "2026-11-12T20:00:00Z", summary_markdown: "Summary", attachments: [image, screenshot] };
const bytes = Uint8Array.from([137, 80, 78, 71]).buffer;

describe("AttachmentSyncService", () => {
  const request = requestUrl as jest.Mock;
  let files: Map<string, object>;
  let app: any;

  beforeEach(() => {
    request.mockReset();
    files = new Map();
    app = { vault: {
      getAbstractFileByPath: jest.fn((path: string) => files.get(path) ?? null),
      createFolder: jest.fn().mockResolvedValue(undefined),
      createBinary: jest.fn(async (path: string) => { files.set(path, { path }); return { path }; }),
    } };
    request.mockResolvedValue({ status: 200, headers: { "content-type": "image/png" }, arrayBuffer: bytes });
  });

  test("downloads both image types in order and returns local paths", async () => {
    const result = await new AttachmentSyncService(app).sync(doc);
    expect(result.attachments?.map((item) => item.local_path)).toEqual([
      "Granola Attachments/2026-11-12, Test/att_photo.png",
      "Granola Attachments/2026-11-12, Test/att_screen.png",
    ]);
    expect(app.vault.createBinary).toHaveBeenCalledTimes(2);
    expect(app.vault.createBinary).toHaveBeenCalledWith("Granola Attachments/2026-11-12, Test/att_photo.png", bytes);
  });

  test("saves images under a custom nested base folder", async () => {
    const result = await new AttachmentSyncService(app, {
      customAttachmentBaseFolder: "9. Granola notes/Attachments",
    }).sync(doc);
    expect(result.attachments?.[0].local_path).toBe("9. Granola notes/Attachments/2026-11-12, Test/att_photo.png");
    expect(app.vault.createFolder.mock.calls.map(([path]: [string]) => path)).toContain("9. Granola notes");
    expect(app.vault.createFolder.mock.calls.map(([path]: [string]) => path)).toContain("9. Granola notes/Attachments");
  });

  test("uses the default folder when the configured value is blank", async () => {
    const result = await new AttachmentSyncService(app, {
      customAttachmentBaseFolder: "   ",
    }).sync(doc);
    expect(result.attachments?.[0].local_path).toBe("Granola Attachments/2026-11-12, Test/att_photo.png");
  });

  test("reuses existing files without downloading again", async () => {
    files.set("Granola Attachments/2026-11-12, Test/att_photo.png", { path: "Granola Attachments/2026-11-12, Test/att_photo.png" });
    const result = await new AttachmentSyncService(app).sync({ ...doc, attachments: [image] });
    expect(result.attachments?.[0].local_path).toBe("Granola Attachments/2026-11-12, Test/att_photo.png");
    expect(request).not.toHaveBeenCalled();
    expect(app.vault.createBinary).not.toHaveBeenCalled();
  });

  test("skips unknown types and failed downloads without creating broken embeds", async () => {
    request.mockRejectedValueOnce(new Error("offline"));
    const result = await new AttachmentSyncService(app).sync({ ...doc, attachments: [image, { ...screenshot, type: "video" }] });
    expect(result.attachments?.map((item) => item.local_path)).toEqual([undefined, undefined]);
    expect(app.vault.createBinary).not.toHaveBeenCalled();
  });

  test("rejects non-image responses and unsafe IDs", async () => {
    request.mockResolvedValueOnce({ status: 200, headers: { "content-type": "text/html" }, arrayBuffer: bytes });
    const result = await new AttachmentSyncService(app).sync({ ...doc, attachments: [image, { ...screenshot, id: "../escape" }] });
    expect(result.attachments?.map((item) => item.local_path)).toEqual([undefined, undefined]);
    expect(app.vault.createBinary).not.toHaveBeenCalled();
  });
});

// Time reads and network metadata refresh are nondeterministic/external;
// the real service still performs validation, downloading and vault writes.
describe("short-lived attachment URLs", () => {
  const request = requestUrl as jest.Mock;
  const fresh = { ...image, url: "https://cdn.example/fresh" };
  let app: any;
  let refresh: jest.Mock;
  beforeEach(() => {
    request.mockReset();
    jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-10T12:00:00Z"));
    app = { vault: { getAbstractFileByPath: jest.fn().mockReturnValue(null), createFolder: jest.fn().mockResolvedValue(undefined), createBinary: jest.fn().mockResolvedValue(undefined) } };
    refresh = jest.fn().mockResolvedValue([fresh]);
    request.mockResolvedValue({ status: 200, headers: { "content-type": "image/png" }, arrayBuffer: bytes });
  });
  afterEach(() => jest.restoreAllMocks());
  const expired = { ...image, url_expires_at: "2026-12-10T11:59:59Z" };
  const sync = (attachments = [image]) => new AttachmentSyncService(app, {}, refresh).sync({ ...doc, attachments });

  test("refreshes expired metadata before downloading and embeds the local file", async () => {
    const result = await sync([expired]);
    expect(result.attachments?.[0].local_path).toMatch(/att_photo.png$/);
    expect(request.mock.calls.map(([options]) => options.url)).toEqual([fresh.url]);
    expect(request.mock.calls[0][0].headers).toBeUndefined();
    expect(refresh).toHaveBeenCalledWith(expect.objectContaining({ id: doc.id }));
  });
  test.each([401, 403])("refreshes once on download HTTP %s without an expiry field", async (status) => {
    request.mockResolvedValueOnce({ status });
    expect((await sync()).attachments?.[0].local_path).toMatch(/att_photo.png$/);
    expect(request.mock.calls.map(([options]) => options.url)).toEqual([image.url, fresh.url]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  test("does not retry indefinitely when the refreshed download is forbidden", async () => {
    request.mockResolvedValue({ status: 403 });
    expect((await sync()).attachments?.[0].local_path).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  test("does not download removed attachments from stale URLs", async () => {
    refresh.mockResolvedValue([]);
    expect((await sync([expired])).attachments?.[0].local_path).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });
  test("keeps metadata refresh failure nonfatal without exposing the URL", async () => {
    refresh.mockRejectedValue(new Error("offline"));
    expect((await sync([expired])).attachments?.[0].local_path).toBeUndefined();
    expect(app.vault.createBinary).not.toHaveBeenCalled();
  });
  test("reuses a local image even if its old URL has expired", async () => {
    app.vault.getAbstractFileByPath.mockReturnValue({ path: "existing" });
    expect((await sync([expired])).attachments?.[0].local_path).toMatch(/att_photo.png$/);
    expect(refresh).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });
  test("rejects an unsafe refreshed URL", async () => {
    refresh.mockResolvedValue([{ ...fresh, url: "http://cdn.example/fresh" }]);
    expect((await sync([expired])).attachments?.[0].local_path).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });
  test("refreshes just before expiry but uses a URL with ample lifetime", async () => {
    await sync([{ ...image, url_expires_at: "2026-12-10T12:00:04Z" }]);
    expect(request.mock.calls[0][0].url).toBe(fresh.url);
    request.mockClear();
    refresh.mockClear();
    await sync([{ ...image, url_expires_at: "2026-12-10T12:01:00Z" }]);
    expect(request.mock.calls[0][0].url).toBe(image.url);
    expect(refresh).not.toHaveBeenCalled();
  });
  test("does not refresh twice when the proactive refresh still returns a forbidden URL", async () => {
    request.mockResolvedValue({ status: 403 });
    expect((await sync([expired])).attachments?.[0].local_path).toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
  });
  test("matches refreshed attachments by ID rather than response order", async () => {
    refresh.mockResolvedValue([screenshot, fresh]);
    expect((await sync([expired])).attachments?.[0].local_path).toMatch(/att_photo.png$/);
    expect(request.mock.calls[0][0].url).toBe(fresh.url);
  });
  test("does not refresh unrelated download failures", async () => {
    request.mockResolvedValue({ status: 500 });
    expect((await sync()).attachments?.[0].local_path).toBeUndefined();
    expect(refresh).not.toHaveBeenCalled();
  });
});
