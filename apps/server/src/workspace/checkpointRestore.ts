import type { CheckpointFile, RestoreSkipReason } from "@zulv/contracts";
import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { gitOk } from "./git.ts";

/**
 * 回退时还原文件:只还原能确认是本对话改的。依据是每个回合开始 / 结束时的两个检查点快照:
 * 一个文件要在被丢弃的回合里改过,并且从第一次改它起,在这些回合之外没有再变过,才写回改之前的内容。
 * 其余的整个跳过(同一个文件里不做合并),并说明原因。
 * 盲区:回合运行期间用户或别的程序改的文件,靠快照分不出来。
 */

const LONG_TIMEOUT_MS = 5 * 60 * 1000;
const PATHS_PER_CALL = 500;
const PREFIX = "refs/ade/checkpoints/";

interface Snapshot {
  readonly sha: string;
  /** 拍下的时间(毫秒)。 */
  readonly at: number;
}

export interface TurnSnapshots {
  readonly ordinal: number;
  readonly baseline: Snapshot;
  /** 没拍到(回合还在跑、拍摄失败、进程中途退出)时没有。 */
  readonly final?: Snapshot;
}

/** 仓库里全部线程的回合检查点(worktree 之间共用),按线程、回合序号排好。 */
export async function readTurnSnapshots(cwd: string): Promise<Map<string, TurnSnapshots[]>> {
  const output = await gitOk(
    [
      "for-each-ref",
      "--format=%(refname)%09%(objectname)%09%(committerdate:unix)%09%(contents:subject)",
      PREFIX,
    ],
    cwd,
  );
  const threads = new Map<string, Map<number, { baseline?: Snapshot; final?: Snapshot }>>();
  for (const line of output.split("\n")) {
    const [refname = "", sha = "", seconds = "", subject = ""] = line.split("\t");
    const match = /^([^/]+)\/(\d+)-(baseline|final)$/.exec(refname.slice(PREFIX.length));
    if (match === null) continue;
    const [, threadId, ordinal, kind] = match;
    // 提交说明里带毫秒时间;旧检查点只有秒级的提交时间
    const at = Number(/(\d{13})$/.exec(subject)?.[1] ?? Number(seconds) * 1000);
    const turns = threads.get(threadId!) ?? new Map();
    threads.set(threadId!, turns);
    const turn = turns.get(Number(ordinal)) ?? {};
    turns.set(Number(ordinal), turn);
    turn[kind as "baseline" | "final"] = { sha, at };
  }
  return new Map(
    [...threads].map(([threadId, turns]) => [
      threadId,
      [...turns]
        .sort(([a], [b]) => a - b)
        .flatMap(([ordinal, { baseline, final }]) =>
          baseline === undefined
            ? []
            : [{ ordinal, baseline, ...(final === undefined ? {} : { final }) }],
        ),
    ]),
  );
}

/** 一个文件在某个快照里的样子:`<mode> <blob>`;不存在是 null。 */
type Entry = string | null;

interface Change {
  readonly before: Entry;
  readonly after: Entry;
}

async function changedEntries(cwd: string, from: string, to: string): Promise<Map<string, Change>> {
  const fields = (
    await gitOk(
      ["diff", "--raw", "-z", "--no-renames", "--no-abbrev", "--relative", from, to, "--", "."],
      cwd,
    )
  ).split("\0");
  const changes = new Map<string, Change>();
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [oldMode = "", newMode = "", oldSha = "", newSha = ""] =
      fields[index]!.slice(1).split(" ");
    const entry = (mode: string, sha: string): Entry =>
      mode === "000000" ? null : `${mode} ${sha}`;
    changes.set(fields[index + 1]!, {
      before: entry(oldMode, oldSha),
      after: entry(newMode, newSha),
    });
  }
  return changes;
}

const chunks = <T>(items: ReadonlyArray<T>): T[][] => {
  const result: T[][] = [];
  for (let start = 0; start < items.length; start += PATHS_PER_CALL)
    result.push(items.slice(start, start + PATHS_PER_CALL));
  return result;
};

async function entriesAt(
  cwd: string,
  ref: string,
  paths: ReadonlyArray<string>,
): Promise<Map<string, string>> {
  const entries = new Map<string, string>();
  for (const chunk of chunks(paths)) {
    const output = await gitOk(["--literal-pathspecs", "ls-tree", "-z", ref, "--", ...chunk], cwd);
    for (const record of output.split("\0")) {
      const tab = record.indexOf("\t");
      if (tab < 0) continue;
      const [mode, , sha] = record.slice(0, tab).split(" ");
      entries.set(record.slice(tab + 1), `${mode} ${sha}`);
    }
  }
  return entries;
}

