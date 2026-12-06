# BATCH2 UI notes — shader config screen + simDistance

## New screen
- `src/client/gui/screens/options/ShaderConfigScreen.ts`: extends OptionsSubScreen; two-line centred
  title (光影包/配置) + one centred 200px column of rows (CycleButton/Checkbox, same widgets/style
  as the video screen). Esc/Done → back to video settings.
- Rows: 视觉风格(fixed Reimagined, 1-entry no-op cycle) / 日月样式(textured|procedural) /
  云(off|fast|fancy) / 云影 / 体积光 / 水面反射特效 / 植被摆动 / 模拟距离(4..32).
- Entry: "光影包配置..." button in VideoSettingsScreen (row 7, col0) → `open('shaderConfig')`;
  registered in ScreenManager registry as `shaderConfig`.

## Persistence
- Same mechanism as existing options: OptionsBridge.setOption writes `deps.options` +
  `window.__mc.options` and fires `callbacks.onOptionChange`. New defaults live in Game.ts
  GameOptions/DEFAULT_OPTIONS (celestialStyle 'textured', cloudsQuality 'fancy', cloudShadows/
  volumetricLight/skyReflection true, simDistance 10). No disk persistence existed before; none added.

## Renderer wiring (Game.ts)
- init(): after `cloudRenderer.init()` — skyRenderer.celestialStyle, cloudRenderer.setQuality,
  renderer.cloudShadowsEnabled, renderer.post.volumetricEnabled, renderer.skyReflectionEffects.
- onOptionChange: new branches for celestialStyle/cloudsQuality/cloudShadows/volumetricLight/
  skyReflection/simDistance (all clamped).

## simDistance
- `EntityManager.simDistance` (chunks, default 10). tick(): entity tick gated by Chebyshev chunk
  distance from player chunk (legacy 128-block radius kept as upper bound; cull/despawn unchanged).
  tryNaturalSpawn(): active chunk keys filtered to sim radius; cap chunk count = filtered count.
  syncChunks(): chunk-generation creature pass only inside sim radius (chunk stays "unknown" so it
  fires once the player gets close).
- Game.ts: entityManager.simDistance set next to playerGameModeProvider wiring + onOptionChange.

## Other
- vegetationSway default flipped to true (DEFAULT_OPTIONS) — NOTE: scripts/test-video-toggles.mjs
  asserts the OLD default (off); that check will now fail until updated.

## Risks / leftovers
- Sim-limited chunks never get the creature pass while far away; when the player approaches, the
  pass runs on the next chunk-set sync (spawn timing shifts slightly vs. before).
- EntityManager.simulationDistance (blocks, 128) is legacy; Game.ts still copies it on world switch.
- 体积光 toggle maps PostProcessor.volumetricEnabled; cloud shadows need shaders on to be visible.
