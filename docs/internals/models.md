# 模型

这块管模型库(价格和模型能力从哪来)、各 agent 的模型清单、线程的模型 / 思考强度 / 速度档 / Ultracode,以及 agent 自己换了模型时怎么跟上。边界:价格和能力只来自上游数据和 agent 自己的上报,zulv 不手工维护模型表,服务端也不校验模型 id。上下文大小和 `[1m]` 变体的折叠见 [context.md](./context.md),金额怎么算见 [usage.md](./usage.md)。

## 模型库

价格和模型能力(名字、厂商、上下文、最大输出、模态、思考强度等)的来源是 models.dev(能力和第一方价格)加 LiteLLM(兜底价格)。纯逻辑在 [`@zulv/models`](../../packages/models/src/index.ts),服务端入口是 [`models/index.ts`](../../apps/server/src/models/index.ts)。

- **不手工维护数据。** 缺价格、能力不对,去改转换规则或等上游,不要在代码里补一张表。查不到价就是"未定价",能力不知道就不写。
- **随客户端带一份快照,运行时联网换新。** 快照提交在 `packages/models/data/`,桌面版打包时拷到编出来的服务端旁边;运行时拉到的新数据存进 `<ZULV_HOME>/cache/`。启动时同步读两者里新的那份,都读不了就退回空库:金额全是未定价、能力只剩 agent 报的,别的功能照常。`ZULV_MODELS_OFFLINE=1` 完全不联网。
- **刷新从不抛错,拉不到就保留现有数据。** models.dev 拉不到或答了个空,整次刷新放弃;只有 LiteLLM 拉不到,沿用现有的兜底价格。空数据当失败处理,是为了不让一次上游故障把价格和能力清空。
- **换数据不用重启。** `ModelBook.resolvePricing` 和 `createLiveModelCatalog` 都是稳定的入口,刷新后下一次查就是新数据。历史用量的金额本来就是查询时算的,价格表换了历史金额跟着变。
- **发版前刷新随客户端带的快照。** `vp run --filter @zulv/server models:snapshot`([`models-snapshot.ts`](../../apps/server/scripts/models-snapshot.ts)),默认联网拉、以现有快照为上一份并覆盖它;也能用 `--models-dev`、`--litellm`、`--previous`、`--out` 指定本地文件。

### 转换规则

规则在 [`modelsDev.ts`](../../packages/models/src/modelsDev.ts) 和 [`litellm.ts`](../../packages/models/src/litellm.ts),都有测试。

- **同一个模型按 `canonical_model_id` 合成一行。** models.dev 里一个模型在各转售平台各有一条,按 canonical id(`厂商/模型`)合并,厂商取前缀。同一个 key 被不同厂商争抢时,留出现平台最多的那家。
- **转售平台自己单列、不知道是谁家的模型整个丢掉。** 没有 canonical id 的条目,只有在这个平台本身是个厂商(在别的条目的 canonical 前缀里出现过)时才留。否则不知道厂商,价格和能力也无从核对。
- **价格只取第一方的。** 转售平台各家价格差得多,拿来当价格会误导,所以没有第一方价格就不录。第一方标 0 当成免费或订阅制,不录;缓存价写 0 当成"没有单独的缓存价",也不录。
- **能力取第一方的,没有才取各平台里出现最多的。** 不会思考的模型不留思考强度。上下文和最大输出取自同一条,输出比上下文大的丢掉。
- **带日期的写法在价格一样时不另起一行。** 不带日期的那行存在且价格相同,`-20251001` 这种就不重复;查价和补全本来就认日期后缀。
- **兜底价格只认厂商自己的 provider。** LiteLLM 里各云平台和转售平台的价格不要,只在模型库里这个模型没有价格时才用。
- **下线的老模型要留着。** 上游会删掉下线的模型(`claude-opus-4-1` 这类),但历史用量还要按它们算金额。[`keepRetired`](../../packages/models/src/snapshot.ts) 把上一份快照里有价格、新快照里没有的模型带过来标成 `retired`,运行时刷新和刷新脚本都要做。

