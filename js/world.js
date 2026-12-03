/**
 * js/world.js
 * Данные сетки мира, генерация рельефа (остров, гора, чаша под озеро),
 * классификация биомов и перевод высоты в метры над уровнем моря.
 * Экспорт: window.GeoSim.World.
 *
 * Контракт мира:
 *   { seed, width, height,
 *     elevation : Float32Array   // rawElevation 0..1 (для рендера/логики)
 *     biome     : Uint8Array     // 0..5
 *     peak      : { x, y, elevation }  // реальная вершина после вырезания чаши
 *     peakElevation : number          // = peak.elevation (для getElevationMeters)
 *     lakeCenter : { x, y }           // центр кратера под будущее озеро
 *     seaLevel  : number               // 0.30
 *     getElevation(x,y)         — rawElevation 0..1
 *     getElevationMeters(x,y)   — метры над уровнем моря (0 для воды)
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

    // --- 3. Находим вершину и вырезаем чашу под будущее озеро ---
    let peakIdx = 0;
    let peakVal = -1;
    for (let i = 0; i < N; i++) {
      if (elevation[i] > peakVal) {
        peakVal = elevation[i];
        peakIdx = i;
      }
    }
    const peakX = peakIdx % width;
    const peakY = Math.floor(peakIdx / width);

    const craterR = 6;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = x - peakX;
        const dy = y - peakY;
        const d2 = dx * dx + dy * dy;
        if (d2 > craterR * craterR) continue;

        const i = y * width + x;
        if (elevation[i] > BIOME_THRESHOLDS[3]) {
          const bowl = smoothstep(craterR, 0, Math.sqrt(d2));
          elevation[i] = Math.max(0, elevation[i] - bowl * 0.12);
        }
      }
    }

    // --- 3b. Пересчитываем реальную вершину уже после вырезания чаши ---
    let actualPeak = 0;
    let actualPeakIdx = 0;
    for (let i = 0; i < N; i++) {
      if (elevation[i] > actualPeak) {
        actualPeak = elevation[i];
        actualPeakIdx = i;
      }
    }
    const actualPeakX = actualPeakIdx % width;
    const actualPeakY = Math.floor(actualPeakIdx / width);

    // --- 4. Классификация биомов ---
    const biome = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      biome[i] = getBiomeIndex(elevation[i]);
    }

    // --- 5. Объект мира с удобным API ---
    const world = {
      seed: seed,
      width: width,
      height: height,
      elevation: elevation,
      biome: biome,
      peak: { x: actualPeakX, y: actualPeakY, elevation: actualPeak },
      peakElevation: actualPeak,
      seaLevel: SEA_LEVEL,
      lakeCenter: { x: peakX, y: peakY },

      getElevation: function (x, y) {
        if (x < 0 || y < 0 || x >= width || y >= height) return 0;
        return elevation[y * width + x];
      },

      /**
       * Высота над уровнем моря в метрах.
       * Вода (elev ≤ 0.30) — строго 0 м.
       * Суша: линейно от 1 м на кромке пляжа до 1200 м на actualPeak.
       */
      getElevationMeters: function (x, y) {
        if (x < 0 || y < 0 || x >= width || y >= height) return 0;
        const raw = elevation[y * width + x];
        if (raw <= SEA_LEVEL) return 0;
        if (actualPeak <= SEA_LEVEL) return 0;
        const t = (raw - SEA_LEVEL) / (actualPeak - SEA_LEVEL);
        return Math.round(BASE_HEIGHT_M + t * (MOUNTAIN_HEIGHT_M - BASE_HEIGHT_M));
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
    generate: generate,
    getBiomeIndex: getBiomeIndex,
    clamp: clamp,
    smoothstep: smoothstep,
    lerp: lerp
  };
})(window.GeoSim);