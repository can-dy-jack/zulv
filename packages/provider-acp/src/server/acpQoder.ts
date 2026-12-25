type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Qoder CLI 在每个 `session/prompt` 的响应(出错时在 JSON-RPC 错误的 `data._meta`)里带
 * `_meta.quota.total_credits`:**这个会话到目前为止**一共花的 credits,不是这一回合的(1.2.4 实测
 * 三个回合依次 0.2905 → 0.3147 → 0.3241,用新连接 `session/load` 接回后接着前面的数往上涨;
 * 源码里的说明是 "credits spent by THIS session (not the account balance)")。同时有
 * `credits_by_model`(按模型拆分的累计,键是 Qoder 自己的模型 id,如 `auto`)。
 *
 * ```json
 * { "quota": { "token_count": {…}, "model_usage": [ … ],
 *              "total_credits": 0.3146883416571429, "credits_by_model": { "auto": 0.3146883416571429 } } }
 * ```
 *
 * 会话历史不全时(Qoder 自己读不全以前的计量)带 `credits_history_incomplete: true`,`total_credits` 只是下限,
 * 拿来做差会把以前的花费算进这一回合,所以不认。没有这个字段、不是数字时也返回 null。
 */
export function parseQoderSessionCredits(meta: unknown): number | null {
  if (!isRecord(meta)) return null;
  const quota = meta["quota"];
  if (!isRecord(quota) || quota["credits_history_incomplete"] === true) return null;
  const total = quota["total_credits"];
  return typeof total === "number" && Number.isFinite(total) && total >= 0 ? total : null;
}