## 模型目录与能力补全

模型能力(`AgentModel.capabilities`)全字段可选,不写就是不知道。来源三层,逐字段合并([`agentModels.ts`](../../apps/server/src/agents/agentModels.ts) 的 `mergeCapabilities`):agent 上报的优先,其次是用过之后学到的(`agent_models.learned_json`),最后是模型库。

- **思考强度例外:学到的优先于读清单时报的。** ACP 的强度、上下文档位只属于**当前模型**,读清单时的临时会话只能看到默认模型的,每回合 `setModel` 之后读到的才是那个模型自己的。
- **取自模型库的字段要标成估算。** 记在 `estimatedFields`,界面淡显并注明来源,不能和 agent 报的混为一谈。
- **匹配不上就不补,不猜。** [`modelCatalog.ts`](../../apps/server/src/agents/modelCatalog.ts) 按 `provider/` 前缀、预设的 `catalogProviders`、规整后的 id、再按显示名匹配。还认两种平台写法:`前缀/模型` 的前缀是库里的厂商但模型不在它名下时,去掉前缀在整个库里找;Bedrock 的 `区域.厂商.模型-v1:0` 去掉区域、厂商和版本尾巴。
- **新增能力字段要同步 `sanitizeCapabilities`。** `normalizeModels` 会清洗能力,漏了的字段会被丢掉。

各 agent 上报的情况:

- **ACP 协议本身**:基本不带能力,只有 `category: "thought_level"` 的 select,只属于当前模型;切模型后选项会变,`session/set_config_option` 的响应是完整的新 `configOptions`。`category: "model_config"` 里取值是 token 数的 select(如 200K / 1M)读成上下文档位,别的 `model_config`(如 fast)不读。
- **grok**:旧的 `models` 状态里每个模型带 `_meta.totalContextTokens`,能和 model 配置项同时存在,按 id 合成上下文。
- **pi**:`get_available_models` 带推理、上下文、最大输出、输入模态和 `thinkingLevelMap`,强度按 pi-ai 的 `getSupportedThinkingLevels` 规则推([`piAdapter.ts`](../../packages/provider-pi/src/server/piAdapter.ts) 的 `piThinkingLevels`)。

## 模型清单

- **能选的模型是黑名单。** 读到的完整清单默认全部显示,用户隐藏的去掉、手动添加的总是显示。服务端不校验模型 id、不内置模型表,agent 拒绝就让这次启动或这个回合失败。
- **清单只在用户点"读取模型"时才拿。** 读清单要起 agent 进程、开临时会话,会起 MCP、跑 hook(见 [providers.md](./providers.md) 的后台探测),所以不在后台做。唯一的例外是刚经"添加 Provider"向导加的、已安装且没确认未登录的那个,设置页自动读一次、只试一次。读不出来抛错,不动已存的清单。
- **`listModels` 先试 ACP 的 `session/options`。** agent 在 `sessionCapabilities.options` 声明了才问(codex-acp 有),不建会话就拿到配置项;没有模型信息或出错再开临时会话。`listCommands` 仍要开会话,命令只在 `available_commands_update` 里。
- **分组和改名在读取时按 Provider 推断,不存库。** agent 自己给的分组(ACP 的 grouped select)优先。规则在 [`modelGroups/`](../../apps/server/src/agents/modelGroups/index.ts),一个 Provider 一个文件,在 `RULES` 里登记。
- **免费标签宁可不标也不误标。** [`modelCosts.ts`](../../apps/server/src/agents/modelCosts.ts) 读取清单时顺带问 agent 这个账号下哪些模型免费,问不出来就不标。结果和账号套餐有关,升级套餐后要重新读取。

各 agent 的清单:

