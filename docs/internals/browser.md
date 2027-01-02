# 内置浏览器

右侧面板的浏览器标签页让用户和 agent 看本机跑起来的网页。桌面版用 Electron 的 `<webview>`,网页版用 iframe 装服务端转发的预览。服务端自己不开浏览器:agent 的浏览器命令转给一个开着 zulv 的客户端去执行。最重要的边界有两条:网页里的内容拿不到 zulv 的任何能力,转发和 agent 默认只碰本机和局域网的地址。桌面壳的其余部分见 [desktop.md](./desktop.md),右侧面板见 [panels.md](./panels.md)。

## webview 挂在 App 根上的固定层

webview 不放进标签页的 DOM,全部挂在 App 根上的一个固定层里([`BrowserLayer.tsx`](../../apps/web/src/browser/BrowserLayer.tsx),portal 到 body)。实例由 [`browserStore.ts`](../../apps/web/src/browser/browserStore.ts) 按线程和标签页持有,标签页只放一个占位元素,store 每帧把看得见的 webview 盖到占位元素上。

- **移动 webview 的 DOM 或 `display: none` 都会让页面重新加载。** React 切标签页、切线程时会卸载或搬动子树,放在标签页里的话每次切回来页面都从头加载、表单和登录态的内存状态全丢。所以实例常驻在固定层,看不见时只挪位置、保持尺寸。操作页面统一走 [`driver.ts`](../../apps/web/src/browser/driver.ts) 的 `BrowserDriver`,以后换 iframe 或 `WebContentsView` 只改 driver 和这一层。
- **看不见的 agent 标签页不能移到视口外。** 移到视口外的 webview 不再渲染,`sendInputEvent` 不生效,`capturePage` 报 `UnknownVizError`(Electron 45 实测)。所以 agent 的标签页透明地停在视口里、不接鼠标,用户的标签页才移到视口外。
- **活着的实例有上限,超出回收最久没看过的。** 再显示时按标签页记下的地址重新加载。agent 的标签页不回收。
- **固定层要让位给 zulv 自己的界面。** 它的层级低于标题栏、面板控件和所有浮层,Radix 的菜单和对话框才能盖住网页。网页盖住了分隔条在面板一侧的命中区,所以分隔条的层级要比固定层高。
- **按下鼠标到松开期间 webview 不接鼠标事件。** 否则拖分栏、拖标签页经过网页时事件被 guest 吞掉。
- **webview 默认透明,固定层里给白底。** 不然没写背景色的网页会透出 zulv 的深色主题。
- **标签页里存的地址只认 http(s)。**

## 主进程对 guest 的限制

主窗口开了 `webviewTag`,所以页面能创建 webview;guest 必须在主进程里加固,不能信任页面传来的属性。纯函数在 [`browserGuest.ts`](../../apps/desktop/src/browserGuest.ts),接线在 `main.ts`。

- **`will-attach-webview` 里强制覆盖 guest 的设置。** 删掉 preload,关 `nodeIntegration`,开 `contextIsolation` 和 `sandbox`,分区固定为内置浏览器自己的分区,起始地址只许 http(s) 和 `about:blank`。页面写在 `<webview>` 上的属性一概不算数。
- **导航和重定向也只放行 http(s) 和 `about:blank`。** `file:` 之类在 `will-navigate` / `will-redirect` 里拦掉。
- **`window.open` 和 `target=_blank` 一律拒绝,改成让页面开一个新标签页。** 不让 guest 自己开出 Electron 窗口,新窗口不受上面的加固。
- **分区只给剪贴板写和全屏两项权限。** 和主窗口的分区分开,所以清除内置浏览器数据不影响 zulv 自己的 localStorage。
- **UA 去掉 `Electron/` 和 `zulv/`。** 不少网站(一些登录页)会拒绝认得出的 Electron 应用。
- **焦点在网页里时,快捷键由主进程在 `before-input-event` 里转发,并 `preventDefault`。** guest 收到的按键页面看不到;不拦的话菜单里的"重新加载"会把整个 zulv 刷掉。浏览器自己的 ⌘L/⌘R/⌘[/⌘] 交给对应标签页,其余全局快捷键交给页面命令。主进程和页面之间的事件名、分区名在 [`packages/shared/src/browser.ts`](../../packages/shared/src/browser.ts)。

## 链接走向

对话里的外链和终端里的网址,回环和私网地址在内置浏览器打开,公网地址交给系统浏览器,按住 ⌘(其他平台 Ctrl)点击反过来。网页版预览不了非回环地址,这类链接直接交给系统浏览器。规则在 [`linkRouting.ts`](../../apps/web/src/browser/linkRouting.ts)。

