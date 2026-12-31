# Git

服务端替用户在仓库上动手:读状态、暂存、提交、丢弃、拉取推送、建 PR、解决冲突、换分支。这些操作跑在服务端那台电脑上,用那台电脑上的 git 配置和凭据,客户端只发意图。边界是两条:不做不可逆又找不回的事,也不替用户做需要判断的合并。worktree 的创建、合并回基准分支和清理见 [worktree.md](./worktree.md);检查点和回退见 [branching.md](./branching.md)。

## 调用约定

新的 git 调用一律走 [`git.ts`](../../apps/server/src/workspace/git.ts) 的 `git` / `gitOk` / `GitError`(`gh` 之类别的命令行工具用同一套 `run`)。

- **参数是数组,不经 shell。** 路径、分支名、提交说明、PR 标题都来自用户或 agent,拼进命令行就是注入。分支名还要过 contracts 的 `isValidBranchName`(不能以 `-` 开头),免得被 git 当成选项。
- **不等终端输入。** 服务端没有终端可以回答提示,git 问一句用户名或口令就会一直卡到超时。所以 `GIT_TERMINAL_PROMPT=0`,联网命令的 ssh 也要 `BatchMode`(见下面的同步)。
- **输出固定成 C 语言环境。** 解析和错误判断不随系统语言变;需要判断的情况(分支在不在)显式问 git,不解析报错文案。
- **超时连子进程一起杀。** git 会起钩子和 ssh,只杀 git 自己的话,它们攥着管道不放,结果永远等不到。POSIX 上用进程组,Windows 没有进程组,用 `taskkill` 按父子关系收。碰整个工作区的命令(add、commit、restore、worktree)在大仓库里很慢,自己传更长的超时。
- **只读查询加 `--no-optional-locks`。** 否则 `git status` 会顺手刷新索引、抢 `index.lock`,和用户或 agent 同时跑的 git 写操作撞车。
- **同一目录的写操作排队。** `withRepoLock` 按目录串行,免得自己的几个写操作互相抢 `index.lock`;读不用排。写完要 `invalidateGitStatus`。
- **状态请求共用结果。** 多个客户端、多次聚焦刷新会叠出一堆 git 进程,所以 RPC 用 `getSharedGitStatus`:同目录并发和短时间内的重复请求共用一次。
- **读不出状态就是 null,不退回项目目录。** 不是 Git 项目、worktree 还没建好时,线程的 Git RPC 一律拒绝或返回 null(`ws.ts` 的 `gitCwd`)。`@` 文件搜索会退回项目目录,Git 这边不能:在 worktree 线程里退回项目目录,暂存、丢弃就落到了别的分支上。

`projects.ts`、`fileSearch.ts` 里还有直接 `execFileSync` / `execFile` 的老调用没迁过来,别照着写。

## 丢弃和找回

- **丢弃前先拍整个工作区的快照。** 丢弃文件和丢弃 hunk 都是不可逆的,所以动手前把工作区(含未跟踪文件)拍到 `refs/ade/checkpoints/<thread>/discard-<时间戳>`,丢错了可以 `git checkout <ref> -- <path>` 找回。快照随线程的检查点 ref 一起在删线程时清掉;改检查点 ref 的清理范围时别把它漏了。
- **"更改"里的行只丢工作区相对暂存区的改动。** 已暂存的部分留着;已暂存和冲突的行才连暂存的一起丢。
- **hunk 操作要和界面看到的一字不差。** 暂存 / 取消暂存 / 丢弃某一块时,服务端重新取 diff,按序号取出 hunk 后核对它的 `@@` 行和界面上的一致,不一致(文件又变了)就拒绝,让用户刷新。否则会把用户没看过的改动应用掉。未跟踪、冲突、重命名的文件没有 hunk 操作。
- **路径一律过 `safeRelativePath`,pathspec 加 `--literal-pathspecs`。** 路径必须相对工作目录、不能跳出去;文件名里的 `*`、`:(…)` 不能被当成通配或 pathspec 魔法,否则丢弃一个文件可能丢掉一批。
- **被忽略的未跟踪文件不给 diff。** `getGitFileDiff` 是 read 权限,只给没被忽略的未跟踪文件;`.env` 这类被忽略的要走需要 write 权限的 `readWorkspaceFile`,不然 read 令牌就能读到密钥。

## 提交

- **用用户自己的 git 身份,钩子照常跑。** 不替用户配身份,没配就提示;钩子失败的输出原样回给界面。
- **AI 生成的提交说明和 PR 文字走起标题那套一次性会话**(`TitleGenerator.ask`:便宜模型、拒绝工具权限),问的是线程自己的 agent。diff 会截断,所以给模型的是 stat 加截过的 diff,再附最近几条提交标题让它沿用仓库的写法。

## 同步

[`gitRemote.ts`](../../apps/server/src/workspace/gitRemote.ts) 的 `syncRemote`。

