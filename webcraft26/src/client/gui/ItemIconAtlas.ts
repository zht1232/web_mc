// Port of net.minecraft.client.gui.render.GuiItemAtlas /
// net.minecraft.client.renderer.entity.ItemRenderer (26.2 item icon baking).
// Renders every item into one icon atlas with the same baked models the world uses,
// so the hotbar and the inventory show the real block/item shapes (vanilla draws
// items with an isometric camera too: 30 degrees down, 45 degrees around Y).

import type { MinecraftData } from '../../vanilla/world/level/block/state/BlockState.js';
import type { ModelSource } from '../renderer/model/ModelSource.js';
import type { TextureManager } from '../renderer/TextureManager.js';
import type { Entity } from '../../vanilla/world/entity/Entity.js';
import { makeChestStub, type ChestMaterial } from '../renderer/entity/ChestBlockEntityRenderer.js';
import { GlProgram, mat4Mul, mat4Perspective } from '../renderer/gl/Gl.js';
import { TERRAIN_FRAG, TERRAIN_VERT } from '../renderer/Shaders.js';

/** Renders one entity stub to an offscreen canvas (EntityRenderDispatcher.renderEntityIcon). */
export interface EntityIconRenderer {
  renderEntityIcon(e: Entity, viewProj: Float32Array, camera: { x: number; y: number; z: number }, size: number): HTMLCanvasElement | null;
}

export interface ItemModelEntry {
  kind: 'block' | 'flat' | 'special' | 'composite' | 'none';
  model?: number;
  layers?: { texture: string; tint?: number; array?: string }[];
  special?: string;
  guiLight?: 'front' | 'side';
  parts?: { model: number; translation?: number[] }[];
}

// Vanilla GuiItemAtlas renders each item into a framebuffer sized to the SLOT IN PHYSICAL
// PIXELS: 16 logical px * guiScale. Baking at a fixed 16x16 and then drawing that into a
// 16*guiScale box with imageSmoothingEnabled=false turns every texel into a 3x3 (or 4x4)
// hard block - the "icons look like chunky pixelated cubes" report. The old fix (bake at 48,
// nearest-downscale to 16) instead threw away 2 of every 3 texels and made grey "cracks".
// Correct fix: bake at the device resolution and draw 1:1, with NEAREST only used for the
// (integer) scale so no texels are lost or duplicated.
const BASE_CELL = 16;
/** 1537 items in this pack; a 40x40 grid (1600 cells) is the vanilla-sized atlas. */
const DEFAULT_COLS = 40;
/** Hard cap per atlas side so high GUI scales do not blow up VRAM. */
const MAX_ATLAS = 4096;

export class ItemIconAtlas {
  private readonly program: GlProgram;
  private canvas: HTMLCanvasElement | null = null;
  private itemModels: Record<string, ItemModelEntry> = {};
  private whiteLightmap: WebGLTexture;
  /** item index -> cell index */
  private cellOf = new Int32Array(0);
  /** Per-icon fallback blits used only while the ImageBitmap snapshot is unavailable. */
  private readonly iconCache = new Map<number, HTMLCanvasElement>();
  /** Physical pixels per atlas cell (16 * guiScale, clamped). */
  private cellSize = BASE_CELL;
  private atlasSize = BASE_CELL * DEFAULT_COLS;
  /** Chest-family cells awaiting their 3D overlay (builtin/entity has no flat sprite). */
  private readonly chestCells: { itemId: number; material: ChestMaterial }[] = [];
  private chestIconsDone = false;
  private atlasCols = DEFAULT_COLS;
  private builtScale = 0;
  /** yaw(deg) -> iso view-projection, cached (225 generic, 135 stairs/fences/walls, 45 gates). */
  private readonly isoVps = new Map<number, Float32Array>();
  /** GPU-resident snapshot of the readback canvas; drawImage from a huge 2D canvas can be slow. */
  private bitmap: ImageBitmap | null = null;
  /** Per-frame draw cost, reported by PerfLog's HUD breakdown. */
  readonly drawStats = { ms: 0, n: 0 };

