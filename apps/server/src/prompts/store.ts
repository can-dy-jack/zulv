import { randomUUID } from "node:crypto";
import type { PromptItem } from "@zulv/contracts";
import type { Db } from "../persistence/db.ts";

export const MAX_PROMPT_TITLE_LENGTH = 200;
export const MAX_PROMPT_CONTENT_LENGTH = 100_000;
export const MAX_PROMPT_GROUP_LENGTH = 80;
export const MAX_PROMPT_TAG_LENGTH = 40;
export const MAX_PROMPT_TAGS = 20;

interface PromptRow {
  readonly prompt_id: string;
  readonly title: string;
  readonly content: string;
  readonly group_name: string;
  readonly tags: string;
  readonly pinned: number;
  readonly use_count: number;
  readonly last_used_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export class PromptValidationError extends Error {}
export class PromptNotFoundError extends Error {}

function parseTagsColumn(raw: string): string[] {
  if (raw === "" || raw === "[]") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is string => typeof entry === "string" && entry !== "");
  } catch {
    return [];
  }
}

function toPromptItem(row: PromptRow): PromptItem {
  return {
    id: row.prompt_id,
    title: row.title,
    content: row.content,
    groupName: row.group_name,
    tags: parseTagsColumn(row.tags),
    pinned: row.pinned !== 0,
    useCount: row.use_count,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizeTitle(raw: string | undefined): string {
  const title = (raw ?? "").trim();
  if (title.length > MAX_PROMPT_TITLE_LENGTH) {
    throw new PromptValidationError(
      `Prompt title is too long (max ${MAX_PROMPT_TITLE_LENGTH} characters).`,
    );
  }
  return title;
}

function normalizeContent(raw: string): string {
  if (raw.trim() === "") {
    throw new PromptValidationError("Prompt content cannot be empty.");
  }
  if (raw.length > MAX_PROMPT_CONTENT_LENGTH) {
    throw new PromptValidationError(
      `Prompt content is too long (max ${MAX_PROMPT_CONTENT_LENGTH} characters).`,
    );
  }
  return raw;
}

function normalizeGroupName(raw: string | undefined): string {
  const groupName = (raw ?? "").trim();
  if (groupName.length > MAX_PROMPT_GROUP_LENGTH) {
    throw new PromptValidationError(
      `Prompt group name is too long (max ${MAX_PROMPT_GROUP_LENGTH} characters).`,
    );
  }
  return groupName;
}

function normalizeTags(raw: ReadonlyArray<string> | undefined): string[] {
  if (raw === undefined) return [];
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const entry of raw) {
    const tag = entry.trim().replace(/^#+/, "").trim();
    if (tag === "") continue;
    if (tag.length > MAX_PROMPT_TAG_LENGTH) {
      throw new PromptValidationError(
        `Prompt tag is too long (max ${MAX_PROMPT_TAG_LENGTH} characters).`,
      );
    }
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(tag);
    if (normalized.length > MAX_PROMPT_TAGS) {
      throw new PromptValidationError(`Too many prompt tags (max ${MAX_PROMPT_TAGS}).`);
    }
  }
  return normalized;
}

function sameStringArray(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function getPrompt(db: Db, id: string): PromptItem | null {
  const row = db
    .prepare(
      `SELECT prompt_id, title, content, group_name, tags, pinned, use_count, last_used_at, created_at, updated_at
       FROM prompts WHERE prompt_id = ?`,
    )
    .get(id) as PromptRow | undefined;
  return row === undefined ? null : toPromptItem(row);
}

/** 置顶优先，其次按最近使用或最近更新时间倒序。 */
export function listPrompts(db: Db): PromptItem[] {
  const rows = db
    .prepare(
      `SELECT prompt_id, title, content, group_name, tags, pinned, use_count, last_used_at, created_at, updated_at
       FROM prompts
       ORDER BY pinned DESC, COALESCE(last_used_at, updated_at) DESC, updated_at DESC, created_at DESC`,
    )
    .all() as unknown as PromptRow[];
  return rows.map(toPromptItem);
}

export function createPrompt(
  db: Db,
  input: {
    readonly title?: string;
    readonly content: string;
    readonly groupName?: string;
    readonly tags?: ReadonlyArray<string>;
    readonly pinned?: boolean;
  },
  now = new Date().toISOString(),
): PromptItem {
  const id = randomUUID();
  const title = normalizeTitle(input.title);
  const content = normalizeContent(input.content);
  const groupName = normalizeGroupName(input.groupName);
  const tags = normalizeTags(input.tags);
  const pinned = input.pinned === true ? 1 : 0;
  db.prepare(
    `INSERT INTO prompts (prompt_id, title, content, group_name, tags, pinned, use_count, last_used_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
  ).run(id, title, content, groupName, JSON.stringify(tags), pinned, now, now);
  return {
    id,
    title,
    content,
    groupName,
    tags,
    pinned: pinned !== 0,
    useCount: 0,
    lastUsedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function updatePrompt(
  db: Db,
  input: {
    readonly id: string;
    readonly title?: string;
    readonly content?: string;
    readonly groupName?: string;
    readonly tags?: ReadonlyArray<string>;
    readonly pinned?: boolean;
  },
  now = new Date().toISOString(),
): PromptItem {
  const current = getPrompt(db, input.id);
  if (current === null) throw new PromptNotFoundError("Prompt not found.");
  const title = input.title === undefined ? current.title : normalizeTitle(input.title);
  const content = input.content === undefined ? current.content : normalizeContent(input.content);
  const groupName =
    input.groupName === undefined ? current.groupName : normalizeGroupName(input.groupName);
  const tags = input.tags === undefined ? [...current.tags] : normalizeTags(input.tags);
  const pinned = input.pinned === undefined ? current.pinned : input.pinned;
  const contentChanged =
    title !== current.title ||
    content !== current.content ||
    groupName !== current.groupName ||
    !sameStringArray(tags, current.tags);
  const updatedAt = contentChanged ? now : current.updatedAt;
  db.prepare(
    `UPDATE prompts SET title = ?, content = ?, group_name = ?, tags = ?, pinned = ?, updated_at = ? WHERE prompt_id = ?`,
  ).run(title, content, groupName, JSON.stringify(tags), pinned ? 1 : 0, updatedAt, current.id);
  return {
    ...current,
    title,
    content,
    groupName,
    tags,
    pinned,
    updatedAt,
  };
}

export function deletePrompt(db: Db, id: string): void {
  db.prepare("DELETE FROM prompts WHERE prompt_id = ?").run(id);
}

export function recordPromptUse(
  db: Db,
  id: string,
  now = new Date().toISOString(),
): PromptItem | null {
  const current = getPrompt(db, id);
  if (current === null) return null;
  const useCount = current.useCount + 1;
  db.prepare("UPDATE prompts SET use_count = ?, last_used_at = ? WHERE prompt_id = ?").run(
    useCount,
    now,
    id,
  );
  return {
    ...current,
    useCount,
    lastUsedAt: now,
  };
}

/** 将某分组下的提示词批量改名到新分组（目标已存在时合并）；分组名均须非空。 */
export function renamePromptGroup(
  db: Db,
  fromRaw: string,
  toRaw: string,
): { readonly updated: number } {
  const from = normalizeGroupName(fromRaw);
  const to = normalizeGroupName(toRaw);
  if (from === "") throw new PromptValidationError("Source group name cannot be empty.");
  if (to === "") throw new PromptValidationError("Target group name cannot be empty.");
  if (from === to) return { updated: 0 };
  const result = db.prepare("UPDATE prompts SET group_name = ? WHERE group_name = ?").run(to, from);
  return { updated: Number(result.changes) };
}

/** 解散分组：把该分组下所有提示词移回未分组（不删提示词）。 */
export function clearPromptGroup(db: Db, nameRaw: string): { readonly updated: number } {
  const name = normalizeGroupName(nameRaw);
  if (name === "") return { updated: 0 };
  const result = db.prepare("UPDATE prompts SET group_name = '' WHERE group_name = ?").run(name);
  return { updated: Number(result.changes) };
}
