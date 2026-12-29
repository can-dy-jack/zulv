/** 能识别的品牌图标(对应 assets/providers/<key>.svg)。后面引入新的 agent 时,往 BRANDS 里加一行、放一个 svg 即可。 */
interface Brand {
  readonly key: string;
  /** 命中任意一个词(整词匹配,不分大小写)就算这个品牌。 */
  readonly words: ReadonlyArray<string>;
  /** 品牌自己的颜色;没有就跟随主题的文字色。这是品牌数据,不是主题 token。 */
  readonly color?: string;
}

// 顺序有意义:先到先得
const BRANDS: ReadonlyArray<Brand> = [
  { key: "claude", words: ["claude", "claudecode"], color: "#d97757" },
  { key: "codex", words: ["codex"] },
  { key: "cursor", words: ["cursor"] },
  { key: "gemini", words: ["gemini"] },
  { key: "antigravity", words: ["antigravity"], color: "#5b87bf" },
  { key: "opencode", words: ["opencode"] },
  { key: "pi", words: ["pi"] },
  { key: "omp", words: ["omp"] },
  { key: "mu", words: ["mu"] },
  { key: "grok", words: ["grok"] },
  { key: "kiro", words: ["kiro"], color: "#9046ff" },
  { key: "muse", words: ["muse"], color: "#0081fb" },
  { key: "copilot", words: ["copilot"] },
  { key: "qwen", words: ["qwen"] },
  { key: "kimi", words: ["kimi"] },
  { key: "goose", words: ["goose"] },
  { key: "amp", words: ["amp"] },
  { key: "cline", words: ["cline"] },
  { key: "commandcode", words: ["commandcode", "cmdc", "cmd"] },
  { key: "kilo", words: ["kilo", "kilocode"] },
  { key: "junie", words: ["junie"] },
  { key: "droid", words: ["droid"] },
  { key: "devin", words: ["devin"] },
  { key: "auggie", words: ["auggie", "augment"] },
  { key: "mistral", words: ["mistral", "vibe"] },
  { key: "qoder", words: ["qoder"] },
  { key: "codebuddy", words: ["codebuddy"] },
  { key: "deepseek", words: ["deepseek", "dsh"], color: "#4d6bfe" },
  { key: "deepagents", words: ["deepagents"] },
  { key: "minimax", words: ["minimax"] },
  { key: "glm", words: ["glm", "zai"] },
  { key: "poolside", words: ["poolside"] },
  { key: "fx", words: ["fx"] },
  { key: "hermes", words: ["hermes"] },
];

export interface BrandAgent {
  readonly id: string;
  readonly name: string;
  readonly command: ReadonlyArray<string>;
}

const BRAND_BY_KEY = new Map(BRANDS.map((brand) => [brand.key, brand]));

const basename = (part: string): string => part.split(/[\\/]/).pop() ?? part;

const LAUNCHERS = new Set([
  "npx",
  "bunx",
  "pnpx",
  "uvx",
  "pipx",
  "node",
  "bun",
  "deno",
  "python",
  "python3",
]);

/** 名字、id 和命令里的程序名(用 npx、uvx 之类启动的,再加上它启动的包/脚本名)切成整词;选项和它们的参数不看。 */
function wordsOf(agent: BrandAgent): Set<string> {
  const [program, ...args] = agent.command;
  const launched =
    program !== undefined && LAUNCHERS.has(basename(program).toLowerCase())
      ? args.find((part) => !part.startsWith("-"))
      : undefined;
  const parts = [agent.id, agent.name, program, launched].filter(
    (part): part is string => part !== undefined,
  );
  const words = new Set<string>();
  for (const part of parts) {
    const tokens =
      basename(part)
        .toLowerCase()
        .match(/[a-z0-9]+/g) ?? [];
    for (let i = 0; i < tokens.length; i += 1) {
      words.add(tokens[i]!);
      if (i + 1 < tokens.length) words.add(`${tokens[i]}${tokens[i + 1]}`);
    }
  }
  return words;
}

/** 这个 agent 用哪个品牌图标;认不出来(自定义命令)返回 null,界面退回首字母。 */
export function brandKeyOf(agent: BrandAgent): string | null {
  const words = wordsOf(agent);
  return BRANDS.find((brand) => brand.words.some((word) => words.has(word)))?.key ?? null;
}

export const brandColorOf = (key: string): string | undefined => BRAND_BY_KEY.get(key)?.color;

export const BRAND_KEYS: ReadonlyArray<string> = BRANDS.map((brand) => brand.key);

/** 用户指定的图标(`AgentInfo.icon`):内置品牌,或上传的 PNG(data URL)。认不出的格式当没设。 */
export type IconChoice =
  | { readonly kind: "brand"; readonly key: string }
  | { readonly kind: "image"; readonly url: string };

const BRAND_VALUE = /^brand:([a-z0-9-]{1,40})$/;
const PNG_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;

export function parseAgentIcon(icon: string | undefined): IconChoice | null {
  if (icon === undefined) return null;
  const brand = BRAND_VALUE.exec(icon)?.[1];
  if (brand !== undefined) return { kind: "brand", key: brand };
  return PNG_URL.test(icon) ? { kind: "image", url: icon } : null;
}

export const brandIconValue = (key: string): string => `brand:${key}`;
