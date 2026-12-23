import * as Schema from "effect/Schema";

/** 提示词词库的一条记录（全局通用）。 */
export const PromptItem = Schema.Struct({
  id: Schema.String,
  /** 可为空串：临时保存时不需要填标题，界面默认取正文首行展示。 */
  title: Schema.String,
  content: Schema.String,
  /** 所属分组名；空串表示未分组。 */
  groupName: Schema.String,
  /** 标签列表，用于多维度过滤（去重、已修剪空白）。 */
  tags: Schema.Array(Schema.String),
  pinned: Schema.Boolean,
  useCount: Schema.Number,
  lastUsedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type PromptItem = typeof PromptItem.Type;
