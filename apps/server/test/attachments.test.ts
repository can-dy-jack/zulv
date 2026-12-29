import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { MAX_FILE_BYTES, MAX_IMAGE_BYTES, sniffImageType, type Attachment } from "@zulv/contracts";
import { createAgentRegistry } from "../src/agents/agents.ts";
import { createAttachmentStore } from "../src/threads/attachments.ts";
import { startCore, type Core } from "../src/core.ts";
import { openDatabase } from "../src/persistence/db.ts";
import { addProject } from "../src/workspace/projects.ts";
import {
  FAKE_AGENT,
  FAKE_PI,
  ended,
  id,
  messageCommand,
  runStatus,
  tempDir,
  waitForProjection,
} from "./helpers.ts";

// 最小的合法文件头就够(只看魔数)
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

describe("attachment store", () => {
  const make = () =>
    createAttachmentStore({ db: openDatabase(":memory:"), root: tempDir("ade-att-") });
  const chunk = (
    bytes: Buffer,
    over: Partial<Parameters<ReturnType<typeof make>["upload"]>[0]> = {},
  ) => ({
    uploadId: "u1",
    name: "a.png",
    mimeType: "image/png",
    offset: 0,
    data: bytes.toString("base64"),
    last: true,
    ...over,
  });

  it("recognises image types by their magic bytes", () => {
    expect(sniffImageType(PNG)).toBe("image/png");
    expect(sniffImageType(JPEG)).toBe("image/jpeg");
    expect(sniffImageType(Buffer.from("GIF89a"))).toBe("image/gif");
    expect(sniffImageType(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImageType(Buffer.from("<svg>"))).toBeNull();
  });

  it("assembles chunks in order and stores the file", () => {
    const store = make();
    const half = Math.floor(PNG.length / 2);
    expect(store.upload(chunk(PNG.subarray(0, half), { last: false }))).toBeNull();
    const saved = store.upload(chunk(PNG.subarray(half), { offset: half }))!;
    expect(saved).toMatchObject({ name: "a.png", mimeType: "image/png", size: PNG.length });
    expect(store.read(saved.id)?.bytes.equals(PNG)).toBe(true);
    expect(store.get(saved.id)).toEqual(saved);
  });

  it("refuses lies about the image type, out-of-order chunks and oversized files", () => {
    const store = make();
    expect(() => store.upload(chunk(JPEG))).toThrow(/not the image type/);
    expect(() => store.upload(chunk(JPEG, { mimeType: "IMAGE/PNG" }))).toThrow(
      /not the image type/,
    );
    expect(() => store.upload(chunk(PNG, { offset: 3 }))).toThrow(/offset 0/);
    store.upload(chunk(PNG.subarray(0, 4), { uploadId: "u2", last: false }));
    expect(() => store.upload(chunk(PNG, { uploadId: "u2", offset: 9 }))).toThrow(/out of order/);
    expect(() => store.upload(chunk(PNG, { uploadId: "bad id!" }))).toThrow(/Invalid upload/);
    const big = Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]);
    expect(() => store.upload(chunk(big))).toThrow(/image is too large/);
    expect(() => store.upload(chunk(Buffer.alloc(0)))).toThrow(/empty/);
  });

  it("cleans the name, keeps attachments of one thread apart, and removes them", () => {
    const store = make();
    const saved = store.upload(chunk(PNG, { name: "../../etc/pass\nwd.png" }))!;
    expect(saved.name).toBe("passwd.png");
    expect(store.resolve([saved.id], "t1")).toEqual({ attachments: [saved] });
    expect(store.resolve(["nope"], "t1")).toEqual({ error: "Unknown attachment." });
    store.remove([saved.id]);
    expect(store.get(saved.id)).toBeNull();
    expect(store.read(saved.id)).toBeNull();
  });

  it("stores any other type as a file under its own name, so the agent can read it by path", () => {
    const root = tempDir("ade-att-");
    const store = createAttachmentStore({ db: openDatabase(":memory:"), root });
    const pdf = Buffer.from("%PDF-1.7 hello");
    const half = 5;
    expect(
      store.upload(
        chunk(pdf.subarray(0, half), {
          name: "spec.pdf",
          mimeType: "application/pdf",
          last: false,
        }),
      ),
    ).toBeNull();
    // 没传完的块已经在磁盘上,不在内存里
    expect(readFileSync(join(root, ".partial", "u1")).equals(pdf.subarray(0, half))).toBe(true);
    const saved = store.upload(
      chunk(pdf.subarray(half), { name: "spec.pdf", mimeType: "application/pdf", offset: half }),
    )!;
    expect(saved).toMatchObject({
      name: "spec.pdf",
      mimeType: "application/pdf",
      size: pdf.length,
    });
    const path = store.pathOf(saved)!;
    expect(path).toBe(join(root, saved.id, "spec.pdf"));
    expect(readFileSync(path).equals(pdf)).toBe(true);
    expect(existsSync(join(root, ".partial", "u1"))).toBe(false);
    expect(store.resolve([saved.id], "t1")).toEqual({ attachments: [saved] });

    // SVG 这类图片、没写类型、写得乱七八糟的类型都当文件收
    const svg = store.upload(
      chunk(Buffer.from("<svg/>"), { uploadId: "u2", name: "a.svg", mimeType: "image/svg+xml" }),
    )!;
    expect(svg.mimeType).toBe("image/svg+xml");
    const blank = store.upload(
      chunk(Buffer.from("x"), { uploadId: "u3", name: "notes", mimeType: "" }),
    )!;
    expect(blank.mimeType).toBe("application/octet-stream");
    const odd = store.upload(
      chunk(Buffer.from("x"), { uploadId: "u4", name: "log.txt", mimeType: "text/plain; x=y" }),
    )!;
    expect(odd.mimeType).toBe("application/octet-stream");

    store.remove([saved.id]);
    expect(existsSync(join(root, saved.id))).toBe(false);
    expect(store.pathOf(saved)).toBeNull();
  });

  it("limits files to MAX_FILE_BYTES and keeps their names safe for the file system", () => {
    const store = make();
    const file = { name: "big.bin", mimeType: "application/octet-stream", last: false };
    const block = Buffer.alloc(8 * 1024 * 1024);
    let offset = 0;
    expect(() => {
      while (offset <= MAX_FILE_BYTES) {
        store.upload(chunk(block, { ...file, offset }));
        offset += block.length;
      }
    }).toThrow(/file is too large/);
    expect(offset).toBeGreaterThan(MAX_IMAGE_BYTES);

    const named = (name: string, uploadId: string) =>
      store.upload(chunk(Buffer.from("x"), { uploadId, name, mimeType: "text/plain" }))!.name;
    expect(named("..", "n1")).toBe("file");
    expect(named("a:b?.txt", "n2")).toBe("a_b_.txt");
    expect(named("trailing. ", "n3")).toBe("trailing");
    const long = named(`${"报".repeat(100)}.md`, "n4");
    expect(long.endsWith(".md")).toBe(true);
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(200);
    expect(long).not.toContain("\uFFFD");
  });

  it("clones an attachment for another thread, and copies a file into the forked thread", () => {
    const root = tempDir("ade-att-");
    const db = openDatabase(":memory:");
    const store = createAttachmentStore({ db, root });
    const doc = store.upload(
      chunk(Buffer.from("hello"), { name: "a.txt", mimeType: "text/plain" }),
    )!;
    const copy = store.clone(doc.id)!;
    expect(copy).toMatchObject({ name: "a.txt", mimeType: "text/plain", size: 5 });
    expect(copy.id).not.toBe(doc.id);
    expect(readFileSync(store.pathOf(copy)!, "utf8")).toBe("hello");
    expect(store.clone("nope")).toBeNull();

    store.cloneTo([[doc.id, "forked"]], "t2");
    expect(store.ofThread("t2")).toEqual([{ ...doc, id: "forked" }]);
    expect(readFileSync(join(root, "forked", "a.txt"), "utf8")).toBe("hello");
  });

  it("sweeps uploads that were never used after a day", () => {
    const db = openDatabase(":memory:");
    const root = tempDir("ade-att-");
    let clock = Date.now();
    const store = createAttachmentStore({ db, root, now: () => clock });
    const unused = store.upload(chunk(PNG))!;
    const used = store.upload(chunk(PNG, { uploadId: "u2" }))!;
    db.prepare("UPDATE attachments SET thread_id = 't' WHERE id = ?").run(used.id);
    clock += 8 * 24 * 60 * 60 * 1000;
    store.sweepOrphans();
    expect(store.get(unused.id)).toBeNull();
    expect(existsSync(join(root, unused.id))).toBe(false);
    expect(store.get(used.id)).not.toBeNull();
  });
});

