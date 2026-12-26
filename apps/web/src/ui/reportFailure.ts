import { errorText } from "../i18n/messages.ts";
import { toast } from "./toastStore.ts";

/**
 * 给没有地方就地显示结果的操作用(顶栏按钮、快捷键、侧栏行上的按钮):失败弹错误提示,
 * 同一个 `id` 的重复失败原地更新,之后成功了就把它收掉。
 */
export function reportFailure(action: Promise<unknown>, id: string, title: string): void {
  void action.then(
    () => toast.dismiss(id),
    (reason: unknown) => toast.error(title, { id, description: errorText(reason) }),
  );
}
