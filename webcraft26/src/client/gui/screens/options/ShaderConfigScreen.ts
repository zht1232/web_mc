// Browser addition: Complementary Reimagined-style in-game shader-pack config
// screen. Layout follows the pack's own config UI: a centred two-line title
// ("光影包" / "配置") above one centred column of option rows, each row showing
// its current value through the standard CycleButton / Checkbox widgets (same
// Canvas2D style as the video settings screen).
//
// Every entry is persisted through the shared options object
// (OptionsBridge.setOption -> deps.options + window.__mc.options) and reaches
// the live renderer through Game's onOptionChange wiring. Esc returns to the
// video settings screen via OptionsSubScreen.goBack.

import type { GuiGraphics } from '../../GuiGraphics.js';
import { OptionsSubScreen } from './OptionsSubScreen.js';
import { Checkbox } from '../../components/Checkbox.js';
import {
  getOptionBoolean, getOptionNumber, setOption,
  getShaderQuality, setShaderQuality,
  getShadersEnabled, setShadersEnabled,
  SHADER_QUALITY_LEVELS,
} from '../../OptionsBridge.js';

const CELESTIAL = ['textured', 'procedural'] as const;
const CLOUDS = ['off', 'fast', 'fancy'] as const;
const SIM_DISTANCES = [4, 6, 8, 10, 12, 16, 32] as const;

const ROW_WIDTH = 200;
const ROW_HEIGHT = 20;
const ROW_SPACING = 2;
const ROWS_TOP = 36;

export class ShaderConfigScreen extends OptionsSubScreen {
  constructor(env: ConstructorParameters<typeof OptionsSubScreen>[0]) {
    super(env, 'options.shaderPack.title');
  }

  protected addOptions(): void {
    const deps = this.env.deps;
    const x = Math.floor(this.width / 2) - Math.floor(ROW_WIDTH / 2);
    let row = 0;
    const y = () => ROWS_TOP + row++ * (ROW_HEIGHT + ROW_SPACING);

    // 光影总开关 + 画质档位: the only place these two live now. VideoSettingsScreen used to
    // expose the same pair inline, which made the shader configuration look like two
    // different screens that could disagree.
    this.addRenderableWidget(new Checkbox(x, y(), ROW_WIDTH, ROW_HEIGHT,
      this.t('options.shaders'), getShadersEnabled(deps),
      (v) => setShadersEnabled(deps, v)));
    const quality = getShaderQuality(deps);
    this.addCycle(x, y(), ROW_WIDTH, this.t('options.shaderQuality'), SHADER_QUALITY_LEVELS,
      (SHADER_QUALITY_LEVELS as readonly string[]).includes(quality) ? quality : 'high',
      (v) => this.t(`options.shaderQuality.${v}`), (v) => setShaderQuality(deps, v));

    // 日月样式 -> renderer skyRenderer.celestialStyle (Reimagined default: textured).
    const celestial = deps.options.celestialStyle;
    this.addCycle(x, y(), ROW_WIDTH, this.t('options.shaderPack.celestial'), CELESTIAL,
      (CELESTIAL as readonly string[]).includes(celestial as string)
        ? celestial as 'textured' | 'procedural' : 'textured',
      (v) => this.t(`options.shaderPack.celestial.${v}`), (v) => setOption(deps, 'celestialStyle', v));

    // 云 -> CloudRenderer.setQuality (off / fast / fancy).
    const clouds = deps.options.cloudsQuality;
    this.addCycle(x, y(), ROW_WIDTH, this.t('options.shaderPack.clouds'), CLOUDS,
      (CLOUDS as readonly string[]).includes(clouds as string)
        ? clouds as 'off' | 'fast' | 'fancy' : 'fancy',
      (v) => this.t(`options.shaderPack.clouds.${v}`), (v) => setOption(deps, 'cloudsQuality', v));

    // Toggles: 云影 / 体积光 / 水面反射特效 / 植被摆动.
    this.addRenderableWidget(new Checkbox(x, y(), ROW_WIDTH, ROW_HEIGHT,
      this.t('options.shaderPack.cloudShadows'), getOptionBoolean(deps, 'cloudShadows', true),
      (v) => setOption(deps, 'cloudShadows', v)));
    this.addRenderableWidget(new Checkbox(x, y(), ROW_WIDTH, ROW_HEIGHT,
      this.t('options.shaderPack.volumetricLight'), getOptionBoolean(deps, 'volumetricLight', true),
      (v) => setOption(deps, 'volumetricLight', v)));
    this.addRenderableWidget(new Checkbox(x, y(), ROW_WIDTH, ROW_HEIGHT,
      this.t('options.shaderPack.skyReflection'), getOptionBoolean(deps, 'skyReflection', true),
      (v) => setOption(deps, 'skyReflection', v)));
    this.addRenderableWidget(new Checkbox(x, y(), ROW_WIDTH, ROW_HEIGHT,
      this.t('options.vegetationSway'), getOptionBoolean(deps, 'vegetationSway', true),
      (v) => setOption(deps, 'vegetationSway', v)));

    // 模拟距离 (chunks): entity simulation/spawn radius, renderer view distance untouched.
    const sim = getOptionNumber(deps, 'simDistance', 10);
    this.addCycle(x, y(), ROW_WIDTH, this.t('options.shaderPack.simDistance'), SIM_DISTANCES,
      (SIM_DISTANCES as readonly number[]).includes(sim) ? sim : 10,
      (v) => `${v}`, (v) => setOption(deps, 'simDistance', v));
  }

  /** Two-line centred title, like the pack's own config header. */
  protected renderForeground(g: GuiGraphics, _mx: number, _my: number, _pt: number): void {
    g.drawCenteredString(this.t('options.shaderPack.title'), Math.floor(this.width / 2), 8, 0xffffffff, true);
    g.drawCenteredString(this.t('options.shaderPack.config'), Math.floor(this.width / 2), 19, 0xffa0a0a0, true);
  }
}
