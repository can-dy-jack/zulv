# zulv 应用图标备选方案

打开 `preview.html` 可在浏览器里查看 6 个方案在浅色 / 深色背景、16–256px 下的实际效果。

| 编号 | 文件                 | 母题      | 一句话                                                 |
| ---- | -------------------- | --------- | ------------------------------------------------------ |
| A    | `01-z-monogram.svg`  | Z 字标    | 蓝渐变底 + 白 Z，品牌辨识度最强                        |
| B    | `02-hub-control.svg` | 控制中枢  | 中心节点辐射 agent 节点，贴合 Agent Control Plane 定位 |
| C    | `03-weave-z.svg`     | 丝带 Z    | 三股丝带织成 Z，呼应线程 / worktree                    |
| D    | `04-terminal.svg`    | 终端 `>_` | 深色底终端提示符，蓝色光标块                           |
| E    | `05-branch-run.svg`  | 分支运行  | git 分支汇入播放键，对应 worktree 线程 + 运行          |
| F    | `06-compass.svg`     | 罗盘      | 指针指向东北，寓意掌控方向                             |

设计约定：512×512 viewBox，圆角 116（≈ iOS 22.37%），品牌强调色 `#2563eb`，全部为纯矢量、无字体依赖。

## 选中后的落地步骤

1. 把选中的 SVG 复制到 `apps/desktop/public/favicon.svg`（`apps/desktop/index.html` 已引用该路径）。
2. 需要时再导出各尺寸 PNG / `.ico`（macOS `.icns`、Windows `.ico`）用于桌面打包。
