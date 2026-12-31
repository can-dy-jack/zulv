# 用量与费用统计

这块管 `/tokens` 页的用量与支出统计、点数(credits),以及对话详情里的 token、费用和用时。只统计经 zulv 跑、agent 上报了用量的回合,金额在查询时按价目表估;Provider 的剩余额度是另一回事,见 [quotas.md](./quotas.md)。

## 范围和金额

- **不计的回合。** 在 zulv 外(CLI)跑的、上线前的历史、Claude 自发的回合(它只在 `usage_update` 里报)、Codex 的 guardian 和子线程都不计。记下的用量(`usage_records`、`run_credits`、`run_metrics`)不随线程、项目删除。
- **库里只存 token,金额在查询时算。** 价格来自模型库的价目表([models.md](./models.md)),`@zulv/usage` 自己不带价格,不传就全是未定价;价目表刷新后历史金额跟着变。估算不含长上下文加价、快速档和批量档。入库的金额只有计费方自己报的实价(如 pi 转来的 provider 金额),查询时优先用它。
- **不用 agent 按自己价目表算的金额。** Claude 只有 ACP `usage_update.cost` 的会话累计,没有分模型的金额,多模型回合拆不开;Claude Code 对它价目表外的模型(第三方网关)还按 Opus 档兜底,实测 deepseek 的 17310 token 记了 $0.084。pi 自己估的金额(`totalFromProvider: false`)也不要。
- **查不到价是未定价,不当 0,也不猜。** 带日期或 `@` 版本后缀的名字借基础名的价,但 `gpt-5.5-pro` 不借 `gpt-5.5` 的;Claude 的 `opus`、`sonnet[1m]` 这类别名不猜是哪一代。第三方网关的模型在模型库里没有第一方价格,也是未定价。

## 采集

适配器发 [`turn.usage`](../../packages/provider-core/src/server/adapter.ts),会话层直接交给 [`usage`](../../apps/server/src/usage/index.ts) 模块,不经编排的事件流;写失败只警告,不影响回合收尾。

- **先归一再发。** 一个事件是一个回合的用量(会话累计先做差);输入不含缓存;`reasoning` 是输出的子集,只展示。口径不同的(输入含缓存、思考在输出之外)在适配器里换算好。
- **只给核对过口径的 agent 开。** [`agents.ts`](../../apps/server/src/agents/agents.ts) 的 `turnUsageMode` 默认不开:没核对过的 agent,`usage` 是不是"这一回合"的数字不知道。
- **按模型拆分的用 agent 给的名字,合计用 zulv 记的模型。** 拆分里是实际用的模型(主模型加子 agent 的小模型);合计按 run 记的模型(用户选的或 agent 默认的),agent 说的只兜底。
- **同一 run 同一模型只认第一次写入。** 用量表按 (run, 模型) 幂等,后发的会被丢掉,所以要在回合收尾时一次发整回合的用量。点数相反,同一 (run, 单位) 会累加。
- **新的采集方式要让 `reportsUsage` 返回 true。** 用量页的"未计入 Token"靠它(`capabilities.usageReporting`)区分"支持但没上报"和"还采不到"。

## 各 agent 的口径

都对着真回合核对过;重新核对用 `apps/server/scripts/` 下的 probe(会花额度,见 [testing.md](./testing.md))。ACP agent 的解析在 [`acpAdapter.ts`](../../packages/provider-acp/src/server/acpAdapter.ts)。