  /** Physical pixels per icon cell (diagnostics). */
  get cellSizePx(): number { return this.cellSize; }

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly mc: MinecraftData,
    private readonly models: ModelSource,
    private readonly textures: TextureManager,
  ) {
    this.program = new GlProgram(gl, TERRAIN_VERT, TERRAIN_FRAG, 'icons');
    const white = new Uint8Array(16 * 16 * 4).fill(255);
    this.whiteLightmap = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.whiteLightmap);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 16, 16, 0, gl.RGBA, gl.UNSIGNED_BYTE, white);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  }

  get ready(): boolean { return this.canvas !== null; }

  /** The baked atlas image (null before build / during a rebuild). */
  get bakedCanvas(): HTMLCanvasElement | null { return this.canvas; }

  /** Cell rectangle of an item in atlas pixels; null when the item has no icon yet. */
  getCellRect(itemId: number): { x: number; y: number; size: number; atlas: number } | null {
    if (!this.canvas || itemId < 0 || itemId >= this.cellOf.length) return null;
    const cell = this.cellOf[itemId];
    if (cell < 0) return null;
    return {
      x: (cell % this.atlasCols) * this.cellSize,
      y: Math.floor(cell / this.atlasCols) * this.cellSize,
      size: this.cellSize,
      atlas: this.atlasSize,
    };
  }

  async loadModels(base = '/mc'): Promise<void> {
    const res = await fetch(`${base}/itemmodels.json`);
    if (!res.ok) return;
    const json = await res.json();
    this.itemModels = json.items;
  }

  /**
   * Bakes every item once into the atlas, at the GUI's physical resolution. Re-bakes only when
   * the scale changed (window resize / moving to a different-DPI screen / video settings).
   */
  build(guiScale = 1): number {
    // Cap at 6 (cell 96 px): guiScale 5 is what a 1.5x-DPI window picks, and baking a 64 px cell
    // for a 90 px hotbar slot made every icon a blurry upscale ("item icons are fuzzy").
    const scale = Math.max(1, Math.min(6, Math.round(guiScale)));
    if (this.canvas && this.builtScale === scale) return scale;
    this.builtScale = scale;
    this.chestIconsDone = false;
    this.chestCells.length = 0;
    this.iconCache.clear();
    const gl = this.gl;
    const wantCell = Math.min(96, BASE_CELL * scale);
    // Keep all ~1537 items: 40 columns x 40 rows. Only shrink the cell (not the cell count)
    // if the atlas would exceed the GPU cap, so no item silently disappears at high DPI.
    let cols = DEFAULT_COLS;
    let cellPx = wantCell;
    while (cols * cellPx > MAX_ATLAS && cellPx > BASE_CELL) cellPx = Math.max(BASE_CELL, cellPx >> 1);
    if (cols * cellPx > MAX_ATLAS) cols = Math.floor(MAX_ATLAS / cellPx);
    this.cellSize = cellPx;
    this.atlasCols = cols;
    this.atlasSize = cellPx * cols;
    const ATLAS = this.atlasSize;
    const CELL = this.cellSize;
    const columns = cols;
    this.cellOf = new Int32Array(this.mc.items.length).fill(-1);

    const fb = gl.createFramebuffer()!;
    const color = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, color);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, ATLAS, ATLAS, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const depth = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, ATLAS, ATLAS);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);

    gl.viewport(0, 0, ATLAS, ATLAS);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    this.program.use();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.textures.block.texture);
    this.program.set1i('uAtlas', 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.whiteLightmap);
    this.program.set1i('uLightmap', 1);
    // TERRAIN_FRAG also declares the Phase B shadow-map sampler (render package). The icon
    // pass never uses shadows, but WebGL validates every active sampler per draw, so the
    // sampler still needs a legal unit that does not collide with uAtlas (sampler2DArray, 0).
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.whiteLightmap);
    this.program.set1i('uShadowMap', 3);
    // The terrain program now declares a second cascade sampler; bind the same white texture and
    // turn cascades off, otherwise the draw is invalid (sampler with no texture).
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.whiteLightmap);
    this.program.set1i('uShadowMap1', 3);
    // The water-reflection samplers are active in TERRAIN_FRAG too; icons never reflect, but every
    // active sampler needs a complete texture or the draw is rejected.
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.whiteLightmap);
    this.program.set1i('uSceneColor', 5);
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, this.whiteLightmap);
    this.program.set1i('uSceneDepth', 6);
    // Water-refraction sampler (TERRAIN_FRAG): same rule, icons never refract.
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, this.whiteLightmap);
    this.program.set1i('uNoise', 7);
    this.program.set1i('uRefraction', 0);
    // Sky-reflection cloud sampler (TERRAIN_FRAG, high/ultra only); icons never reflect.
    gl.activeTexture(gl.TEXTURE8);
    gl.bindTexture(gl.TEXTURE_2D, this.whiteLightmap);
    this.program.set1i('uCloudNoise', 8);
    // Water-caustic samplers (TERRAIN_FRAG, C4): icons never run the branch, but the samplers are
    // active and must not default to unit 0, which holds the sampler2DArray atlas. Sharing units
    // 7 / 8 with the other sampler2D uniforms is legal.
    this.program.set1i('uWaterTops', 7);
    this.program.set1i('uCausticNoise', 8);
    this.program.set1i('uCaustics', 0);
    this.program.set1i('uSkyReflectEffects', 0);
    this.program.set1i('uWaterReflect', 0);
    this.program.set2i('uWaterLayers', -1, -1);
    gl.activeTexture(gl.TEXTURE0);
    this.program.set1f('uCascadeCount', 0);
    this.program.set1i('uUseShadows', 0);
    this.program.set1f('uFogStart', 1e9);
    this.program.set1f('uFogEnd', 1e9 + 1);
    this.program.set3f('uFogColor', 0, 0, 0);
    this.program.set3f('uCameraPos', 0, 0, 0);
    this.program.set3f('uChunkOrigin', 0, 0, 0);
    // GUI item icons are CUTOUT (vanilla RenderType.cutout uses alpha test 0.5). A 0.02
    // threshold let the near-white, near-transparent texels of cutout textures survive and
    // blend into a bright rim around every block icon.
    this.program.set1f('uAlphaTest', 0.5);
    this.program.set1f('uTranslucent', 0);

    // Block items: vanilla display.gui rotation [30, 225, 0] => eye-space basis
    // R = Rx(30deg) * Ry(225deg); top + north + east faces are the visible ones.
    // block/stairs, fence_inventory and wall_inventory override it to 135/45 in vanilla, so the
    // icon is baked per model with the model's own yaw (see guiYawOf) - otherwise stairs/fences/
    // walls appear mirrored ("the stairs in the inventory face the wrong way").
    const proj = ortho(-0.8, 0.8, -0.8, 0.8, -8, 8);
    const pitch = (30 * Math.PI) / 180;
    const isoVpFor = (yawDeg: number): Float32Array => {
      let vp = this.isoVps.get(yawDeg);
      if (!vp) {
        vp = mat4Mul(proj, isoView((yawDeg * Math.PI) / 180, pitch), new Float32Array(16));
        this.isoVps.set(yawDeg, vp);
      }
      return vp;
    };
    // Flat items: GuiItemAtlas.drawToSlot (net/minecraft/client/gui/render/GuiItemAtlas.java:103-108)
    // does *not* rotate a generated item model - it only translates to the slot centre and
    // scale(slotTextureSize), so the sprite faces the GUI camera and fills the whole slot.
    // Model space runs 0..1; centring it and using a 1-unit ortho box makes the quad fill the cell.
    const flatVp = ortho(-0.5, 0.5, -0.5, 0.5, -8, 8);
    this.program.setMat4('uViewProj', isoVpFor(225));

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    // Alpha must accumulate separately: with SRC_ALPHA on the alpha channel, overlapping
    // semi-transparent geometry writes a*a and leaves a dark/white halo after readback.
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);

    const vao = gl.createVertexArray()!;
    const vbo = gl.createBuffer()!;
    const ibo = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.UNSIGNED_SHORT, false, 24, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_SHORT, 24, 16);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 2, gl.UNSIGNED_BYTE, false, 24, 18);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 4, gl.UNSIGNED_BYTE, true, 24, 20);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);

    const verts = new Uint8Array(24 * 4);
    const dv = new DataView(verts.buffer);
    const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);

    let cell = 0;
    for (let itemId = 0; itemId < this.mc.items.length; itemId++) {
      const name = this.mc.items[itemId].name;
      const entry = this.itemModels[`minecraft:${name}`];
      if (!entry || entry.kind === 'none') continue;
      if (cell >= columns * columns) break;
      const cx = (cell % columns) * CELL;
      const cy = Math.floor(cell / columns) * CELL;
      this.cellOf[itemId] = cell;
      cell++;

      gl.viewport(cx, ATLAS - cy - CELL, CELL, CELL);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      // Flat sprites are drawn screen-aligned (see flatVp above); blocks use the iso camera
      // with the model's vanilla display.gui yaw (stairs/fences/walls differ from cube blocks).
      const flatIcon = entry.kind === 'flat' || entry.kind === 'special';
      this.program.setMat4('uViewProj', flatIcon ? flatVp : isoVpFor(guiYawOf(name)));

      const tint = itemIconTint(name);
      if (entry.kind === 'block' && entry.model !== undefined) {
        this.drawModel(entry.model, vao, vbo, ibo, verts, dv, indices, entry.guiLight === 'front', tint);
      } else if (entry.kind === 'composite' && entry.parts) {
        for (const part of entry.parts) this.drawModel(part.model, vao, vbo, ibo, verts, dv, indices, false, tint);
      } else if (entry.kind === 'flat' && entry.layers?.length) {
        this.drawFlat(entry, vao, vbo, ibo, verts, dv, indices);
      } else if (entry.kind === 'special' && entry.special === 'chest') {
        // The chest family is rendered as the 3D entity in vanilla (builtin/entity); the
        // flat `entity/chest/normal` fallback drew nothing (that texture is not in the block
        // array). The cell stays empty here and bakeEntityIconOverlays composites the 3D
        // model after the atlas readback, inside a live frame.
        this.chestCells.push({
          itemId,
          material: name === 'trapped_chest' ? 'trapped' : name === 'ender_chest' ? 'ender' : 'normal',
        });
      } else if (entry.kind === 'special') {
        this.drawSpecial(entry, vao, vbo, ibo, verts, dv, indices);
      }
    }

    // read back into a canvas so the 2D GUI can draw from it
    const pixels = new Uint8ClampedArray(ATLAS * ATLAS * 4);
    gl.readPixels(0, 0, ATLAS, ATLAS, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const canvas = document.createElement('canvas');
    canvas.width = ATLAS;
    canvas.height = ATLAS;
    const ctx = canvas.getContext('2d')!;
    const imageData = ctx.createImageData(ATLAS, ATLAS);
    // Flip vertically (GL origin is bottom left) AND un-premultiply. The FBO was rendered with
    // SRC_ALPHA blending, so its RGB is already multiplied by alpha; putImageData/Canvas2D
    // expects straight alpha. Without this, an almost-transparent white texel (255,255,255,4)
    // reads back as a solid white rim around every icon - the bright outline in the report.
    for (let y = 0; y < ATLAS; y++) {
      const src = (ATLAS - y - 1) * ATLAS * 4;
      const dst = y * ATLAS * 4;
      for (let x = 0; x < ATLAS; x++) {
        const s = src + x * 4;
        const d = dst + x * 4;
        const a = pixels[s + 3];
        if (a === 0) {
          imageData.data[d] = 0; imageData.data[d + 1] = 0;
          imageData.data[d + 2] = 0; imageData.data[d + 3] = 0;
        } else if (a === 255) {
          imageData.data[d] = pixels[s]; imageData.data[d + 1] = pixels[s + 1];
          imageData.data[d + 2] = pixels[s + 2]; imageData.data[d + 3] = 255;
        } else {
          const k = 255 / a;
          imageData.data[d] = Math.min(255, pixels[s] * k);
          imageData.data[d + 1] = Math.min(255, pixels[s + 1] * k);
          imageData.data[d + 2] = Math.min(255, pixels[s + 2] * k);
          imageData.data[d + 3] = a;
        }
      }
    }
    ctx.putImageData(imageData, 0, 0);
    this.canvas = canvas;
    // A 3200 px 2D canvas used as a drawImage source can hit a per-frame software upload path
    // (one session measured 180 ms per HUD frame). Snapshot it into an ImageBitmap, which the
    // compositor keeps as a GPU texture; fall back to the canvas if the browser refuses.
    void createImageBitmap(canvas).then((bmp) => {
      if (this.canvas !== canvas) { bmp.close(); return; }
      this.bitmap?.close();
      this.bitmap = bmp;
    }).catch(() => undefined);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
    gl.deleteRenderbuffer(depth);
    gl.deleteTexture(color);
    return scale;
  }

  /** True once the 3D chest overlays are composited (nothing pending when no chest cells exist). */
  entityIconsBaked(): boolean {
    return this.chestIconsDone;
  }

  /**
   * Composites the 3D chest-family icons over their atlas cells. Called from Game's world
   * render callback with the entity environment live (the icon bake runs through the entity
   * program); retried until the entity textures have loaded, then marks itself done.
   */
  bakeEntityIconOverlays(renderer: EntityIconRenderer): void {
    if (this.chestIconsDone) return;
    if (!this.canvas || this.chestCells.length === 0) {
      this.chestIconsDone = true;
      return;
    }
    // Same camera as the block icons: gui yaw 225, pitch 30, ortho half-width 0.8.
    const proj = ortho(-0.8, 0.8, -0.8, 0.8, -8, 8);
    const pitch = (30 * Math.PI) / 180;
    const vp = mat4Mul(proj, isoView((225 * Math.PI) / 180, pitch), new Float32Array(16));
    const size = this.cellSize;
    const ctx = this.canvas.getContext('2d')!;
    let all = true;
    for (const cell of this.chestCells) {
      const index = this.cellOf[cell.itemId];
      if (index < 0) continue;
      const stub = makeChestStub({
        x: 0, y: 0, z: 0, facing: 'south', half: 'single', material: cell.material,
        level: { getSkyLight: () => 15, getBlockLight: () => 15 },
      });
      const baked = renderer.renderEntityIcon(stub, vp, { x: 0.5, y: 0.5, z: 3 }, size);
      if (!baked) {
        all = false; // chest texture not loaded yet: retry on a later frame
        continue;
      }
      const cx = (index % this.atlasCols) * size;
      const cy = Math.floor(index / this.atlasCols) * size;
      ctx.clearRect(cx, cy, size, size);
      ctx.drawImage(baked, cx, cy);
    }
    if (!all) return;
    // Re-snapshot the atlas into an ImageBitmap (same pattern as build()).
    void createImageBitmap(this.canvas).then((bmp) => {
      if (!this.canvas) { bmp.close(); return; }
      this.bitmap?.close();
      this.bitmap = bmp;
    }).catch(() => undefined);
    this.iconCache.clear();
    this.chestIconsDone = true;
  }

  private drawModel(
    modelIndex: number, vao: WebGLVertexArrayObject, vbo: WebGLBuffer, ibo: WebGLBuffer,
    verts: Uint8Array, dv: DataView, indices: Uint32Array, frontLight: boolean,
    tint: number,
  ): void {
    const gl = this.gl;
    const model = this.models.getModel(modelIndex);
    if (!model.quads.length) return;
    // Re-bind the block array: a flat icon drawn just before this leaves the item array on unit 0.
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.textures.block.texture);
    const buffer = new Uint8Array(model.quads.length * 4 * 24);
    const bdv = new DataView(buffer.buffer);
    const indexBuffer = new Uint32Array(model.quads.length * 6);
    let vi = 0;
    let ii = 0;
    for (const quad of model.quads) {
      const shade = frontLight ? 1 : faceShade(quad.dir);
      for (let v = 0; v < 4; v++) {
        const o = vi * 24;
        bdv.setFloat32(o, quad.p[v * 3], true);
        bdv.setFloat32(o + 4, quad.p[v * 3 + 1], true);
        bdv.setFloat32(o + 8, quad.p[v * 3 + 2], true);
        bdv.setUint16(o + 12, Math.round((quad.uv[v * 2] / 16) * 4096), true);
        bdv.setUint16(o + 14, Math.round((quad.uv[v * 2 + 1] / 16) * 4096), true);
        bdv.setUint16(o + 16, quad.tex, true);
        bdv.setUint8(o + 18, 15);
        bdv.setUint8(o + 19, 15);
        // tintIndex >= 0 uses the default grass/foliage colour, exactly like vanilla's
        // ItemBlockRenderTypes path with a null biome (grass_block tops were white before).
        const tr = quad.tint >= 0 ? (tint >> 16) & 255 : 255;
        const tg = quad.tint >= 0 ? (tint >> 8) & 255 : 255;
        const tb = quad.tint >= 0 ? tint & 255 : 255;
        bdv.setUint8(o + 20, Math.round(shade * tr));
        bdv.setUint8(o + 21, Math.round(shade * tg));
        bdv.setUint8(o + 22, Math.round(shade * tb));
        bdv.setUint8(o + 23, 255);
        vi++;
      }
      const base = (ii / 6) * 4;
      indexBuffer[ii++] = base;
      indexBuffer[ii++] = base + 1;
      indexBuffer[ii++] = base + 2;
      indexBuffer[ii++] = base;
      indexBuffer[ii++] = base + 2;
      indexBuffer[ii++] = base + 3;
    }
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, buffer, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indexBuffer, gl.DYNAMIC_DRAW);
    gl.drawElements(gl.TRIANGLES, ii, gl.UNSIGNED_INT, 0);
  }

  private drawFlat(
    entry: ItemModelEntry, vao: WebGLVertexArrayObject, vbo: WebGLBuffer, ibo: WebGLBuffer,
    verts: Uint8Array, dv: DataView, indices: Uint32Array,
  ): void {
    const gl = this.gl;
    const layerInfo = entry.layers![0];
    const isItemArray = (layerInfo.array ?? 'item') === 'item';
    const layer = isItemArray ? this.textures.itemLayer.get(layerInfo.texture) : this.textures.blockLayer.get(layerInfo.texture);
    if (layer === undefined) return;

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, isItemArray ? this.textures.item.texture : this.textures.block.texture);

    // A generated item model spans 0..1 in model space and faces +Z; centred on the origin and
    // paired with flatVp it covers the whole CELL, exactly like a 16x16 GUI blit of the slot.
    const quad = [
      [-0.5, 0.5, 0, 0], [0.5, 0.5, 1, 0], [0.5, -0.5, 1, 1], [-0.5, -0.5, 0, 1],
    ];
    // items/*.json tint of the layer (short_grass, fern, vine, lily_pad ...): baked ARGB, -1/undefined = white
    const tintArgb = layerInfo.tint !== undefined && layerInfo.tint !== -1 ? layerInfo.tint | 0 : 0xffffffff | 0;
    const tr = (tintArgb >> 16) & 255, tg = (tintArgb >> 8) & 255, tb = tintArgb & 255;
    const buffer = new Uint8Array(4 * 24);
    const bdv = new DataView(buffer.buffer);
    quad.forEach(([x, y, u, v], i) => {
      const o = i * 24;
      bdv.setFloat32(o, x, true);
      bdv.setFloat32(o + 4, y, true);
      bdv.setFloat32(o + 8, 0, true);
      bdv.setUint16(o + 12, Math.round(u * 4096), true);
      bdv.setUint16(o + 14, Math.round(v * 4096), true);
      bdv.setUint16(o + 16, layer, true);
      bdv.setUint8(o + 18, 15);
      bdv.setUint8(o + 19, 15);
      bdv.setUint8(o + 20, tr);
      bdv.setUint8(o + 21, tg);
      bdv.setUint8(o + 22, tb);
      bdv.setUint8(o + 23, 255);
    });
    const idx = new Uint32Array([0, 1, 2, 0, 2, 3]);

    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, buffer, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.DYNAMIC_DRAW);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_INT, 0);
    gl.enable(gl.CULL_FACE);
  }

  private drawSpecial(
    entry: ItemModelEntry, vao: WebGLVertexArrayObject, vbo: WebGLBuffer, ibo: WebGLBuffer,
    verts: Uint8Array, dv: DataView, indices: Uint32Array,
  ): void {
    const textures: Record<string, string> = {
      chest: 'entity/chest/normal',
      shulker_box: 'entity/shulker/shulker',
      banner: 'entity/banner/banner_base',
      shield: 'entity/shield/shield_base',
      conduit: 'entity/conduit/base',
    };
    const tex = entry.special ? textures[entry.special] : undefined;
    if (tex) {
      this.drawFlat({ ...entry, layers: [{ texture: tex, array: 'block' }] }, vao, vbo, ibo, verts, dv, indices);
    }
  }

  /** Draws an item icon at GUI (logical) pixel coordinates; 1:1 with the baked physical texels. */
  draw(ctx: CanvasRenderingContext2D, itemId: number, x: number, y: number, size: number): void {
    const src = this.bitmap ?? this.canvas;
    if (!src || itemId < 0 || itemId >= this.cellOf.length) return;
    const cell = this.cellOf[itemId];
    if (cell < 0) return;
    const t0 = performance.now();
    const CELL = this.cellSize;
    const columns = this.atlasCols;
    const cx = (cell % columns) * CELL;
    const cy = Math.floor(cell / columns) * CELL;
    if (this.bitmap) {
      ctx.drawImage(src, cx, cy, CELL, CELL, x, y, size, size);
    } else {
      // createImageBitmap failed or has not resolved yet. Drawing straight from the 3200 px atlas
      // makes every icon a full-atlas software upload (90 ms for 9 hotbar slots). Extract the cell
      // once into a tiny canvas and blit from that instead.
      let icon = this.iconCache.get(itemId);
      if (!icon && this.canvas) {
        icon = document.createElement('canvas');
        icon.width = CELL;
        icon.height = CELL;
        const c = icon.getContext('2d')!;
        c.drawImage(this.canvas, cx, cy, CELL, CELL, 0, 0, CELL, CELL);
        // Bound the cache: the visual inventory is far smaller than the item table, but a player
        // browsing every creative tab must not pin one canvas per item forever.
        if (this.iconCache.size >= 512) this.iconCache.clear();
        this.iconCache.set(itemId, icon);
      }
      if (icon) ctx.drawImage(icon, 0, 0, CELL, CELL, x, y, size, size);
    }
    this.drawStats.ms += performance.now() - t0;
    this.drawStats.n++;
  }

  /** True when the item has a rendered icon. */
  hasIcon(itemId: number): boolean {
    return itemId >= 0 && itemId < this.cellOf.length && this.cellOf[itemId] >= 0;
  }

  // ------------------------------------------------------------------ foil

  /** Lazy-loaded glint texture (textures/misc/enchanted_glint_item.png, 128x128, blur). */
  private glintImage: HTMLImageElement | null = null;
  private glintLoadStarted = false;
  private static scratch: HTMLCanvasElement | null = null;

  private ensureGlint(): HTMLImageElement | null {
    if (this.glintLoadStarted) return this.glintImage;
    this.glintLoadStarted = true;
    const img = new Image();
    img.onload = () => { this.glintImage = img; };
    img.src = '/mc/textures/misc/enchanted_glint_item.png';
    return null;
  }

  /**
   * Draws the enchanted foil (ItemRenderer.getFoilBuffer -> RenderType.glintDirect): the
   * enchanted_glint_item texture scrolled over time, blended onto the icon's opaque pixels
   * only. Canvas2D approximation of the GL glint pass: the icon is composed into a
   * cell-size scratch with 'source-atop', then blitted (no main-canvas contamination).
   */
  drawFoil(ctx: CanvasRenderingContext2D, itemId: number, x: number, y: number, size: number): void {
    const glint = this.ensureGlint();
    const src = this.bitmap ?? this.canvas;
    if (!src || itemId < 0 || itemId >= this.cellOf.length) return;
    const cell = this.cellOf[itemId];
    if (cell < 0) return;
    const CELL = this.cellSize;
    const columns = this.atlasCols;
    const cx = (cell % columns) * CELL;
    const cy = Math.floor(cell / columns) * CELL;
    const scratch = (ItemIconAtlas.scratch ??= document.createElement('canvas'));
    if (scratch.width !== CELL || scratch.height !== CELL) { scratch.width = CELL; scratch.height = CELL; }
    const c = scratch.getContext('2d')!;
    c.globalCompositeOperation = 'source-over';
    c.clearRect(0, 0, CELL, CELL);
    c.drawImage(src, cx, cy, CELL, CELL, 0, 0, CELL, CELL);
    if (glint) {
      // GlintShader scrolls the texture UV over time; horizontal wrap is segmented,
      // the vertical offset clamps to the last 16px window (no out-of-bounds sampling).
      const t = (performance.now() / 1000) * 8;
      const sx = Math.floor(t % glint.width);
      const sy = Math.floor((t * 0.5) % (glint.height - 16));
      const w = glint.width - sx;
      c.globalCompositeOperation = 'source-atop';
      c.drawImage(glint, sx, sy, w, 16, 0, 0, (CELL * w) / glint.width, CELL);
      if (sx > 0) {
        c.drawImage(glint, 0, sy, sx, 16, (CELL * w) / glint.width, 0, (CELL * sx) / glint.width, CELL);
      }
      c.globalCompositeOperation = 'source-over';
    }
    ctx.drawImage(scratch, 0, 0, CELL, CELL, x, y, size, size);
  }
}

