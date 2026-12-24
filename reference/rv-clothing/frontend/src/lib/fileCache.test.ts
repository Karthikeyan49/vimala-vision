import { afterEach, describe, expect, it, vi } from "vitest";
import { clearFileCache, loadFileUrl } from "./fileCache";

const { apiBlob } = vi.hoisted(() => ({ apiBlob: vi.fn() }));

vi.mock("@/lib/api/client", () => ({
  apiBlob,
}));

const origCreate = URL.createObjectURL;
const origRevoke = URL.revokeObjectURL;

afterEach(() => {
  clearFileCache();
  vi.resetAllMocks();
  URL.createObjectURL = origCreate;
  URL.revokeObjectURL = origRevoke;
});

describe("fileCache (QA1-D5)", () => {
  it("fetches thumbnails and full files from /files/{id} instead of /admin/files/{id}", async () => {
    URL.createObjectURL = vi.fn().mockReturnValue("blob:thumb-1");
    URL.revokeObjectURL = vi.fn();
    apiBlob.mockResolvedValue(new Blob(["img"], { type: "image/png" }));

    const url = await loadFileUrl(1, "thumb");
    expect(apiBlob).toHaveBeenCalledWith("/files/1?variant=thumb");
    expect(url).toBe("blob:thumb-1");
  });
});