- **DeepSeek Harness**(deepseek-acp 0.15.0 源码核对):模型目录依赖 API key。没有 key 时 `discoverModels` 回空,选择器里只有"默认模型";有 key 才去问 DeepSeek 官方的 `/models`,或用 `$DSH_HOME/settings.yaml` 里 `llm-deepseek.models` 写死的(这条路径同样要 key 在)。用户说"选不了模型"先查登录。
- **Devin**:清单平铺,没有厂商信息,按 id 前缀归厂商(`swe-`、`adaptive` 归 Cognition)。Fusion(`fusion-<主>-sidekick-<副>`)是 Cognition 自己的产品,和 SWE 一起归 Cognition,选择器把组合折成一行再选主副模型([`providerPicker.ts`](../../apps/web/src/agents/providerPicker.ts) 的 `foldFusion`)。免费档来自 `devin models list --format json` 的 `cost_tier`,和账号有关:Pro / Max / Teams 上部分 SWE 档免费,免费版和试用版不免费。
- **opencode**(2.x):id 是 `<providerID>/<模型>`,按 providerID 分组。免费只认官方托管的 `opencode`、`opencode-go` 里 `cost` 全为 0 的模型,比按名字里的 `-free` 准;别的 Provider 价格为 0 可能只是本地模型或没写价格,不认。它的后台服务刚启动时清单可能是空的,要重试。
- **pi、omp**:id 是 `provider/id`、名字不带 provider,按 provider 分组,品牌名表共用([`providerNames.ts`](../../apps/server/src/agents/modelGroups/providerNames.ts))。
- **fx**(0.0.20 实测):清单只列当前 `fx provider` 的模型,id 形状跟着 provider 走(AI Gateway、OpenRouter 是 `厂商/模型`,Google、Codex、Grok 是裸 id)。zulv 看不到 fx 的 provider 选项,用户在 fx 里切了 provider 要重新读取;ACP 上切 provider 会校验登录,没登录的直接 -32600。
- **Command Code**:ACP 清单不带套餐限制,切模型也不校验,发消息时才被服务端 403 `MODEL_NOT_IN_PLAN` 拒绝。本地缓存的公开模型目录(`~/.commandcode/cache/model-catalog/`,不含凭据)里每个模型有 `minimumPlan`,但不碰凭据问不到自己的套餐,而且账号有额外额度时所有模型都能用,所以由用户在设置里选"我的套餐",不选就一概不标。按命令名 `commandcode` / `command-code` 认,不认 `cmd`(Windows 自带的命令行也叫这个)。
- **Junie**:自己上报分组(ACP grouped select),不用推断,只去掉自带 key 那几组名字里的 `<组名> · ` 前缀。
- **Hermes**:id 是 `<provider>:<模型>`(模型部分还可能有 `/` 和 `:`),名字是 `<provider 显示名> · <模型>`,组名从名字里切,显示名本身可能带 `·`(如 `Nous · free tier`)。
- **Factory**:ACP 清单平铺,它自己界面里的分组来自内置注册表、不对外输出,所以按 id 前缀推断(`modelGroups/factory.ts` 的 `factoryModelGroup`,新厂商前缀要加在这里)。组的先后按清单里第一次出现的顺序,和 Factory 自己的界面不同。

## 线程的模型、强度、速度档和 Ultracode

- **没选过就不动 agent 自己的设置。** 线程上这几项缺省时什么都不发,用户可能在 agent 的配置文件里设过。模型选过之后只能换成别的具体模型,回不到"默认";强度的命令可以传 `null` 回到默认,但选择器里选过就只给具体的档。
- **这些设置属于具体的 agent。** `thread.setAgent` 清掉强度、Ultracode、上下文大小、速度;`thread.setModel` 不清;分支到新对话时带着。
- **每回合开始前应用,换模型不打断运行。** [`executors.ts`](../../apps/server/src/orchestration/executors.ts) 在每个回合开始前对活着的会话依次应用模型、强度等,Ultracode 放在最后,因为改强度或模型会让 Claude Code 顺手关掉它。当前模型没有这一档就什么都不做;agent 拒绝强度、速度、Ultracode 只发一条提示,回合照常。
- **pi 切模型后要重读强度。** pi 会把当前强度夹进新模型支持的范围。
- **Ultracode 和速度档不记住上次的选择。** 和计划模式一样是一次性的意图,新线程默认关。新对话沿用的是客户端记下的上次选择([`lastSelection.ts`](../../apps/web/src/agents/lastSelection.ts)):每个 Provider 记上次的模型,强度和上下文大小按 (Provider, 模型) 记;对不上当前列表就回默认,不发。

