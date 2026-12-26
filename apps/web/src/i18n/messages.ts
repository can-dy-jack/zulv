import { ConnectionLost, RpcRequestError } from "@zulv/client-runtime/connection";
import type { MessageRef } from "@zulv/contracts";
import { ThemeInputError } from "../theme/derive.ts";
import { i18n } from "./index.ts";

/** key 是运行时拼出来的(服务端 key、主题错误 key),类型上放宽成 string。 */
const translate = i18n.t.bind(i18n) as unknown as (
  key: string,
  options?: Record<string, unknown>,
) => string;

/** 参数里的权限模式 id 换成界面上的名字。 */
const MODE_LABELS: Readonly<Record<string, string>> = {
  "approval-required": "permission.approvalRequired.label",
  "auto-accept-edits": "permission.autoAcceptEdits.label",
  "full-access": "permission.fullAccess.label",
};

const localized = (params: MessageRef["params"]): MessageRef["params"] => {
  const label = params?.["mode"] === undefined ? undefined : MODE_LABELS[params["mode"]];
  return label === undefined ? params : { ...params, mode: translate(label) };
};

/** 服务端发来的消息引用 → 当前界面语言。 */
export const serverMessage = ({ key, params }: MessageRef): string =>
  translate(`server.${key}`, localized(params));

/** 时间线条目的文字:有 key 就翻译,否则(agent 自己的内容、历史数据)原样显示。 */
export const itemText = (item: { text: string; message?: MessageRef }): string =>
  item.message === undefined ? item.text : serverMessage(item.message);

/** 异常 → 给用户看的文字。服务端带了 key 就翻译,其余用原始 message。 */
export function errorText(reason: unknown): string {
  if (reason instanceof RpcRequestError && reason.ref !== undefined)
    return serverMessage(reason.ref);
  if (reason instanceof ConnectionLost) return translate("common.disconnected");
  if (reason instanceof ThemeInputError) return translate(reason.key, reason.params);
  return reason instanceof Error ? reason.message : String(reason);
}
