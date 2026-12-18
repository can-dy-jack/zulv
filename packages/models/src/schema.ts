/**
 * 模型库的表结构。库文件是 `data/models.sqlite`(提交进仓库,打包进客户端,运行时只读),
 * 由我们自己用 SQLite 客户端维护;这里的 SQL 是它的结构定义(库里 sqlite_master 存的也是这份,注释一并带着),
 * 测试会核对提交的库和它一致。改结构要同时改这里、改库、改 `types.ts` 和 `read.ts`,并把 `MODELS_SCHEMA_VERSION` 加一。
 */
export const MODELS_SCHEMA_VERSION = 1;

export const MODEL_KINDS = [
  "chat",
  "image-generation",
  "video-generation",
  "speech-to-text",
  "text-to-speech",
  "embedding",
  "moderation",
  "other",
] as const;

export const MODEL_STATUSES = ["active", "deprecated", "retired", "restricted"] as const;

export const MODALITIES = ["text", "image", "audio", "video", "pdf"] as const;

const list = (values: ReadonlyArray<string>) => values.map((value) => `'${value}'`).join(", ");

export const MODELS_SCHEMA_SQL = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- 一个模型一行。空值(NULL)一律表示"不知道",不是 0 也不是"不支持"。
-- model:规整后的名字,必须小写,不带 [1m] 这样的后缀,不带末尾的思考强度(gpt-6.1-sol/xhigh 写成 gpt-6.1-sol)。
--   同一个模型带日期的写法(claude-haiku-4-5-20251001)不用单独写:查价和补全信息时会自动认"名字 + 日期或 @ 版本";
--   只有价格或能力和主版本不一样的(gpt-4o-2024-05-13)才单独写一行,另有写法用 model_aliases。
-- vendor:出这个模型的厂商(openai、anthropic、deepseek ...),agent 预设按它缩小查找范围,别写成转售平台。
-- kind:chat 对话、image-generation 图片生成、video-generation 视频生成、speech-to-text 语音识别、
--   text-to-speech 语音合成、embedding 向量、moderation 审核、other 其它。
-- status:active 在用、deprecated 已宣布下线、retired 已下线、restricted 需要申请才能用。
-- context_window / max_output:token 数。context_windows:能选的上下文大小,JSON 数组,如 [200000,1000000]。
-- input_modalities / output_modalities:JSON 数组,取值 ${list(MODALITIES)}。
--   图片识别 = 输入含 image,多模态 = 输入不止一种,图片生成 = 输出含 image,视频生成 = 输出含 video,
--   语音识别 = 输入含 audio 且 kind 是 speech-to-text,语音合成 = 输出含 audio 且 kind 是 text-to-speech;
--   用视图 model_capabilities 能直接查。
-- reasoning:1 会思考 / 0 不会 / NULL 不知道。thinking_levels:能选的思考强度,JSON 数组,如 ["low","high","max"]。
-- *_price:美元 / 百万 token,标准档、短上下文;长上下文加价、快速和批量档都不计,所以按它算出的金额是估算。
--   cache_read_price / cache_write_price 为空 = 这个模型没有单独的缓存价,统计时按 input_price 算。
-- pricing_json:不按 token 计价的模型(按张、按秒、按分钟、按字符)的价格,自由格式的 JSON,目前只作记录,统计不用。
-- source / source_url:数据出处;note:备注;verified_at:最后一次核对的日期(YYYY-MM-DD)。
--   verified_at 为空 = 还没核对的草稿(开发者工具 apps/server/scripts/import-models-dev.ts 从 models.dev 导入的行就是这样,
--   note 以"草稿"开头);核对完把数据改对,填上 verified_at 并改掉 note。待核对清单:SELECT model FROM models WHERE verified_at IS NULL。
CREATE TABLE models (
  model TEXT PRIMARY KEY CHECK (model <> '' AND model = lower(model) AND model NOT LIKE '%[%'),
  name TEXT NOT NULL CHECK (name <> ''),
  vendor TEXT NOT NULL CHECK (vendor <> '' AND vendor = lower(vendor)),
  family TEXT,
  kind TEXT NOT NULL DEFAULT 'chat' CHECK (kind IN (${list(MODEL_KINDS)})),
  status TEXT CHECK (status IS NULL OR status IN (${list(MODEL_STATUSES)})),
  context_window INTEGER CHECK (context_window IS NULL OR context_window > 0),
  max_output INTEGER CHECK (max_output IS NULL OR max_output > 0),
  context_windows TEXT CHECK (context_windows IS NULL OR json_valid(context_windows)),
  input_modalities TEXT CHECK (input_modalities IS NULL OR json_valid(input_modalities)),
  output_modalities TEXT CHECK (output_modalities IS NULL OR json_valid(output_modalities)),
  reasoning INTEGER CHECK (reasoning IS NULL OR reasoning IN (0, 1)),
  thinking_levels TEXT CHECK (thinking_levels IS NULL OR json_valid(thinking_levels)),
  input_price REAL CHECK (input_price IS NULL OR input_price >= 0),
  output_price REAL CHECK (output_price IS NULL OR output_price >= 0),
  cache_read_price REAL CHECK (cache_read_price IS NULL OR cache_read_price >= 0),
  cache_write_price REAL CHECK (cache_write_price IS NULL OR cache_write_price >= 0),
  pricing_json TEXT CHECK (pricing_json IS NULL OR json_valid(pricing_json)),
  release_date TEXT,
  knowledge_cutoff TEXT,
  source TEXT,
  source_url TEXT,
  note TEXT,
  verified_at TEXT
);

-- 别名:agent 报的另一种写法 -> models 里的 model。别名同样要写成规整后的小写。
CREATE TABLE model_aliases (
  alias TEXT PRIMARY KEY CHECK (alias <> '' AND alias = lower(alias)),
  model TEXT NOT NULL REFERENCES models(model) ON UPDATE CASCADE ON DELETE CASCADE
);

CREATE VIEW model_capabilities AS
SELECT
  m.model, m.name, m.vendor, m.kind, m.status,
  EXISTS (SELECT 1 FROM json_each(m.input_modalities) WHERE value = 'image') AS image_input,
  EXISTS (SELECT 1 FROM json_each(m.input_modalities) WHERE value = 'audio') AS audio_input,
  EXISTS (SELECT 1 FROM json_each(m.input_modalities) WHERE value = 'video') AS video_input,
  EXISTS (SELECT 1 FROM json_each(m.input_modalities) WHERE value = 'pdf') AS pdf_input,
  (SELECT COUNT(*) FROM json_each(m.input_modalities)) > 1 AS multimodal,
  EXISTS (SELECT 1 FROM json_each(m.output_modalities) WHERE value = 'image') AS image_output,
  EXISTS (SELECT 1 FROM json_each(m.output_modalities) WHERE value = 'audio') AS audio_output,
  EXISTS (SELECT 1 FROM json_each(m.output_modalities) WHERE value = 'video') AS video_output
FROM models AS m;
`;
