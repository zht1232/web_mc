# AGENTS.md — 所有 AI 员工守则（项目宪法）

> 项目：`D:\G-Archive\web_mc\webcraft26`，Minecraft Java 26.2 的 WebGL2 + TypeScript 浏览器复刻。
> 终极目标：在浏览器里逐项 1:1 复刻原版体验（含 Complementary Reimagined r5.9.3 风格光影）。Paper 联机不做。
>
> 本文件是**所有 agent 的硬约束**，优先级高于任何会话内记忆和口头指示。
> 仓库内共享的审计流程见 [AUDIT/WORKFLOW.md](AUDIT/WORKFLOW.md)。没有本机私有报告时，按共享文档限定任务；缺少验证材料就标明未验证，不自行补全。

> 本机协作流程见 `REPORTS/ORCHESTRATION.md`，当前目标见 `REPORTS/GOALS.md`，剩余工作唯一全量入口是 `webcraft26/REPORTS/GAP-AUDIT-2026-12-05.md`。

## 测试期连续开发（仅适用于明确启动的交接任务）

以 [长期任务书](AUDIT/LONG-RUN.md) 为本轮范围。原作者暂停开发，接手主管独立负责本轮，可跨模块处理同一根因、自主重写，优先功能正确和质量，可弃用历史测试存档，无需为迁移旧数据停工；本版本新数据必须可靠。普通决策自行处理，孤立阻塞记录后换项。仅指定主管有 Git 写权限，**每批验收通过必须提交、推送到自己的远端分支、核对提交号**，不得只保存在本机、强推或覆盖主分支。第 3–4 节的验收与文件边界保持不变。

## 0. 两条铁律

**铁律一：事实必须带出处。** 你写进代码注释、报告、文档里的每一个事实（数值、公式、行为、布局、颜色），必须能指出它来自哪个本机文件或你亲自跑出的哪个命令。凭记忆/凭训练数据写的内容一律视为错误。
**铁律二：没跑过 = 没做完。** "应该可以"、"理论上没问题"不是完成状态。每个结论必须附亲自跑出的证据：命令与输出、探针断言结果、截图路径 + 你看到了什么。

## 1. 防瞎编（事实纪律）

1. **常量/公式/行为查权威来源再写**（见 §6 优先级表），并在代码注释标出来源（Horizon 路径如 `horizon-main/crates/...`，或 Java 反编译全限定名）。历史教训：曾把"所有剑伤害=4"写进伤害表（真实值木 4/石 5/铁 6/钻 7/下界合金 8）——这就是凭记忆写的下场。
2. **数据层通过 ≠ 用户可见层通过。** 探针必须验证到最终呈现。真实案例：LightEngine 亮度数据探针 6/6 通过，但"网格是否真的重建"没人验证过——亮度对了画面照样黑。渲染类改动必须有像素级/截图证据；纯数据断言只能证明一半。
3. **描述你看到的，不要只说"截图已生成"。** 用 Read 直接看 PNG，写明画面内容。看不出来差异就说不出来。
4. **不确定就写不确定。**"未验证"、"待复现"、"根因待查"是合法且受鼓励的报告状态（GAP-AUDIT 里 C6"未复现"、G 区"村庄钟根因待查"就是这么记的）。**禁止把推测写成结论**，禁止为填满报告而编造细节。
5. **有壳没行为 = 没完成。** 新增字段/组件/API 必须接线到真实调用方（死字段的教训：`attackStrengthScale` 存在了很久但从没被 tick 更新或读取）。没接完就在 GAP-AUDIT 里老实记 ⚠️，不许记 ✅。
6. **API/类型/导入必须核实存在。** 引用任何类、方法、资产路径前先 grep/读文件确认；GLSL 内建函数行为要注意规范（`smoothstep(edge0>edge1)` 未定义，曾导致水面闪烁风险）。

## 2. 根因优先（问题处理纪律）

修任何 bug 前，按顺序走完这条链，跳步就是违规：

