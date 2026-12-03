/**
 * js/hydrology.js
 * Подземные воды: аквиферы (резервуары) и источники (ключи).
 * Статичная генерация от seed; текущие объёмы аквиферов живут в Simulation.
 *
 * Экспорт: window.GeoSim.Hydrology
 *
 * Модель (MVP):
 *   - Несколько аквиферов с позицией, ёмкостью и областью питания.
 *   - Каждый аквифер питает один источник.
 *   - Источник на дне озера даёт базовый приток в живое озеро.
 *   - Наземные источники дают видимые ручейки (короткий сток вниз по склону).
 *   - Дождь над сушей пополняет аквиферы (сигнал инфильтрации).
 *
 * Резервуары невидимы игроку; видимы выходы источников/ручейки.
 */
window.GeoSim = window.GeoSim || {};

(function (GeoSim) {
  'use strict';

  const BIOME_GRASS  = 3;
  const BIOME_FOREST = 4;
  const BIOME_ROCK   = 5;

  // ---------- Утилиты ----------

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  function hashSeed(seed) {
    // FNV-1a 32-bit, локальная копия для детерминированного выбора.
    let h = 2166136261 >>> 0;
    const s = String(seed) + '::hydrology';
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function mulberry32(a) {
    return function () {
      let t = a += 0x6D2B79F5;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffle(arr, rnd) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
    return arr;
  }

  function inBounds(world, x, y) {
    return x >= 0 && y >= 0 && x < world.width && y < world.height;
  }

  function idx(world, x, y) { return y * world.width + x; }

  // ---------- Генерация ----------

  function deepestBasinCell(world) {
    const basin = world.lakeBasin;
    const elev = world.elevation;
    if (!basin || !elev) return null;
    let best = -1;
    let bestElev = Infinity;
    const n = Math.min(basin.length, elev.length);
    for (let i = 0; i < n; i++) {
      if (!basin[i]) continue;
      if (elev[i] < bestElev) {
        bestElev = elev[i];
        best = i;
      }
    }
    if (best < 0) return null;
    return { x: best % world.width, y: (best / world.width) | 0, index: best, elevation: bestElev };
  }

  function pickLandSpringCells(world, rnd) {
    const W = world.width, H = world.height;
    const want = [
      { biome: BIOME_ROCK,   label: 'скала' },
      { biome: BIOME_FOREST, label: 'лес'   },
      { biome: BIOME_GRASS,  label: 'трава' }
    ];

    const candidates = { 3: [], 4: [], 5: [] };
    const margin = 4;
    for (let y = margin; y < H - margin; y++) {
      for (let x = margin; x < W - margin; x++) {
        const i = y * W + x;
        if (world.lakeBasin && world.lakeBasin[i]) continue;
        const b = world.biome[i];
        if (b !== BIOME_GRASS && b !== BIOME_FOREST && b !== BIOME_ROCK) continue;
        // Не слишком близко к океану/краю суши: избегаем пляжа и кромки.
        const e = world.elevation[i];
        if (e < 0.38) continue;
        candidates[b].push({ x: x, y: y, biome: b });
      }
    }

    const picked = [];
    const used = new Set();
    function tooClose(x, y) {
      for (let i = 0; i < picked.length; i++) {
        const dx = picked[i].x - x, dy = picked[i].y - y;
        if (dx * dx + dy * dy < 64) return true; // минимум 8 клеток между ключами
      }
      return false;
    }

    for (let w = 0; w < want.length; w++) {
      const list = candidates[want[w].biome];
      shuffle(list, rnd);
      let chosen = null;
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        const k = c.y * W + c.x;
        if (used.has(k) || tooClose(c.x, c.y)) continue;
        chosen = c;
        break;
      }
      if (chosen) {
        picked.push({ x: chosen.x, y: chosen.y, biome: chosen.biome, label: want[w].label });
        used.add(chosen.y * W + chosen.x);
      }
    }

    // Если какого-то биома не нашлось — добираем любыми подходящими сушевыми клетками.
    if (picked.length < 3) {
      const all = [].concat(candidates[3], candidates[4], candidates[5]);
      shuffle(all, rnd);
      for (let i = 0; i < all.length && picked.length < 3; i++) {
        const c = all[i];
        const k = c.y * W + c.x;
        if (used.has(k) || tooClose(c.x, c.y)) continue;
        const label = c.biome === BIOME_ROCK ? 'скала' : c.biome === BIOME_FOREST ? 'лес' : 'трава';
        picked.push({ x: c.x, y: c.y, biome: c.biome, label: label });
        used.add(k);
      }
    }

    return picked;
  }

  /**
   * Трассировка короткого ручейка вниз по склону (steepest descent).
   * Возвращает массив клеток пути, начиная со следующей после источника.
   * Останавливается на океане/озере/локальном минимуме/границе/лимите длины.
   */
  function traceDownhill(world, startX, startY, maxLen) {
    const W = world.width, H = world.height;
    const elev = world.elevation;
    const basin = world.lakeBasin;
    const sea = (world.seaLevel != null) ? world.seaLevel : 0.30;
    const path = [];
    let x = startX, y = startY;
    let prevElev = elev[y * W + x];
    const seen = new Set();
    seen.add(y * W + x);

    for (let step = 0; step < (maxLen || 12); step++) {
      let bestX = -1, bestY = -1, bestE = prevElev;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const ni = ny * W + nx;
          if (seen.has(ni)) continue;
          const e = elev[ni];
          if (e < bestE) { bestE = e; bestX = nx; bestY = ny; }
        }
      }
      if (bestX < 0) break; // локальный минимум
      const ni = bestY * W + bestX;
      path.push({ x: bestX, y: bestY, index: ni, elevation: bestE });
      seen.add(ni);
      x = bestX; y = bestY; prevElev = bestE;
      if (bestE <= sea) break;          // дошли до океана
      if (basin && basin[ni]) break;    // дошли до чаши озера
    }
    return path;
  }

  /**
   * Строит аквиферы и источники для мира.
   * @param {object} world
   * @returns {{ aquifers: Array, springs: Array }}
   */
  function build(world) {
    const rnd = mulberry32(hashSeed(world.seed));
    const aquifers = [];
    const springs = [];

    // --- Аквифер 1: горный, питает ключ на дне озера ---
    const lakeCell = deepestBasinCell(world);
    if (lakeCell) {
      const aqId = 'aq_lake';
      const spId = 'sp_lake';
      aquifers.push({
        id: aqId,
        x: lakeCell.x,
        y: lakeCell.y,
        capacity: 1.6,        // условный объём; хватает на долгую засуху, но не бесконечный
        volume: 1.6,
        rechargeRadius: 18,   // дождь по склонам вокруг горы питает резервуар
        kind: 'mountain'
      });
      springs.push({
        id: spId,
        x: lakeCell.x,
        y: lakeCell.y,
        aquiferId: aqId,
        kind: 'lake',
        biome: null,
        label: 'дно озера',
        baseFlow: 0.00055,    // объём/сек; см. баланс в Simulation
        path: []
      });
    }

    // --- Наземные ключи ---
    const landCells = pickLandSpringCells(world, rnd);
    for (let i = 0; i < landCells.length; i++) {
      const c = landCells[i];
      const aqId = 'aq_land_' + i;
      const spId = 'sp_land_' + i;
      const path = traceDownhill(world, c.x, c.y, 14);
      aquifers.push({
        id: aqId,
        x: c.x,
        y: c.y,
        capacity: 0.9,
        volume: 0.9,
        rechargeRadius: 12,
        kind: 'land'
      });
      springs.push({
        id: spId,
        x: c.x,
        y: c.y,
        aquiferId: aqId,
        kind: 'land',
        biome: c.biome,
        label: c.label,
        baseFlow: 0.00018,
        path: path
      });
    }

    return { aquifers: aquifers, springs: springs };
  }

  /** Найти источник в клетке (для инспектора). */
  function springAt(springs, x, y) {
    if (!springs) return null;
    for (let i = 0; i < springs.length; i++) {
      const s = springs[i];
      if (s.x === x && s.y === y) return s;
    }
    return null;
  }

  GeoSim.Hydrology = {
    build: build,
    springAt: springAt,
    traceDownhill: traceDownhill
  };
})(window.GeoSim);
