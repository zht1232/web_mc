# 存档天气和旧功能复核记录

[问题总账](../webcraft26/REPORTS/GAP-AUDIT-2026-12-05.md)维护状态。本页只记证据与复测条件。取样基于 `8e5db93a` 工作区，含本地未提交改动，不作为纯净提交的验收结果。

## SKY-001、SKY-002：必须在存档副本复测

用户补充：存档里下雨时天空不暗；同一存档关闭光影时天空出现异常三角形。两项分开复测，尚未取得该存档。不要覆盖原存档。

- 固定位置、朝向、时刻、天气和画面设置。分别测直接关闭光影进入、进入后关闭、关闭后重载；再开光影作对照。录下转头时三角形是固定在屏幕还是随视角移动。
- 比较晴天进入后开始下雨、雨天保存后重载、停雨后再加载。记录天空、云、地平线和地面，不能仅凭雨量值或地面变暗判定通过。
- **非原存档对照**：在 `webcraft26` 运行 `node scripts/probe-rain-sky.mjs`，6/6。900×600，时间 6000，朝向 0°、俯仰 −55°，启用光影，晴天到满雨天空亮度 187→129.03。`shots/audit/sky-pair.png` 左侧蓝天、右侧灰紫色，太阳亮斑减弱。该测试没有验证原存档现象。
- 本地补测 `node shots/audit/transition.mjs`：同一测试台，取消手动雨量、设置降雨倒计时 1 tick，采集晴天、起雨、满雨。关光影 165.36→152.72→113.23，开光影 188.78→174.42→128.97。临时脚本及图片仅本机保留。

## SOUND-001：短循环的音量低谷

[Game.ts](../webcraft26/src/client/Game.ts) 搜索 `rainLoopHandle`，雨声按单个声源循环；[SoundEngine.ts](../webcraft26/src/client/audio/SoundEngine.ts) 的 `play` 选一个文件、设置 `src.loop`。本地 `public/mc/sounds/index.json` 的 `weather.rain` 有 8 个文件。

测量方式：浏览器 `OfflineAudioContext` 以 48 kHz 解码，取第一声道，每 480 样本计算一次均方能量的分贝值。将完整窗口序列首尾重复，统计连续低于本段中位数 20 dB 的最长时间。按文件 1–8 顺序为 70、70、80、100、70、60、80、80 ms；长度约 1.98–2.21 秒。只证明素材有低谷，不证明播放中断。后续对照实际输出波形、循环边界、声源数量和天气切换，连续监听至少 60 秒。

## HAND-001、BOW-001、ARROW-001：不要把旧测试范围扩大

- 副手：总账旧 A7/A8 的 `test-shield-offhand` 记录了交换、盾牌和第一人称，第三人称当时明确不在范围内，还提到 HUD 图标缺口。当前是否仍有缺口需按 A03.5–6 逐项复查。
- 玩家弓：[Game.ts](../webcraft26/src/client/Game.ts) 中 `bowCharging`、`bowCharge` 和 `releaseBow` 表明有蓄力与释放状态。用户报告的是可见动作，不是伤害或弹道。旧记录中的骷髅拉弓是另一项，不合并。
- 箭矢：[登记入口](../webcraft26/src/client/renderer/entity/EntityRenderDispatcher.ts) 将 `arrow` 交给 [ArrowRenderer](../webcraft26/src/client/renderer/entity/ArrowRenderer.ts)，使用白纹理着色；[ArrowModel](../webcraft26/src/client/renderer/entity/model/EntityModels.ts) 仅为一个 1×1×16 长方体，没有独立箭头几何。后续需检查飞行和落地两种画面。