```
复现 → 定位（最小复现/探针/二分） → 根因陈述 → 治本修复 → 回归验证 → 账本更新
```

1. **根因陈述是必须产出物**：用机制语言写清楚"现象 ← 因为 <file:line> 的 <机制>". 格式参考 GAP-AUDIT L 区每条的写法（现象 → 断在哪 → 为什么 → 修法）。禁止以"改了参数好了"作为解释。
2. **禁止症状级处理**：不许用加特判、重试、吞异常、调阈值碰运气来掩盖现象。如果某修复本质是 workaround，必须显式写明"这是 workaround，根因是 X，待 Y"。
3. **每个修复必须带回归**：跑能区分"修前坏 / 修后好"的断言。真实教训：手后深度修复引入了更糟的回归（云盖住所有方块），靠 `probe-cloud-occlusion.mjs`（全地形云开关 0 像素差）才兜住。改动前先确认有哪些现成探针/单测覆盖这条路径。
4. **两次修复无效 = 立即停止。** 不要继续叠第三个补丁。停下来：重新观察现象、写下当前所有假设、指出哪个假设被证伪了、换方向或上报。连续盲改是把工作量变成破坏力。
5. **不做没被要求的顺手修复。** 看到别的 bug：记录到 GAP-AUDIT 或报告里，不要顺手改——除非它挡住你的验收且改动极小。

## 3. 验证门槛（按改动类型，全过才算完成）

| 改动类型 | 必须跑 |
|---|---|
| 任何 TS/TSX | `npx tsc --noEmit` 0 错误（你改过的文件不许留错；别人的半成品报错不要替修，重试 2 分钟后写进报告） |
| 行为/玩法 | 相关 `scripts/test-*.mts|mjs`；新行为必须有"没有该改动就会失败"的断言 |
| 世界生成/数据 | `verify-worldgen-data.mjs` + 相关单测；数据由脚本再生，不手编 |
| 渲染/视觉 | 现有探针（probe-*.mjs）+ 截图；**视觉类必须与真实原版并排比**：先关光影对原版，再开光影对 Complementary。机位/时间/天气写进报告 |
| 光影效果 | 对照解包 pack 源码逐行核对（不许自己发明效果），默认参数取 pack `shaders/lib/common.glsl` 顶部 |
| 提交前（主管） | `scripts/smoke.mjs`（重，只在最后跑一次）+ GAP-AUDIT 已划线更新 |

资源约束：机器 8 线程，**同一时刻最多开 1 个浏览器，用完立即关，单次等待 ≤90 秒**；能用数据/单测/readPixels 验证的就不截图。

## 4. 工作区纪律

1. **文件所有权**：只改任务书/目标里列给你的文件。改共享文件（`Game.ts`、`LevelRenderer.ts`、`Shaders.ts`、`renderer/post/**`）只用 Edit 做小范围定点替换，改前重新读文件，**绝不整文件重写**，并在报告里写明改了哪里、为什么必须你改。
2. **不要动**：`node_modules/`、`webcraft26/public/mc/**`（官方烘焙素材，只读）、`dist/`、`bridge/`、其他并行 agent 正在工作的文件。
3. **文件是 CRLF 行尾**：用 Edit 工具，不要用 sed 做多行替换。代码风格沿用周围（英文注释、文件头标 Java 来源、`.js` 后缀 ESM import）。
4. **git 写操作分级**：普通员工/实现 agent **禁止**任何 git 写操作（add/commit/checkout/stash/reset…）。commit 与 push 只由主管角色在审阅+验收通过后执行（见 ORCHESTRATION.md §4）。
5. **两个 CLI（如 WorkBuddy 与 opencode）不同时操作同一个工作区**：先看 `git status` 与最近的批次报告，有人未收尾就接手其产出而不是另起炉灶。
6. 临时文件放 `webcraft26/shots/<你的批次名>/` 或系统 Temp；一次性分析脚本不要写进 `scripts/`（探针类脚本除外，须可复跑）。