/**
 * Default tint applied when a model face declares a tintIndex (grass_block top, leaves, ...).
 * Vanilla uses GrassColor/FoliageColor#getDefaultColor for GUI icons (no biome context).
 */
function itemIconTint(name: string): number {
  if (/leaves|vine|mangrove_roots|azalea/.test(name)) return 0x48b518;
  if (/grass_block|short_grass|tall_grass|fern|potted_fern/.test(name)) return 0x91bd59;
  if (/water|bubble_column/.test(name)) return 0x3f76e4;
  if (/lily_pad/.test(name)) return 0x71c35c;
  if (/attached_melon_stem|attached_pumpkin_stem/.test(name)) return 0xe0c71c;
  if (/redstone_wire/.test(name)) return 0xff0000;
  return 0xffffff;
}

/**
 * Vanilla model parents that override display.gui.rotation (verified against the 26.2 assets):
 * block/stairs, block/*_fence_inventory and block/*_wall_inventory use [30, 135, 0];
 * fence gates use [30, 45, 0]; everything else inherits block/block [30, 225, 0].
 */
function guiYawOf(itemName: string): number {
  if (itemName.endsWith('_stairs')) return 135;
  if (itemName.endsWith('_fence_gate')) return 45;
  if (itemName.endsWith('_fence') || itemName.endsWith('_wall')) return 135;
  return 225;
}

