/**
 * js/world.js
 * Данные сетки мира, генерация рельефа (остров, гора, чаша под озеро на склоне),
 * классификация биомов и перевод высоты в метры над уровнем моря.
 * Экспорт: window.GeoSim.World.
 *
 * Контракт мира:
 *   { seed, width, height,
 *     elevation : Float32Array   // rawElevation 0..1 после вырезания чаши
 *     biome     : Uint8Array     // 0..5, по исходному рельефу до вырезания
 *     peak      : { x, y, elevation }  // реальная вершина после вырезания чаши
 *     peakElevation : number          // = peak.elevation (для getElevationMeters)
 *     lakeCenter : { x, y }           // центр чаши на склоне
 *     lakeRadius : number             // радиус чаши (~4.8)
 *     lakeLevel : number              // будущий уровень воды в raw-высоте
 *     lakeLevelMeters : number        // тот же уровень в метрах
 *     lakeBasin : Uint8Array          // 1 — клетка будущего озера
 *     lakeDepth : Float32Array        // глубина будущего озера в raw
 *     lakeSpillPoint : { x, y, elevation } // самая низкая точка кромки
 *     lakePlacement : 'slope' | 'summit'   // где построена чаша
 *     seaLevel  : number               // 0.30
 *     getElevation(x,y)         — rawElevation 0..1
 *     getElevationMeters(x,y)   — метры над уровнем моря (0 для воды)
 *     isLakeBasin(x,y)          — клетка входит в будущее озеро
 *     getLakeDepthMeters(x,y)   — глубина будущего озера в метрах
 *     getBiome(x,y), getBiomeLabel(x,y) }
 */

window.GeoSim = window.GeoSim || {};

