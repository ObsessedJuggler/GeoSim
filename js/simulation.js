/**
 * js/simulation.js
 * Динамическая погода: температура воздуха, суточный бриз, рождение облаков,
 * их взаимное отталкивание, орографический дождь и рассеивание.
 *
 * Модуль НЕ занимается отрисовкой: он отдаёт массивы облаков и капель
 * в renderer.js через getClouds() / getRaindrops().
 *
 * Модель температуры (getTemperature):
 *   база 20 + 6·cos(2π·(h−15)/24)   — пик 26 °C в 15:00, минимум 14 °C в 03:00
 *   −0.8 °C на 100 м высоты         — на вершине 1200 м будет −9.6 °C
 *   вода:    +3.5 − 7·diurnalPhase  (теплоёмкость)
 *   пляж:    −1.5 + 4·diurnalPhase
 *   лес:     +1.0 − 3·diurnalPhase  (тень днём, тепло ночью)
 *   теневой склон (ЮЗ-сосед выше): −1.5·diurnalPhase
 *
 * Модель облака:
 *   dewPoint = spawnTemp − 4…8     — своя «точка конденсации», полученная при рождении
 *   пока T под облаком < dewPoint — облако темнеет и льёт дождь,
 *     moisture убывает, при 0 → dying
 *   если облако не дождит и life > 180 сим-с → dying (естественное старение)
 *
 * Ветер:
 *   cos(2π·(h−15)/24)·0.28 кл/с    — днём к центру острова, ночью к берегу
 *   сглажено, без резких скачков.
 *
 * Экспорт: window.GeoSim.Simulation
 */

window.GeoSim = window.GeoSim || {};

