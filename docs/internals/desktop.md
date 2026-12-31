# 桌面版

桌面版是一个 Electron 窗口加一个本机服务端。服务端拥有文件系统、agent 进程和状态,壳只负责窗口、菜单、托盘这类原生的东西。页面和网页版一样只通过 WebSocket 和服务端说话,不拿任何 Node 能力。入口是 [`apps/desktop/src/main.ts`](../../apps/desktop/src/main.ts)。内置浏览器的主进程部分见 [browser.md](./browser.md)。

## 壳和页面之间

- **主窗口没有 preload。** 页面不需要 Node,也就不给它通道。主进程要告诉页面什么,只能用 `webContents.executeJavaScript` 在页面里派发一个 `CustomEvent`;菜单、内置浏览器转发的快捷键都走这条路。别为了一个小功能加 preload,那会让桌面版和网页版的页面分叉。
- **页面要壳做原生的事,用 `window.open` 加白名单。** 壳的 `setWindowOpenHandler` 经 [`navigation.ts`](../../apps/desktop/src/navigation.ts) 的 `externalUrl` 判断,只放行 http(s) 和几个固定的系统设置地址,交给 `shell.openExternal`。新增一种要壳打开的地址,就在这里加,不要放宽成任意协议。
- **主窗口的权限也是白名单。** `session.defaultSession` 只放行页面确实用到的几项(通知等),内置浏览器的分区另有一套。

## 渠道

打包安装的日常版是 `prod`,从源码跑的是 `dev`,可以用 `ZULV_CHANNEL` 显式指定。定义在 [`channel.ts`](../../apps/desktop/src/channel.ts)。

- **两个渠道的应用名、userData、端口、图标都分开。** 维护者天天开着装好的 zulv,又在里面开发 zulv。如果共用数据目录,两个服务端会写同一个 SQLite;共用单实例锁,开发版一启动就把焦点交给日常版然后自己退出;共用端口,后起的那个起不来。分开之后两个可以同时跑,窗口状态和日志也各管各的。prod 沿用最早的目录名,老用户的数据不用搬。
- **定渠道必须在读任何路径、申请单实例锁之前,在 env 文件读完之后。** `app.setName` 和 `app.setPath("userData")` 决定了 `getPath("userData")`、`getPath("logs")` 和单实例锁的身份;只要有一处先读了路径或先申请了锁,它拿到的就是默认应用名下的位置,两个渠道又撞在一起。`ZULV_CHANNEL` 可能写在 `.env` 里,所以要等 env 文件读完。
- **[`start.mjs`](../../apps/desktop/scripts/start.mjs) 直接 import `channel.ts`。** 它是普通 Node 脚本,所以 `channel.ts` 只能用可擦除的 TS 语法,也不能 import 别的模块。
- **服务端知道自己的渠道,页面据此加标记。** 没有桌面壳时(`vp run dev`)服务端跟随 `--dev`,所以网页版的开发服务也显示成 dev。
- **渠道、数据目录、端口这些变量不能传给 agent 和终端。** 否则在 zulv 里再起一个 zulv 会拿到宿主的数据目录和端口。服务端启动时把它们读成快照后从环境里删掉,规则和清单见 [architecture.md](./architecture.md)(`SELF_ENV`)。

## macOS 标题栏

主窗口用 `hiddenInset` 标题栏,网页自己画工具行,红绿灯盖在左上角。

- **整条工具行只有一个拖拽层,在 `App` 里第一个渲染。** Chromium 的拖拽区不看 z-index,只按文档顺序叠加:后出现的 `no-drag` 才能挖掉前面的拖拽区,先出现的挖不掉后出现的 `drag`。所以各面板的顶栏不要自己声明 `drag`,否则会盖住排在它前面的按钮。规则写在 [`base.css`](../../apps/web/src/theme/base.css) 的 `.titlebar-drag` 旁边。
- **可点击的东西都要是 `no-drag`。** 按钮和输入框默认就是;自定义的可点击元素、分隔条、浮层(Dialog 遮罩、Menu)要带 `no-drag` 类。漏了的表现是点不动、一拖就拖走整个窗口,而且只在 Electron 里出现,网页版测不出来。

Windows 的标题栏是 Window Controls Overlay,工具行的布局约定见 [web-ui.md](./web-ui.md)。

## 应用名和打包