(function (GeoSim) {
  'use strict';

  const DEFAULT_SIZE = 120;

  // Биомы снизу вверх. Теперь два водных: Океан и Мелководье.
  const BIOME_THRESHOLDS = [0.22, 0.30, 0.36, 0.55, 0.72];
  const BIOME_NAMES      = ['Океан', 'Мелководье', 'Пляж', 'Трава', 'Лес', 'Скала'];
  const BIOME_KEYS       = ['ocean', 'shallow', 'beach', 'grass', 'forest', 'rock'];

  const SEA_LEVEL          = 0.30;    // выше — суша
  const BASE_HEIGHT_M      = 1;       // пляж у кромки
  const MOUNTAIN_HEIGHT_M  = 1200;    // вершина

  // ---------- Параметры чаши горного озера ----------

  const LAKE_SEARCH_MIN       = 6.0;   // клетки от вершины
  const LAKE_SEARCH_MAX       = 8.5;
  const LAKE_SEARCH_WIDE_MIN  = 4.5;   // страховочный расширенный поиск
  const LAKE_SEARCH_WIDE_MAX  = 11.0;
  const LAKE_RIM_RADIUS       = 4.8;   // радиус чаши (подобран под площадь озера)
  const LAKE_SUMMIT_RADIUS    = 3.0;   // крайний случай: чаша у вершины
  const LAKE_FREEBOARD        = 0.006; // raw, ~10 м ниже кромки
  const LAKE_CENTER_DEPTH     = 0.12;  // raw, ~200 м воды над центром
  const LAKE_MIN_CUT          = 0.18;  // raw
  const LAKE_MAX_CUT          = 0.30;  // raw
  const LAKE_WIDE_MAX_CUT     = 0.34;  // raw, для расширенного поиска
  const LAKE_MIN_AREA         = 14;    // клеток
  const LAKE_MAX_AREA         = 50;
  const LAKE_TARGET_AREA      = 26;
  const LAKE_MIN_DIAMETER     = 4;
  const LAKE_MAX_DIAMETER     = 9;
  const LAKE_WARP_FBM         = 0.55;  // крупный шум границы
  const LAKE_WARP_FINE        = 0.18;  // мелкий шум границы
  const LAKE_BOUND_PAD        = 1.5;   // запас клеток вокруг чаши для заливки

  // ---------- Математические хелперы ----------

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t)  { return a + (b - a) * t; }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  // ---------- Классификация биомов ----------

  function getBiomeIndex(elev) {
    if (elev < BIOME_THRESHOLDS[0]) return 0;  // Океан
    if (elev < BIOME_THRESHOLDS[1]) return 1;  // Мелководье
    if (elev < BIOME_THRESHOLDS[2]) return 2;  // Пляж
    if (elev < BIOME_THRESHOLDS[3]) return 3;  // Трава
    if (elev < BIOME_THRESHOLDS[4]) return 4;  // Лес
    return 5;                                   // Скала
  }

  // ---------- Хелперы чаши озера ----------

  function findPeakCell(elevation, count) {
    let idx = 0;
    let value = -1;
    for (let i = 0; i < count; i++) {
      if (elevation[i] > value) {
        value = elevation[i];
        idx = i;
      }
    }
    return { idx: idx, value: value };
  }

  /** Билинейная выборка высоты в дробной точке сетки. */
  function bilinearElevation(elevation, width, height, x, y) {
    const xf = clamp(x, 0, width - 1);
    const yf = clamp(y, 0, height - 1);
    const x0 = Math.floor(xf);
    const y0 = Math.floor(yf);
    const x1 = Math.min(width - 1, x0 + 1);
    const y1 = Math.min(height - 1, y0 + 1);
    const tx = xf - x0;
    const ty = yf - y0;

    const e00 = elevation[y0 * width + x0];
    const e10 = elevation[y0 * width + x1];
    const e01 = elevation[y1 * width + x0];
    const e11 = elevation[y1 * width + x1];

    return lerp(lerp(e00, e10, tx), lerp(e01, e11, tx), ty);
  }

  /** Профиль чаши: 1 в центре, 0 за пределами радиуса, с неровной кромкой. */
  function lakeProfileAt(noise, cx, cy, radius, x, y) {
    const dx = x - cx;
    const dy = y - cy;
    const dist = Math.sqrt(dx * dx + dy * dy);

    const warp = LAKE_WARP_FBM * GeoSim.RNG.fbm(
      noise, x * 0.55 + 31.7, y * 0.55 - 17.3, 3, 0.5
    ) + LAKE_WARP_FINE * noise.noise2D(
      x * 1.65 + 101.2, y * 1.65 - 53.4
    );

    return smoothstep(radius, 0, dist + warp);
  }

  /** Высота дна после пробного вырезания. */
  function lakeSurfaceAt(elevation, width, height, noise, cx, cy, radius, cut, x, y) {
    const base = bilinearElevation(elevation, width, height, x, y);
    const profile = lakeProfileAt(noise, cx, cy, radius, x, y);
    return Math.max(SEA_LEVEL, base - cut * profile);
  }

  /**
   * Кромка чаши: внешние клетки выреза.
   * Возвращает самую низкую точку (будущий перелив) и перепад кромки.
   */
  function lakeRimStats(elevation, width, height, noise, cx, cy, radius, cut) {
    const pad = radius + LAKE_BOUND_PAD + 0.5;
    const minX = Math.max(0, Math.floor(cx - pad));
    const maxX = Math.min(width - 1, Math.ceil(cx + pad));
    const minY = Math.max(0, Math.floor(cy - pad));
    const maxY = Math.min(height - 1, Math.ceil(cy + pad));

    let minRim = Infinity;
    let maxRim = -Infinity;
    let minRimX = cx;
    let minRimY = cy;

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const profile = lakeProfileAt(noise, cx, cy, radius, x, y);
        if (profile <= 0) continue;

        let onRim = x === 0 || x === width - 1 || y === 0 || y === height - 1;

        if (!onRim && x > 0 &&
            lakeProfileAt(noise, cx, cy, radius, x - 1, y) <= 0) onRim = true;
        if (!onRim && x < width - 1 &&
            lakeProfileAt(noise, cx, cy, radius, x + 1, y) <= 0) onRim = true;
        if (!onRim && y > 0 &&
            lakeProfileAt(noise, cx, cy, radius, x, y - 1) <= 0) onRim = true;
        if (!onRim && y < height - 1 &&
            lakeProfileAt(noise, cx, cy, radius, x, y + 1) <= 0) onRim = true;

        if (!onRim) continue;

        const surface = lakeSurfaceAt(
          elevation, width, height, noise, cx, cy, radius, cut, x, y
        );
        if (surface < minRim) {
          minRim = surface;
          minRimX = x;
          minRimY = y;
        }
        if (surface > maxRim) maxRim = surface;
      }
    }

    return {
      min: minRim,
      max: maxRim,
      minX: minRimX,
      minY: minRimY,
      spread: maxRim - minRim
    };
  }

  /** Расстояние до ближайшей воды (океан/мелководье), в клетках. */
  function computeOceanDistance(elevation, width, height) {
    const count = width * height;
    const dist = new Float32Array(count);
    const queue = new Int32Array(count);
    let head = 0;
    let tail = 0;

    for (let i = 0; i < count; i++) {
      if (elevation[i] <= SEA_LEVEL) {
        dist[i] = 0;
        queue[tail++] = i;
      } else {
        dist[i] = Infinity;
      }
    }

    while (head < tail) {
      const i = queue[head++];
      const x = i % width;
      const y = (i / width) | 0;
      const nd = dist[i] + 1;

      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;

          const ni = ny * width + nx;
          if (nd < dist[ni]) {
            dist[ni] = nd;
            queue[tail++] = ni;
          }
        }
      }
    }

    return dist;
  }

  /** Заливает связную область вокруг центра, где дно ниже уровня. */
  function buildWaterMask(elevation, width, height, noise, cx, cy, radius, cut, level) {
    const count = width * height;
    const startIdx = cy * width + cx;

    if (lakeSurfaceAt(elevation, width, height, noise, cx, cy, radius, cut, cx, cy) >= level) {
      return null;
    }

    const mask = new Uint8Array(count);
    const queue = [startIdx];
    const cells = [{ x: cx, y: cy, idx: startIdx }];
    mask[startIdx] = 1;

    const minX = Math.max(0, Math.floor(cx - radius - LAKE_BOUND_PAD));
    const maxX = Math.min(width - 1, Math.ceil(cx + radius + LAKE_BOUND_PAD));
    const minY = Math.max(0, Math.floor(cy - radius - LAKE_BOUND_PAD));
    const maxY = Math.min(height - 1, Math.ceil(cy + radius + LAKE_BOUND_PAD));

    function visit(nx, ny) {
      const ni = ny * width + nx;
      if (mask[ni]) return;

      const surface = lakeSurfaceAt(
        elevation, width, height, noise, cx, cy, radius, cut, nx, ny
      );
      if (surface >= level) return;

      mask[ni] = 1;
      queue.push(ni);
      cells.push({ x: nx, y: ny, idx: ni });
    }

    let head = 0;
    while (head < queue.length) {
      const idx = queue[head++];
      const x = idx % width;
      const y = (idx / width) | 0;

      if (x > minX) visit(x - 1, y);
      if (x < maxX) visit(x + 1, y);
      if (y > minY) visit(x, y - 1);
      if (y < maxY) visit(x, y + 1);
    }

    return {
      mask: mask,
      cells: cells,
      area: cells.length,
      diameter: componentDiameter(cells)
    };
  }

  function componentDiameter(cells) {
    let maxD2 = 0;
    for (let i = 0; i < cells.length; i++) {
      const a = cells[i];
      for (let j = i + 1; j < cells.length; j++) {
        const b = cells[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > maxD2) maxD2 = d2;
      }
    }
    return Math.sqrt(maxD2);
  }

  /** Вершина не должна попадать в воду или примыкать к ней вплотную. */
  function isPeakClear(cells, peakX, peakY) {
    for (let i = 0; i < cells.length; i++) {
      const dx = cells[i].x - peakX;
      const dy = cells[i].y - peakY;
      if (dx * dx + dy * dy <= 2.25) return false;
    }
    return true;
  }

  // ---------- Основная генерация ----------

  /**
   * Генерирует статичный мир по seed.
   *
   * @param {string|number} seed
   * @param {number} width
   * @param {number} height
   * @returns {object} world
   */
  function generate(seed, width, height) {
    width  = width  || DEFAULT_SIZE;
    height = height || DEFAULT_SIZE;

    const RNG = GeoSim.RNG;
    const noiseShape    = new RNG.SimplexNoise(seed + '::shape');
    const noiseDetail   = new RNG.SimplexNoise(seed + '::detail');
    const noiseMountain = new RNG.SimplexNoise(seed + '::mountain');
    const noiseLake     = new RNG.SimplexNoise(seed + '::lake');

    const N = width * height;
    const elevation = new Float32Array(N);

    const cx = (width  - 1) / 2;
    const cy = (height - 1) / 2;
    const normScale = 2 / Math.min(width, height);

    // --- 1. Формирование рельефа: остров + гора + хребты ---
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const nx = (x - cx) * normScale;
        const ny = (y - cy) * normScale;

        const shapeN  = RNG.fbm(noiseShape,  nx * 1.4, ny * 1.4, 4, 0.55);
        const detailN = RNG.fbm(noiseDetail, nx * 4.0, ny * 4.0, 4, 0.50);

        const warpedRadius = Math.sqrt(nx * nx + ny * ny)
                           + shapeN * 0.28
                           + detailN * 0.06;

        const landMask = smoothstep(0.92, 0.30, warpedRadius);

        const lowlandBase = landMask * (0.40 + 0.10 * (detailN * 0.5 + 0.5));

        const massifN      = RNG.fbm(noiseShape, nx * 1.1 + 7.3, ny * 1.1 + 2.1, 3, 0.5);
        const massifRadius = Math.sqrt(nx * nx + ny * ny) + massifN * 0.16;

        let peakMask = smoothstep(0.62, 0.02, massifRadius);
        peakMask = Math.pow(peakMask, 1.35);

        const ridgeRaw = RNG.fbm(noiseMountain, nx * 5.2 + 50, ny * 5.2 + 50, 5, 0.55);
        const ridge    = Math.pow(1 - Math.abs(ridgeRaw), 1.4);

        const mountainElev = peakMask * (0.86 + 0.14 * ridge);

        let elev = Math.max(lowlandBase, mountainElev);
        elevation[y * width + x] = clamp(elev, 0, 1);
      }
    }

    // --- 2. Гарантированная полоса воды по периметру ---
    const borderFade = 8;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dEdge = Math.min(x, y, width - 1 - x, height - 1 - y);
        if (dEdge < borderFade) {
          const t = dEdge / borderFade;
          const cap = lerp(0.05, 0.30, t * t);
          const i = y * width + x;
          if (elevation[i] > cap) elevation[i] = cap;
        }
      }
    }

    // --- 3. Настоящая вершина — до вырезания чаши ---
    const summit = findPeakCell(elevation, N);
    const peakX = summit.idx % width;
    const peakY = (summit.idx / width) | 0;
    const originalPeak = summit.value;

    // --- 4. Биомы классифицируются по исходному рельефу ---
    const biome = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      biome[i] = getBiomeIndex(elevation[i]);
    }

    // --- 5. Поиск площадки на склоне под чашу ---
    const oceanDist = computeOceanDistance(elevation, width, height);

    function evaluateCandidate(candidateX, candidateY, cfg) {
      const radius = cfg.radius || LAKE_RIM_RADIUS;

      if (!cfg.ignoreEdge &&
          (candidateX < 2 || candidateY < 2 ||
           candidateX >= width - 2 || candidateY >= height - 2)) {
        return null;
      }

      const idx = candidateY * width + candidateX;
      const centerElev = elevation[idx];
      if (centerElev < cfg.centerMin) return null;

      if (cfg.requireOceanDistance && oceanDist[idx] < radius + 2) return null;

      let cut = cfg.minCut;
      let rim = null;
      let level = 0;

      // Уровень воды и глубина выемки зависят друг от друга — ищем
      // неподвижную точку за несколько итераций.
      for (let iter = 0; iter < 6; iter++) {
        rim = lakeRimStats(
          elevation, width, height, noiseLake,
          candidateX, candidateY, radius, cut
        );
        if (!isFinite(rim.min)) return null;

        level = rim.min - LAKE_FREEBOARD;

        const centerProfile = Math.max(
          0.5,
          lakeProfileAt(noiseLake, candidateX, candidateY, radius, candidateX, candidateY)
        );
        const required = Math.max(
          cfg.minCut,
          (centerElev - (level - LAKE_CENTER_DEPTH)) / centerProfile
        );

        if (Math.abs(required - cut) < 0.0001) {
          cut = required;
          break;
        }
        cut = required;
      }

      if (!isFinite(cut) || cut > cfg.maxCut) return null;

      // Финальные кромки и уровень при найденной глубине.
      rim = lakeRimStats(
        elevation, width, height, noiseLake,
        candidateX, candidateY, radius, cut
      );
      if (!isFinite(rim.min)) return null;
      level = rim.min - LAKE_FREEBOARD;

      if (level <= SEA_LEVEL + 0.01) return null;

      const trial = buildWaterMask(
        elevation, width, height, noiseLake,
        candidateX, candidateY, radius, cut, level
      );
      if (!trial) return null;
      if (trial.area < cfg.minArea || trial.area > cfg.maxArea) return null;
      if (trial.diameter < cfg.minDiameter || trial.diameter > cfg.maxDiameter) return null;
      if (!cfg.allowPeakInWater && !isPeakClear(trial.cells, peakX, peakY)) return null;

      const dxPeak = candidateX - peakX;
      const dyPeak = candidateY - peakY;
      const distPeak = Math.sqrt(dxPeak * dxPeak + dyPeak * dyPeak);
      const drop = originalPeak - centerElev;
      const rimSpread = rim.spread;

      const rimScore      = 1 - clamp(rimSpread / 0.22, 0, 1);
      const cutScore      = 1 - clamp(cut / cfg.maxCut, 0, 1);
      const areaScore     = 1 - clamp(Math.abs(trial.area - LAKE_TARGET_AREA) / 18, 0, 1);
      const diameterScore = 1 - clamp(Math.abs(trial.diameter - 6) / 3.5, 0, 1);
      const dropScore     = 1 - clamp(Math.abs(drop - 0.09) / 0.12, 0, 1);
      const oceanScore    = clamp(oceanDist[idx] / 30, 0, 1);
      const distanceScore = 1 - clamp(Math.abs(distPeak - 7) / 3, 0, 1);

      const score = 3 * rimScore + 2 * cutScore + 1.5 * areaScore +
                    diameterScore + 1.5 * dropScore + oceanScore + distanceScore;

      return {
        cx: candidateX,
        cy: candidateY,
        radius: radius,
        cut: cut,
        level: level,
        minRim: rim.min,
        maxRim: rim.max,
        rimSpread: rimSpread,
        area: trial.area,
        diameter: trial.diameter,
        score: score,
        placement: cfg.placement
      };
    }

    function findLakeSite() {
      const searches = [
        {
          minDist: LAKE_SEARCH_MIN,
          maxDist: LAKE_SEARCH_MAX,
          centerMin: 0.68,
          minArea: LAKE_MIN_AREA,
          maxArea: LAKE_MAX_AREA,
          minDiameter: LAKE_MIN_DIAMETER,
          maxDiameter: LAKE_MAX_DIAMETER,
          minCut: LAKE_MIN_CUT,
          maxCut: LAKE_MAX_CUT,
          requireOceanDistance: true,
          ignoreEdge: false,
          allowPeakInWater: false,
          placement: 'slope'
        },
        {
          minDist: LAKE_SEARCH_WIDE_MIN,
          maxDist: LAKE_SEARCH_WIDE_MAX,
          centerMin: 0.62,
          minArea: 10,
          maxArea: 70,
          minDiameter: 3,
          maxDiameter: 11,
          minCut: LAKE_MIN_CUT,
          maxCut: LAKE_WIDE_MAX_CUT,
          requireOceanDistance: true,
          ignoreEdge: false,
          allowPeakInWater: false,
          placement: 'slope'
        },
        {
          minDist: 0,
          maxDist: 0,
          centerMin: 0,
          minArea: 1,
          maxArea: 200,
          minDiameter: 0,
          maxDiameter: 20,
          minCut: LAKE_MIN_CUT,
          maxCut: 0.50,
          requireOceanDistance: false,
          ignoreEdge: true,
          allowPeakInWater: true,
          placement: 'summit',
          radius: LAKE_SUMMIT_RADIUS
        }
      ];

      for (let s = 0; s < searches.length; s++) {
        const cfg = searches[s];
        const minD2 = cfg.minDist * cfg.minDist;
        const maxD2 = cfg.maxDist * cfg.maxDist;
        let best = null;

        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const dx = x - peakX;
            const dy = y - peakY;
            const d2 = dx * dx + dy * dy;
            if (d2 < minD2 || d2 > maxD2) continue;

            const candidate = evaluateCandidate(x, y, cfg);
            if (candidate && (!best || candidate.score > best.score)) {
              best = candidate;
            }
          }
        }

        if (best) return best;
      }

      return null;
    }

    let placement = findLakeSite();
    if (!placement) {
      // Крайний страховочный случай: маленькая чаша прямо у вершины.
      placement = {
        cx: peakX,
        cy: peakY,
        radius: LAKE_SUMMIT_RADIUS,
        cut: LAKE_MIN_CUT,
        level: originalPeak - LAKE_MIN_CUT - LAKE_CENTER_DEPTH,
        minRim: originalPeak,
        maxRim: originalPeak,
        rimSpread: 0,
        area: 0,
        diameter: 0,
        score: 0,
        placement: 'summit'
      };
    }

    // --- 6. Вырезаем неровную чашу ---
    const lakeR = placement.radius;
    const cutPad = lakeR + LAKE_BOUND_PAD + 0.5;
    const cutMinX = Math.max(0, Math.floor(placement.cx - cutPad));
    const cutMaxX = Math.min(width - 1, Math.ceil(placement.cx + cutPad));
    const cutMinY = Math.max(0, Math.floor(placement.cy - cutPad));
    const cutMaxY = Math.min(height - 1, Math.ceil(placement.cy + cutPad));

    for (let y = cutMinY; y <= cutMaxY; y++) {
      for (let x = cutMinX; x <= cutMaxX; x++) {
        const dx = x - placement.cx;
        const dy = y - placement.cy;
        if (dx * dx + dy * dy > cutPad * cutPad) continue;

        const profile = lakeProfileAt(
          noiseLake, placement.cx, placement.cy, lakeR, x, y
        );
        if (profile <= 0) continue;

        const i = y * width + x;
        elevation[i] = Math.max(SEA_LEVEL, elevation[i] - placement.cut * profile);
      }
    }

    // --- 7. Уровень воды и точка перелива по фактической кромке ---
    const rim = lakeRimStats(
      elevation, width, height, noiseLake,
      placement.cx, placement.cy, lakeR, 0
    );

    let lakeLevel = rim.min - LAKE_FREEBOARD;
    let fill = buildWaterMask(
      elevation, width, height, noiseLake,
      placement.cx, placement.cy, lakeR, 0, lakeLevel
    );

    if (!fill) {
      lakeLevel = placement.level;
      fill = buildWaterMask(
        elevation, width, height, noiseLake,
        placement.cx, placement.cy, lakeR, 0, lakeLevel
      );
    }

    if (!fill) {
      fill = { cells: [], mask: new Uint8Array(N) };
    }

    // Самая низкая точка кромки — будущий исток реки. Уровень уже ниже
    // неё на LAKE_FREEBOARD, поэтому вода гарантированно не переливается.
    const spillIdx = clamp(rim.minY, 0, height - 1) * width +
                     clamp(rim.minX, 0, width - 1);

    const lakeBasin = new Uint8Array(N);
    const lakeDepth = new Float32Array(N);

    for (let c = 0; c < fill.cells.length; c++) {
      const cell = fill.cells[c];
      const depth = lakeLevel - elevation[cell.idx];
      if (depth <= 0) continue;
      lakeBasin[cell.idx] = 1;
      lakeDepth[cell.idx] = depth;
    }

    const spillPoint = {
      x: spillIdx % width,
      y: (spillIdx / width) | 0,
      elevation: elevation[spillIdx]
    };

    // --- 8. Пересчитываем реальную вершину после вырезания чаши ---
    const actualSummit = findPeakCell(elevation, N);
    const actualPeakX = actualSummit.idx % width;
    const actualPeakY = (actualSummit.idx / width) | 0;
    const actualPeak = actualSummit.value;

    function toMeters(raw) {
      if (raw <= SEA_LEVEL) return 0;
      if (actualPeak <= SEA_LEVEL) return 0;
      const t = (raw - SEA_LEVEL) / (actualPeak - SEA_LEVEL);
      return Math.round(BASE_HEIGHT_M + t * (MOUNTAIN_HEIGHT_M - BASE_HEIGHT_M));
    }

    // --- 9. Объект мира с удобным API ---
    const world = {
      seed: seed,
      width: width,
      height: height,
      elevation: elevation,
      biome: biome,
      peak: { x: actualPeakX, y: actualPeakY, elevation: actualPeak },
      peakElevation: actualPeak,
      seaLevel: SEA_LEVEL,
      lakeCenter: { x: placement.cx, y: placement.cy },
      lakeRadius: placement.radius,
      lakeLevel: lakeLevel,
      lakeLevelMeters: toMeters(lakeLevel),
      lakeBasin: lakeBasin,
      lakeDepth: lakeDepth,
      lakeSpillPoint: spillPoint,
      lakePlacement: placement.placement,

      getElevation: function (x, y) {
        if (x < 0 || y < 0 || x >= width || y >= height) return 0;
        return elevation[y * width + x];
      },

      /**
       * Высота над уровнем моря в метрах.
       * Вода (elev ≤ 0.30) — строго 0 м.
       * Суша: линейно от 1 м на кромке пляжа до 1200 м на actualPeak.
       * Для клеток будущего озера возвращается высота сухого дна.
       */
      getElevationMeters: function (x, y) {
        if (x < 0 || y < 0 || x >= width || y >= height) return 0;
        return toMeters(elevation[y * width + x]);
      },

      isLakeBasin: function (x, y) {
        if (x < 0 || y < 0 || x >= width || y >= height) return false;
        return lakeBasin[y * width + x] === 1;
      },

      /** Глубина будущего озера в метрах; на суше — 0. */
      getLakeDepthMeters: function (x, y) {
        if (x < 0 || y < 0 || x >= width || y >= height) return 0;
        const i = y * width + x;
        if (!lakeBasin[i]) return 0;

        const span = actualPeak - SEA_LEVEL;
        if (span <= 0) return 0;

        const meters = Math.round((lakeDepth[i] / span) * (MOUNTAIN_HEIGHT_M - BASE_HEIGHT_M));
        return meters > 0 ? meters : 1;
      },

      getBiome: function (x, y) {
        if (x < 0 || y < 0 || x >= width || y >= height) return 0;
        return biome[y * width + x];
      },

      getBiomeLabel: function (x, y) {
        return BIOME_NAMES[this.getBiome(x, y)];
      }
    };

    return world;
  }

  GeoSim.World = {
    DEFAULT_SIZE: DEFAULT_SIZE,
    BIOME_THRESHOLDS: BIOME_THRESHOLDS,
    BIOME_NAMES: BIOME_NAMES,
    BIOME_KEYS: BIOME_KEYS,
    SEA_LEVEL: SEA_LEVEL,
    BASE_HEIGHT_M: BASE_HEIGHT_M,
    MOUNTAIN_HEIGHT_M: MOUNTAIN_HEIGHT_M,
    LAKE_RIM_RADIUS: LAKE_RIM_RADIUS,
    LAKE_FREEBOARD: LAKE_FREEBOARD,
    LAKE_CENTER_DEPTH: LAKE_CENTER_DEPTH,
    generate: generate,
    getBiomeIndex: getBiomeIndex,
    clamp: clamp,
    smoothstep: smoothstep,
    lerp: lerp
  };
})(window.GeoSim);
