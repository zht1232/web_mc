# BATCH2 — 日月/云/树叶/水面 SSR 修复说明

验证：`npx tsc --noEmit` 0 error（webcraft26 目录）。未跑渲染验证（无 dev server 权限）。

## 1. 日月回到 Reimagined 默认（SUN_MOON_STYLE 1：贴图 + pack 调色）
- `src/client/renderer/environment/SkyRenderer.ts`
  - `celestialStyle` 默认 `'procedural'` → `'textured'`（注释说明默认为 pack 出厂风格）。
  - `CELESTIAL_FS`：照抄 `program/gbuffers_skytextured.glsl:55-90` — 太阳
    `pow(dot(rgb,rgb)*0.45, 6-5*rainFactor)` + `mix(vec3(1.1,0.55,0), vec3(0.35), rain*0.75)*4.5`
    + `0.25+0.75*sunVis2+0.5*noonFactor`；月亮 `*smoothstep(0,1,min(len(rgb),1))*1.3`；
    两者乘 GetHorizonFactor(VdotU)。输出 >1 可进 HDR/bloom。
  - `CELESTIAL_VS` 新增 `vWorldDir`（相机→片元方向）供 VdotU。
  - `drawCelestial` 增加 `isSun` 参数与 `ComplementSkyUniforms`，复用
    `complementSkyUniforms(sky, rain)` 传 uSunVisibility/uNoonFactor/uRainFactor。
  - 月相仍走 `bodies.moonTexture(phase)` 8 相位贴图；'procedural' 分支保留可选。

## 2. 云"棉花糖感"
- `src/client/renderer/post/PostShaders.ts` `CLOUD_FRAG`（未动 main() 的 depth=min(...) 遮挡修复行与 uDepthPre）：
  - `sampleCloudNoise` 改为返回对等值面阈值的带符号余量（>0 在云内），替代 bool。
  - 命中后取下一个样本的余量做羽化：`alpha *= 0.5 + 0.5 * edge`
    （下一采样仍在云内 → 1；否则按 `density/0.03` 渐变），软化半分辨率锯齿轮廓。
  - 采样上限 48 → 64，步距 `span/8` → `span/6`；公式结构与配色未改。

## 3. 树叶方向性受光/微高光
- `src/client/renderer/Shaders.ts` `TERRAIN_FRAG`（阴影块后，~12 行）：
  - 植被标记来自 `vColor.a`（SectionMesher.writeQuad 把摆动权重写进 alpha，静态几何恒为 1）。
  - `rim = pow(max(dot(V, -sunDir),0),3) * 0.15 * uSunVisibility * (1-rain²)`，再乘
    天空光掩码与 uShadowDay（夜间/洞穴/雨天自动压暗），加到 `albedo * uSunColor * rim`。
  - 只在 cutout + 非 translucent + uUseShadows==1 生效；未用 dFdx 法线（cross 平面法线不可靠），
    故只用 rim 方案，未加 GGX 微高光。

## 4. 水面俯视错误倒影
- `src/client/renderer/Shaders.ts` `TERRAIN_FRAG` 水面 SSR 段（~18 行）：
  - 命中合法性检查：`rfragpos.y > vWorldPos.y + 0.1`（水平面只能反射水面以上的几何）
    且反射命中距离 `lViewPosRT - lViewPos < 256`，否则回退 GetSky 天空反射。
  - 射角衰减：`steepness = clamp(-VdotN,0,1)`（0=掠射，1=俯视），
    `reflAlpha *= smoothstep(1.0, 0.6, steepness)` — 俯视时 SSR 平滑归零、GetSky 主导
    （对齐 pack skyFadeM 思路），掠射角（岸边平视）不受影响。
  - 未新增 uniform；未动 PostProcessor.ts / HandRenderer.ts。

## 遗留风险
- 云羽化把轮廓样本 alpha 最低压到 0.5，极薄云边缘可能略"透明化"，需实机截图确认。
- 树叶 rim 依赖 vColor.a≥摆动标记：若未来某植被 sway=0 则不发光（保守方向，安全）。
- SSR 的 256 距离上限与 steepness 0.6/1.0 阈值为手工取值，若海岸远山倒影被误删可放宽距离上限。
