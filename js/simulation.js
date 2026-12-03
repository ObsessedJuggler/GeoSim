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
 *   если облако не дождит и life > 90 с → dying (естественное старение)
 *
 * Ветер:
 *   cos(2π·(h−15)/24)·0.5 кл/с     — днём к центру острова, ночью к берегу
 *   сглажено, без резких скачков.
 *
 * Экспорт: window.GeoSim.Simulation
 */

window.GeoSim = window.GeoSim || {};

(function (GeoSim) {
  'use strict';

  // ---------- Константы ----------

  const MAX_CLOUDS        = 12;    // 12–18 по ТЗ; выбрано по нижней границе для слабых ноутбуков
  const MAX_RAINDROPS     = 500;   // safety cap
  const SPAWN_RATE_DAY    = 0.5;   // облаков/сек при полном дне
  const SPAWN_RATE_NIGHT  = 0.08;  // облаков/сек ночью
  const MAX_SIM_STEP      = 0.15;  // сек — клампим, чтобы на 256x не телепортировались
  const CLOUD_MAX_LIFE    = 90;    // сек без дождя → естественное старение

  // ---------- Состояние ----------

  let world            = null;
  let clouds           = [];
  let raindrops        = [];
  let spawnAccumulator = 0;
  let oceanCellsCache  = null;  // массив {x, y} водных клеток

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

    // 2. Высота. Для озера — поверхность воды, не сухое дно.
    const isLake = world.isLakeBasin(x, y);
    let elevM = world.getElevationMeters(x, y);
    if (isLake) elevM = world.lakeLevelMeters;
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

    // 4. Теневой северо-восточный склон (солнце с ЮЗ); вода не затеняется склоном
    if (!isLake && biome >= 2 && biome <= 5) {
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

    // Сглаженный бриз: +0.5 днём (к центру), −0.5 ночью (к краям).
    // Ноль на 09:00 и 21:00 — естественная смена морского/берегового бриза.
    const phase    = Math.cos(2 * Math.PI * (hour - 15) / 24);
    const strength = phase * 0.5;

    cloud.x += (dx / dist) * strength * dt;
    cloud.y += (dy / dist) * strength * dt;

    // Небольшое случайное блуждание для натуральности
    cloud.x += (Math.random() - 0.5) * 0.35 * dt;
    cloud.y += (Math.random() - 0.5) * 0.35 * dt;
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

  // ---------- Публичный API ----------

  function init(w) {
    world = w;
    clouds = [];
    raindrops = [];
    spawnAccumulator = 0;
    oceanCellsCache = null;
  }

  function reset() {
    clouds = [];
    raindrops = [];
    spawnAccumulator = 0;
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
    const effDt = Math.min(dt * speedMul, MAX_SIM_STEP);
    if (effDt <= 0) return;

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
    for (let i = 0; i < clouds.length; i++) {
      const cloud = clouds[i];
      if (cloud.dying) continue;

      const temp     = getTemperature(cloud.x, cloud.y, timeState);
      const condense = cloud.dewPoint - temp;

      if (condense > 0 && cloud.moisture > 0) {
        cloud.raining = true;
        const intensity = Math.min(1, condense * 0.12);
        cloud.moisture = Math.max(0, cloud.moisture - intensity * effDt * 0.3);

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
  }

  function getClouds()    { return clouds; }
  function getRaindrops() { return raindrops; }

  GeoSim.Simulation = {
    init:            init,
    reset:           reset,
    update:          update,
    getTemperature:  getTemperature,
    getClouds:       getClouds,
    getRaindrops:    getRaindrops
  };
})(window.GeoSim);