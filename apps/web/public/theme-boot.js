// 首帧防闪烁:在样式和应用加载之前,按上次使用的主题先把底色和 color-scheme 定下来。
// 必须是同源的静态文件(服务端 CSP 不允许内联脚本);键名与 src/theme/controller.ts 的 BOOT_KEY 一致。
try {
  var boot = JSON.parse(localStorage.getItem("zulv.theme.boot"));
  if (boot && typeof boot.bg === "string" && /^#[0-9a-f]{3,8}$/i.test(boot.bg)) {
    document.documentElement.style.background = boot.bg;
    document.documentElement.style.colorScheme = boot.scheme === "light" ? "light" : "dark";
  }
} catch (e) {}