- **拉取只快进。** pull 一律 `--ff-only`,分叉了报错并提示去终端处理。合并还是变基、冲突怎么解是用户的判断,服务端不替他做。
- **从不强推。** 远端有本地没有的提交就报错,提示先拉取。没有 upstream 的分支推送时顺便 `-u` 建立。
- **凭据只用服务端那台电脑上已配好的。** 联网命令不能弹提示(上面说过),所以认证失败只能报错,让用户在服务端那台电脑上配好凭据或 SSH key。失败原因(认证失败、要先拉取、分叉、没有 upstream)翻成人话再回给界面。
- **用户自己指定了 ssh 的不覆盖。** 只有没设 `GIT_SSH_COMMAND`、`GIT_SSH`、`core.sshCommand` 时才用 `ssh -o BatchMode=yes`(`batchSshEnv`)。`GIT_SSH_COMMAND` 优先级最高,盖掉的话 Windows 上用系统 OpenSSH 的 ssh-agent 或 PuTTY plink(Pageant)的人就认证不了。插件从 Git 安装时用的是同一个 `batchSshEnv`。
- **推送拉取用哪个远端由 `pickRemote` 定**(upstream 所在的远端,没有就 origin 或唯一的那个),界面显示的和服务端实际用的是同一个。

## PR

PR 走服务端的 GitHub CLI([`github.ts`](../../apps/server/src/workspace/github.ts))。

- **读 PR 也是 write 权限。** `getPullRequest`、`createPullRequest`、`generatePullRequestText` 和 `gitSync` 都要 write:它们用的是服务端那台电脑上的 GitHub 凭据,会推送、会在 GitHub 上建东西,读 PR 也是拿服务端的令牌去访问 GitHub。
- **建 PR 前先推送没推的提交。** 标题、正文、分支名都是数组参数。
- **"没有 PR"不是错误。** `gh` 没装、没登录、远端不是 GitHub 也都是状态,界面据此提示,不当失败。
- **PR 状态不轮询。** 只在打开面板、分支或 upstream 变了、做完动作后读一次。每次读都是一次 `gh` 进程加一次 GitHub API 请求,用的是用户的配额。

测试里用 PATH 前插一个假的 `gh` 脚本,不调真的 GitHub。

## 冲突和分支

- **"让 agent 解决"只放进输入框,并要求 agent 不要自己继续或提交。** 提示词(`panels/conflicts.ts`)经 `insertIntoComposer` 放进输入框由用户发;继续合并 / 变基由用户在面板上点,中途停在下一个冲突上的情况由用户看着处理。
- **变基时 ours / theirs 是反的。** 合并时 ours 是当前分支;变基时 ours 是被变基到的那一边、theirs 是自己的提交。这是 git 的语义,界面在变基时要提示。一边删了文件的冲突取不了某一边,让用户手工处理。
- **"已解决"要求文件里没有冲突标记。** 还留着 `<<<<<<<` / `=======` / `>>>>>>>` 就拒绝,免得把半截文件 `git add` 进去。
- **继续时不开编辑器。** 合并的继续是 `commit --no-edit`,变基 / 拣选 / 回滚的继续带 `GIT_EDITOR=true`,否则 git 会等一个不存在的编辑器。变基、拣选继续后又停在下一个冲突上不算失败。
- **同一工作树里有对话在跑时不能换分支。** agent 正在改的文件会被换掉。按 `rev-parse --show-toplevel` 比,同一仓库的子目录项目也算(`gitBranches.ts` 的 `sharesWorkingTree`);新对话页的切换走同一条。
- **worktree 线程不能换分支、不能删分支。** 分支归 worktree 管。
- **删分支默认 `-d`,不保护的分支才删。** 有没合并的提交时要用户再确认一次才 `-D`,删掉后告诉用户分支原来指向的提交,可以 `git branch <名字> <提交>` 找回。当前分支、本项目任何线程的 worktree 分支都不删(git 只拒绝别的 worktree 检出着的分支,线程的 worktree 可能还没建或被删了)。

## diff

纯逻辑在 [`diffModel.ts`](../../apps/web/src/panels/diffModel.ts),有测试。

- **文件头只在第一个 hunk 之前。** 之后以 `--- ` 开头的是真正的删除行,不能当文件头吃掉。
- **截断后补读要和重命名口径一致。** 单轮和整分支 diff 用 `--find-renames`,补读用的文件清单(检查点的 numstat)和单文件 diff 是 `--no-renames`。所以补读时被截断的补丁的最后一个文件当作截到一半要重读,重命名的旧路径不再补。
- **补读单个文件时路径按字面、相对仓库根。** 子目录项目里线程 cwd 不是仓库根,路径对不上。
- **highlight.js 动态加载。** 第一次显示 diff 时才 `import()`,别在 DiffPanel 里静态引入,它很大。高亮按 hunk 的旧侧和新侧各当一段代码,再按行拆开并配平被换行截断的标签;词级差异的 `<mark>` 跨标签时要先关再重开,保证 HTML 嵌套合法。
- **大文件分段画。** 几万行的文件一次画完会把页面拖死,所以只先画一部分,超大的不高亮。
- **评审评论不持久化,也不直接发给 agent。** 整理成文字放进输入框,用户检查后自己发。

## 文件名

`panels/gitRows.ts` 不能叫 `gitPanel.ts`,`panels/remoteSync.ts` 也不能叫 `remoteBar.ts`:和组件 `GitPanel.tsx`、`RemoteBar.tsx` 只差大小写,在 macOS 上会冲突,`.module.css` 的类型就找不到了。
