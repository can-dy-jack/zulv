// 桌面版(Electron)的标题栏:界面要给系统的窗口按钮和拖拽区留位置。必须在首帧前设好,否则布局会跳一下。
// macOS 是 hiddenInset(左上角红绿灯);Windows 是 titleBarOverlay(右上角系统的最小化 / 最大化 / 关闭,
// 左上角放应用菜单按钮,见 @zulv/shared/titlebar)。
// 同源静态文件,原因同 theme-boot.js(服务端 CSP 不允许内联脚本)。
if (/Electron\//.test(navigator.userAgent)) {
  if (/Macintosh/.test(navigator.userAgent)) document.documentElement.dataset.titlebar = "inset";
  else if (/Windows/.test(navigator.userAgent))
    document.documentElement.dataset.titlebar = "overlay";
}