function existsOnDisk(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

export interface RestorePlan {
  /** 可以还原的文件。`source`:写回哪个快照里的内容;`remove`:改之前不存在,删掉。 */
  readonly restore: ReadonlyArray<{
    readonly path: string;
    readonly source: string;
    readonly remove: boolean;
  }>;
  readonly skipped: ReadonlyArray<{ readonly path: string; readonly reason: RestoreSkipReason }>;
  /** 有回合没拍到结束快照,它改了什么不知道,不在上面两项里。 */
  readonly incomplete: boolean;
}

export async function planRestore(
  cwd: string,
  input: {
    /** 当前工作区的快照。 */
    readonly current: string;
    /** 本线程要丢掉的回合。 */
    readonly turns: ReadonlyArray<TurnSnapshots>;
    /** 同一工作树里其他线程的回合。 */
    readonly others: ReadonlyArray<TurnSnapshots>;
    /** 早于这个时间的回合是从原对话复制来的(分支出来、又和原对话共用目录),改动归原对话。 */
    readonly inheritedBefore?: number | undefined;
  },
): Promise<RestorePlan> {
  interface FileHistory {
    readonly original: Entry;
    readonly source: string;
    last: Entry;
    changedOutside: boolean;
    inherited: boolean;
    readonly windows: Array<readonly [number, number]>;
  }
  const files = new Map<string, FileHistory>();
  const ownCommits = new Set<string>();
  let incomplete = false;
  for (const turn of input.turns) {
    if (turn.final === undefined) {
      incomplete = true;
      continue;
    }
    ownCommits.add(`${turn.baseline.sha} ${turn.final.sha}`);
    const inherited =
      input.inheritedBefore !== undefined && turn.baseline.at < input.inheritedBefore;
    const changes = await changedEntries(cwd, turn.baseline.sha, turn.final.sha);
    for (const [path, { before, after }] of changes) {
      let file = files.get(path);
      if (file === undefined) {
        file = {
          original: before,
          source: turn.baseline.sha,
          last: after,
          changedOutside: false,
          inherited: false,
          windows: [],
        };
        files.set(path, file);
      } else {
        if (before !== file.last) file.changedOutside = true;
        file.last = after;
      }
      file.inherited ||= inherited;
      file.windows.push([turn.baseline.at, turn.final.at]);
    }
  }

  // 别的对话在重叠的时间里也改过的文件,分不清是谁的
  const parallel = new Set<string>();
  for (const other of input.others) {
    const { baseline, final } = other;
    // 同一对提交:分支时复制过去的检查点,不是另一份改动
    if (final === undefined || ownCommits.has(`${baseline.sha} ${final.sha}`)) continue;
    const overlaps = [...files.values()].some((file) =>
      file.windows.some(([start, end]) => baseline.at <= end && start <= final.at),
    );
    if (!overlaps) continue;
    for (const path of (await changedEntries(cwd, baseline.sha, final.sha)).keys()) {
      const file = files.get(path);
      if (file?.windows.some(([start, end]) => baseline.at <= end && start <= final.at))
        parallel.add(path);
    }
  }

  const current = await entriesAt(cwd, input.current, [...files.keys()]);
  const restore: Array<RestorePlan["restore"][number]> = [];
  const skipped: Array<RestorePlan["skipped"][number]> = [];
  for (const [path, file] of files) {
    const now = current.get(path) ?? null;
    // 已经是改之前的样子;子模块不处理
    if (now === file.original) continue;
    if (file.original?.startsWith("160000") || file.last?.startsWith("160000")) continue;
    const reason: RestoreSkipReason | null = file.inherited
      ? "inherited"
      : parallel.has(path)
        ? "parallel"
        : // 快照里没有、磁盘上却有:现在被 .gitignore 了,不能覆盖
          file.changedOutside ||
            now !== file.last ||
            (now === null && existsOnDisk(join(cwd, path)))
          ? "changed"
          : null;
    if (reason === null)
      restore.push({ path, source: file.source, remove: file.original === null });
    else skipped.push({ path, reason });
  }
  return { restore, skipped, incomplete };
}

const bySource = (files: RestorePlan["restore"]) => {
  const groups = new Map<string, string[]>();
  for (const file of files) {
    const paths = groups.get(file.source) ?? [];
    groups.set(file.source, paths);
    paths.push(file.path);
  }
  return groups;
};

/** 可还原文件的增删行数(现在 → 还原后)。 */
export async function restoreStats(
  cwd: string,
  current: string,
  plan: RestorePlan,
  parse: (numstat: string) => CheckpointFile[],
): Promise<CheckpointFile[]> {
  const files: CheckpointFile[] = [];
  for (const [source, paths] of bySource(plan.restore))
    for (const chunk of chunks(paths))
      files.push(
        ...parse(
          await gitOk(
            [
              "--literal-pathspecs",
              "diff",
              "--numstat",
              "-z",
              "--no-renames",
              "--relative",
              current,
              source,
              "--",
              ...chunk,
            ],
            cwd,
          ),
        ),
      );
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** 按计划写文件。用临时 index,不碰用户的暂存区,也不产生提交。 */
export async function applyRestore(cwd: string, plan: RestorePlan): Promise<void> {
  // 先删后写:原来是文件、现在成了目录的情况要先腾出位置
  for (const file of plan.restore) if (file.remove) await rm(join(cwd, file.path), { force: true });
  const writes = plan.restore.filter((file) => !file.remove);
  if (writes.length === 0) return;
  const gitDir = (await gitOk(["rev-parse", "--absolute-git-dir"], cwd)).trim();
  for (const [source, paths] of bySource(writes)) {
    const index = join(gitDir, `ade-index-${randomUUID()}`);
    const env = { GIT_INDEX_FILE: index };
    try {
      await gitOk(["read-tree", source], cwd, { env, timeoutMs: LONG_TIMEOUT_MS });
      // 路径走标准输入,相对 cwd
      await gitOk(["checkout-index", "-f", "-z", "--stdin"], cwd, {
        env,
        timeoutMs: LONG_TIMEOUT_MS,
        input: paths.map((path) => `${path}\0`).join(""),
      });
    } finally {
      await rm(index, { force: true });
    }
  }
}
