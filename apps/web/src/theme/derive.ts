import {
  TOKEN_NAMES,
  isTokenName,
  type ThemeDefinition,
  type ThemeInput,
  type ThemeTokens,
} from "./tokens.ts";

/** 在 `base` 之上覆盖部分 token / 终端色,得到一个完整主题。 */
export function deriveTheme(base: ThemeDefinition, input: ThemeInput): ThemeDefinition {
  const ansi = [...base.terminal.ansi];
  for (const [index, value] of Object.entries(input.terminal?.ansi ?? {})) {
    const slot = Number(index);
    if (value !== undefined && Number.isInteger(slot) && slot >= 0 && slot < 16) ansi[slot] = value;
  }
  const { ansi: _ansi, ...terminal } = input.terminal ?? {};
  return {
    id: input.id,
    name: input.name,
    colorScheme: input.colorScheme,
    tokens: { ...base.tokens, ...input.tokens },
    terminal: {
      ...base.terminal,
      ...terminal,
      ansi: ansi as unknown as ThemeDefinition["terminal"]["ansi"],
    },
  };
}

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * 校验外部来源的主题(导入的 JSON):结构、id、未知 token。
 * token 值会被写进 CSS,所以不允许出现能跳出声明的字符。
 */
export function parseThemeInput(value: unknown): ThemeInput {
  if (typeof value !== "object" || value === null) throw new Error("主题必须是一个对象");
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || !ID_PATTERN.test(raw.id))
    throw new Error("主题 id 只能包含小写字母、数字和连字符");
  if (typeof raw.name !== "string" || raw.name.trim() === "") throw new Error("主题缺少 name");
  if (raw.colorScheme !== "light" && raw.colorScheme !== "dark")
    throw new Error('colorScheme 必须是 "light" 或 "dark"');
  const tokens: Record<string, string> = {};
  for (const [name, tokenValue] of Object.entries(raw.tokens ?? {})) {
    if (!isTokenName(name)) throw new Error(`未知的 token:${name}`);
    if (typeof tokenValue !== "string" || /[;{}<>\\]|\/\*/.test(tokenValue))
      throw new Error(`token ${name} 的值不合法`);
    tokens[name] = tokenValue;
  }
  return {
    id: raw.id,
    name: raw.name,
    colorScheme: raw.colorScheme,
    tokens,
    ...(typeof raw.terminal === "object" && raw.terminal !== null
      ? { terminal: raw.terminal as NonNullable<ThemeInput["terminal"]> }
      : {}),
  };
}

/** 生成某个主题的 CSS 规则:`html[data-theme="id"] { color-scheme; --token: value; … }`。 */
export function themeToCss(theme: ThemeDefinition): string {
  const tokens: ThemeTokens = theme.tokens;
  const declarations = TOKEN_NAMES.map((name) => `  --${name}: ${tokens[name]};`).join("\n");
  return `html[data-theme="${theme.id}"] {\n  color-scheme: ${theme.colorScheme};\n${declarations}\n}\n`;
}
