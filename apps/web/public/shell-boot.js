// macOS 桌面版(Electron)用隐藏标题栏:界面要给红绿灯和拖拽区留位置。必须在首帧前设好,否则布局会跳一下。
// 同源静态文件,原因同 theme-boot.js(服务端 CSP 不允许内联脚本)。
if (/Electron\//.test(navigator.userAgent) && /Macintosh/.test(navigator.userAgent)) {
  document.documentElement.dataset.titlebar = "inset";
}