- **Codex**(codex-acp,2026-12 核对):`session/prompt` 响应的 `usage` 是回合合计,输入已减掉缓存;原生 rollout / app-server 的 `input_tokens` 含缓存。
- **Claude**(claude-agent-acp,2026-12 实测):完整消耗在 `_meta.quota.model_usage`(SDK 的 `result.modelUsage`);`usage` 只有主循环,漏了子 agent、压缩、下一步建议这些内部请求,同一回合实测 `usage` 17398、`model_usage` 18432。`model_usage` 的模型是真名(`claude-sonnet-5[1m]`),zulv 记的 `opus` / `sonnet` 是别名、查不到价。思考算在输出里,不单独报。
- **omp**(2026-12 实测):回合合计,输入不含缓存。
- **opencode**(2026-12 实测):输入不含缓存,思考(`thoughtTokens`)却在 `outputTokens` 之外,要加回输出;没有模型名。
- **Grok**(2026-12 实测):整回合的用量在 `_meta.usage`,`_meta` 顶层那组数只是最后一次请求。`inputTokens` 含缓存读写,`reasoningTokens` 是输出的子集。`modelUsage` 的键带 `-build` 后缀(`grok-4.7` 的键是 `grok-4.7-build`),剥掉后能对上会话自己报的模型清单才改名。
- **Antigravity**(1.6.1 实测):`usage` 是回合内各次请求的累计,输入不含缓存,思考是输出的子集。模型 id 是 `gemini-4-neon` 这类代号,多半查不到价。
- **Mistral Vibe**(vibe-acp 3.2.3,源码核对 + 实测):`usage` 是回合增量(它自己在回合两头拍快照做差),但 `inputTokens` 含缓存读;没有模型名、思考和缓存写,不含子 agent。
- **fx**(0.0.21,probe 实测,并和它自己的会话记录逐条对过):`usage` 是整回合合计,不是会话累计;`inputTokens` 含缓存读,`thoughtTokens` 是输出的子集;取消的回合回空对象;没有模型名。
- **DeepSeek Harness**(deepseek-acp 0.14.0,源码核对 + probe 实测):`_meta.quota` 带 codex-acp 同形状的按模型拆分,输入不含缓存,思考是输出的子集。0.13.0 及更早不报 token,开着无害。
- **Qoder**(qodercli 1.1.86、1.2.4 实测):有 `usage` 和按模型的 `_meta.quota.model_usage`,但后端报的 token 全是 0。全 0 的回合不记,所以照样开着,等它开始报数就自动算上。
- **Factory Droid**(droid 0.233.0、1.42.0 实测):ACP 上完全不报用量(响应、通知、消息块里都没有),改读它自己的会话记录文件([`acpDroidUsage.ts`](../../packages/provider-acp/src/server/acpDroidUsage.ts),1.42.0)。`session/prompt` 响应到达时文件已经写好;取含子 agent 的 `inclusiveTokenUsage`(子 agent 的用量只在这里),不取 `tokenUsage`;`thinkingTokens` 是输出的子集(核对过 218 个会话文件,按模型倍率反推的点数对得上)。文件里是会话累计,回合末做差:新开和 fork 出来的会话从 0 算,接回的从打开时的值算起,所以 zulv 没开着会话时(比如在终端里接着聊)的回合不算。
- **pi**([`piAdapter.ts`](../../packages/provider-pi/src/server/piAdapter.ts),不走 ACP):每条助手消息(`message_end`)的 `usage` 已经是 zulv 的口径。模型是消息的 `provider` 加 provider 报的实际模型 `responseModel`(openrouter 这类自动路由会换成具体模型)。工具结果里的 `usage`(工具内部调模型花的)和压缩摘要的也算进回合;扩展在回合外发的请求不算。

没开 token 采集的:

- **Devin**:`usage` 只是最后一次请求,有工具调用时少算(总数等于上下文占用);`usage_update._meta["cognition.ai/*"]` 是逐次请求的,但每条发两遍,没核对去重前不接。
- **Kiro**(kiro-cli 3.14.0):回合末没有 token 数,只有点数。
- **Command Code、Hermes**:没登录、没额度,没核对过,别猜着开。

## 汇总口径

- **回合数按 `runId` 去重。** 多模型回合在合计、每天、agent、项目里算一次,在用到的每个模型下各算一次,所以按模型的回合数加起来可以大于总数,图表和透视的格子也就不带回合数。按模型筛选只留那个模型的行:只看子 agent 的小模型时 token 只算它的,回合仍算一个。
- **模型按去掉渠道前缀的名字分组。** 不同渠道、不同 agent 用的同一模型合在一起([`summarize.ts`](../../packages/usage/src/summarize.ts) 的 `usageModelName`,`opencode-go/x` 算 `x`);`auto`、`default` 不是具体模型,保留前缀;带日期的版本价格可能不同,分开。查价仍按每条记录的原名。

## 点数(credits)

Kiro、Qoder 这类按自己的计费单位收费的 Provider,点数记进 `run_credits`([`credits.ts`](../../apps/server/src/usage/credits.ts)),金额在查询时按每点价格折算。

