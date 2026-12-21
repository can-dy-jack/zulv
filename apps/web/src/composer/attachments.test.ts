import { MAX_FILE_BYTES, MAX_IMAGE_BYTES } from "@zulv/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { formatFileSize, pickFiles } from "./attachments.ts";

vi.mock("../state/runtime.ts", () => ({ connection: {} }));

/** 只看 name / type / size,不必真的有那么多字节。 */
const file = (name: string, type: string, size = 10): File => {
  const f = new File(["x"], name, { type });
  Object.defineProperty(f, "size", { value: size });
  return f;
};

describe("pickFiles", () => {
  const open = { room: 10, imageRoom: 4, imagesBlocked: false };

  it("takes images and any other file", () => {
    const files = [file("a.png", "image/png"), file("b.pdf", "application/pdf"), file("c", "")];
    expect(pickFiles(files, open)).toEqual({ accepted: files, rejected: null });
  });

  it("rejects images only when the model takes none", () => {
    const pdf = file("b.pdf", "application/pdf");
    expect(pickFiles([file("a.png", "image/png"), pdf], { ...open, imagesBlocked: true })).toEqual({
      accepted: [pdf],
      rejected: "blocked",
    });
  });

  it("applies the image and file size limits separately", () => {
    expect(pickFiles([file("a.png", "image/png", MAX_IMAGE_BYTES + 1)], open).rejected).toBe(
      "imageSize",
    );
    expect(pickFiles([file("a.zip", "application/zip", MAX_IMAGE_BYTES + 1)], open).rejected).toBe(
      null,
    );
    expect(pickFiles([file("a.zip", "application/zip", MAX_FILE_BYTES + 1)], open).rejected).toBe(
      "fileSize",
    );
    expect(pickFiles([file("empty.txt", "text/plain", 0)], open).rejected).toBe("fileSize");
  });

  it("counts all attachments against the room and images against the image room", () => {
    const images = Array.from({ length: 3 }, (_, i) => file(`${i}.png`, "image/png"));
    const result = pickFiles([...images, file("d.txt", "text/plain")], {
      ...open,
      imageRoom: 2,
    });
    expect(result.accepted.map((f) => f.name)).toEqual(["0.png", "1.png", "d.txt"]);
    expect(result.rejected).toBe("imageCount");
    expect(
      pickFiles([file("a.txt", "text/plain"), file("b.txt", "text/plain")], {
        ...open,
        room: 1,
      }),
    ).toMatchObject({ rejected: "count" });
  });
});

describe("formatFileSize", () => {
  it("writes bytes, KB and MB", () => {
    expect(formatFileSize(300)).toBe("300 B");
    expect(formatFileSize(1024)).toBe("1 KB");
    expect(formatFileSize(1536)).toBe("1.5 KB");
    expect(formatFileSize(5 * 1024 * 1024)).toBe("5 MB");
  });
});
