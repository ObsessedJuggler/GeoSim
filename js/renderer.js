/**
 * js/renderer.js
 * Рендер карты (один раз в mapCanvas) + динамические слои погоды в blit():
 *   тени облаков (смещены на СВ) → облака → капли дождя → суточный фильтр
 *   → обозначения сторон света N/S/W/E (при включённой сетке)
 *   → флажок высшей точки (при включённой опции).
 * Порядок важен: фильтр накладывается последним, чтобы тучи темнели вместе с миром.
 *
 * Дождевые тучи — плотные и свинцово-тёмные; обычные — светлые и воздушные.
 */

window.GeoSim = window.GeoSim || {};

(function (GeoSim) {
  'use strict';

  const CELL = 8;
  const TEX_SIZE = 128;
  const TAU = Math.PI * 2;

  let canvas    = null;
  let ctx       = null;
  let mapCanvas = null;
  let mapCtx    = null;
  let lakeCanvas = null;   // отдельный динамический слой воды озера
  let lakeCtx    = null;
  let textures  = null;
  let currentWorld = null;
  let showGrid  = true;
  let showPeak  = false;
  let currentTint = null;

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t)  { return a + (b - a) * t; }

  // ---------- Процедурные текстуры ----------

  function makeTexture(drawFn) {
    const c = document.createElement('canvas');
    c.width = TEX_SIZE;
    c.height = TEX_SIZE;
    drawFn(c.getContext('2d'), TEX_SIZE);
    return c;
  }

  function drawOceanTexture(c, S) {
    const grad = c.createLinearGradient(0, 0, 0, S);
    grad.addColorStop(0, '#1c4878');
    grad.addColorStop(1, '#2a6ba0');
    c.fillStyle = grad;
    c.fillRect(0, 0, S, S);
    for (let i = 0; i < 28; i++) {
      const y = Math.random() * S, x = Math.random() * S;
      const len = 12 + Math.random() * 46;
      c.strokeStyle = `rgba(180, 220, 255, ${0.06 + Math.random() * 0.12})`;
      c.lineWidth = 1;
      c.beginPath();
      for (let k = 0; k <= len; k += 3) {
        const wy = y + Math.sin(k * 0.35) * 2;
        if (k === 0) c.moveTo(x + k, wy); else c.lineTo(x + k, wy);
      }
      c.stroke();
    }
    for (let i = 0; i < 240; i++) {
      c.fillStyle = `rgba(200, 235, 255, ${Math.random() * 0.15})`;
      c.fillRect(Math.random() * S, Math.random() * S, 1, 1);
    }
  }

  function drawShallowTexture(c, S) {
    const grad = c.createLinearGradient(0, 0, S, S);
    grad.addColorStop(0, '#6fb9b5');
    grad.addColorStop(1, '#4a9ca0');
    c.fillStyle = grad;
    c.fillRect(0, 0, S, S);
    for (let i = 0; i < 40; i++) {
      const x = Math.random() * S, y = Math.random() * S;
      const len = 8 + Math.random() * 22;
      c.strokeStyle = `rgba(220, 245, 245, ${0.10 + Math.random() * 0.15})`;
      c.lineWidth = 1;
      c.beginPath();
      for (let k = 0; k <= len; k += 3) {
        const wy = y + Math.sin(k * 0.40) * 1.5;
        if (k === 0) c.moveTo(x + k, wy); else c.lineTo(x + k, wy);
      }
      c.stroke();
    }
    for (let i = 0; i < 120; i++) {
      c.fillStyle = `rgba(230, 220, 180, ${Math.random() * 0.12})`;
      c.fillRect(Math.random() * S, Math.random() * S, 1, 1);
    }
  }

  function drawBeachTexture(c, S) {
    c.fillStyle = '#cdb878';
    c.fillRect(0, 0, S, S);
    for (let i = 0; i < 1600; i++) {
      const dark = Math.random() < 0.5;
      c.fillStyle = dark
        ? `rgba(150, 128, 82, ${0.3 + Math.random() * 0.4})`
        : `rgba(240, 226, 178, ${0.3 + Math.random() * 0.4})`;
      c.fillRect(Math.random() * S, Math.random() * S, 1, 1);
    }
  }

  function drawGrassTexture(c, S) {
    c.fillStyle = '#5c8e48';
    c.fillRect(0, 0, S, S);
    for (let i = 0; i < 600; i++) {
      const x = Math.random() * S, y = Math.random() * S;
      const h = 2 + Math.random() * 4;
      const dark = Math.random() < 0.5;
      c.strokeStyle = dark
        ? `rgba(40, 80, 36, ${0.35 + Math.random() * 0.3})`
        : `rgba(150, 210, 110, ${0.30 + Math.random() * 0.3})`;
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x + (Math.random() - 0.5) * 2, y - h);
      c.stroke();
    }
  }

  function drawForestTexture(c, S) {
    c.fillStyle = '#2e4028';
    c.fillRect(0, 0, S, S);
    for (let i = 0; i < 70; i++) {
      const x = Math.random() * S, y = Math.random() * S;
      const r = 3 + Math.random() * 5;
      const dark = Math.random() < 0.5;
      c.fillStyle = dark
        ? `rgba(20, 30, 20, ${0.5 + Math.random() * 0.3})`
        : `rgba(70, 110, 60, ${0.4 + Math.random() * 0.3})`;
      c.beginPath();
      c.arc(x, y, r, 0, TAU);
      c.fill();
      c.fillStyle = `rgba(120, 170, 90, ${0.2 + Math.random() * 0.2})`;
      c.beginPath();
      c.arc(x - r * 0.2, y - r * 0.3, r * 0.5, 0, TAU);
      c.fill();
    }
  }

  function drawRockTexture(c, S) {
    c.fillStyle = '#7a7570';
    c.fillRect(0, 0, S, S);
    for (let i = 0; i < 70; i++) {
      c.strokeStyle = `rgba(40, 36, 32, ${0.35 + Math.random() * 0.4})`;
      c.lineWidth = 0.7 + Math.random() * 0.8;
      c.beginPath();
      let x = Math.random() * S, y = Math.random() * S;
      c.moveTo(x, y);
      const steps = 3 + Math.floor(Math.random() * 4);
      for (let k = 0; k < steps; k++) {
        x += (Math.random() - 0.5) * 10;
        y += (Math.random() - 0.5) * 10;
        c.lineTo(x, y);
      }
      c.stroke();
    }
    for (let i = 0; i < 40; i++) {
      c.fillStyle = `rgba(180, 175, 168, ${0.1 + Math.random() * 0.15})`;
      c.fillRect(Math.random() * S, Math.random() * S, 3 + Math.random() * 8, 2 + Math.random() * 5);
    }
  }

  function buildTextures() {
    return {
      ocean:   makeTexture(drawOceanTexture),
      shallow: makeTexture(drawShallowTexture),
      beach:   makeTexture(drawBeachTexture),
      grass:   makeTexture(drawGrassTexture),
      forest:  makeTexture(drawForestTexture),
      rock:    makeTexture(drawRockTexture)
    };
  }

  // ---------- Статичный рендер карты ----------

  function renderMap(world) {
    const W = world.width, H = world.height;
    const pxW = W * CELL, pxH = H * CELL;

    if (!mapCanvas) {
      mapCanvas = document.createElement('canvas');
      mapCtx = mapCanvas.getContext('2d');
    }
    if (mapCanvas.width !== pxW || mapCanvas.height !== pxH) {
      mapCanvas.width = pxW;
      mapCanvas.height = pxH;
    }

    const ctx = mapCtx;
    ctx.clearRect(0, 0, pxW, pxH);

    const texArr = [
      textures.ocean, textures.shallow, textures.beach,
      textures.grass, textures.forest, textures.rock
    ];
    const TS = TEX_SIZE;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const tex = texArr[world.biome[i]];
        const sx = (x * CELL) % TS;
        const sy = (y * CELL) % TS;
        ctx.drawImage(tex, sx, sy, CELL, CELL, x * CELL, y * CELL, CELL, CELL);
      }
    }

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const l = world.elevation[y * W + Math.max(0, x - 1)];
        const r = world.elevation[y * W + Math.min(W - 1, x + 1)];
        const t = world.elevation[Math.max(0, y - 1) * W + x];
        const b = world.elevation[Math.min(H - 1, y + 1) * W + x];
        // Свет с ЮЗ: освещены западные и южные склоны, тени — на СВ
        let shade = 1 + ((r - l) - (b - t)) * 4.5;
        shade = clamp(shade, 0.6, 1.5);
        if (shade < 1) {
          ctx.fillStyle = `rgba(0, 0, 0, ${(1 - shade) * 0.55})`;
          ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
        } else if (shade > 1) {
          ctx.fillStyle = `rgba(255, 245, 225, ${(shade - 1) * 0.45})`;
          ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
        }
      }
    }

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const biome = world.biome[i];
        const elev = world.elevation[i];

        if (biome === 0) {
          const depth = clamp(1 - elev / 0.22, 0, 1);
          if (depth > 0.5) {
            const a = (depth - 0.5) * 1.1;
            ctx.fillStyle = `rgba(2, 15, 45, ${a})`;
          } else {
            const a = (0.5 - depth) * 0.7;
            ctx.fillStyle = `rgba(140, 220, 235, ${a})`;
          }
          ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
        } else if (biome === 1) {
          const t = clamp((elev - 0.22) / 0.08, 0, 1);
          ctx.fillStyle = `rgba(180, 240, 235, ${t * 0.15})`;
          ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
        } else if (biome === 5) {
          const h = clamp((elev - 0.72) / 0.28, 0, 1);
          const a = 0.10 + 0.25 * h;
          ctx.fillStyle = `rgba(30, 25, 20, ${a})`;
          ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
        }
      }
    }

    // Изолинии рельефа под водой не рисуем; вода заливается отдельным слоем.
    if (showGrid) drawContours(ctx, world);
    // Озеро — ОТДЕЛЬНЫЙ динамический слой (lakeCanvas), не часть рельефа.
    // Сетка рисуется поверх всего в blit(), как и на суше.
  }

  // ---------- Вода горного озера ----------

  // Цвета воды горного озера: мелководье → глубина.
  const LAKE_SHALLOW = { r: 104, g: 184, b: 176 };
  const LAKE_DEEP    = { r: 28,  g: 86,  b: 116 };
  const LAKE_SHORE   = 'rgba(216, 242, 234, 0.55)';  // светлая линия берега
  const LAKE_GLINT   = 'rgba(228, 248, 255, 0.22)';  // тихая поблёска воды

  /**
   * Заливает водой СЕЙЧАС мокрые клетки горного озера (живое озеро).
   * Статичная чаша (world.lakeBasin/lakeDepth) отделена от текущей воды:
   *   waterLevel — текущий уровень воды (raw); по умолчанию — из GeoSim.Simulation,
   *                иначе статичный world.lakeLevel;
   *   waterCells — текущие мокрые клетки `{x, y, index}`; по умолчанию считаются
   *                из waterLevel (дно строго ниже уровня).
   * Глубина = waterLevel − дно; цвет от бирюзового на мелководье до тёмно-синего
   * на глубине; светлая линия по берегу ВОДЫ (берег меняется во времени).
   * Отдельный слой, не биом. Сухая клетка чаши (берег) не заливается.
   */
  function drawLake(ctx, world, waterLevel, waterCells) {
    const W = world.width, H = world.height;
    const basin = world.lakeBasin;
    const elev = world.elevation;
    if (!basin || !elev || basin.length !== W * H) return;

    const level = (typeof waterLevel === 'number' && isFinite(waterLevel))
      ? waterLevel
      : currentLakeWaterLevel(world);

    // Текущие мокрые клетки.
    let cells = waterCells;
    if (!cells) {
      cells = (GeoSim.Lake && typeof GeoSim.Lake.waterCellsAtLevel === 'function')
        ? GeoSim.Lake.waterCellsAtLevel(world, level)
        : [];
    }
    if (cells.length === 0) return;

    // Множество мокрых клеток для береговой линии (край воды, не край чаши).
    const wetSet = new Set();
    for (let k = 0; k < cells.length; k++) wetSet.add(cells[k].index);

    function isWater(x, y) {
      if (x < 0 || y < 0 || x >= W || y >= H) return false;
      return wetSet.has(y * W + x);
    }

    // Нормировка глубины для цвета: самая глубокая мокрая клетка сейчас.
    let maxDepth = 0;
    for (let k = 0; k < cells.length; k++) {
      const d = level - elev[cells[k].index];
      if (d > maxDepth) maxDepth = d;
    }
    if (maxDepth <= 0) maxDepth = 1;

    ctx.save();

    // 1. Заливка воды с градиентом глубины.
    for (let k = 0; k < cells.length; k++) {
      const cell = cells[k];
      const x = cell.x, y = cell.y, i = cell.index;

      const d = clamp((level - elev[i]) / maxDepth, 0, 1);
      const t = d * d * (3 - 2 * d);   // smoothstep: мягче цветовой переход
      const r = Math.round(lerp(LAKE_SHALLOW.r, LAKE_DEEP.r, t));
      const g = Math.round(lerp(LAKE_SHALLOW.g, LAKE_DEEP.g, t));
      const b = Math.round(lerp(LAKE_SHALLOW.b, LAKE_DEEP.b, t));
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
      ctx.fillRect(x * CELL, y * CELL, CELL, CELL);

      // Тихая поблёска воды, детерминированная по клетке (не анимация).
      const hash = (x * 374761393 + y * 668265263) % 101;
      if (hash < 7 && t < 0.85) {
        ctx.fillStyle = LAKE_GLINT;
        ctx.fillRect(x * CELL + 2, y * CELL + 2, 2, 1);
      }
    }

    // 2. Светлая линия берега по краям воды.
    ctx.strokeStyle = LAKE_SHORE;
    ctx.lineWidth = 1;
    for (let k = 0; k < cells.length; k++) {
      const x = cells[k].x, y = cells[k].y;
      const px = x * CELL, py = y * CELL;
      ctx.beginPath();
      if (!isWater(x - 1, y)) { ctx.moveTo(px + 0.5, py); ctx.lineTo(px + 0.5, py + CELL); }
      if (!isWater(x + 1, y)) { ctx.moveTo(px + CELL - 0.5, py); ctx.lineTo(px + CELL - 0.5, py + CELL); }
      if (!isWater(x, y - 1)) { ctx.moveTo(px, py + 0.5); ctx.lineTo(px + CELL, py + 0.5); }
      if (!isWater(x, y + 1)) { ctx.moveTo(px, py + CELL - 0.5); ctx.lineTo(px + CELL, py + CELL - 0.5); }
      ctx.stroke();
    }

    ctx.restore();
  }

  /** Перерисовать слой воды озера по текущему уровню (мокрые клетки меняются). */
  function renderLakeLayer() {
    if (!lakeCtx || !lakeCanvas || !currentWorld) return;
    const w = lakeCanvas.width, h = lakeCanvas.height;
    lakeCtx.clearRect(0, 0, w, h);
    const level = currentLakeWaterLevel(currentWorld);
    const cells = (GeoSim.Lake && typeof GeoSim.Lake.waterCellsAtLevel === 'function')
      ? GeoSim.Lake.waterCellsAtLevel(currentWorld, level)
      : null;
    drawLake(lakeCtx, currentWorld, level, cells);
  }

  /** Текущий уровень воды озера: из Simulation, иначе статичный world.lakeLevel. */
  function currentLakeWaterLevel(world) {
    if (GeoSim.Simulation && typeof GeoSim.Simulation.getLakeWaterLevel === 'function') {
      const v = GeoSim.Simulation.getLakeWaterLevel();
      if (typeof v === 'number' && isFinite(v)) return v;
    }
    return (world && typeof world.lakeLevel === 'number') ? world.lakeLevel : 0;
  }

  function drawRiver(ctx, world) {
    const river = world && world.river;
    if (!river || !Array.isArray(river.path) || river.path.length === 0) return;
    const sim = GeoSim.Simulation;
    const strength = (sim && typeof sim.getRiverVisualStrength === 'function')
      ? sim.getRiverVisualStrength()
      : 0;
    const s = clamp(strength, 0, 1);
    const pts = [];
    if (river.source) pts.push(river.source);
    for (let i = 0; i < river.path.length; i++) pts.push(river.path[i]);
    if (pts.length < 2) return;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Русло видно всегда: тёмная ложбина.
    ctx.strokeStyle = `rgba(55, 78, 88, ${0.22 + 0.10 * (1 - s)})`;
    ctx.lineWidth = 1.8 + 1.2 * s;
    ctx.beginPath();
    ctx.moveTo(pts[0].x * CELL + CELL / 2, pts[0].y * CELL + CELL / 2);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x * CELL + CELL / 2, pts[i].y * CELL + CELL / 2);
    }
    ctx.stroke();

    // Вода: цвет и ширина зависят от стока.
    const waterA = 0.20 + 0.65 * s;
    const rCol = Math.round(lerp(90, 52, s));
    const gCol = Math.round(lerp(140, 156, s));
    const bCol = Math.round(lerp(150, 210, s));
    ctx.strokeStyle = `rgba(${rCol}, ${gCol}, ${bCol}, ${waterA})`;
    ctx.lineWidth = 0.8 + 2.8 * s;
    ctx.beginPath();
    ctx.moveTo(pts[0].x * CELL + CELL / 2, pts[0].y * CELL + CELL / 2);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x * CELL + CELL / 2, pts[i].y * CELL + CELL / 2);
    }
    ctx.stroke();

    // Светлая сердцевина при активном стоке.
    if (s > 0.05) {
      ctx.strokeStyle = `rgba(185, 235, 255, ${0.10 + 0.35 * s})`;
      ctx.lineWidth = 0.6 + 1.2 * s;
      ctx.beginPath();
      ctx.moveTo(pts[0].x * CELL + CELL / 2, pts[0].y * CELL + CELL / 2);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x * CELL + CELL / 2, pts[i].y * CELL + CELL / 2);
      }
      ctx.stroke();
    }

    ctx.restore();
  }

  function drawSprings(ctx, world) {
    const springs = world && world.springs;
    if (!springs || !springs.length) return;
    const sim = GeoSim.Simulation;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let i = 0; i < springs.length; i++) {
      const s = springs[i];
      if (s.kind !== 'land') continue; // озёрный ключ под водой, не рисуем
      const flow = (sim && typeof sim.getSpringFlowRate === 'function') ? sim.getSpringFlowRate(s.id) : (s.baseFlow || 0);
      const active = flow > 0.00001;
      const alpha = active ? 0.85 : 0.25;

      // Ручеёк: линия вниз по склону.
      const path = s.path || [];
      if (path.length > 0) {
        ctx.strokeStyle = `rgba(90, 185, 230, ${alpha})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(s.x * CELL + CELL / 2, s.y * CELL + CELL / 2);
        for (let p = 0; p < path.length; p++) {
          const pt = path[p];
          ctx.lineTo(pt.x * CELL + CELL / 2, pt.y * CELL + CELL / 2);
        }
        ctx.stroke();

        // Тонкая светлая сердцевина для читаемости.
        ctx.strokeStyle = `rgba(185, 235, 255, ${active ? 0.55 : 0.15})`;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(s.x * CELL + CELL / 2, s.y * CELL + CELL / 2);
        for (let p = 0; p < path.length; p++) {
          const pt = path[p];
          ctx.lineTo(pt.x * CELL + CELL / 2, pt.y * CELL + CELL / 2);
        }
        ctx.stroke();
      }

      // Источник: маленькая голубая метка.
      const cx = s.x * CELL + CELL / 2;
      const cy = s.y * CELL + CELL / 2;
      ctx.fillStyle = `rgba(140, 225, 255, ${active ? 0.95 : 0.35})`;
      ctx.beginPath();
      ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(230, 250, 255, ${active ? 0.9 : 0.3})`;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    ctx.restore();
  }

  function drawContours(ctx, world) {
    const W = world.width, H = world.height;
    const step = 0.05;
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
    ctx.lineWidth = 1;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const e  = world.elevation[y * W + x];
        const ex = world.elevation[y * W + Math.min(W - 1, x + 1)];
        const ey = world.elevation[Math.min(H - 1, y + 1) * W + x];
        if (Math.floor(e / step) !== Math.floor(ex / step)) {
          ctx.beginPath();
          ctx.moveTo((x + 1) * CELL + 0.5, y * CELL);
          ctx.lineTo((x + 1) * CELL + 0.5, (y + 1) * CELL);
          ctx.stroke();
        }
        if (Math.floor(e / step) !== Math.floor(ey / step)) {
          ctx.beginPath();
          ctx.moveTo(x * CELL, (y + 1) * CELL + 0.5);
          ctx.lineTo((x + 1) * CELL, (y + 1) * CELL + 0.5);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  function drawGrid(ctx, world) {
    const W = world.width, H = world.height;
    const pxW = W * CELL, pxH = H * CELL;
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= W; x++) {
      ctx.beginPath();
      ctx.moveTo(x * CELL + 0.5, 0);
      ctx.lineTo(x * CELL + 0.5, pxH);
      ctx.stroke();
    }
    for (let y = 0; y <= H; y++) {
      ctx.beginPath();
      ctx.moveTo(0, y * CELL + 0.5);
      ctx.lineTo(pxW, y * CELL + 0.5);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    for (let x = 0; x <= W; x += 10) {
      ctx.beginPath();
      ctx.moveTo(x * CELL + 0.5, 0);
      ctx.lineTo(x * CELL + 0.5, pxH);
      ctx.stroke();
    }
    for (let y = 0; y <= H; y += 10) {
      ctx.beginPath();
      ctx.moveTo(0, y * CELL + 0.5);
      ctx.lineTo(pxW, y * CELL + 0.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * Обозначения сторон света по центру каждой стороны карты:
   * N — сверху, S — снизу, W — слева, E — справа.
   * Буквы золотые с металлическим градиентом и тёмным контуром (как на компасе).
   * Рисуются поверх погоды и суточного фильтра, но только при включённой сетке.
   */
  function drawCardinals() {
    if (!ctx || !canvas) return;
    const size = canvas.width;
    const font = Math.round(size * 0.03);
    const pad = Math.round(size * 0.022) + Math.round(font / 2);
    const cx = size / 2;
    const cy = size / 2;
    const half = font * 0.65;

    ctx.save();
    ctx.font = '600 ' + font + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Ubuntu, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, Math.round(font * 0.07));
    ctx.strokeStyle = 'rgba(58, 40, 10, 0.75)';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = Math.max(2, Math.round(size * 0.007));

    function drawLetter(text, x, y) {
      // Светлый блик сверху → золото → тёмная бронза снизу: эффект металла.
      const grad = ctx.createLinearGradient(0, y - half, 0, y + half);
      grad.addColorStop(0.00, '#fff4c2');
      grad.addColorStop(0.28, '#f2d878');
      grad.addColorStop(0.50, '#d4af37');
      grad.addColorStop(0.62, '#b8860b');
      grad.addColorStop(0.84, '#8a6216');
      grad.addColorStop(1.00, '#6b4a0e');
      ctx.strokeText(text, x, y);
      ctx.fillStyle = grad;
      ctx.fillText(text, x, y);
    }

    drawLetter('N', cx, pad);
    drawLetter('S', cx, size - pad);
    drawLetter('W', pad, cy);
    drawLetter('E', size - pad, cy);
    ctx.restore();
  }

  /**
   * Флажок на самой высокой точке рельефа (по world.peak).
   * Красная ткань на деревянном древке и подпись с высотой в метрах.
   * Рисуется поверх погоды и суточного затемнения, чтобы метка всегда читалась.
   */
  function drawPeakFlag() {
    if (!ctx || !canvas || !currentWorld || !currentWorld.peak) return;
    const peak = currentWorld.peak;
    const scale = canvas.width / currentWorld.width;

    const poleH = Math.max(18, Math.round(scale * 3.0));
    const poleW = Math.max(2, Math.round(scale * 0.30));
    const flagW = Math.round(poleH * 0.85);
    const flagH = Math.round(poleH * 0.48);
    const flagGap = Math.max(1, Math.round(poleH * 0.08));
    const font = Math.max(10, Math.round(scale * 1.6));

    const x = Math.round((peak.x + 0.5) * scale);
    const y = Math.round((peak.y + 0.5) * scale);
    const topY = y - poleH;

    // Если у правого края карты — разворачиваем флажок влево.
    const dir = (x + poleW / 2 + flagW + font * 4 > canvas.width - 4) ? -1 : 1;
    const poleRight = x + dir * poleW / 2;
    const tipX = poleRight + dir * flagW;
    const ctrlX = poleRight + dir * flagW * 0.62;

    const fabricTop = topY + flagGap;
    const fabricBottom = fabricTop + flagH;

    ctx.save();

    // Тень под древком на земле.
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.beginPath();
    ctx.ellipse(x, y + 1, poleW * 1.4, poleW * 0.8, 0, 0, TAU);
    ctx.fill();

    // Деревянное древко.
    const poleGrad = ctx.createLinearGradient(x - poleW / 2, 0, x + poleW / 2, 0);
    poleGrad.addColorStop(0, '#b07a42');
    poleGrad.addColorStop(0.55, '#7d5027');
    poleGrad.addColorStop(1, '#543216');
    ctx.fillStyle = poleGrad;
    ctx.strokeStyle = 'rgba(42, 24, 10, 0.9)';
    ctx.lineWidth = Math.max(1, Math.round(scale * 0.10));
    ctx.beginPath();
    ctx.rect(x - poleW / 2, topY, poleW, poleH);
    ctx.fill();
    ctx.stroke();

    // Красная ткань с лёгкой волной по правому краю.
    const fabricGrad = ctx.createLinearGradient(poleRight, 0, tipX, 0);
    fabricGrad.addColorStop(0, '#dc4b3c');
    fabricGrad.addColorStop(0.55, '#c03227');
    fabricGrad.addColorStop(1, '#8f241c');
    ctx.fillStyle = fabricGrad;
    ctx.strokeStyle = 'rgba(62, 12, 8, 0.9)';
    ctx.lineWidth = Math.max(1, Math.round(scale * 0.10));
    ctx.beginPath();
    ctx.moveTo(poleRight, fabricTop);
    ctx.lineTo(tipX, fabricTop + flagH * 0.06);
    ctx.quadraticCurveTo(ctrlX, fabricTop + flagH * 0.5,
                         tipX, fabricBottom - flagH * 0.06);
    ctx.lineTo(poleRight, fabricBottom);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Подпись с высотой: рядом с флажком, с тёмным контуром.
    const labelX = tipX + dir * Math.max(4, Math.round(scale * 0.6));
    const labelY = fabricTop + flagH / 2;
    ctx.font = '600 ' + font + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Ubuntu, sans-serif';
    ctx.textAlign = dir > 0 ? 'left' : 'right';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(2, Math.round(font * 0.22));
    ctx.strokeStyle = 'rgba(20, 14, 10, 0.82)';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
    ctx.shadowBlur = Math.max(2, Math.round(scale * 0.7));
    const label = currentWorld.getElevationMeters(peak.x, peak.y) + ' м';
    ctx.strokeText(label, labelX, labelY);
    ctx.fillStyle = '#f3e3c3';
    ctx.fillText(label, labelX, labelY);

    ctx.restore();
  }

  // ---------- Динамические слои погоды ----------

  function getWeatherData() {
    if (!currentWorld || !GeoSim.Simulation) return null;
    const clouds = GeoSim.Simulation.getClouds ? GeoSim.Simulation.getClouds() : null;
    const drops  = GeoSim.Simulation.getRaindrops ? GeoSim.Simulation.getRaindrops() : null;
    if (!clouds) return null;
    const scale = canvas.width / currentWorld.width;
    return { scale: scale, clouds: clouds, raindrops: drops || [] };
  }

  function drawCloudShadows(g, scale) {
    ctx.save();
    ctx.fillStyle = 'rgba(15, 20, 30, 0.22)';
    for (let i = 0; i < g.clouds.length; i++) {
      const c = g.clouds[i];
      const cx = c.x * scale + c.radius * scale * 0.65;
      const cy = c.y * scale - c.radius * scale * 0.75;
      const r  = c.radius * scale * 0.9;
      const alpha = c.alpha * 0.22;
      if (alpha < 0.02) continue;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.ellipse(cx, cy, r, r * 0.8, 0, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  /**
   * Объёмные облака из перекрывающихся пушистых кругов.
   *   — дождевые: плотные свинцово-графитовые ~rgb(30, 34, 42), alpha ~0.9;
   *   — обычные: светлые и воздушные, alpha ~0.5, с ярким бликом.
   */
  function drawClouds(g, scale) {
    for (let i = 0; i < g.clouds.length; i++) {
      const c = g.clouds[i];
      const m = c.maxMoisture > 0 ? (c.moisture / c.maxMoisture) : 0;

      const cx = c.x * scale;
      const cy = c.y * scale;
      const R  = c.radius * scale;

      let r0, g0, b0, baseAlpha, hlColor, hlAlpha;

      if (c.raining) {
        // Грозовое: плотное, свинцово-тёмное
        r0 = 30; g0 = 34; b0 = 42;
        baseAlpha = clamp(c.alpha * 0.90, 0, 0.96);
        hlColor   = 'rgb(70, 78, 90)';
        hlAlpha   = baseAlpha * 0.20;
      } else {
        // Лёгкое: светлое, воздушное; пустеющее — чуть темнее/плотнее
        const empty = 1 - m; // 0 при полном, 1 при пустом
        r0 = Math.round(215 - empty * 35); // 215..180
        g0 = Math.round(220 - empty * 35); // 220..185
        b0 = Math.round(230 - empty * 35); // 230..195
        baseAlpha = clamp(c.alpha * (0.48 + 0.12 * m), 0, 0.75);
        hlColor   = 'rgb(250, 252, 255)';
        hlAlpha   = baseAlpha * 0.40;
      }

      ctx.save();
      ctx.globalAlpha = baseAlpha;
      ctx.fillStyle = 'rgb(' + r0 + ',' + g0 + ',' + b0 + ')';

      // Пять перекрывающихся кругов — один путь, один fill()
      ctx.beginPath();
      ctx.arc(cx,            cy,            R * 0.90, 0, TAU);
      ctx.arc(cx - R * 0.70, cy + R * 0.15, R * 0.70, 0, TAU);
      ctx.arc(cx + R * 0.70, cy + R * 0.15, R * 0.70, 0, TAU);
      ctx.arc(cx - R * 0.35, cy - R * 0.55, R * 0.65, 0, TAU);
      ctx.arc(cx + R * 0.35, cy - R * 0.55, R * 0.65, 0, TAU);
      ctx.fill();

      // Блик с юго-запада (для лёгких — яркий, для грозовых — еле заметный)
      if (hlAlpha > 0.03) {
        ctx.globalAlpha = hlAlpha;
        ctx.fillStyle = hlColor;
        ctx.beginPath();
        ctx.arc(cx - R * 0.35, cy + R * 0.55, R * 0.45, 0, TAU);
        ctx.arc(cx + R * 0.30, cy + R * 0.60, R * 0.35, 0, TAU);
        ctx.fill();
      }

      ctx.restore();
    }
  }

  function drawRaindrops(g, scale) {
    if (!g.raindrops.length) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(140, 170, 210, 0.55)';
    ctx.lineWidth = 1;
    for (let i = 0; i < g.raindrops.length; i++) {
      const d = g.raindrops[i];
      const px = d.x * scale;
      const py = d.y * scale;
      const v  = Math.sqrt(d.vx * d.vx + d.vy * d.vy) || 1;
      const len = d.len * scale;
      const tx = px - (d.vx / v) * len;
      const ty = py - (d.vy / v) * len;
      ctx.globalAlpha = d.alpha;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(tx, ty);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---------- Луна ----------

  function drawMoon(canvasEl, phase) {
    if (!canvasEl) return;
    const mctx = canvasEl.getContext('2d');
    const w = canvasEl.width, h = canvasEl.height;
    const cx = w / 2, cy = h / 2;
    const R = Math.min(w, h) * 0.42;

    mctx.clearRect(0, 0, w, h);
    mctx.fillStyle = '#000';
    mctx.fillRect(0, 0, w, h);

    mctx.fillStyle = '#050505';
    mctx.beginPath();
    mctx.arc(cx, cy, R, 0, TAU);
    mctx.fill();

    const angle = phase * TAU;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const illumination = (1 - cosA) / 2;

    if (illumination > 0.005) {
      mctx.fillStyle = '#f0d860';
      mctx.beginPath();
      const HPI = Math.PI / 2;

      if (sinA >= 0) {
        if (cosA >= 0) {
          mctx.arc(cx, cy, R, -HPI, HPI, false);
          mctx.ellipse(cx, cy, R * cosA, R, 0, HPI, -HPI, true);
        } else {
          mctx.arc(cx, cy, R, -HPI, HPI, false);
          mctx.ellipse(cx, cy, -R * cosA, R, 0, HPI, 3 * HPI, false);
        }
      } else {
        if (cosA >= 0) {
          mctx.arc(cx, cy, R, -HPI, HPI, true);
          mctx.ellipse(cx, cy, R * cosA, R, 0, HPI, 3 * HPI, false);
        } else {
          mctx.arc(cx, cy, R, -HPI, HPI, true);
          mctx.ellipse(cx, cy, -R * cosA, R, 0, HPI, -HPI, true);
        }
      }
      mctx.closePath();
      mctx.fill();
    }

    mctx.strokeStyle = 'rgba(240, 216, 96, 0.28)';
    mctx.lineWidth = 0.8;
    mctx.beginPath();
    mctx.arc(cx, cy, R, 0, TAU);
    mctx.stroke();
  }

  // ---------- Публичный API ----------

  function init(canvasEl) {
    canvas = canvasEl;
    ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    textures = buildTextures();
  }

  function setWorld(world) {
    if (!textures) textures = buildTextures();
    currentWorld = world;
    // Слой воды озера — отдельный offscreen-буфер того же размера.
    const size = CELL * world.width;
    if (!lakeCanvas) lakeCanvas = document.createElement('canvas');
    lakeCanvas.width = size;
    lakeCanvas.height = CELL * world.height;
    lakeCtx = lakeCanvas.getContext('2d');
    renderMap(world);
    blit();
  }

  function setTimeTint(tint) {
    currentTint = tint;
  }

  /**
   * Карта → тени облаков → облака → дождь → суточный фильтр (сверху всего).
   */
  function blit() {
    if (!mapCanvas || !ctx || !canvas) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(mapCanvas, 0, 0, canvas.width, canvas.height);

    // Живое озеро: отдельный слой поверх рельефа, под облаками/дождём.
    renderLakeLayer();
    if (lakeCanvas) ctx.drawImage(lakeCanvas, 0, 0, canvas.width, canvas.height);

    // Река: русло видно всегда, поток меняет цвет и ширину.
    if (currentWorld && currentWorld.river && currentWorld.river.path && currentWorld.river.path.length) {
      const pxW = currentWorld.width * CELL, pxH = currentWorld.height * CELL;
      ctx.save();
      ctx.scale(canvas.width / pxW, canvas.height / pxH);
      drawRiver(ctx, currentWorld);
      ctx.restore();
    }

    // Наземные ключи и ручейки (статичные пути, активность зависит от аквифера).
    if (currentWorld && currentWorld.springs && currentWorld.springs.length) {
      const pxW = currentWorld.width * CELL, pxH = currentWorld.height * CELL;
      ctx.save();
      ctx.scale(canvas.width / pxW, canvas.height / pxH);
      drawSprings(ctx, currentWorld);
      ctx.restore();
    }

    // Сетка остаётся поверх воды, как и на суше.
    if (showGrid && currentWorld) {
      const pxW = currentWorld.width * CELL, pxH = currentWorld.height * CELL;
      ctx.save();
      ctx.scale(canvas.width / pxW, canvas.height / pxH);
      drawGrid(ctx, currentWorld);
      ctx.restore();
    }

    const weather = getWeatherData();
    if (weather) {
      drawCloudShadows(weather, weather.scale);
      drawClouds(weather, weather.scale);
      drawRaindrops(weather, weather.scale);
    }

    if (currentTint && currentTint.a > 0.005) {
      ctx.fillStyle = `rgba(${currentTint.r}, ${currentTint.g}, ${currentTint.b}, ${currentTint.a})`;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    if (showGrid) drawCardinals();
    if (showPeak) drawPeakFlag();
  }

  function setGridVisible(v) {
    showGrid = !!v;
    if (currentWorld) {
      renderMap(currentWorld);
      blit();
    }
  }

  function setPeakVisible(v) {
    showPeak = !!v;
    if (currentWorld) blit();
  }

  GeoSim.Renderer = {
    CELL,
    init,
    setWorld,
    blit,
    setTimeTint,
    setGridVisible,
    setPeakVisible,
    drawMoon,
    drawLake,
    getMapCanvas: () => mapCanvas
  };
})(window.GeoSim);