- **Kiro**(kiro-cli 3.14.0,源码核对 + 实测):回合末、`session/prompt` 响应之前推的 `session_info_update` 里,`_meta.kiro.kind` 为 `turn_completion` 的是这个回合的计量(几次模型请求也合成一项);紧跟着的 `session_usage` 是会话累计,不用,因为一个 zulv 线程可能跨好几个 Kiro 会话。接回会话时重放的带 `_meta.kiro.replay: true`,不算。子 agent 的点数算不算进父回合还没核对。
- **Qoder**(qodercli 1.2.4 实测):每个 `session/prompt` 响应(失败时在 JSON-RPC 错误的 `data._meta` 里)的 `_meta.quota.total_credits` 是会话累计,用新连接 `session/load` 接回后接着往上涨;带 `credits_history_incomplete: true` 时只是下限,不认。
- **会话累计按 (agent, 会话, 单位) 做差。** 新开的会话从 0 算;没记过的接回或复制来的会话(包括功能上线前开的)第一次只记基线,宁可少算一回合也不把历史算进来;比基线小的是晚到的旧值(插话和主 prompt 的响应先后不定),不算,也不回退基线。
- **Factory Droid 不记点数。** 它会话记录里的 `factoryCredits` 只是 token 乘模型倍率(`glm-5.3-flash` 是 0.06×),和 Kiro 这类的点数差几个数量级,加在一起没意义。以前记下的 `factory-droid` 行还在库里,读 `run_credits` 都要带 [`creditRates.ts`](../../apps/server/src/usage/creditRates.ts) 的 `SHOWN_CREDITS`。
- **每点价格按 Provider 算,不按实例。** `creditProviderOf` 把同一预设的实例归到一起,Qoder 的 Registry 和命令行实例都归 `qoder`,国内版归 `qoder-cn`(人民币计价,没有默认价)。默认价的来源和核对日期写在 `creditRates.ts`。
- **点数页复用用量页的整套界面。** 点数转成用量记录时放在 `input`、其余 token 为 0,模型写成 `<provider>/<模型>`,每点价格当作每百万 token 的价,汇总、图表、透视因此原样能用。缓存命中率、Token 构成和按输入 / 缓存 / 输出拆的度量对点数没有意义,点数页要藏掉。点数的模型分组保留前缀,前缀是计费方。
- **用量页的总金额默认含点数折算,图表、表格、透视不含。** 开着时柱子加起来比总金额少,文案里要写清楚。同时有 token 记录的回合只按 token 算钱。
- **点数页的返回不能 push。** 从用量页进来的(history state 带 `fromUsage`)用 `history.back()`,直接打开的 `replace` 成 `/tokens`;push 的话,用量页的返回又会回到点数页,两页来回跳。

## 对话里的 token、费用和用时

对话详情"上下文与用量"的原则:agent 报的优先,zulv 自己测的补上;没有的数据整行不出,不画 0。上下文是"当前会话"的,见 [context.md](./context.md);token、费用、用时是"本对话"的:整个线程、所有 agent,只算还在的 run(回退掉的不算)。

- **费用优先用 agent 自报的,和 `/tokens` 页对不上是有意的。** 自报的是会话累计金额(只认 USD),[`runMetrics.ts`](../../apps/server/src/usage/runMetrics.ts) 按回合做差才落到回合上。新会话从 0 算;接回的会话累计里含着以前的花费,要等它报过一次才有基线,在那之前的回合按价目表估,免得把历史算进一个回合;累计变小(agent 重启了)时当前值就是增量;回合结束后才到的更新(pi、Claude 两回合之间的请求)补给刚结束的回合。查不到价的 token 单列。Claude Code 对第三方网关的模型按 Opus 档自报,会偏高。
- **用时的口径。** 首个输出是从发出到第一段文字、工具调用或待办,含 agent 自己的准备时间,不是每次请求的 TTFT。模型时间是总时长减去(工具 ∪ 等审批)。生成速度是输出 token 除以模型时间,模型时间含每次请求的等待,所以偏低。功能上线前的回合没有用时。

## 用量页界面的坑

入口是 [`TokensPage.tsx`](../../apps/web/src/usage/TokensPage.tsx),图表的通用约定见 [web-ui.md](./web-ui.md)。

- **Token / 金额的切换整页只有一个。** 图表、表格、透视都跟着它,别在某个视图里另放切换。
- **画图标图片的模块只在懒加载边界内引用。** ECharts 和 VTable 只认图片,`markImages.ts` 为此用 `?raw` 带着全部 Provider 的 SVG 源码,和 ECharts 一样不能进首屏。
- **ECharts 的 tooltip 用 `renderMode: "html"`。** 富文本模式的 `rich` 样式不认 `tooltip.textStyle.rich`,没法给每一行配颜色(ECharts 6.1.0)。
- **透视表直接用 `@visactor/vtable` 的核心包。** `react-vtable` 带一份 React 18 的 reconciler,不用。1.26.9 上踩过的坑([`UsagePivot.tsx`](../../apps/web/src/usage/UsagePivot.tsx)):
  - 自定义聚合(`CUSTOM`)在小计上拿不到原始记录,会得到空值。所以可加的度量一律用 `SUM`,金额(要判断是不是全未定价)和缓存命中率(比值)用 `calculatedFieldRules` 从同一格 SUM 出来的字段算;`RECALCULATE` 聚合规则取不到依赖值,也不行。
  - 表头顺序用 `sortRules` 的 `sortBy`,带上 `sortType: NORMAL` 反而不排。
  - 画布不认 CSS 变量和 `color-mix()`:颜色用主题 `tokens` 的具体值,混色用 `canvasColor.ts` 的 `mixColors`。

## 提示词词云

隐藏功能(右键或长按侧栏底部的"用量统计"按钮),界面上不给提示,也不进命令面板。中文分词用 `jieba-wasm`,因为 `Intl.Segmenter` 会把"页面""组件"切成单字;分词放在服务端,因为网页的 CSP 不放行 WASM。WASM 编不进 `server/bin.mjs`,打包时由 `apps/desktop/scripts/package.mjs` 拷到它旁边。
