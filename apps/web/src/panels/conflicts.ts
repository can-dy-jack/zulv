import type { GitOperation } from "@zulv/contracts";

const CONTINUE: Record<GitOperation, string> = {
  merge: "git commit",
  rebase: "git rebase --continue",
  "cherry-pick": "git cherry-pick --continue",
  revert: "git revert --continue",
};

/** 交给 agent 的"帮我解决冲突"提示:列出冲突文件,要求保留两边意图、清掉标记、`git add`,但不要自己继续或提交。 */
export function conflictPrompt(operation: GitOperation, files: ReadonlyArray<string>): string {
  const list = files.slice(0, 50).map((file) => `- ${file}`);
  const more = files.length > 50 ? [`- … and ${files.length - 50} more`] : [];
  return [
    `A ${operation} is in progress in this repository and it stopped on conflicts. Please resolve them; do not abort it.`,
    "",
    "Conflicted files:",
    ...list,
    ...more,
    "",
    `For each file, edit it so it keeps the intent of both sides and no conflict markers (<<<<<<<, =======, >>>>>>>) are left, then stage it with \`git add\`. Do not run \`${CONTINUE[operation]}\` or commit: tell me when you are done and I will continue.`,
  ].join("\n");
}
