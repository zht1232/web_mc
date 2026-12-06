# BATCH2 杂项修复记录（misc / audio / particles / icons）

tsc --noEmit 0 error。

## 1. 暴击粒子黑夜发亮 ✅
- Particle.ts:65 crit `glow: true→false`。依据：mappings.dev 1.21.5 CritParticle 只覆写 tick/getQuadSize/getRenderType，无 getLightColor → 受世界光照。
- 其余 glow 项核查：flame ✅（FlameParticle 覆写 getLightColor，全亮正确）；heart ❌（HeartParticle 无覆写，受光照，当前 glow:true 不符，未改，留后续批）；item_pickup ⚠️（ItemPickupParticle 无覆写但原版是实体渲染而非 sprite，本项目为 sprite 近似，glow:true 勉强可接受）；note ❓（1.21.5 无 NoteParticle 类名，mappings 404，未定）；enchant ❓（EnchantmentTableParticle 404，未定）。

## 2. 雨声断续 ✅
- 资源已在包内：index.json 有真事件 weather.rain（ambient_weather_rain1..8.ogg）+ entity.experience_orb.pickup（random_orb.ogg），resolveEvent 直接命中，SoundEvents.ts 别名仅作缺资源兜底（加了注释）。
- SoundEngine.play 新增 `opts?: { loop?: boolean }`（src.loop=true）+ SoundHandle.setVolume(v)（异步解码前的音量暂存 liveVol，解码后写 GainNode）。
- Game.ts tickAudioEvents：单实例 rainLoopHandle（rain>0.01 未启动则 play(loop:true)，每 tick setVolume(0.35*rain)，rain≤0.01 stop+null），替换 40tick 重放；字段 rainLoopTimer 删除。
- 遗留：64 并发上限可能吞掉循环雨声（罕见）；MC_EXTERNAL 重跑 assets 时需 build-assets.mjs SOUND_EVENTS 含 weather.rain——实际由 build-sounds.mjs 全量生成，无需改。

## 3. 横扫粒子圆弧反向 ✅
- 依据：原版 SingleQuadParticle.render 角点 (-1,-1)→(u0,v1)、(-1,+1)→(u0,v0)（图像顶=四边形顶）；本引擎把 v0（图像顶）映射到底部角点 → 所有 billboard 竖直镜像；对圆形粒子不可见，但 sweep_attack 新月纹理向上弧 → 翻转后弧向反。
- 修复：ParticleEngine.buildInstanceData 对 SWEEP_ATTACK 交换 v0/v1（u 方向与原版一致，不动）。位置/朝向 spawnSweepAttack 与原版 Player.attack 公式一致，不改。
- 遗留：其余粒子（烟/岩浆等）仍整体竖直翻转 vs 原版，如需对齐应统一翻转并回归全部粒子测试。

## 4. 经验球音效 ✅（修正音高/音量）
- 拾取已播 'entity.experience_orb.pickup'，index 有真 random_orb.ogg，无需映射。
- Game.ts:6352 音高 1.6+rand*0.4 → 原版 ExperienceOrb.playerTouch: volume 0.1, pitch (rand-rand)*0.2+0.9。

## 5. 草方块图标 ❗未复现，未改码（核查通过）
- 端到端核查全部与原版一致：models.bin 模型 2765 = 原版 grass_block.json（底 dirt 无 tint / 顶 grass_block_top tint0 / 侧 grass_block_side 无 tint / 叠 grass_block_side_overlay tint0）；tex/block.bin 与 PNG 逐像素抽查一致（top 灰度、side 带烤绿条、overlay 灰度）；itemIconTint=0x91BD59 与原版 GUI 默认草色一致；faceShade(1/.8/.6/.5)=原版方向明暗；UV 顶点格式换算核对无误（vUV=aUV/4096，normalized=false）。
- 11-08 烘焙截图 shots/diag/icon-grass-big.png 即原版样式（棕侧+绿条+绿顶）；public/mc 与 dist/mc 数据均 11-08 未变。
- 结论：当前代码/数据无法复现"亮绿"，疑似用户截图来自旧构建或其它在途改动（注意：工作区有他人未提交的 Shaders.ts 大改）。若可复现需新截图 + 构建来源（dev/dist）。