- **macOS 的应用名取自 .app 的 Info.plist,`app.setName` 管不到。** 菜单栏第一个菜单、Dock、⌘Tab、"关于"都读 plist。所以开发时 [`start.mjs`](../../apps/desktop/scripts/start.mjs) 把 Electron.app 复制一份、按渠道改名换图标并 ad-hoc 签名,再启动这份副本;打包版的名字来自 electron-builder 的 `productName`。这份副本和打包无关,Bundle ID 仍是 Electron 的。
- **壳和服务端各编成一个自包含文件,只有原生模块留在外面。** 入口是 [`package.mjs`](../../apps/desktop/scripts/package.mjs)。node-pty 和**目标平台**的预编译包要铺平拷进应用目录;pnpm 只装本机平台的那个,换平台打包要另外取同一版本。
- **不压 asar。** node-pty 的 `spawn-helper` 要作为真文件存在才能执行。
- **调 electron-builder 时去掉环境里 pnpm 的标记。** 被 `vp run` 拉起时环境带着 pnpm 的 user agent,electron-builder 会按 pnpm 的目录结构找依赖,把 `apps/desktop` 自己的依赖整份拷进去并丢掉铺平的 `node_modules`。
- **打包版的 `.env` 只认 `~/.zulv/.env`。** 打包版不在仓库里,当前目录随启动方式变(从 Finder 启动是 `/`)。
- **只有 macOS 的包验证过,而且没有公证。** 没有开发者证书,是 ad-hoc 签名;有了证书再开 `hardenedRuntime` 并配 `notarize`。Linux 没验证,自动更新没做。
- **在 macOS 上交叉打 Windows 包,只跳过签名,不要关资源编辑。** 用 `-c.win.signExecutable=false`。electron-builder 26 用纯 JS 的 `resedit` 改 exe 资源,不需要 wine;写成 `signAndEditExecutable=false` 会连资源编辑一起关掉,exe 和快捷方式会显示 Electron 默认的图标和版本号。
- **NSIS 安装包在 Apple Silicon 上要 Rosetta 2。** electron-builder 自带的 `makensis` 只有 x64 的 macOS 版。能发的 Windows 包还是得在 Windows 上打。

## Windows

**Windows 版还没在真机上跑过。** 能在 macOS 上打出应用目录,Windows 分支只有单元测试和在 macOS 上注入 `platform` 的验证。下面这些是设计时定下的约束,改到相关代码时要守住;真机上会不会还有别的问题,不知道。

### 起进程的三条规矩

- **一律 `windowsHide: true`。** 桌面版的服务端没有控制台,不藏的话每起一个控制台程序(git、npm、agent)桌面上就弹一个黑窗口,轮询的 git 状态会一直闪。[`windowsHide.test.ts`](../../apps/server/test/windowsHide.test.ts) 扫服务端、桌面壳、`packages`、`scripts` 里所有 child_process 调用,漏写就失败。例外是直接起图形程序(资源管理器、Windows Terminal):`windowsHide` 会让它的窗口第一次显示时就是藏着的,所以只在经 cmd.exe 起时才藏。
- **外部 CLI 都过 `launchSpec`。** 在 [`launch.ts`](../../packages/provider-core/src/server/launch.ts)。裸名要按 PATH + PATHEXT 解析成绝对路径,不能直接交给 spawn:`npm` 和 `npm.cmd` 并存时裸名指向给 git-bash 的脚本。`.cmd` 垫片要改写成 `shell: true` 的一整行并按 cmd 的规则转义,因为 Node 20 起直接 spawn `.cmd` 报 EINVAL,而自己拼 `cmd /c "<命令>" "<参数>"` 在两边都带空格时会被 cmd 剥掉头尾引号(VS Code 的 `code.cmd` 默认就在带空格的目录里)。一问一答的命令用 `execCommand`,pty 用 `ptyLaunch`。
- **结束进程要连子孙一起。** Windows 没有进程组信号,`child.kill()` 只结束它自己,经 cmd.exe 起的真正程序会留下来一直等 stdin。[`processGroup.ts`](../../packages/provider-core/src/server/processGroup.ts) 在 Windows 上一律 `taskkill /T /F`。`execFile` 自带的超时同样只杀 cmd.exe,程序攥着输出管道,回调就永远等不到,所以 `execCommand` 的超时自己杀整棵树。

### 服务端怎么停

Windows 上没有能让进程收拾后事的信号,`kill()` 什么信号都是直接结束,agent 和终端会变成孤儿。所以桌面壳带着 IPC 通道拉起服务端,Windows 上停服务端是断开通道,服务端收到 `disconnect` 就优雅退出;壳意外死掉通道也会断。超时后的强杀用 `taskkill /T /F` 连 agent 一起结束。macOS 和 Linux 仍是 SIGTERM / SIGKILL。开发用的 `dev-supervisor.ts` 同理。

### 其它已知的平台差异