function faceShade(dir: number): number {
  switch (dir) {
    case 0: return 0.5;
    case 1: return 1;
    case 2: case 3: return 0.8;
    default: return 0.6;
  }
}

function ortho(l: number, r: number, b: number, t: number, n: number, f: number): Float32Array {
  const out = new Float32Array(16);
  out[0] = 2 / (r - l);
  out[5] = 2 / (t - b);
  out[10] = -2 / (f - n);
  out[12] = -(r + l) / (r - l);
  out[13] = -(t + b) / (t - b);
  out[14] = -(f + n) / (f - n);
  out[15] = 1;
  return out;
}

function isoView(yaw: number, pitch: number): Float32Array {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  // R = Rx(pitch) * Ry(yaw), column-major; then translate the model centre to the origin.
  const m = new Float32Array(16);
  m[0] = cy; m[4] = 0; m[8] = sy;
  m[1] = sp * sy; m[5] = cp; m[9] = -sp * cy;
  m[2] = -cp * sy; m[6] = sp; m[10] = cp * cy;
  m[3] = 0; m[7] = 0; m[11] = 0; m[15] = 1;
  // center of a 1x1x1 block at (0.5, 0.5, 0.5)
  const cx = 0.5, cyy = 0.5, cz = 0.5;
  m[12] = -(m[0] * cx + m[4] * cyy + m[8] * cz);
  m[13] = -(m[1] * cx + m[5] * cyy + m[9] * cz);
  m[14] = -(m[2] * cx + m[6] * cyy + m[10] * cz);
  return m;
}