## 5. 汇报格式（每批次/每会话结束时写 `REPORTS/<批次名>.md`，中文 ≤70 行）

1. **做了什么**：文件清单 + 每处一句话；2. **证据**：命令与结果、探针 N/N、截图路径 + 看到了什么；3. **没做 / 已知问题**：诚实列出（含 workaround 与根因待查项）；4. **对共享文件的改动与对其他批次的依赖**。
最后回复给用户的部分 ≤15 行摘要。被阻塞 >20 分钟：写明阻塞点，先交付已完成部分，不要空等。

## 6. 权威来源（按优先级；旧文档里 G:\ 路径已迁移失效，以此表为准）

| 要什么 | 去哪 |
|---|---|
| **Horizon 官方 Rust 源码（主要实现蓝本，2026-12-06 用户定）** | `D:/G-Archive/refs/horizon-main/**`（26.2 官方 Rust 重写：`crates/horizon-world/**` 世界/方块行为、`crates/horizon-gameplay/**` 游戏逻辑、`crates/horizon-client/**` 客户端 UI/渲染/菜单、`crates/horizon-protocol/**` 协议；`horizon-protocol/src/adapter/v26_2.rs` 证明版本对应）。**能抄 Horizon 就抄 Horizon**：优先移植 Horizon 已有实现（Rust→TS），减少完全手写；**优先可玩性，逻辑细节与原版不同可接受**。**只用 `horizon-main`**；`refs/horizon` 是本地浏览器适配 fork，不作来源 |
| 原版 Java 反编译源码（**参考源**：Horizon 没有覆盖或存疑时再查它；数值表/常量在 Horizon 缺失时从这里取） | `D:/G-Archive/ck-web26/src-vanilla/net/minecraft/**` |
| 原版数据（datapack） | `D:/G-Archive/ck-web26/src-vanilla/data/minecraft/**` |
| 原版着色器 / post / 资产 | `D:/G-Archive/ck-web26/vanilla/assets/minecraft/shaders/**`、`post_effect`、`textures`、`models` |
| Complementary Reimagined r5.9.3 解包（光影效果的唯一实现依据） | `D:/G-Archive/web_mc/_src/thirdparty/thirdparty/complementary-reimagined-r5.9.3`（默认参数在 `shaders/lib/common.glsl` 顶部 `#define`） |
| 项目内已烘焙数据 | `webcraft26/public/mc/*`（只读） |
| 真实 26.2 客户端（仅 reference 角色使用） | Java 25：`C:\Users\zht\AppData\Roaming\.minecraft\runtime\java-runtime-epsilon\bin\java.exe`；启动参数 `D:/G-Archive/ck-web26/launch.args` |
| 剩余工作账本 | `webcraft26/REPORTS/GAP-AUDIT-2026-12-05.md`（做完一项划线 + 日期 + 测试脚本名） |

权威来源分工（2026-12-06 用户定，修正"分歧以 Java 为准"的旧规则）：**实现优先抄 Horizon**——它覆盖的逻辑（菜单/方块行为/渲染/统计）直接按 Horizon 的实现移植（Rust→TS），不再逐行对齐 Java 反编译；Horizon 未覆盖或行为存疑时才查 Java 反编译与 datapack；细节差异（随机顺序/边界条件/取整）可接受，验收以"功能可玩 + 关键数值一致"为准。代码注释出处标注 Horizon 路径（如 `horizon-main/crates/.../stats_screen.rs`）或 Java 全限定名。

跑法：开发服务器常驻 `http://127.0.0.1:5174/`（先 `curl -s -o NUL -w "%{http_code}"` 探活，别重复启动）。调试入口 `window.__mc`（Game 实例：`level`、`player`、`renderer`、`options`…；`level.time` 0 日出/6000 正午/12000 日落/18000 午夜）。项目脚本一律 node（本机 python 可用于一次性分析，但不进仓库）。