- **Windows 的 pty 不认信号,关终端直接 `pty.kill()` 不带参数。** 带信号会抛错。
- **`$SHELL` 要找得到才用。** 从 Git Bash 里启动时它是 `/usr/bin/bash` 这种 MSYS 路径,起不来;默认用 PowerShell。
- **xterm 默认把 Ctrl+V 当 ^V 发给 shell。** Windows 和 Linux 上要自己接管复制粘贴,见 [`terminalKeys.ts`](../../apps/web/src/panels/terminalKeys.ts)。
- **项目的创建后 / 删除前命令交给 cmd.exe。** 用户在这里写的环境变量要用 `%ZULV_PORT%` 的写法。
- **删 worktree 时 git 可能删到一半报错。** 刚关的 agent 和终端还没完全退出时,当前目录和打开着的文件删不掉,而 git 那时已经删了登记。所以剩下的目录要自己重试着删。
- **路径不分大小写。** 加项目用 `realpathSync.native` 规范化,`git worktree list` 给的 `C:/x` 要换成本机写法再当键用,网页认文件链接时也不分大小写比。
- **用户自己配了 `GIT_SSH` / `GIT_SSH_COMMAND` / `core.sshCommand` 时不加 BatchMode。** `GIT_SSH_COMMAND` 优先级最高,盖掉的话用系统 OpenSSH(ssh-agent 服务)或 PuTTY plink 的人就认证不了。git 的联网约定见 [git.md](./git.md)。
- **Git for Windows 默认不开 `core.longpaths`。** worktree 放在 `%APPDATA%` 下,仓库里路径很深时检出会失败。
- **通知要靠 `AppUserModelID` 认出应用,而且要和快捷方式上的一致。** 否则通知中心收下了也不显示。
- **没有快的进程树接口。** 端口发现在 Windows 上实际只靠终端输出(见 [browser.md](./browser.md#端口发现)),对话详情里 agent 启动的进程不显示。
- **测试还不能在 Windows 上跑。** 测试里有大量 `/bin/sh` 脚本和 POSIX 信号。

## 菜单

- **菜单项只带命令 id,执行交给页面。** [`menu.ts`](../../apps/desktop/src/menu.ts) 的模板是纯函数;点了就在页面派发 `MENU_COMMAND_EVENT`,由页面的 `useShortcutHost` 按 id 执行,和快捷键走同一套对话框拦截规则。新增菜单命令要在页面里用 `useCommands` 注册同一个 id,再在 `menu.ts` 加一项并补文案。
- **菜单上显示的快捷键读 `SHORTCUTS`,不要另写一份。**

## 窗口状态

[`windowState.ts`](../../apps/desktop/src/windowState.ts)。

- **关窗口和 `before-quit` 时立即写盘。** `app.exit()` 不触发窗口的 close,只靠防抖写会丢最后一次改动。
- **永远记还原后的大小。** 最大化或全屏时取 `getNormalBounds`,最小化时沿用之前的值,否则下次还原会变成全屏那么大。
- **记下的窗口要完整落在某块当前显示器里才恢复。** 外接屏拔掉之后不会开到屏幕外。上次是最大化就先隐藏再 `maximize()`,避免闪一下普通大小。

## 主窗口缓存

- **网页换了构建就清主窗口的 HTTP 缓存和 V8 代码缓存。** 服务端给 `assets/` 发 `immutable`,每次构建文件名都换,旧文件只能等 Chromium 自己淘汰(实测攒到过 693 MB HTTP 缓存加 109 MB 代码缓存)。逻辑在 [`webCache.ts`](../../apps/desktop/src/webCache.ts)。
- **只清缓存,不碰 localStorage。** 偏好、布局、配对信息都在里面,别换成 `clearStorageData`。
- **构建标识是 `assets` 里文件名集合的哈希,不用版本号。** 本地打包不改版本号。
- **内置浏览器的分区不归它管。** 那个分区由菜单"清除内置浏览器数据…"清;设置里的存储清理只清两边的缓存,保留内置浏览器的 Cookie 和网站数据(见 [architecture.md](./architecture.md))。

## 系统通知

逻辑在 [`packages/notifications`](../../packages/notifications/src/service.ts)。

- **通知在客户端发,用网页的 `Notification` API,桌面版也一样。** 服务端和桌面主进程都不参与,主进程只是放行了权限。所以偏好按设备存:每台设备自己决定要不要通知;页面或窗口关掉后就不再通知。
- **提示音由页面自己放,系统通知静音。** 系统通知带不带声音取决于系统对这个应用的设置和专注模式,Chrome 在 macOS 上的网页通知通常干脆不响;自己放的话桌面版和网页版一致,每种事件也分得出来。理由写在 [`sound.ts`](../../packages/notifications/src/sound.ts)。
- **同一个 run 的同一种通知共用一个 `tag`。** 同一浏览器开着多个标签页时,系统只留一条。
- **断线重放的旧事件不通知。** 只认状态的变化,太早的事件丢掉,快照不通知,否则重连时会刷屏。
- **`Notification` 只在安全上下文可用。** http 的局域网地址下用不了,设置页显示"不支持"。
- **通知弹不出来多半是系统设置。** macOS 上通知中心收到了(`log show` 里能看到 `Delivering`),但这个应用的提醒样式是"无",所以不弹横幅也不响。开发版 `.app` 的 Bundle ID 是 `com.github.Electron`,和这台机器上所有 Electron 开发版共用,可能显示成 "Electron";打包版有自己的 Bundle ID。设置页为此有提示,桌面版带"打开系统设置"按钮(经上面的 `window.open` 白名单)。