逐 agent:

- **Codex**(codex-acp 2.16,只按源码核对,测试账号的模型没有速度档):速度档是 `category: "speed"` 的 select(Standard / Fast / Ultrafast,`fast-mode`),当前模型支持才有;2.13 的布尔开关不认。
- **Claude**(Claude Code):Ultracode 是和 effort 独立的设置,不是强度的一档。claude-agent-acp 的 `effort` 配置项里没有它,也没有别的 ACP 接口,只能发 `/effort ultracode on|off`:只对当前会话有效、不花 token;无参数的 `/effort` 只回用法,查不了状态;改强度或换模型会关掉它。因为查不了状态,每个会话第一次一定发,之后只在状态变了或刚改过强度、模型时才发([`acpUltracode.ts`](../../packages/provider-acp/src/server/acpUltracode.ts))。能不能开看 `/effort` 的参数提示里有没有 `ultracode`,且当前模型有 `xhigh` 档(官方:没有 xhigh 的模型用不了);这是学到的能力,新线程里没用过的模型暂时不显示开关。没有回合时这条命令的回复文字被丢掉,不进时间线。

## agent 自己换模型或强度

omp 在 agent 里打 `/switch`、`/effort`,进计划模式换成计划模型、退出时换回,额度不够时换方案,都会发 `config_option_update`。适配器把它转成 `model.changed`。

- **和 agent 上次自己报的值比,不和我们传的 id 比。** agent 可能把名字规范成别的写法,和传入的 id 比会误报。
- **我们自己正在改的项不报。** 否则 `setModel` 的响应会被当成 agent 自己换的。开会话期间(如切计划模式)就换了的先攒着,有人监听时再交出。
- **只跟上线程明确选过的项。** 线程没选过(用 agent 默认)的那项,不替用户定下来;线程已换 agent 的丢掉。
- **用量按实际模型记。** 回合开始时应用设置后再读一次线程,run 上记的是切计划模式之后的模型;回合中途换的(额度兜底)整回合仍记在开始时的模型上。
- **omp**(19.8,2026-12 实测):`/switch`、`/effort`、计划模型的进出都核对过。
- **pi**:`thinking_level_changed` 只更新会话状态,没接这个事件。

## 时间线里的换模型提示

换模型、换 Provider 的提示和每轮回复左上角的 responder 图标([`timelineRows.ts`](../../apps/web/src/thread/timelineRows.ts)、[`HandoffRow.tsx`](../../apps/web/src/thread/HandoffRow.tsx))都读 run 开始时记在 `Run` 上的 agent、模型和强度,不读线程当前的设置:线程设置随时会改,run 上的才是那一轮实际用的。没指定模型时记的是会话报告的实际默认模型;不知道就不写,默认模型没有名字时用 Provider 名代替。旧 run 没有这些字段,压缩 run 也不画 responder。

- **Provider 确实变了才画交接行。** 会话丢了但 Provider 没变、或认不出来源的交接,仍是普通的文字提示。

## 模型选择器

[`ProviderModelPicker.tsx`](../../apps/web/src/agents/ProviderModelPicker.tsx) 是 Provider + 模型 + 强度(以及速度档、Ultracode)合在一起的浮层。

- **浮层是 portal,点击会冒泡到输入框的 `onBoxClick`。** 输入框要先判断目标是否真在自己的 DOM 里,否则会把焦点抢回文本域,Radix 当作点到外面而关掉浮层。
- **刚点的模型要按本地选择显示。** 服务端的 `value` 还没跟上时,强度那一列按刚点的模型显示,不然会闪回旧模型的档位。
- **i18next 的 `t` 在 key 联合太大时类型实例化过深(TS2589)。** [`ModelBadges.tsx`](../../apps/web/src/agents/ModelBadges.tsx) 用窄类型 `modelTranslate(t)`,在这里加文案时同步它的 key 列表。
