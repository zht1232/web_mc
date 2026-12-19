# 质量审计基线 · 9da68140

[项目总览](DASHBOARD.md) · [逐项检查清单](CHECKLIST.md) · [审计流程](WORKFLOW.md) · [任务队列](TASKS.md) · [证据标准](METHODOLOGY.md)

在 `webcraft26` 执行 `npm run audit`，读取当前工作区中 Git 跟踪的 `src/**/*.ts`，输出 `shots/audit/latest.json`（含 HEAD、源码变更、候选行号与探针实测值）。报告默认不阻断；`npm run audit -- --strict` 在探针不达标时退出 1。`npm run audit:test` 检查工具和对照组，不代表产品通过。

基线：工作区和 `git archive HEAD src` 导出的独立源码均测得 356 个 TS 文件、209 个候选，以下四组输出相同。工作区候选分为注释 49、单一常量返回 120、空函数体 40。不是 209 个 Bug：空回调、兼容接口、合法的常量返回都可能命中。此扫描不检查调用可达性、CSS、资源或动态注册，不能推算功能完成率。

## 实测问题（未修复）

### LIGHT-001 · 高 · 天空光初始化覆盖相邻列

- [探针 sky](../webcraft26/scripts/audit/probes.mjs)：32 格高的单区块，底面铺满不透明块，在 `(7,24,8)` 或 `(8,24,8)` 加一个不透明块。使用合成的空气/不透明两态数据，运行实际 `LevelChunk` 和 `LightEngine.lightChunk`。
- 读取块内及正下方，两个位置分别得到 `[15,15]`；仅使高度表失效、走完整扫描，得到 `[0,14]`。同一几何输入的优化路径与完整路径不等价。
- [LightEngine.ts:204–229](../webcraft26/src/vanilla/world/level/lighting/LightEngine.ts#L204)：按列迭代，但低列的快速路径对整个 section 调用 `fill`，覆盖了先前高列的遮挡值。调用入口 `ClientLevel.ts:115,122`。这是独立于复杂形状遮挡的问题。
- 验收：两条路径输出一致，增加跨层和不同遍历顺序对照；另验实际渲染。尚未确认画面影响范围。

### UI-001 · 中 · 无菜单时通知时钟重复累计

- [探针 elapsed](../webcraft26/scripts/audit/probes.mjs)：模拟 1000 ms，执行实际帧调度和通知队列，替换绘制与时钟。无菜单分别以 10/40 ms 帧间隔得到 2000/2000 ms，菜单对照为 1000 ms。
- [ScreenManager.ts:280–286](../webcraft26/src/client/gui/ScreenManager.ts#L280)：固定步循环已累计时间，无菜单时又累计整帧时间。验收：相同墙钟时间内两种模式都只累计一次，并检查菜单中途切换。未测实际屏幕停留时长。

### PART-001 · 性能风险 · 稀疏粒子池遍历范围

- [Particle.ts:140–148](../webcraft26/src/client/particle/Particle.ts#L140) 空闲索引升序入栈，首次分配从尾部取出，单粒子即把 `slotCount` 推至 10000。更新循环 `Particle.ts:176` 和实例构建 `ParticleEngine.ts:220` 均按此上界扫描。
- 目标 1 是单粒子冷启动的遍历预算，不是功能正确性断言。未测 CPU/GPU 耗时；需补高峰消退、复用和清空场景。

### ANIM-001 · 对照通过 · 仅粒子帧索引

`Particle.ts:195–199`：显式设置寿命 4、帧数 4，得到帧 0、1、2、3，随后存活数为 0。不证明贴图、插值、透明度或其他动画正确。

## 后续复核

先复测 LIGHT-001 的实际取样及像素，再验证 UI-001 的屏幕停留时间和 PART-001 的消耗。关闭问题需记录失败输入、修复提交及独立复测结果。这里只记录首轮，不是全系统视觉验收。
