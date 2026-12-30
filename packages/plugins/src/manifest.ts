import {
  isRecord,
  isStringArray,
  isValidExtensions,
  parseJson,
  specVersionOf,
  type SpecVersion,
} from "./spec.ts";

/** 根目录 `plugin.json`(规范 §5)。`extensions` 不解释,不留。 */
export interface PluginManifest {
  readonly specVersion: SpecVersion;
  readonly name: string;
  readonly displayName?: string;
  readonly version?: string;
  readonly description?: string;
  readonly author?: { readonly name?: string; readonly email?: string; readonly url?: string };
  readonly homepage?: string;
  readonly repository?: string;
  readonly license?: string;
  readonly privacyPolicyUrl?: string;
  readonly termsOfServiceUrl?: string;
  readonly keywords?: ReadonlyArray<string>;
}

export type ManifestResult =
  | {
      readonly ok: true;
      readonly manifest: PluginManifest;
      /** 未知的顶层字段:照规范报告并忽略。 */
      readonly warnings: ReadonlyArray<string>;
    }
  | { readonly ok: false; readonly error: string };

const STRING_FIELDS = [
  "displayName",
  "version",
  "description",
  "homepage",
  "repository",
  "license",
  "privacyPolicyUrl",
  "termsOfServiceUrl",
] as const;

const KNOWN_FIELDS = new Set<string>([
  "$schema",
  "name",
  "keywords",
  "author",
  "extensions",
  ...STRING_FIELDS,
]);

/** 插件名(§5.5):1–64 个小写字母、数字、`-`、`.`,首尾是字母数字,不能有 `--` 或 `..`。 */
export function isValidPluginName(name: string): boolean {
  return (
    name.length >= 1 &&
    name.length <= 64 &&
    /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(name) &&
    !name.includes("--") &&
    !name.includes("..")
  );
}

/** 解析并校验 `plugin.json`。除未知顶层字段之外的任何违规都整个拒绝(§5.2)。 */
export function parseManifest(text: string): ManifestResult {
  const parsed = parseJson(text);
  if (!parsed.ok) return { ok: false, error: `plugin.json is ${parsed.error}` };
  const raw = parsed.value;
  if (!isRecord(raw)) return { ok: false, error: "plugin.json must contain a JSON object." };
  const specVersion = specVersionOf(raw.$schema, "plugin");
  if (specVersion === null)
    return {
      ok: false,
      error:
        typeof raw.$schema === "string"
          ? `Unsupported Agent Plugins version: ${raw.$schema}`
          : "plugin.json is missing a valid $schema.",
    };
  if (typeof raw.name !== "string" || !isValidPluginName(raw.name))
    return {
      ok: false,
      error:
        "plugin.json has an invalid name: use 1-64 lowercase letters, digits, '-' or '.', starting and ending with a letter or digit.",
    };
  const manifest: Record<string, unknown> = { specVersion, name: raw.name };
  for (const field of STRING_FIELDS) {
    const value = raw[field];
    if (value === undefined) continue;
    if (typeof value !== "string")
      return { ok: false, error: `plugin.json field "${field}" must be a string.` };
    manifest[field] = value;
  }
  if (raw.keywords !== undefined) {
    if (!isStringArray(raw.keywords))
      return { ok: false, error: 'plugin.json field "keywords" must be an array of strings.' };
    manifest.keywords = raw.keywords;
  }
  if (raw.author !== undefined) {
    const author = raw.author;
    if (
      !isRecord(author) ||
      Object.entries(author).some(
        ([key, value]) => !["name", "email", "url"].includes(key) || typeof value !== "string",
      )
    )
      return {
        ok: false,
        error: 'plugin.json field "author" may only contain string name, email and url.',
      };
    manifest.author = author;
  }
  if (raw.extensions !== undefined && !isValidExtensions(raw.extensions))
    return {
      ok: false,
      error: 'plugin.json field "extensions" must map reverse-domain namespaces to objects.',
    };
  const warnings = Object.keys(raw)
    .filter((key) => !KNOWN_FIELDS.has(key))
    .map((key) => `plugin.json has an unknown field "${key}"; it is ignored.`);
  return { ok: true, manifest: manifest as unknown as PluginManifest, warnings };
}

/** 给人看的名字:`displayName` 不是空白就用它,否则用 `name`。 */
export const pluginTitle = (manifest: Pick<PluginManifest, "name" | "displayName">): string =>
  manifest.displayName !== undefined && manifest.displayName.trim() !== ""
    ? manifest.displayName.trim()
    : manifest.name;
