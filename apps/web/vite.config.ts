import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

// 端口固定:server 以 --dev 启动时只放行这个端口的 Origin(见 apps/server/src/main.ts 的 DEV_WEB_PORT)。
const DEV_HOST = "127.0.0.1";
const DEV_PORT = 5173;
const SERVER_URL = "ws://127.0.0.1:27182";

export default defineConfig({
  plugins: [react()],
  server: {
    // 默认的 "localhost" 在 macOS 上只监听 IPv6 的 ::1,访问 127.0.0.1 会被拒绝。
    // 固定监听 IPv4 回环:127.0.0.1 能直接访问,localhost 由浏览器回退到 IPv4。
    host: DEV_HOST,
    port: DEV_PORT,
    strictPort: true,
    // 页面和 /ws 同源;Vite 把 WebSocket 原样转发给 server,Origin 头不改写,server 照常校验。
    proxy: {
      "/ws": { target: SERVER_URL, ws: true },
    },
  },
});
