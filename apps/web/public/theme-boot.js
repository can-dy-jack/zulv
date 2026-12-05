// 首帧防闪烁:在样式和应用加载之前,按上次使用的主题先把底色和 color-scheme 定下来。
// 必须是同源的静态文件(服务端 CSP 不允许内联脚本);键名与 src/theme/controller.ts 的 BOOT_KEY 一致。
try {
  var boot = JSON.parse(localStorage.getItem("zulv.theme.boot"));
  if (boot && typeof boot.bg === "string" && /^#[0-9a-f]{3,8}$/i.test(boot.bg)) {
    document.documentElement.style.background = boot.bg;
    document.documentElement.style.colorScheme = boot.scheme === "light" ? "light" : "dark";
  }
} catch (e) {}

// 同样的原因设好 <html lang>:中日韩字形随 lang 变,晚一帧会先错后跳。键名与 src/i18n/controller.ts 的 LOCALE_BOOT_KEY 一致。
try {
  var locale = JSON.parse(localStorage.getItem("zulv.locale.boot"));
  if (locale === "zh-CN" || locale === "zh-TW" || locale === "en")
    document.documentElement.lang = locale;
} catch (e) {}