## 外链摘要卡片

悬停外链弹出地址、复制按钮和网页摘要。摘要由服务端抓([`linkPreview.ts`](../../apps/server/src/browser/linkPreview.ts)),不在卡片里加载网页:很多站点禁止被 iframe 嵌入;桌面版的 webview 能加载,但扫过一个 agent 给的链接就会带着内置浏览器的登录状态运行对方脚本。

- **地址不可信,按 SSRF 处理。** 不带凭据,只连公网地址,每一跳重定向都检查,连接用检查过的解析结果。
- **解析出来的 `198.18.0.0/15` 要放行。** Clash 一类的 fake-ip 模式把所有域名解析到这一段,拦掉就一个预览也没有;地址里直接写这一段的仍然拒绝。
- **不走 `HTTP_PROXY`。** 经代理时域名由代理解析,上面的地址检查会失效。只能靠代理连外网的机器上,卡片只显示地址。

## 端口发现

服务端找出线程里起来的本机服务,入口是 [`ports.ts`](../../apps/server/src/browser/ports.ts)。

- **只认线程自己的进程树。** 线程所有活着的终端的 shell,加上 agent 进程,展开成全部子孙进程,再看它们在监听哪些 TCP 端口。别的项目、别的程序的端口不出现。
- **agent 进程自己监听的端口不算,只算它的子孙。** agent 本身常开内部服务,那不是用户要看的网页。
- **终端输出里的本机地址也算,但要确实有人在监听那个端口。** 只有查不到监听列表时才全信。输出里的地址带路径时,用它当打开地址。
- **有订阅才轮询,第一次查完就推,哪怕是空的。** 客户端拿第一份当基线,之后新出现的才算"新端口"。
- **各平台的取法不同。** macOS 用 `lsof`,Linux 读 `/proc/net/tcp{,6}` 再对 `/proc/<pid>/fd`。Windows 只有 `netstat -ano`,没有进程树,实际只靠终端输出;不加 `-p TCP` 才有 IPv6;状态那一栏随系统语言翻译,所以按远端端口为 0 认监听。

## agent 控制浏览器

agent 通过 zulv 的 MCP 工具 `browser_*` 操作浏览器([`browserTools.ts`](../../apps/server/src/browser/browserTools.ts))。

- **工具只给 agent 令牌,服务端设置 `browserAgent` 关掉时不出现。** 这个设置只有 admin 能改。
- **`local` 策略在两处检查。** `browser_open` 只许本机和局域网地址;宿主在执行每一条命令前还要再查一遍当前页面的地址,因为 agent 可能点一个链接就跳到公网上,只查打开时的地址拦不住。判断函数是 `packages/shared` 的 `agentUrlAllowed`。
- **服务端不开浏览器,命令转给浏览器宿主。** 客户端声明自己是宿主和能力,[`hosts.ts`](../../apps/server/src/browser/hosts.ts) 把命令发给能力够的宿主:同一线程的命令串行,并粘在上次干活的宿主上(agent 的标签页在它那里);宿主断开时手上的命令立刻失败;没有宿主就让 agent 告诉用户打开桌面版。网页版也注册成宿主,但不能截图,要截图的命令只发给桌面版。
- **每条命令只操作这个线程里 agent 自己的标签页。** 不碰用户开的标签页。用户可以在工具栏停止 agent 控制,停止后命令一律拒绝。宿主的实现在 [`hostClient.ts`](../../apps/web/src/browser/hostClient.ts)。
- **注入页面的脚本整段 `toString()` 注入,函数体必须自给自足。** [`pageAgent.ts`](../../apps/web/src/browser/pageAgent.ts) 和 [`picker.ts`](../../apps/web/src/browser/picker.ts) 都是这样:不能引用模块里的其他函数、常量或 import,打包后这些名字在页面里不存在。
- **点击和按键用 webview 的 `sendInputEvent` 发可信事件,输入用 `insertText`。** 页面里合成的事件 `isTrusted` 为假,不少框架和网站不认。
- **`executeJavaScript` 返回的 promise 是页面脚本回传结果的唯一通道。** 桌面版的页面没有 preload,元素选择这类要等用户操作的脚本,就返回一个 promise,等它 resolve。

## 视口模拟

- **只模拟尺寸,不做移动端设备模拟。** DPR、触摸、UA 要靠主进程的 `enableDeviceEmulation`,而页面没有 preload 到不了主进程。做法是把网页固定成指定的 CSS 像素尺寸,放不下就整体 `transform: scale` 缩小;webview 和 iframe 走同一条路,网页版也能用。
- **缩放只影响显示。** Electron 45 实测:`scale(.5)` 下页面的 `innerWidth` 仍是设定的宽度,`capturePage` 是原尺寸。`sendInputEvent` 用的是 guest 自己的坐标,不受缩放影响;真实鼠标经过 CSS 缩放后的命中没验证。

