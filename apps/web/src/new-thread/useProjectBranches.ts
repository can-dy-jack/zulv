import type { BranchList } from "@zulv/contracts";
import { useCallback, useEffect, useState } from "react";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../state/runtime.ts";

/**
 * 项目目录的分支列表(含当前分支),以及在项目目录里切换分支。`enabled` 为 false(不是 Git 项目)时不去读。
 * 页面回到前台时重读(别处可能换了分支);读失败保留上一次的列表。
 */
export function useProjectBranches(projectId: string, enabled: boolean) {
  const [list, setList] = useState<BranchList | null>(null);
  const [failed, setFailed] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((n) => n + 1), []);

  useEffect(() => {
    if (!enabled) return;
    setFailed(false);
    let live = true;
    connection.request("listBranches", { projectId }).then(
      (next) => live && setList(next),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [projectId, enabled, revision]);

  useEffect(() => {
    if (!enabled) return;
    const onWake = () => document.visibilityState === "visible" && reload();
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [enabled, reload]);

  const switchTo = (branch: string) => {
    setSwitching(true);
    setSwitchError(null);
    connection
      .request("switchProjectBranch", { projectId, branch })
      .then(
        // 先把当前分支换上,按钮不用等列表重读
        (result) => setList((previous) => previous && { ...previous, current: result.branch }),
        (reason: unknown) => setSwitchError(errorText(reason)),
      )
      .finally(() => {
        setSwitching(false);
        reload();
      });
  };

  return { list, failed, reload, switching, switchError, switchTo };
}