(function (GeoSim) {
  'use strict';

  // ---------- Константы ----------

  const MAX_CLOUDS        = 8;     // safety cap: спокойное небо, без толпы над горой
  const MAX_RAINDROPS     = 500;   // safety cap
  const SPAWN_RATE_DAY    = 0.18;  // облаков/сим-с при полном дне (1 сим-с = 30 игровых сек)
  const SPAWN_RATE_NIGHT  = 0.025; // облаков/сим-с ночью
  const MAX_SIM_STEP      = 0.15;  // сек — клампим, чтобы на 256x не телепортировались
  const CLOUD_MAX_LIFE    = 180;   // сим-с без дождя → естественное старение (~90 игровых мин)

  // ---------- Живое озеро (динамический слой поверх статичной чаши) ----------
  // Статичная чаша живёт в world (lakeBasin/lakeDepth/lakeLevel/lakeSpillPoint).
  // Текущая вода — отдельное состояние здесь: объём `lakeVolume`, уровень
  // `lakeWaterLevel`, мокрые клетки `lakeWaterCells`. Озеро не биом; реки нет.
  //   дождь (из модели облаков над чашей) наполняет, испарение уменьшает;
  //   пауза останавливает; шаг — тот же effDt (1x–256x, maxStep);
  //   уровень зажат [мин. дно чаши, точка перелива]; объём [0, ёмкость].
  // Баланс живого озера (effDt — тот же шаг, что и у облаков: пауза/1x–256x/maxStep).
  // Испарение: без дождя полное озеро (~20 клеток, объём ~1.0) мелеет за ~16 игровых часов.
  // Дождь: несколько проходов туч над чашей заметно пополняют, но не мгновенно до перелива.
  const LAKE_EVAP_RATE   = 0.000025; // испарение: объём / мокрая клетка / сим-с (effDt)
  const LAKE_RAIN_SCALE  = 0.8;      // вклад дождя: доля выпавшей влаги → объём воды
  const LAKE_LEVEL_EPS   = 1e-6;     // запас: текущий уровень строго ниже точки перелива

  // ---------- Подземные воды (аквиферы и источники) ----------
  // Аквиферы — невидимые резервуары с объёмом; старт = capacity.
  // Дождь над сушей (не озеро, не океан) даёт инфильтрацию → пополняет аквиферы.
  // Источник расходует объём своего аквифера: flow = baseFlow * fill * dt.
  // Озёрный ключ даёт базовый приток в lakeVolume. Наземные ключи — видимые ручейки;
  // если путь ручейка доходит до чаши озера — тоже даёт приток.
  const GROUND_RECHARGE_SCALE = 0.55; // доля влаги дождя над сушей → грунтовые воды
  const SPRING_MIN_FILL       = 0.01; // ниже — источник почти пересох

  // ---------- Река (сток из озера через точку перелива) ----------
  // Статичное русло: world.river.path (от lakeSpillPoint до океана).
  // Динамика: слабый ПОСТОЯННЫЙ сток без дождя (RIVER_BASE_FLOW) — гарантированный
  // приток озёрного ключа держит реку; перелив выше spill-ёмкости (дождь, ливни)
  // УСИЛИВАЕТ поток. Без перелива поток затухает к базовому минимуму, не к нулю.
  const RIVER_BASE_FLOW       = 0.0001; // слабый постоянный сток без дождя, объём/сим-с
  const RIVER_FLOW_DECAY      = 0.18;  // затухание избытка потока, 1/сим-с (effDt)
  const RIVER_FLOW_SMOOTH     = 4.0;   // сглаживание роста потока, 1/сим-с
  const RIVER_FLOW_REF        = 0.004; // объём/сим-с для «полной» реки (визуал)

  // ---------- Состояние ----------

  let world            = null;
  let clouds           = [];
  let raindrops        = [];
  let spawnAccumulator = 0;
  let oceanCellsCache  = null;  // массив {x, y} водных клеток

  // Живое озеро — текущая вода (статичная чаша — в world):
  let lakeBasinCells   = [];    // [{x, y, index}] клетки чаши (статично)
  let lakeBasinBottoms = [];    // дна чаши по возрастанию (статично)
  let lakeMinBottom    = 0;     // глубочайшее дно чаши
  let lakeSpillLimit   = Infinity;  // raw-высота точки перелива
  let lakeCapacity     = 0;     // максимальный объём (уровень = перелив)
  let lakeInitialLevel = 0;     // world.lakeLevel на старте
  let lakeInitialVol   = 0;     // объём на старте
  let lakeVolume       = 0;     // ТЕКУЩИЙ объём воды (состояние, не меняем world)
  let lakeWaterLevel   = 0;     // ТЕКУЩИЙ уровень воды raw
  let lakeWaterCells   = [];    // мокрые клетки [{x, y, index}]
  let lakeWaterSet     = new Set();  // индексы мокрых клеток

  // Подземные воды — динамические объёмы (статика в world.aquifers/springs):
  let aquiferVolumes   = Object.create(null); // id -> текущий объём
  let springs          = [];    // ссылка на world.springs
  let springFlowRates  = Object.create(null); // id -> текущий расход (объём/сим-с)

  // Река — динамический сток (статика пути в world.river):
  let riverPath        = [];    // [{x,y,index}] из world.river
  let riverCellSet     = new Set();
  let riverReachesOcean = false;
  let riverFlowRate    = 0;     // сглаженный поток, объём/сим-с
  let riverOverflowVol = 0;     // объём перелива за текущий шаг (для отладки/снимка)

  // ---------- Утилиты ----------

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  /** Час игры из timeState или напрямую из GeoSim.Time. */
  function getHourSafe(timeState) {
    if (timeState && typeof timeState.hour === 'number') return timeState.hour;
    if (GeoSim.Time && typeof GeoSim.Time.getHour === 'function') return GeoSim.Time.getHour();
    return 12;
  }

  /** Кэш водных клеток — строится один раз на мир. */
  function buildOceanCells() {
    if (!world) return;
    const cells = [];
    for (let y = 0; y < world.height; y++) {
      for (let x = 0; x < world.width; x++) {
        const b = world.getBiome(x, y);
        if (b === 0 || b === 1) cells.push({ x: x, y: y });
      }
    }
    oceanCellsCache = cells;
  }

  // ---------- Температура ----------

  /**
   * Температура воздуха в клетке (x, y), °C с точностью до 0.1.
   * timeState опционален; если не передан — берём текущий час из GeoSim.Time.
   */
  function getTemperature(gx, gy, timeState) {
    if (!world) return 20;

    const hour = getHourSafe(timeState);
    const x = clamp(Math.floor(gx), 0, world.width - 1);
    const y = clamp(Math.floor(gy), 0, world.height - 1);

    // 1. Суточный ход
    const diurnalCos   = Math.cos(2 * Math.PI * (hour - 15) / 24);
    const diurnalPhase = 0.5 + 0.5 * diurnalCos;   // 1 в 15:00, 0 в 03:00
    let temp = 20 + 6 * diurnalCos;

    // 2. Высота. Для озера — ТЕКУЩАЯ поверхность воды, не сухое дно.
    //    Статичная чаша и текущая вода разделены: мокрая клетка = озеро.
    //    Сухая клетка чаши не считается водой, но её высота для температуры
    //    не опускается ниже уровня воды (текущего/статического), иначе высохшее
    //    вырезанное дно создаёт тёплый карман и мешает облакам давать дождь над чашей.
    const inBasin = world.isLakeBasin(x, y);
    const isLake = inBasin && isCurrentWaterCell(x, y);
    let elevM = world.getElevationMeters(x, y);
    if (isLake) {
      elevM = getLakeWaterLevelMeters();
    } else if (inBasin) {
      const staticLakeM = (typeof world.lakeLevelMeters === 'number') ? world.lakeLevelMeters : 0;
      elevM = Math.max(elevM, getLakeWaterLevelMeters(), staticLakeM);
    }
    temp -= elevM * 0.008;

    // 3. Биом. Клетки озера считаются водой по теплоёмкости.
    const biome = world.getBiome(x, y);
    if (biome === 0 || biome === 1 || isLake) {
      // Океан / Мелководье / горное озеро: теплоёмкость сглаживает колебания
      temp += 3.5 - 7 * diurnalPhase;
    } else if (biome === 2) {
      // Пляж: быстро греется днём, быстро остывает ночью
      temp += -1.5 + 4 * diurnalPhase;
    } else if (biome === 4) {
      // Лес: тень днём, тепло ночью
      temp += 1.0 - 3 * diurnalPhase;
    }

    // 4. Теневой северо-восточный склон (солнце с ЮЗ); вода и чаша озера не затеняются склоном.
    // Чаша исключена целиком (и мокрая, и сухая): в v0.6.0 вся чаша не получала тень,
    // а вырезанная чаша чаще попадает под условие isShadowSlope, создавая лишнее охлаждение.
    if (!inBasin && biome >= 2 && biome <= 5) {
      if (isShadowSlope(x, y)) temp -= 1.5 * diurnalPhase;
    }

    return Math.round(temp * 10) / 10;
  }

  /** Склоны, обращённые на СВ: ЮЗ-сосед выше на >0.03 rawElevation. */
  function isShadowSlope(gx, gy) {
    const own = world.getElevation(gx, gy);
    const sw  = world.getElevation(gx - 1, gy + 1);
    return (sw - own) > 0.03;
  }

  // ---------- Живое озеро ----------

  function lakeModule() { return GeoSim.Lake || null; }

  /** Сейчас клетка под водой (статичная чаша + текущий уровень). */
  function isCurrentWaterCell(x, y) {
    if (!world || !world.lakeBasin) return false;
    const X = clamp(Math.floor(x), 0, world.width - 1);
    const Y = clamp(Math.floor(y), 0, world.height - 1);
    return lakeWaterSet.has(Y * world.width + X);
  }

  /** Текущий уровень воды в метрах над уровнем моря. */
  function getLakeWaterLevelMeters() {
    if (!world) return 0;
    const Lake = lakeModule();
    if (Lake && typeof Lake.levelToMeters === 'function') return Lake.levelToMeters(world, lakeWaterLevel);
    return world.lakeLevelMeters || 0;
  }

  /** Текущая глубина воды в клетке, метры; 0 — если клетка сухая. */
  function getLakeWaterDepthMeters(gx, gy) {
    if (!world || !isCurrentWaterCell(gx, gy)) return 0;
    const i = clamp(Math.floor(gy), 0, world.height - 1) * world.width + clamp(Math.floor(gx), 0, world.width - 1);
    const span = (world.peakElevation - (world.seaLevel || 0.30)) || 1;
    const MOUNTAIN = (GeoSim.World && GeoSim.World.MOUNTAIN_HEIGHT_M) || 1200;
    const BASE = (GeoSim.World && GeoSim.World.BASE_HEIGHT_M) || 1;
    const raw = Math.max(0, lakeWaterLevel - world.elevation[i]);
    return Math.round((raw / span) * (MOUNTAIN - BASE));
  }

  /** Пересчитать уровень/мокрые клетки из текущего объёма. */
  function recomputeLake() {
    const Lake = lakeModule();
    if (!world || !Lake || lakeBasinCells.length === 0) {
      lakeWaterLevel = lakeInitialLevel;
      lakeWaterCells = [];
      lakeWaterSet = new Set();
      return;
    }
    const cap = lakeCapacity;
    if (!isFinite(lakeVolume) || lakeVolume < 0) lakeVolume = 0;
    if (isFinite(cap) && lakeVolume > cap) lakeVolume = cap;
    lakeWaterLevel = Lake.levelFromVolume(world, lakeVolume, lakeSpillLimit, lakeBasinBottoms);
    lakeWaterCells = Lake.waterCellsAtLevel(world, lakeWaterLevel);
    lakeWaterSet = new Set();
    for (let k = 0; k < lakeWaterCells.length; k++) lakeWaterSet.add(lakeWaterCells[k].index);
  }

  /** Изменить объём воды (дождь +, испарение −), с зажимом. Возвращает перелив (>0) выше ёмкости. */
  function addLakeVolume(delta) {
    if (!isFinite(delta) || delta === 0) return 0;
    lakeVolume += delta;
    if (lakeVolume < 0) lakeVolume = 0;
    let overflow = 0;
    const cap = isFinite(lakeCapacity) ? lakeCapacity : Infinity;
    if (lakeVolume > cap) {
      overflow = lakeVolume - cap;
      lakeVolume = cap;
    }
    recomputeLake();
    return overflow;
  }

  /** Строит статичную чашу и задаёт стартовую текущую воду. */
  function initLake(w) {
    const Lake = lakeModule();
    lakeBasinCells = [];
    lakeBasinBottoms = [];
    lakeMinBottom = 0;
    lakeSpillLimit = Infinity;
    lakeCapacity = 0;
    lakeInitialLevel = (w && typeof w.lakeLevel === 'number') ? w.lakeLevel : 0;
    lakeInitialVol = 0;
    lakeVolume = 0;
    lakeWaterLevel = lakeInitialLevel;
    lakeWaterCells = [];
    lakeWaterSet = new Set();
    if (!w || !Lake || !w.lakeBasin) return;

    lakeBasinCells = Lake.basinCellsOf(w);
    lakeBasinBottoms = Lake.basinBottomsOf(w);
    lakeMinBottom = Lake.minBottomOf(w, lakeBasinBottoms);
    lakeSpillLimit = Lake.spillLimitOf(w);
    lakeInitialLevel = (typeof w.lakeLevel === 'number') ? w.lakeLevel : lakeMinBottom;
    // Ёмкость считаем чуть НИЖЕ перелива, чтобы текущий уровень был строго < spill.
    const spillCap = isFinite(lakeSpillLimit) ? (lakeSpillLimit - LAKE_LEVEL_EPS) : lakeSpillLimit;
    lakeCapacity = Lake.volumeFromLevel(w, spillCap, lakeBasinBottoms);
    lakeInitialVol = Lake.volumeFromLevel(w, lakeInitialLevel, lakeBasinBottoms);
    lakeVolume = lakeInitialVol;
    recomputeLake();
  }

  /** Туча над чашей (центр в пределах радиуса от клетки чаши)? */
  function cloudOverLake(cloud) {
    if (!cloud || lakeBasinCells.length === 0) return false;
    const r = (cloud.radius || 0) + 0.5;
    const r2 = r * r;
    for (let i = 0; i < lakeBasinCells.length; i++) {
      const c = lakeBasinCells[i];
      const dx = c.x + 0.5 - cloud.x;
      const dy = c.y + 0.5 - cloud.y;
      if (dx * dx + dy * dy <= r2) return true;
    }
    return false;
  }

  /** Шаг живого озера, грунтовых вод и стока реки. */
  function updateLake(lakeDt, lakeRain) {
    if (lakeDt <= 0) return;

    // Источники расходуют аквиферы; озёрный ключ/ручьи дают приток в озеро.
    const springIn = springDischargeAndLakeInflow(lakeDt);

    let overflow = 0;
    if (lakeBasinCells.length > 0) {
      // Баланс озера: приток дождя + приток ключей - испарение с поверхности.
      let delta = 0;
      if (isFinite(lakeRain) && lakeRain > 0) delta += lakeRain * LAKE_RAIN_SCALE;
      if (isFinite(springIn) && springIn > 0) delta += springIn;
      const wet = lakeWaterCells.length;
      if (wet > 0) delta -= LAKE_EVAP_RATE * wet * lakeDt;
      if (delta !== 0) overflow = addLakeVolume(delta);
    }

    updateRiverFlow(lakeDt, overflow);
  }

  function updateRiverFlow(dt, overflowVolume) {
    riverOverflowVol = (isFinite(overflowVolume) && overflowVolume > 0) ? overflowVolume : 0;
    const overflowRate = (dt > 0) ? (riverOverflowVol / dt) : 0;
    // База + избыток: слабый постоянный сток без дождя, дождь/перелив добавляет сверху.
    const targetRate = RIVER_BASE_FLOW + overflowRate;
    if (targetRate > riverFlowRate) {
      const k = 1 - Math.exp(-RIVER_FLOW_SMOOTH * dt);
      riverFlowRate += (targetRate - riverFlowRate) * k;
    } else {
      // Избыток затухает к базовому минимуму, но не ниже него.
      const k = Math.exp(-RIVER_FLOW_DECAY * dt);
      riverFlowRate = RIVER_BASE_FLOW + (riverFlowRate - RIVER_BASE_FLOW) * k;
    }
    if (!isFinite(riverFlowRate) || riverFlowRate < 0) riverFlowRate = RIVER_BASE_FLOW;
    if (riverFlowRate < RIVER_BASE_FLOW && targetRate >= RIVER_BASE_FLOW) riverFlowRate = RIVER_BASE_FLOW;
  }

  // ---------- Облака ----------

  function trySpawnCloud(effDt, dayFactor, timeState) {
    if (clouds.length >= MAX_CLOUDS) return;

    // Аккумулятор спавна
    const rate = SPAWN_RATE_NIGHT + (SPAWN_RATE_DAY - SPAWN_RATE_NIGHT) * dayFactor;
    spawnAccumulator += rate * effDt;
    if (spawnAccumulator < 1) return;
    spawnAccumulator -= 1;

    if (!oceanCellsCache) buildOceanCells();
    if (!oceanCellsCache || oceanCellsCache.length === 0) return;

    const cell = oceanCellsCache[Math.floor(Math.random() * oceanCellsCache.length)];

    // Точка конденсации привязана к температуре в момент рождения
    const spawnTemp  = getTemperature(cell.x, cell.y, timeState);
    const dewPoint   = spawnTemp - 4 - Math.random() * 4;   // 4–8 °C ниже
    const initMoist  = 0.6 + Math.random() * 0.4;

    clouds.push({
      x:            cell.x + (Math.random() - 0.5) * 2,
      y:            cell.y + (Math.random() - 0.5) * 2,
      radius:       3 + Math.random() * 4,             // 3..7 клеток
      moisture:     initMoist,
      maxMoisture:  initMoist,
      dewPoint:     dewPoint,
      alpha:        1,
      raining:      false,
      dying:        false,
      life:         0,
      spawnTemp:    spawnTemp
    });
  }

  function applyWind(cloud, dt, hour) {
    const cx = world.width  / 2;
    const cy = world.height / 2;
    const dx = cx - cloud.x;
    const dy = cy - cloud.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;

    // Сглаженный бриз: +0.28 днём (к центру), −0.28 ночью (к краям).
    // Ноль на 09:00 и 21:00 — естественная смена морского/берегового бриза.
    // 0.28 кл/сим-с = 33.6 кл/игровой час: путь океан→центр ~2.5 игровых часа.
    const phase    = Math.cos(2 * Math.PI * (hour - 15) / 24);
    const strength = phase * 0.28;

    cloud.x += (dx / dist) * strength * dt;
    cloud.y += (dy / dist) * strength * dt;

    // Небольшое случайное блуждание для натуральности
    cloud.x += (Math.random() - 0.5) * 0.20 * dt;
    cloud.y += (Math.random() - 0.5) * 0.20 * dt;
  }

  /** Мягкое раздвигание облаков-сфер (упругое отталкивание). */
  function resolveCollisions() {
    for (let i = 0; i < clouds.length; i++) {
      for (let j = i + 1; j < clouds.length; j++) {
        const a = clouds[i], b = clouds[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const distSq  = dx * dx + dy * dy;
        const minDist = a.radius + b.radius;
        if (distSq >= minDist * minDist || distSq < 1e-6) continue;

        const dist    = Math.sqrt(distSq);
        const overlap = minDist - dist;
        const nx      = dx / dist;
        const ny      = dy / dist;
        const push    = overlap * 0.5;

        a.x -= nx * push; a.y -= ny * push;
        b.x += nx * push; b.y += ny * push;
      }
    }
  }

  // ---------- Дождь ----------

  function spawnRaindrop(cloud) {
    if (raindrops.length >= MAX_RAINDROPS) return;

    const jitter = cloud.radius * 1.1;
    const x = cloud.x + (Math.random() - 0.5) * jitter * 2;
    const y = cloud.y + (Math.random() - 0.5) * jitter * 2;
    if (x < 0 || y < 0 || x >= world.width || y >= world.height) return;

    raindrops.push({
      x:       x,
      y:       y,
      vx:      0.5 + Math.random() * 1.0,   // клеток/сек вправо
      vy:      4 + Math.random() * 3,       // клеток/сек вниз по экрану
      len:     1.5 + Math.random() * 1.5,
      life:    0,
      maxLife: 0.5 + Math.random() * 0.4,
      alpha:   1
    });
  }

  function updateRaindrops(dt) {
    for (let i = raindrops.length - 1; i >= 0; i--) {
      const d = raindrops[i];
      d.life += dt;
      if (d.life >= d.maxLife) { raindrops.splice(i, 1); continue; }
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.alpha = 1 - d.life / d.maxLife;
    }
  }

  // ---------- Подземные воды ----------

  function initAquifers(w) {
    aquiferVolumes = Object.create(null);
    springFlowRates = Object.create(null);
    springs = (w && Array.isArray(w.springs)) ? w.springs : [];
    const aquifers = (w && Array.isArray(w.aquifers)) ? w.aquifers : [];
    for (let i = 0; i < aquifers.length; i++) {
      const a = aquifers[i];
      const cap = (typeof a.capacity === 'number' && a.capacity > 0) ? a.capacity : 0;
      aquiferVolumes[a.id] = cap; // старт = полный
    }
    for (let i = 0; i < springs.length; i++) springFlowRates[springs[i].id] = 0;
  }

  function aquiferFill(id) {
    if (!world || !world.aquifers) return 0;
    const a = world.aquifers.find(function (x) { return x.id === id; });
    if (!a) return 0;
    const cap = (typeof a.capacity === 'number' && a.capacity > 0) ? a.capacity : 0;
    const vol = aquiferVolumes[id];
    const v = (typeof vol === 'number' && isFinite(vol)) ? vol : 0;
    return cap > 0 ? clamp(v / cap, 0, 1) : 0;
  }

  function addAquiferVolume(id, delta) {
    if (!world || !world.aquifers) return 0;
    const a = world.aquifers.find(function (x) { return x.id === id; });
    if (!a) return 0;
    const cap = (typeof a.capacity === 'number' && a.capacity > 0) ? a.capacity : 0;
    const cur = (typeof aquiferVolumes[id] === 'number') ? aquiferVolumes[id] : 0;
    let next = cur + (isFinite(delta) ? delta : 0);
    if (next < 0) next = 0;
    if (next > cap) next = cap;
    aquiferVolumes[id] = next;
    return next - cur;
  }

  function springFlow(spring, dt) {
    if (!spring || dt <= 0) return 0;
    const fill = aquiferFill(spring.aquiferId);
    // Озёрный ключ: даёт постоянный слабый сток. Минимум покрывает испарение
    // полного озера плюс небольшой перелив, даже в долгую засуху.
    let effectiveFill = fill;
    let want = (spring.baseFlow || 0) * effectiveFill * dt;
    if (spring.kind === 'lake') {
      const wet = Math.max(lakeWaterCells.length, lakeBasinCells.length, 1);
      const minFlow = LAKE_EVAP_RATE * wet + 0.00008; // объём/сим-с
      const minWant = minFlow * dt;
      const baseWant = (spring.baseFlow || 0) * Math.max(fill, 0.85) * dt;
      want = Math.max(want, baseWant, minWant);
    }
    if (want <= 0) return 0;
    const takenVol = -addAquiferVolume(spring.aquiferId, -want);
    if (spring.kind === 'lake') return want; // глубокий подток обеспечивает минимум
    return takenVol > 0 ? takenVol : 0;
  }

  function isLandCell(x, y) {
    if (!world) return false;
    const xi = clamp(Math.floor(x), 0, world.width - 1);
    const yi = clamp(Math.floor(y), 0, world.height - 1);
    const i = yi * world.width + xi;
    const e = world.elevation[i];
    const sea = (world.seaLevel != null) ? world.seaLevel : 0.30;
    if (e <= sea) return false;
    if (world.lakeBasin && world.lakeBasin[i]) return false;
    return true;
  }

  function rechargeAquifersAt(x, y, moisture) {
    if (!world || !world.aquifers || !moisture || moisture <= 0) return;
    const aquifers = world.aquifers;
    const recharge = moisture * GROUND_RECHARGE_SCALE;
    // Пространственная модель MVP: дождь над сушей питает аквиферы, в чью область
    // питания попадает точка дождя; если ни один не накрывает — ближайший.
    let best = -1;
    let bestD2 = Infinity;
    let weightTotal = 0;
    const weights = [];
    for (let i = 0; i < aquifers.length; i++) {
      const a = aquifers[i];
      const r = (typeof a.rechargeRadius === 'number') ? a.rechargeRadius : 12;
      const dx = x - a.x, dy = y - a.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) { bestD2 = d2; best = i; }
      const inside = d2 <= r * r;
      const w = inside ? (1 - (d2 / (r * r + 1))) : 0;
      weights.push(w);
      weightTotal += w;
    }
    if (weightTotal <= 0) {
      if (best >= 0) weights[best] = 1, weightTotal = 1;
      else return;
    }
    for (let i = 0; i < aquifers.length; i++) {
      const w = weights[i];
      if (w <= 0) continue;
      const a = aquifers[i];
      const cap = a.capacity || 0;
      const vol = aquiferVolumes[a.id] || 0;
      const need = Math.max(0, cap - vol);
      if (need <= 0) continue;
      addAquiferVolume(a.id, Math.min(recharge * (w / weightTotal), need));
    }
  }

  function springDischargeAndLakeInflow(lakeDt) {
    let lakeIn = 0;
    for (let i = 0; i < springs.length; i++) {
      const s = springs[i];
      const flow = springFlow(s, lakeDt); // объём за шаг
      springFlowRates[s.id] = lakeDt > 0 ? (flow / lakeDt) : 0;
      if (flow <= 0) continue;
      if (s.kind === 'lake') {
        lakeIn += flow;
      } else if (s.kind === 'land') {
        // Наземный ручеёк: если путь доходит до чаши озера — питает озеро.
        const path = s.path || [];
        let reachesLake = false;
        for (let p = 0; p < path.length; p++) {
          const cell = path[p];
          if (world.lakeBasin && world.lakeBasin[cell.index]) { reachesLake = true; break; }
        }
        if (reachesLake) lakeIn += flow * 0.7; // часть теряется по пути (MVP)
        // Иначе вода уходит в землю/океан/испаряется по пути — до влажности почвы не накапливаем.
      }
    }
    return lakeIn;
  }

  // ---------- Публичный API ----------

  function initRiver(w) {
    const r = (w && w.river) ? w.river : null;
    riverPath = (r && Array.isArray(r.path)) ? r.path : [];
    riverCellSet = new Set();
    for (let i = 0; i < riverPath.length; i++) riverCellSet.add(riverPath[i].index);
    riverReachesOcean = !!(r && r.reachesOcean);
    riverFlowRate = RIVER_BASE_FLOW;   // слабый постоянный сток сразу
    riverOverflowVol = 0;
  }

  function init(w) {
    world = w;
    clouds = [];
    raindrops = [];
    spawnAccumulator = 0;
    oceanCellsCache = null;
    initLake(w);
    initAquifers(w);
    initRiver(w);
  }

  function reset() {
    clouds = [];
    raindrops = [];
    spawnAccumulator = 0;
    // Живое озеро — вернуть стартовую текущую воду (статичная чаша не менялась).
    lakeVolume = lakeInitialVol;
    recomputeLake();
    // Аквиферы — снова полные.
    initAquifers(world);
    // Река — русло статично, поток возвращается к слабому постоянному стоку.
    riverFlowRate = RIVER_BASE_FLOW;
    riverOverflowVol = 0;
  }

  /**
   * Шаг физики.
   * @param {number} dt — секунды реального времени
   * @param {object} timeState — GeoSim.Time.getState() (может быть null)
   */
  function update(dt, timeState) {
    if (!world) return;
    if (timeState && timeState.paused) return;

    const speedMul = (timeState && timeState.speedMultiplier) || 1;
    let remaining = dt * speedMul;
    if (remaining <= 0) return;

    // На высоких скоростях делим кадр на подшаги MAX_SIM_STEP, чтобы облака
    // не «телепортировались» и при этом проходили реальный путь за игровое время.
    // Ограничение числа подшагов защищает от зависания при редком лаг-спайке.
    for (let step = 0; step < 600 && remaining > 1e-9; step++) {
      const effDt = Math.min(remaining, MAX_SIM_STEP);
      remaining -= effDt;

      const hour = getHourSafe(timeState);
      const diurnalCos = Math.cos(2 * Math.PI * (hour - 15) / 24);
      const dayFactor = Math.max(0, diurnalCos);   // 1 в 15:00, 0 в 03:00

      // 1. Возможно, новое облако
      trySpawnCloud(effDt, dayFactor, timeState);

      // 2. Движение и умирание (alpha)
      for (let i = 0; i < clouds.length; i++) {
        const cloud = clouds[i];
        cloud.life += effDt;

        if (cloud.dying) {
          cloud.alpha -= effDt * 0.4;
        } else {
          const windScale = cloud.raining ? 0.3 : 1.0;   // дождевые тучи тяжёлые
          applyWind(cloud, effDt * windScale, hour);
        }
      }

      // 3. Столкновения — после движения
      resolveCollisions();

      // 4. Конденсация / дождь / естественное старение
      let lakeRain = 0;   // влага, выпавшая над чашей озера за шаг
      for (let i = 0; i < clouds.length; i++) {
        const cloud = clouds[i];
        if (cloud.dying) continue;

        const temp     = getTemperature(cloud.x, cloud.y, timeState);
        const condense = cloud.dewPoint - temp;

        if (condense > 0 && cloud.moisture > 0) {
          cloud.raining = true;
          const intensity = Math.min(1, condense * 0.12);
          const beforeMoisture = cloud.moisture;
          cloud.moisture = Math.max(0, cloud.moisture - intensity * effDt * 0.3);
          const dMoisture = beforeMoisture - cloud.moisture;
          if (dMoisture > 0) {
            if (cloudOverLake(cloud)) {
              lakeRain += dMoisture;
            } else if (isLandCell(cloud.x, cloud.y)) {
              rechargeAquifersAt(cloud.x, cloud.y, dMoisture);
            }
            // дождь над океаном не учитываем в балансе острова
          }

          const dropsPerSec = 10 + 30 * intensity;
          const expected    = dropsPerSec * effDt;
          const count       = Math.floor(expected) + (Math.random() < (expected % 1) ? 1 : 0);
          for (let k = 0; k < count; k++) spawnRaindrop(cloud);

          if (cloud.moisture <= 0) cloud.dying = true;
        } else {
          cloud.raining = false;
          if (cloud.life > CLOUD_MAX_LIFE) cloud.dying = true;
        }
      }

      // 5. Удаление исчезнувших
      for (let i = clouds.length - 1; i >= 0; i--) {
        if (clouds[i].alpha <= 0.01) clouds.splice(i, 1);
      }

      // 6. Капли
      updateRaindrops(effDt);

      // 7. Гидрология: ключи, дождь/испарение озера (инфильтрация учтена в шаге 4).
      updateLake(effDt, lakeRain);
    }
  }

  function getClouds()    { return clouds; }
  function getRaindrops() { return raindrops; }

  // ---------- Живое озеро: публичное чтение текущей воды ----------
  // Статичная чаша (world.lakeBasin/lakeDepth/lakeLevel/lakeSpillPoint) не меняется;
  // текущая вода — отдельный динамический слой ниже.

  function getLakeWaterLevel() { return lakeWaterLevel; }            // raw текущий уровень
  function getLakeWaterVolume() { return lakeVolume; }               // текущий объём (клетки²)
  function getLakeWaterCells() { return lakeWaterCells; }            // мокрые клетки
  function getLakeWaterCellCount() { return lakeWaterCells.length; }
  function isLakeWater(gx, gy) { return isCurrentWaterCell(gx, gy); }

  /** Текущая глубина воды в клетке raw; 0 — если сухо. */
  function getLakeWaterDepth(gx, gy) {
    if (!world || !isCurrentWaterCell(gx, gy)) return 0;
    const i = clamp(Math.floor(gy), 0, world.height - 1) * world.width + clamp(Math.floor(gx), 0, world.width - 1);
    return Math.max(0, lakeWaterLevel - world.elevation[i]);
  }

  /** Снимок состояния живого озера: статика чаши отдельно от текущей воды. */
  function getLakeState() {
    const Lake = lakeModule();
    const spill = (world && world.lakeSpillPoint) ? world.lakeSpillPoint : null;
    return {
      // статичная чаша (неизменна):
      basinCellCount: lakeBasinCells.length,
      minBottom: lakeMinBottom,
      initialLevel: lakeInitialLevel,
      initialVolume: lakeInitialVol,
      initialLevelMeters: (world && Lake) ? Lake.levelToMeters(world, lakeInitialLevel) : 0,
      spillPoint: spill ? { x: spill.x, y: spill.y, elevation: spill.elevation } : null,
      spillLimit: lakeSpillLimit,
      capacity: lakeCapacity,
      // текущая вода (динамически):
      waterLevel: lakeWaterLevel,
      waterLevelMeters: getLakeWaterLevelMeters(),
      volume: lakeVolume,
      waterCellCount: lakeWaterCells.length,
      belowSpill: lakeWaterLevel < lakeSpillLimit
    };
  }

  function getAquifersState() {
    const aquifers = (world && Array.isArray(world.aquifers)) ? world.aquifers : [];
    return aquifers.map(function (a) {
      const cap = a.capacity || 0;
      const vol = aquiferVolumes[a.id] || 0;
      return {
        id: a.id,
        x: a.x, y: a.y,
        kind: a.kind,
        capacity: cap,
        volume: vol,
        fill: cap > 0 ? clamp(vol / cap, 0, 1) : 0
      };
    });
  }

  function getSprings() {
    return springs.slice();
  }

  function getSpringFlowRate(id) {
    const v = springFlowRates[id];
    return (typeof v === 'number' && isFinite(v)) ? v : 0;
  }

  function getRiverFlowRate() { return riverFlowRate; }

  function getRiverVisualStrength() {
    if (!isFinite(riverFlowRate) || riverFlowRate <= 0) return 0;
    const linear = clamp(riverFlowRate / RIVER_FLOW_REF, 0, 1);
    return Math.sqrt(linear); // кривая: слабый постоянный сток заметен глазом
  }

  function isRiverCell(gx, gy) {
    if (!world || riverCellSet.size === 0) return false;
    const x = clamp(Math.floor(gx), 0, world.width - 1);
    const y = clamp(Math.floor(gy), 0, world.height - 1);
    return riverCellSet.has(y * world.width + x);
  }

  function getRiverState() {
    const src = (world && world.river && world.river.source) ? world.river.source : null;
    return {
      source: src ? { x: src.x, y: src.y, elevation: src.elevation } : null,
      pathLength: riverPath.length,
      reachesOcean: riverReachesOcean,
      flowRate: riverFlowRate,
      overflowVolume: riverOverflowVol,
      visualStrength: getRiverVisualStrength(),
      active: riverFlowRate > 0.00001
    };
  }

  function getRiverPath() { return riverPath; }

  GeoSim.Simulation = {
    init:            init,
    reset:           reset,
    update:          update,
    getTemperature:  getTemperature,
    getClouds:       getClouds,
    getRaindrops:    getRaindrops,
    // Живое озеро:
    getLakeWaterLevel:      getLakeWaterLevel,
    getLakeWaterLevelMeters: getLakeWaterLevelMeters,
    getLakeWaterVolume:     getLakeWaterVolume,
    getLakeWaterCells:      getLakeWaterCells,
    getLakeWaterCellCount:  getLakeWaterCellCount,
    getLakeWaterDepth:      getLakeWaterDepth,
    getLakeWaterDepthMeters: getLakeWaterDepthMeters,
    isLakeWater:            isLakeWater,
    getLakeState:           getLakeState,
    // Подземные воды / ключи:
    getAquifersState:  getAquifersState,
    getSprings:        getSprings,
    getSpringFlowRate: getSpringFlowRate,
    // Река:
    getRiverState:          getRiverState,
    getRiverFlowRate:       getRiverFlowRate,
    getRiverVisualStrength: getRiverVisualStrength,
    getRiverPath:           getRiverPath,
    isRiverCell:            isRiverCell,
    // Константы модели (для доков/проверок):
    LAKE_EVAP_RATE:         LAKE_EVAP_RATE,
    LAKE_RAIN_SCALE:        LAKE_RAIN_SCALE,
    GROUND_RECHARGE_SCALE:  GROUND_RECHARGE_SCALE,
    RIVER_FLOW_REF:         RIVER_FLOW_REF,
    RIVER_FLOW_DECAY:       RIVER_FLOW_DECAY,
    RIVER_BASE_FLOW:        RIVER_BASE_FLOW
  };
})(window.GeoSim);