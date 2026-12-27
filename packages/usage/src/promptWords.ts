/**
 * 提示词词云的清洗、分词和计数(纯逻辑)。中文分词由调用方给(服务端用 jieba)。
 * 按"出现过这个词的提示词条数"计数:贴进消息里的一大段日志只让每个词加一。
 */

export interface PromptWordStats {
  readonly prompts: number;
  readonly distinct: number;
  readonly words: Array<{ word: string; count: number }>;
}

/** 一条消息最多看这么多字符,更长的基本是贴进来的资料。 */
const MAX_PROMPT_CHARS = 20_000;
export const MAX_CLOUD_WORDS = 100;

// 代码块、链接、@ 引用、文件路径和斜杠命令不算提示词里的词
const NOISE: ReadonlyArray<RegExp> = [
  /```[\s\S]*?(?:```|$)/g,
  /\bhttps?:\/\/[^\s<>"'，。)）]+/g,
  /@"(?:[^"\\]|\\.)*"/g,
  /@[\w./-]+/g,
  /(?:~|\.{1,2})?\/?(?:[\w.-]+\/){2,}[\w.-]*/g,
  /(?:[\w.-]+\/)+[\w-]+\.[A-Za-z0-9]{1,8}/g,
  /(?<=^|\s)\/[A-Za-z][\w:-]*/g,
];

/** 一段连续的汉字,或一个英文词(允许 `node.js`、`claude-code`、`use_effect`、`C++`)。 */
const TOKEN = /\p{Script=Han}+|[A-Za-z][A-Za-z0-9]*(?:['.\-_][A-Za-z0-9]+)*[+#]*/gu;
const HAN = /^\p{Script=Han}/u;

const STOP_WORDS = new Set(
  [
    // 中文:代词、连词、副词和请求里的客套话
    "一个 一下 一些 一样 一种 这个 那个 这些 那些 这样 那样 这里 那里 这种 那种 哪个 哪些",
    "什么 怎么 怎样 如何 为什么 是否 是不是 能否 能不能 有没有 可不可以",
    "我们 你们 他们 她们 它们 咱们 自己 大家 别人",
    "因为 所以 但是 不过 可是 而且 并且 或者 还是 如果 虽然 然后 接着 另外 此外 以及 以后 之后 之前 以前",
    "就是 只是 只有 只要 还有 还要 也是 都是 不是 没有 不要 不用 需要 可以 应该 必须 能够 可能 希望",
    "现在 目前 已经 正在 一直 直接 一起 时候 的话 比较 非常 特别 有点 有些 这么 那么 多少",
    "进行 使用 通过 对于 关于 根据 按照 作为 其中 其他 其它 相关 以下 上面 下面 里面 当前",
    "帮我 帮忙 请问 麻烦 看看 看下 看一下 我想 我要 知道 觉得 东西 情况",
    // 英文虚词和客套话
    "a an the and or but if so than then that this these those there here",
    "i me my we us our you your he him his she her it its they them their",
    "am is are was were be been being do does did done have has had having",
    "can could will would shall should may might must",
    "to of in on at by for from with without into onto over under about as per via",
    "not no yes ok okay please thanks thank just also only very too more most some any all each",
    "what which who whom whose when where why how",
    "up out off again still even now new one two use used using make made get got need needs want",
    "let like see look know think sure good bad way thing things",
    "don't doesn't didn't can't won't isn't aren't it's i'm i've let's that's what's there's",
  ]
    .join(" ")
    .split(" "),
);

export function cleanPrompt(text: string): string {
  return NOISE.reduce(
    (rest, pattern) => rest.replace(pattern, " "),
    text.slice(0, MAX_PROMPT_CHARS).replaceAll("’", "'"),
  );
}

/** 一条提示词里的词(保留原来的大小写,可能重复);单个汉字、单个字母和停用词不算。 */
export function promptTokens(text: string, segmentHan: (run: string) => string[]): string[] {
  const words = (cleanPrompt(text).match(TOKEN) ?? []).flatMap((token) =>
    HAN.test(token) ? segmentHan(token) : [token],
  );
  return words.filter((word) => word.length >= 2 && !STOP_WORDS.has(word.toLowerCase()));
}

export function countPromptWords(
  prompts: ReadonlyArray<string>,
  segmentHan: (run: string) => string[],
  limit = MAX_CLOUD_WORDS,
): PromptWordStats {
  // 按小写归并;显示用出现次数最多的写法(TypeScript 而不是 typescript)
  const byKey = new Map<string, { count: number; forms: Map<string, number> }>();
  for (const prompt of prompts) {
    const seen = new Set<string>();
    for (const word of promptTokens(prompt, segmentHan)) {
      const key = word.toLowerCase();
      let entry = byKey.get(key);
      if (entry === undefined) byKey.set(key, (entry = { count: 0, forms: new Map() }));
      entry.forms.set(word, (entry.forms.get(word) ?? 0) + 1);
      if (!seen.has(key)) entry.count += 1;
      seen.add(key);
    }
  }
  const words = [...byKey.values()]
    .map(({ count, forms }) => ({
      word: [...forms].reduce((best, form) => (form[1] > best[1] ? form : best))[0],
      count,
    }))
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word))
    .slice(0, limit);
  return { prompts: prompts.length, distinct: byKey.size, words };
}