## 元素选择

- **只用 pointer 事件。** 在 `pointerdown` 上 `preventDefault` 会让浏览器不再发 mousedown / mouseup,所以选择器不能混用鼠标事件。
- **截图和说明经输入框自己的附件入口进去。** 数量、大小、模型收不收图片的限制和手动添加的附件一样,见 [composer.md](./composer.md)。

## 网页版:端口转发和桥接脚本

网页版的 iframe 不能直接装 `localhost`:那是用户这台设备的 localhost,不是服务端那台。所以服务端为每个目标开一个转发端口([`forward.ts`](../../apps/server/src/browser/forward.ts)),iframe 装的是 `http://<页面主机名>:<转发端口>`,地址栏和给 agent 的地址再换回目标地址。

- **只转发服务端本机的回环地址。** 否则转发端口就是一个开放代理,任何拿到它的人都能借服务端访问内网。判断函数是 `packages/shared` 的 `isLoopbackHost`,这个 RPC 要 write 权限。
- **鉴权是一次性票据换 cookie。** `openPreview` 给一个短时效的一次性票据,iframe 第一次带着它打开,转发端口换成 HttpOnly、SameSite=Lax 的 cookie 再 302 去掉参数;之后没有 cookie 一律 401,WebSocket 升级也一样。同主机不同端口算同站,所以 iframe 里的请求会带上 cookie。
- **转发前去掉这个 cookie。** 目标应用不该看到 zulv 的凭证。浏览器的 cookie 不按端口隔离,所以 zulv 自己的主端口别用 cookie 鉴权:同主机上的转发端口和目标应用都会收到它。
- **请求的 Host、Origin、Referer 改成目标的。** Vite 这类开发服务器会检查 Host(`allowedHosts`),不改就拒绝。响应去掉 `X-Frame-Options` 和 CSP 的 `frame-ancestors`,否则放不进 iframe;指向目标的 `Location` 改成相对地址。
- **桥接脚本只和打开这个预览的 zulv 页面说话。** iframe 里是跨源的预览页,父页面碰不到它的 DOM,所以往 HTML 的 `<head>` 里注入 [`bridge.ts`](../../apps/server/src/browser/bridge.ts) 的脚本:报地址、标题、控制台,执行父页面发来的导航和脚本。它能执行任意脚本,所以只认 `openPreview` 时记下的父页面来源,消息只发给它们、也只听来自它们的;不在 iframe 里(有人直接打开预览地址)就什么也不做。要注入 HTML 时让目标别压缩响应。
- **iframe 的 sandbox 可以带 `allow-same-origin`。** 预览和 zulv 页面不同端口,本来就不同源,拿不到 zulv 的 localStorage。转发端口永远不能和 zulv 页面同源。
- **网页版不能截图,输入和点击在页面里合成。** 输入先用 `execCommand("insertText")`,不灵再直接改 value 并补 input / change 事件。

已知限制:

- **zulv 放在 TLS 反向代理后面时网页版用不了浏览器。** 页面是 https,转发端口不经过那层代理,iframe 里的 http 会被当成混合内容拦掉,所以这时界面提示用桌面版。以后可以用通配子域名按 Host 在主端口上分流。
- **写死 `localhost:端口` 的应用在网页版会坏。** 比如 HMR 配了固定的 `clientPort`,浏览器会去连用户这台设备的 localhost。

## 实测过的事实

- **Electron 45,桌面版 + CDP 驱动:** webview 里没有 Node,UA 去掉了标记,`file:` 导航被拦;弹窗变成新标签页;切线程再切回来页面不重新加载;Radix 菜单和对话框能盖住网页;拖分栏经过网页正常;agent 的打开、快照、点击、输入、按键、滚动、等待、控制台、执行脚本、截图、导航、暂停都跑通;元素选择后文字和截图进输入框。
- **网页版,Chrome headless:** iframe 预览、地址栏显示目标地址、agent 除截图外的命令(截图按预期报需要桌面版)、元素选择(没有截图)、经转发的 Vite HMR(WebSocket)。
- **没验证:** 真实键盘下焦点在网页里时 ⌘L/⌘R/⌘[/⌘] 的转发(CDP 合成的按键不经过 `before-input-event`);菜单"清除内置浏览器数据"。

手动测 agent 工具的办法见 [testing.md](./testing.md)(fake agent 的 `mcp-call`)。
