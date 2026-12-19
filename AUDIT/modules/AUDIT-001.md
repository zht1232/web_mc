# AUDIT-001 · 手持物、实体与动作复核

基线 `898abe1df515eaa61d51603ec5f2825993c49f89`。TRAE 原报告 15 项，用户记录消耗 17 积分、思考强度提高一档。上轮 10 积分，范围不同，不据此推断档位成本。未获得可靠的运行时间。下表序号与原报告对应，同一问题的多处表现不要重复计数。

**证据边界**：路径相对 `webcraft26/src/`；`Game.ts`、`Player.ts` 用 `git show` 检查基线，避免混入本机改动。方法级检查在 `webcraft26` 用 `node --import tsx --input-type=module` 调用现有代码，不是浏览器实测。本轮没有验收最终像素、实际输入或存档。标为“线索”的项目不能直接算 Bug。

| # | 复核结论 | 依据与限制 |
|---|---|---|
| 1 | 方法复测：部分手持项不提交绘制 | `client/renderer/hand/HandRenderer.ts:293–321,648–663`。见下表。告示牌不应归入此类；异步加载第一帧与持续缺失分开。 |
| 2 | 方法复测：四个类型选择相同默认模型 | `entity/EntityRenderDispatcher.ts:188–191` 与 `entity/ItemEntityRenderer.ts:67–102` 的类型分支不一致。最终颜色未测。 |
| 3 | HAND-001：副手通用使用路径待测 | `Game.ts:5081–5093,5201` 已单独处理副手盾牌；不能说副手只是装饰。普通物品使用入口读取主手，尚未逐项验证。 |
| 4 | HAND-001：第三人称采集仅见主手 | `entity/EntityRenderDispatcher.ts:225–240`、`entity/LocalAvatar.ts:23`；未验证全部装备与视角组合。 |
| 5 | BOW-001：状态与手部表现未见连接 | `Game.ts:6982–6998` 有蓄力更新，`hand/HandRenderer.ts:440–465,572–573,713–756` 未见对应输入。不能仅凭相反旋转断定 Bug。 |
| 6 | 源码支持：相机与身体的入水条件不一致 | `hand/HandRenderer.ts:588–600,851–852` 分别使用眼部方块和身体触水；`vanilla/world/entity/player/Player.ts` 另有 `isEyeInWater`。待浅水对照。 |
| 7 | 线索：燃烧画面反馈 | `Game.ts:7006,7029` 有状态，所查 `drawScreenEffects` 只见水分支。不能由此排除其他通道或断言特定效果必需。 |
| 8 | 部分支持：固定基础纹理 | `entity/model/ModelRegistry.ts:33–38,53–56,69`、`entity/MobRenderer.ts:132–139`。未证明所有实体都拥有可用变体数据。 |
| 9 | 部分支持：护甲层使用固定白色乘色 | `entity/MobRenderer.ts:208–236`。不能外推所有渲染阶段或所有物品都没有额外效果。 |
| 10 | ARROW-001 已有记录，不重复计数 | [此前源码证据](../RECHECK.md)。未验证报告中对其他类型的推论。 |
| 11 | 局部支持：浮标绘制不包含线 | `entity/FishingBobberRenderer.ts:3–5`，未做实际场景对照。 |
| 12 | 局部支持：两类载具共用模型 | `entity/EntityRenderDispatcher.ts:170–171`、`entity/MinecartRenderer.ts:16`。最终外观还需对照。 |
| 13 | 部分支持：游泳统计路径存疑 | `git grep` 查到 `Player.ts:56` 初始化为 false、`Game.ts:7102` 读取，未见常规赋值。`bob` 有更新，不能和未见调用的 `bobOffsets` 混为一谈。 |
| 14 | 方法复测纠偏：不是单面四边形 | `hand/Mesh.ts:178–186`，正反两面深度不同；无侧面不等于无厚度。 |
| 15 | 线索：注释与死亡视野行为 | `hand/HandRenderer.ts:12,588–593` 只能证明该方法处理流体，没证明死亡时的实际镜头行为错误。 |

`entity/` 与 `hand/` 均相对 `client/renderer/`。优先复测 #1、#2、#6，独立记录输入、绘制和最终可见结果。

## 方法级复测记录

| 输入及对照 | 观察 |
|---|---|
| #1 使用本地 `public/mc/itemmodels.json` 的 `items`；空缓存、无加载中任务，调用真实 `drawHand(0,key,0,false)`，用计数器代替 `drawItem`、`drawArm` | 16 个 composite 加 61 个非 shield 的 special，77 个键均缓存 null，绘制调用 0 次。空手对照调用 1 次。本地 24 个 `_sign` 项全部为 flat。77 是本地数据条数，不是 77 个已复现画面故障。 |
| #2 以只提供 `getTypeName` 的对象依次传入 `snowball`、`ender_pearl`、`experience_bottle`、`trident` | 四次 `getModel` 均为 `ItemCubeModel`，`getTextureKey` 为 `WHITE_TEXTURE`，`getTint` 为 `[1,1,1]`。未调用 GPU。 |
| #14 执行 `buildFlatMesh(0,null)` 并统计索引数除以 3 | 得到 4 个三角形而不是 2 个，与正反两面相符。 |
