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

  // Расстояние (клетки), на которое наземные ключи отодвигаются от русла реки,
  // чтобы их ручейки не выглядели вторым потоком параллельно реке.
  const RIVER_LAND_BUFFER = 6;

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

  function pickLandSpringCells(world, rnd, avoidSet) {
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
        if (avoidSet && avoidSet.has(i)) continue; // не близко к руслу реки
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
        if (avoidSet && avoidSet.has(k)) continue; // не близко к руслу реки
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
   * Обход ямы/локального минимума: flood-fill по высоте до выхода.
   * Возвращает путь от текущей клетки до клетки-выхода или null.
   */
  function escapePit(world, startX, startY, globalSeen, basin, sea, W, H, elev) {
    const startIdx = startY * W + startX;
    const parent = new Map();
    const inPit = new Set();
    const pq = []; // min by elevation
    parent.set(startIdx, -1);
    inPit.add(startIdx);
    pq.push({ x: startX, y: startY, index: startIdx, e: elev[startIdx] });

    function popMin() {
      let bi = 0;
      for (let i = 1; i < pq.length; i++) {
        if (pq[i].e < pq[bi].e) bi = i;
      }
      return pq.splice(bi, 1)[0];
    }

    const maxPit = W * H;
    let steps = 0;
    while (pq.length > 0 && steps < maxPit) {
      steps++;
      const cur = popMin();
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cur.x + dx, ny = cur.y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const ni = ny * W + nx;
          if (globalSeen.has(ni) || inPit.has(ni)) continue;
          if (basin && basin[ni]) continue;
          const ne = elev[ni];
          // Выход найден: сосед ниже текущей ячейки (сток наружу) или океан.
          if (ne < cur.e || ne <= sea) {
            // Кратчайший путь от start до ni через ячейки ямы (меньше петель).
            const prev = new Map();
            prev.set(startIdx, -1);
            const q = [startIdx];
            let qi = 0;
            let found = false;
            while (qi < q.length) {
              const ck = q[qi++];
              if (ck === ni) { found = true; break; }
              const cx = ck % W, cy = (ck / W) | 0;
              for (let ddy = -1; ddy <= 1; ddy++) {
                for (let ddx = -1; ddx <= 1; ddx++) {
                  if (ddx === 0 && ddy === 0) continue;
                  const nkx = cx + ddx, nky = cy + ddy;
                  if (nkx < 0 || nky < 0 || nkx >= W || nky >= H) continue;
                  const nki = nky * W + nkx;
                  if (prev.has(nki)) continue;
                  if (nki !== ni && !inPit.has(nki)) continue;
                  prev.set(nki, ck);
                  q.push(nki);
                }
              }
            }
            const out = [];
            let k = found ? ni : -1;
            while (k !== -1 && k !== startIdx) {
              const px = k % W;
              const py = (k / W) | 0;
              out.push({ x: px, y: py, index: k, elevation: elev[k] });
              k = prev.has(k) ? prev.get(k) : -1;
            }
            out.reverse();
            return { path: out };
          }
          // Часть ямы — добавляем в очередь заполнения.
          inPit.add(ni);
          parent.set(ni, cur.index);
          pq.push({ x: nx, y: ny, index: ni, e: ne });
        }
      }
    }
    return null;
  }

  /**
   * Трассировка реки от точки перелива до океана (steepest descent + обход ям).
   * В отличие от traceDownhill, не останавливается на локальном минимуме:
   * выбирает самый низкий непосещённый сосед (проталкивание через яму).
   * Возвращает { path, reachesOcean, stuckAt }.
   */
  function traceRiver(world, startX, startY, maxLen) {
    const W = world.width, H = world.height;
    const elev = world.elevation;
    const basin = world.lakeBasin;
    const sea = (world.seaLevel != null) ? world.seaLevel : 0.30;
    const limit = (typeof maxLen === 'number' && maxLen > 0) ? maxLen : (W * H);
    const path = [];
    let x = clamp(Math.round(startX), 0, W - 1);
    let y = clamp(Math.round(startY), 0, H - 1);
    let prevElev = elev[y * W + x];
    const seen = new Set();
    seen.add(y * W + x);

    for (let step = 0; step < limit; step++) {
      let bestX = -1, bestY = -1, bestE = Infinity;
      let uphillX = -1, uphillY = -1, uphillE = Infinity;

      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const ni = ny * W + nx;
          if (seen.has(ni)) continue;
          if (basin && basin[ni]) continue; // не возвращаемся в чашу
          const e = elev[ni];
          if (e < prevElev) {
            if (e < bestE) { bestE = e; bestX = nx; bestY = ny; }
          } else {
            if (e < uphillE) { uphillE = e; uphillX = nx; uphillY = ny; }
          }
        }
      }

      let nx = bestX, ny = bestY, ne = bestE;
      if (nx < 0) {
        // Локальный минимум/яма: «заполнение» — ищем самый низкий выход из ямы.
        const escape = escapePit(world, x, y, seen, basin, sea, W, H, elev);
        if (!escape) {
          return { path: path, reachesOcean: false, stuckAt: { x: x, y: y } };
        }
        for (let k = 0; k < escape.path.length; k++) {
          const p = escape.path[k];
          path.push(p);
          seen.add(p.index);
          x = p.x; y = p.y; prevElev = p.elevation;
          if (p.elevation <= sea) {
            return { path: path, reachesOcean: true, stuckAt: null };
          }
        }
        continue;
      }
      if (nx < 0) {
        return { path: path, reachesOcean: false, stuckAt: { x: x, y: y } };
      }

      const ni = ny * W + nx;
      path.push({ x: nx, y: ny, index: ni, elevation: ne });
      seen.add(ni);
      x = nx; y = ny; prevElev = ne;

      if (ne <= sea) {
        // Океан — обрезаем путь на первой океанской клетке.
        return { path: path, reachesOcean: true, stuckAt: null };
      }
    }

    return { path: path, reachesOcean: false, stuckAt: { x: x, y: y } };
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
        capacity: 12.0,       // большой резервуар: базовый сток держится и в засуху
        volume: 12.0,
        rechargeRadius: 24,   // дождь по склонам вокруг горы питает резервуар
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
        baseFlow: 0.00078,    // объём/сим-с; чуть выше испарения полного озера → слабый постоянный сток
        path: []
      });
    }

    // --- Наземные ключи ---
    // Сначала прокладываем русло реки (без вырезания), чтобы отодвинуть ключи от него;
    // вырезание желоба — последним (см. buildRiver в конце build).
    const riverRoute = routeRiverPoints(world);
    const riverAvoid = riverAvoidSet(world, riverRoute.pts, RIVER_LAND_BUFFER);
    const landCells = pickLandSpringCells(world, rnd, riverAvoid);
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

    // --- Река от точки перелива к океану ---
    const river = buildRiver(world);

    return { aquifers: aquifers, springs: springs, river: river };
  }

  /**
   * Прокладывает чистое русло «лесенкой» от истока к океану.
   * Монотонно сокращает расстояние до цели каждым шагом → по построению
   * нет петель/лабиринтов и повторов; не заходит в чашу озера.
   * Русло проложено так, как ему удобно; связность проверяется смежностью.
   */
  function routeRiverChannel(world, sx, sy) {
    const W = world.width, H = world.height;
    const elev = world.elevation, basin = world.lakeBasin;
    const sea = (world.seaLevel != null) ? world.seaLevel : 0.30;
    const sourceIndex = sy * W + sx;

    // Ближайшая океанская клетка (не в чаше) как цель выхода в море.
    let target = null, bestD = Infinity;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (basin && basin[i]) continue;
        if (elev[i] <= sea) {
          const d = (x - sx) * (x - sx) + (y - sy) * (y - sy);
          if (d > 0 && d < bestD) { bestD = d; target = { x: x, y: y, index: i }; }
        }
      }
    }
    if (!target) return { path: [], reachesOcean: false, stuckAt: { x: sx, y: sy } };

    const tx = target.x, ty = target.y;
    const path = [];
    const used = new Set();
    used.add(sourceIndex);
    let x = sx, y = sy;
    let guard = 0;
    const limit = W * H * 2;

    while ((x !== tx || y !== ty) && guard++ < limit) {
      const dx = Math.sign(tx - x), dy = Math.sign(ty - y);
      const prevD = Math.abs(tx - x) + Math.abs(ty - y);
      // Кандидаты: диагональ, затем оси; запасные — любые соседи.
      const cands = [];
      if (dx && dy) cands.push([x + dx, y + dy]);
      if (dx) cands.push([x + dx, y]);
      if (dy) cands.push([x, y + dy]);
      cands.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);

      let moved = false;
      // 1-й проход: шаги, уменьшающие расстояние до цели (монотонность).
      for (const cand of cands) {
        const nx = cand[0], ny = cand[1];
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const ni = ny * W + nx;
        if (used.has(ni) || ni === sourceIndex) continue;
        if (basin && basin[ni]) continue;
        const nd = Math.abs(tx - nx) + Math.abs(ty - ny);
        if (nd >= prevD && !(nx === tx && ny === ty)) continue;
        x = nx; y = ny; used.add(ni);
        path.push({ x: nx, y: ny, index: ni, elevation: elev[ni] });
        moved = true; break;
      }
      // 2-й проход (запасной): любой свободный не-чашу сосед.
      if (!moved) {
        for (const cand of cands) {
          const nx = cand[0], ny = cand[1];
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const ni = ny * W + nx;
          if (used.has(ni) || ni === sourceIndex || (basin && basin[ni])) continue;
          x = nx; y = ny; used.add(ni);
          path.push({ x: nx, y: ny, index: ni, elevation: elev[ni] });
          moved = true; break;
        }
      }
      if (!moved) break;
    }

    const reached = (x === tx && y === ty);
    return { path: path, reachesOcean: reached, stuckAt: reached ? null : { x: x, y: y } };
  }

  /**
   * Вырезает в `world.elevation` монотонно спускающийся желоб по руслу:
   * клетки русла (кроме истока) становятся строго ниже предыдущих и ниже соседей,
   * выход в океан остаётся ниже уровня моря. Исток и чаша озера не трогаем.
   */
  function carveRiverChannel(world, pts) {
    const W = world.width, H = world.height, elev = world.elevation;
    const sea = (world.seaLevel != null) ? world.seaLevel : 0.30;
    const n = pts.length;
    if (n < 2) return;

    const srcIdx = pts[0].index;
    const startE = (typeof pts[0].elevation === 'number') ? pts[0].elevation : elev[srcIdx];
    const lastIdx = pts[n - 1].index;
    const lastOriginal = (typeof pts[n - 1].elevation === 'number') ? pts[n - 1].elevation : elev[lastIdx];
    // Конец — ниже уровня моря (и не выше исходной океанской клетки).
    const endE = Math.min(lastOriginal, sea * 0.5);

    for (let i = 1; i < n; i++) {
      const p = pts[i];
      if (p.index === srcIdx) continue;
      const t = i / (n - 1);
      let e = startE + (endE - startE) * t;   // строго убывающая последовательность
      if (e >= startE) e = startE - 1e-4;     // не выше истока
      // желоб: клетка русла ниже исходной высоты
      if (elev[p.index] <= e) e = elev[p.index]; // не поднимаем; сохраняем уже более низкое
      // но строго ниже предыдущей клетки русла
      const prevE = elev[pts[i - 1].index];
      if (e >= prevE) e = prevE - 1e-4;
      if (e < 0) e = 0;
      elev[p.index] = e;
      p.elevation = elev[p.index];
    }

    // После прохода гарантируем строгое убывание по всему руслу (на случай «не поднимаем»).
    let running = startE;
    for (let i = 1; i < n; i++) {
      const p = pts[i];
      if (p.index === srcIdx) continue;
      if (elev[p.index] >= running) {
        elev[p.index] = Math.max(0, running - 1e-4);
        p.elevation = elev[p.index];
      }
      running = elev[p.index];
    }
  }

  /**
   * Прокладывает русло (БЕЗ вырезания рельефа) и возвращает точки + исток.
   * Используется, чтобы знать клетки русла заранее (например, отодвинуть ключи).
   */
  function routeRiverPoints(world) {
    const empty = { source: null, pts: [], reachesOcean: false, stuckAt: null };
    if (!world || !world.lakeSpillPoint || !world.elevation) return empty;
    const sp = world.lakeSpillPoint;
    const sx = clamp(Math.round(sp.x), 0, world.width - 1);
    const sy = clamp(Math.round(sp.y), 0, world.height - 1);
    const srcIdx = sy * world.width + sx;
    const sourceElev = (typeof sp.elevation === 'number') ? sp.elevation : world.elevation[srcIdx];
    const source = { x: sx, y: sy, elevation: sourceElev, index: srcIdx };
    const routed = routeRiverChannel(world, sx, sy);
    return { source: source, pts: [source].concat(routed.path), reachesOcean: routed.reachesOcean, stuckAt: routed.stuckAt };
  }

  /** Набор клеток, вокруг которых не ставим наземные ключи: русло + запас `buffer`. */
  function riverAvoidSet(world, pts, buffer) {
    const W = world.width, H = world.height;
    const set = new Set();
    const r = (typeof buffer === 'number' && buffer >= 0) ? Math.floor(buffer) : 0;
    for (let k = 0; k < pts.length; k++) {
      const px = pts[k].x, py = pts[k].y;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const nx = px + dx, ny = py + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          set.add(ny * W + nx);
        }
      }
    }
    return set;
  }

  /**
   * Строит чистое статичное русло реки от lakeSpillPoint до океана И вырезает желоб.
   * Русло проектируется при генерации мира (до появления реки), монотонно сверху вниз,
   * без петель/лабиринтов; после старта мира вода течёт по нему.
   * @param {object} world
   * @returns {{ source:{x,y,elevation}|null, path:Array, reachesOcean:boolean, stuckAt:{x,y}|null }}
   */
  function buildRiver(world) {
    const empty = { source: null, path: [], reachesOcean: false, stuckAt: null };
    const routed = routeRiverPoints(world);
    const pts = routed.pts;
    if (pts.length < 1) return empty;

    // Вырезаем желоб (монотонно спускающееся русло в relief).
    if (pts.length >= 2) carveRiverChannel(world, pts);

    const sx = pts[0].x, sy = pts[0].y, srcIdx = pts[0].index;
    return {
      source: { x: sx, y: sy, elevation: world.elevation[srcIdx] },
      path: pts.slice(1).map(function (p) { return { x: p.x, y: p.y, index: p.index, elevation: p.elevation }; }),
      reachesOcean: routed.reachesOcean,
      stuckAt: routed.stuckAt
    };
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
    buildRiver: buildRiver,
    springAt: springAt,
    traceDownhill: traceDownhill,
    traceRiver: traceRiver
  };
})(window.GeoSim);