describe("sending images", () => {
  const cores: Core[] = [];
  afterEach(async () => {
    await Promise.all(cores.splice(0).map((core) => core.close()));
  });

  const start = () => {
    const core = startCore({
      dbPath: ":memory:",
      attachmentsRoot: tempDir("ade-att-"),
      agents: (db) =>
        createAgentRegistry({
          db,
          fakeAgentCommand: [process.execPath, FAKE_AGENT],
          piSessionDir: tempDir("ade-pi-sessions-"),
          env: { PATH: "" },
        }),
    });
    cores.push(core);
    return core;
  };

  const upload = (core: Core, bytes = PNG, name = "shot.png"): Attachment =>
    core.attachments.upload({
      uploadId: id("up"),
      name,
      mimeType: "image/png",
      offset: 0,
      data: bytes.toString("base64"),
      last: true,
    })!;

  const create = (core: Core, agentId: string) => {
    const project = addProject(core.db, tempDir());
    const threadId = id("thread");
    core.sink.dispatch({
      type: "thread.create",
      commandId: id("cmd"),
      threadId,
      projectId: project.id,
      title: "t",
      agentId,
    });
    return threadId;
  };

  const send = async (core: Core, threadId: string, attachments: Attachment[]) => {
    const command = { ...messageCommand(threadId, "look"), attachments };
    core.sink.dispatch(command);
    const projection = await waitForProjection(core, threadId, ended);
    return {
      projection,
      status: runStatus(projection, command.runId),
      text: projection.turnItems.findLast((item) => item.type === "assistant_message")?.text,
      error: projection.turnItems.find((item) => item.type === "error")?.text,
    };
  };

  it("hands the images to an ACP agent that accepts them, and remembers them on the message", async () => {
    const core = start();
    const agentId = core.agents.save({
      name: "img",
      kind: "acp",
      command: `${process.execPath} ${FAKE_AGENT} --images`,
    }).id;
    const threadId = create(core, agentId);
    const shot = upload(core);
    const result = await send(core, threadId, [shot]);
    expect(result.status).toBe("completed");
    expect(result.text).toBe("echo<img:1>: look ");
    const user = result.projection.turnItems.find((item) => item.type === "user_message");
    expect(user?.attachments).toEqual([shot]);
    expect(core.attachments.ofThread(threadId)).toEqual([shot]);
  });

  it("fails the run when the agent does not accept images", async () => {
    const core = start();
    const agentId = core.agents.save({
      name: "plain",
      kind: "acp",
      command: `${process.execPath} ${FAKE_AGENT}`,
    }).id;
    const result = await send(core, create(core, agentId), [upload(core)]);
    expect(result.status).toBe("failed");
    expect(result.error).toBe("The provider does not accept images.");
  });

  it("sends images to pi too", async () => {
    const core = start();
    const agentId = core.agents.save({
      name: "pi",
      kind: "pi",
      command: `${process.execPath} ${FAKE_PI}`,
    }).id;
    const result = await send(core, create(core, agentId), [upload(core)]);
    expect(result.status).toBe("completed");
    expect(result.text).toBe("echo<img:1>: look ");
  });

  it("rejects unknown attachments, other threads' attachments, and too many", () => {
    const core = start();
    const a = create(core, "demo");
    const b = create(core, "demo");
    const shot = upload(core);
    const dispatch = (threadId: string, attachments: Attachment[]) =>
      core.sink.dispatch({ ...messageCommand(threadId, "x"), attachments });
    expect(() => dispatch(a, [{ ...shot, id: "nope" }])).toThrow(/Unknown attachment/);
    dispatch(a, [shot]);
    expect(() => dispatch(b, [shot])).toThrow(/another thread/);
    const many = Array.from({ length: 11 }, () => uploadFile(core));
    expect(() => dispatch(b, many)).toThrow(/Too many/);
  });

  it("refuses images when the agent says the model takes none, but not on an estimate", () => {
    const core = start();
    const agentId = core.agents.save({ name: "p", kind: "acp", command: "x" }).id;
    core.db
      .prepare(
        `INSERT INTO agent_models (agent_id, fetched_json, fetched_at) VALUES (?, ?, '2024-01-01T00:00:00Z')`,
      )
      .run(
        agentId,
        JSON.stringify({
          models: [
            { id: "blind", name: "Blind", capabilities: { input: ["text"] } },
            { id: "sees", name: "Sees", capabilities: { input: ["text", "image"] } },
          ],
          currentId: "blind",
        }),
      );
    const threadId = id("thread");
    const project = addProject(core.db, tempDir());
    core.sink.dispatch({
      type: "thread.create",
      commandId: id("cmd"),
      threadId,
      projectId: project.id,
      title: "t",
      agentId,
      modelId: "blind",
    });
    const shot = upload(core);
    expect(() =>
      core.sink.dispatch({ ...messageCommand(threadId, "x"), attachments: [shot] }),
    ).toThrow(/does not accept images/);
    core.sink.dispatch({
      type: "thread.setModel",
      commandId: id("cmd"),
      threadId,
      modelId: "sees",
    });
    expect(() =>
      core.sink.dispatch({ ...messageCommand(threadId, "x"), attachments: [shot] }),
    ).not.toThrow();
  });

  it("stores an image the agent sends back as a message of its own, between the text around it", async () => {
    const core = start();
    const agentId = core.agents.save({
      name: "draw",
      kind: "acp",
      command: `${process.execPath} ${FAKE_AGENT}`,
    }).id;
    const threadId = create(core, agentId);
    const command = messageCommand(threadId, "please draw");
    core.sink.dispatch(command);
    const projection = await waitForProjection(core, threadId, ended);
    const replies = projection.turnItems.filter((item) => item.type === "assistant_message");
    expect(replies.map((item) => item.text.trim())).toEqual(["here", "", "done"]);
    const image = replies[1]!;
    expect(image.attachments).toHaveLength(1);
    expect(image.attachments![0]).toMatchObject({ mimeType: "image/png", name: "image.png" });
    expect(core.attachments.read(image.attachments![0]!.id)?.bytes.length).toBeGreaterThan(0);
    expect(core.attachments.ofThread(threadId)).toHaveLength(1);
  });

  it("hands the images of earlier turns to the next provider along with the conversation", async () => {
    const core = start();
    const first = core.agents.save({
      name: "one",
      kind: "acp",
      command: `${process.execPath} ${FAKE_AGENT} --images`,
    }).id;
    const second = core.agents.save({
      name: "two",
      kind: "acp",
      command: `${process.execPath} ${FAKE_AGENT} --images`,
    }).id;
    const threadId = create(core, first);
    const shot = upload(core);
    expect((await send(core, threadId, [shot])).status).toBe("completed");

    core.sink.dispatch({
      type: "thread.setAgent",
      commandId: id("cmd"),
      threadId,
      agentId: second,
    });
    const next = await send(core, threadId, []);
    expect(next.status).toBe("completed");
    // 新会话收到交接的文字,再加上历史里的那一张图
    expect(next.text).toContain("<img:1>");
    expect(next.text).toContain("[image: shot.png]");
  });

  it("only names the earlier images when the new provider cannot take images", async () => {
    const core = start();
    const first = core.agents.save({
      name: "one",
      kind: "acp",
      command: `${process.execPath} ${FAKE_AGENT} --images`,
    }).id;
    const plain = core.agents.save({
      name: "plain",
      kind: "acp",
      command: `${process.execPath} ${FAKE_AGENT}`,
    }).id;
    const threadId = create(core, first);
    await send(core, threadId, [upload(core)]);
    core.sink.dispatch({ type: "thread.setAgent", commandId: id("cmd"), threadId, agentId: plain });
    const next = await send(core, threadId, []);
    expect(next.status).toBe("completed");
    // 收不了图片:没带图(回复前缀里没有 <img:N>),只在交接文字里注明图片的名字
    expect(next.text).toMatch(/^echo: /);
    expect(next.text).toContain("[image: shot.png]");
  });

  const uploadFile = (core: Core, text = "col\n1\n", name = "data.csv"): Attachment =>
    core.attachments.upload({
      uploadId: id("up"),
      name,
      mimeType: "text/csv",
      offset: 0,
      data: Buffer.from(text).toString("base64"),
      last: true,
    })!;

  it("tells the agent where the attached files are, even when it takes no images", async () => {
    const core = start();
    const agentId = core.agents.save({
      name: "plain",
      kind: "acp",
      command: `${process.execPath} ${FAKE_AGENT}`,
    }).id;
    const threadId = create(core, agentId);
    const file = uploadFile(core);
    const result = await send(core, threadId, [file]);
    expect(result.status).toBe("completed");
    expect(result.text).toMatch(/^echo: look/);
    expect(result.text).toContain("Attached files (read them with your tools):");
    expect(result.text).toContain(`${core.attachments.pathOf(file)} (text/csv, 6 B)`);
    // 时间线里的消息只有用户写的字,附件单独记
    const user = result.projection.turnItems.find((item) => item.type === "user_message");
    expect(user?.text).toBe("look");
    expect(user?.attachments).toEqual([file]);
  });

  it("sends images inline and files by path in one message", async () => {
    const core = start();
    const agentId = core.agents.save({
      name: "img",
      kind: "acp",
      command: `${process.execPath} ${FAKE_AGENT} --images`,
    }).id;
    const file = uploadFile(core);
    const result = await send(core, create(core, agentId), [upload(core), file]);
    expect(result.status).toBe("completed");
    expect(result.text).toMatch(/^echo<img:1>: look/);
    expect(result.text).toContain(core.attachments.pathOf(file)!);
  });

  it("names the files of earlier turns by path when the conversation moves to another provider", async () => {
    const core = start();
    const first = core.agents.save({
      name: "one",
      kind: "acp",
      command: `${process.execPath} ${FAKE_AGENT}`,
    }).id;
    const second = core.agents.save({
      name: "two",
      kind: "acp",
      command: `${process.execPath} ${FAKE_AGENT}`,
    }).id;
    const threadId = create(core, first);
    const file = uploadFile(core);
    expect((await send(core, threadId, [file])).status).toBe("completed");
    core.sink.dispatch({
      type: "thread.setAgent",
      commandId: id("cmd"),
      threadId,
      agentId: second,
    });
    const next = await send(core, threadId, []);
    expect(next.status).toBe("completed");
    expect(next.text).toContain(`[file: ${core.attachments.pathOf(file)}]`);
  });

  it("lets files through when the model takes no images, and caps images at four of ten", () => {
    const core = start();
    const agentId = core.agents.save({ name: "p", kind: "acp", command: "x" }).id;
    core.db
      .prepare(
        `INSERT INTO agent_models (agent_id, fetched_json, fetched_at) VALUES (?, ?, '2024-01-01T00:00:00Z')`,
      )
      .run(
        agentId,
        JSON.stringify({
          models: [{ id: "blind", name: "Blind", capabilities: { input: ["text"] } }],
          currentId: "blind",
        }),
      );
    const threadId = id("thread");
    core.sink.dispatch({
      type: "thread.create",
      commandId: id("cmd"),
      threadId,
      projectId: addProject(core.db, tempDir()).id,
      title: "t",
      agentId,
      modelId: "blind",
    });
    const dispatch = (attachments: Attachment[]) =>
      core.sink.dispatch({ ...messageCommand(threadId, "x"), attachments });
    expect(() => dispatch([uploadFile(core)])).not.toThrow();
    expect(() => dispatch([uploadFile(core), upload(core)])).toThrow(/does not accept images/);

    const other = create(core, "demo");
    const images = Array.from({ length: 5 }, () => upload(core));
    expect(() =>
      core.sink.dispatch({ ...messageCommand(other, "x"), attachments: images }),
    ).toThrow(/Too many images/);
    const mixed = [...images.slice(0, 4), ...Array.from({ length: 6 }, () => uploadFile(core))];
    expect(() =>
      core.sink.dispatch({ ...messageCommand(other, "x"), attachments: mixed }),
    ).not.toThrow();
  });

  it("deletes a thread's attachments with the thread", async () => {
    const core = start();
    const threadId = create(core, "demo");
    const shot = upload(core);
    await send(core, threadId, [shot]);
    expect(core.attachments.ofThread(threadId).length).toBe(1);
    core.sink.dispatch({
      type: "thread.delete",
      commandId: id("cmd"),
      threadId,
      discardWorktree: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(core.attachments.get(shot.id)).toBeNull();
  });
});
