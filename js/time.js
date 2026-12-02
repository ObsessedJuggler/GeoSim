/**
 * js/time.js
 * Игровое время: 1 игровой час = 2 реальные минуты (1 реальная сек = 30 игровых сек).
 * Старт: Год 1, Месяц 1, День 1, 08:00.
 *
 * Особенности:
 *   — календарь: 28 дней в месяце, 12 месяцев в году (336 дней);
 *   — отдельный счётчик лунных суток (1..28), переключается ровно в 19:00;
 *   — восход Луны 19:00, заход 07:00 (isMoonUp);
 *   — ночная альфа: 0.80 (новолуние) … 0.35 (полнолуние), симметрично по фазе;
 *   — сумерки длиной 2 часа:
 *       рассвет 05:00–07:00 (ночь→алый→мёд→прозрачность),
 *       день    07:00–19:00 (полная прозрачность),
 *       закат   19:00–21:00 (мёд→алый→ночь);
 *   — stepSpeed(dir) для пошагового изменения скорости колёсиком (без заворачивания).
 *
 * Экспорт: window.GeoSim.Time
 */

window.GeoSim = window.GeoSim || {};

(function (GeoSim) {
  'use strict';

  const GAME_SEC_PER_REAL_SEC = 30;
  const SEC_PER_HOUR          = 3600;
  const HOURS_PER_DAY         = 24;
  const DAYS_PER_MONTH        = 28;
  const DAYS_PER_YEAR         = 12 * DAYS_PER_MONTH;   // 336
  const START_HOUR            = 8;

  const MOON_RISE_HOUR        = 19;
  const MOON_SET_HOUR         = 7;
  const LUNAR_SHIFT_SEC       = (24 - MOON_RISE_HOUR) * SEC_PER_HOUR; // 5 ч

  const SPEEDS                = [1, 2, 4, 8, 16, 32, 64, 128, 256];

  // Ночная калибровка
  const NIGHT_ALPHA_DARKEST   = 0.80;   // новолуние
  const NIGHT_ALPHA_LIGHTEST  = 0.35;   // полнолуние
  const NIGHT_ALPHA_RANGE     = NIGHT_ALPHA_DARKEST - NIGHT_ALPHA_LIGHTEST;

  // Палитра рассвета/заката
  const C_SCARLET = { r: 215, g: 105, b: 95  };  // приглушённый терракотово-коралловый алый
  const C_HONEY   = { r: 255, g: 195, b: 70  };  // медово-золотистый
  const C_NIGHT   = { r: 10,  g: 20,  b: 50  };  // ночной тёмно-синий

  // --- Внутреннее состояние ---
  let gameSeconds      = START_HOUR * SEC_PER_HOUR;
  let paused           = false;
  let speedMultiplier  = 1;

  // ---------- Календарь ----------

  function getDay() {
    return Math.floor(gameSeconds / (HOURS_PER_DAY * SEC_PER_HOUR)) + 1;
  }
  function getYear() {
    return Math.floor((getDay() - 1) / DAYS_PER_YEAR) + 1;
  }
  function getMonth() {
    return Math.floor(((getDay() - 1) % DAYS_PER_YEAR) / DAYS_PER_MONTH) + 1;
  }
  function getDayInMonth() {
    return ((getDay() - 1) % DAYS_PER_MONTH) + 1;
  }
  function getHour() {
    return (gameSeconds % (HOURS_PER_DAY * SEC_PER_HOUR)) / SEC_PER_HOUR;
  }
  function getHours()   { return Math.floor(getHour()); }
  function getMinutes() { return Math.floor((getHour() - getHours()) * 60); }

  // ---------- Луна ----------

  function getLunarDay() {
    const lunarSeconds = gameSeconds + LUNAR_SHIFT_SEC;
    const raw = Math.floor(lunarSeconds / (HOURS_PER_DAY * SEC_PER_HOUR));
    return (raw % DAYS_PER_MONTH) + 1;
  }

  function getMoonPhase() {
    return (getLunarDay() - 1) / DAYS_PER_MONTH;
  }

  function getMoonIllumination() {
    const phase = getMoonPhase();
    return (1 - Math.cos(phase * 2 * Math.PI)) / 2;
  }

  function getMoonPhaseName() {
    const d = getLunarDay();
    if (d === 1)  return 'Новолуние';
    if (d <= 7)   return 'Растущий Месяц';
    if (d === 8)  return 'Первая четверть';
    if (d <= 14)  return 'Растущая Луна';
    if (d === 15) return 'Полнолуние';
    if (d <= 21)  return 'Убывающая Луна';
    if (d === 22) return 'Третья четверть';
    return 'Убывающий Месяц';
  }

  function isMoonUp() {
    const h = getHour();
    return h >= MOON_RISE_HOUR || h < MOON_SET_HOUR;
  }

  // ---------- Управление временем ----------

  function update(dtRealSec) {
    if (paused) return;
    gameSeconds += dtRealSec * GAME_SEC_PER_REAL_SEC * speedMultiplier;
  }

  function togglePause() {
    paused = !paused;
    return paused;
  }

  function cycleSpeed() {
    const i = SPEEDS.indexOf(speedMultiplier);
    speedMultiplier = SPEEDS[(i + 1) % SPEEDS.length];
    return speedMultiplier;
  }

  function stepSpeed(dir) {
    const i = SPEEDS.indexOf(speedMultiplier);
    const next = i + (dir > 0 ? 1 : -1);
    const clamped = Math.max(0, Math.min(SPEEDS.length - 1, next));
    speedMultiplier = SPEEDS[clamped];
    return speedMultiplier;
  }

  function reset() {
    gameSeconds = START_HOUR * SEC_PER_HOUR;
    paused = false;
    speedMultiplier = 1;
  }

  // ---------- Тонировка ----------

  function lerp(a, b, t) { return a + (b - a) * t; }

  /**
   * Суточная тонировка карты.
   * Возвращает {r,g,b,a}; при a=0 слой не рисуется.
   *
   * Ночь 21:00–05:00: C_NIGHT, alpha = nightA.
   *
   * Рассвет 05:00–07:00 (t = (hour−5)/2, 0..1):
   *   05:00–05:36 (t 0.0–0.3): ночь → алый,   alpha nightA → nightA·0.75
   *   05:36–06:00 (t 0.3–0.5): алый → мёд,    alpha nightA·0.75 → nightA·0.6
   *   06:00–07:00 (t 0.5–1.0): мёд,           alpha nightA·0.6 → 0
   *
   * День 07:00–19:00: полная прозрачность.
   *
   * Закат 19:00–21:00 (t = (hour−19)/2, 0..1):
   *   19:00–20:24 (t 0.0–0.7): мёд, alpha 0 → 0.38
   *   20:24–20:42 (k 0.0–0.5): мёд → алый,   alpha 0.38 → 0.5
   *   20:42–21:00 (k 0.5–1.0): алый → ночь,  alpha 0.5 → nightA
   */
  function getTimeTint() {
    const hour = getHour();
    const moonLight = getMoonIllumination();
    const nightA = NIGHT_ALPHA_DARKEST - moonLight * NIGHT_ALPHA_RANGE;

    // --- Ночь ---
    if (hour < 5 || hour >= 21) {
      return { r: C_NIGHT.r, g: C_NIGHT.g, b: C_NIGHT.b, a: nightA };
    }

    // --- Рассвет 05:00–07:00 ---
    if (hour < 7) {
      const t = (hour - 5) / 2; // 0..1

      if (t < 0.3) {
        // 05:00–05:36: ночь → алый
        const k = t / 0.3;
        return {
          r: Math.round(lerp(C_NIGHT.r,   C_SCARLET.r, k)),
          g: Math.round(lerp(C_NIGHT.g,   C_SCARLET.g, k)),
          b: Math.round(lerp(C_NIGHT.b,   C_SCARLET.b, k)),
          a: lerp(nightA, nightA * 0.75, k)
        };
      } else if (t < 0.5) {
        // 05:36–06:00: алый → мёд
        const k = (t - 0.3) / 0.2;
        return {
          r: Math.round(lerp(C_SCARLET.r, C_HONEY.r, k)),
          g: Math.round(lerp(C_SCARLET.g, C_HONEY.g, k)),
          b: Math.round(lerp(C_SCARLET.b, C_HONEY.b, k)),
          a: lerp(nightA * 0.75, nightA * 0.6, k)
        };
      } else {
        // 06:00–07:00: мёд → прозрачность
        const k = (t - 0.5) / 0.5;
        return {
          r: C_HONEY.r,
          g: C_HONEY.g,
          b: C_HONEY.b,
          a: lerp(nightA * 0.6, 0, k)
        };
      }
    }

    // --- День 07:00–19:00 ---
    if (hour < 19) {
      return { r: 0, g: 0, b: 0, a: 0 };
    }

    // --- Закат 19:00–21:00 ---
    const t = (hour - 19) / 2; // 0..1

    if (t < 0.7) {
      // 19:00–20:24: мёд, alpha 0 → 0.38
      const k = t / 0.7;
      return {
        r: C_HONEY.r,
        g: C_HONEY.g,
        b: C_HONEY.b,
        a: lerp(0, 0.38, k)
      };
    }

    const k = (t - 0.7) / 0.3; // 0..1

    if (k < 0.5) {
      // 20:24–20:42: мёд → алый, alpha 0.38 → 0.5
      const kk = k / 0.5;
      return {
        r: Math.round(lerp(C_HONEY.r,   C_SCARLET.r, kk)),
        g: Math.round(lerp(C_HONEY.g,   C_SCARLET.g, kk)),
        b: Math.round(lerp(C_HONEY.b,   C_SCARLET.b, kk)),
        a: lerp(0.38, 0.5, kk)
      };
    } else {
      // 20:42–21:00: алый → ночь, alpha 0.5 → nightA
      const kk = (k - 0.5) / 0.5;
      return {
        r: Math.round(lerp(C_SCARLET.r, C_NIGHT.r, kk)),
        g: Math.round(lerp(C_SCARLET.g, C_NIGHT.g, kk)),
        b: Math.round(lerp(C_SCARLET.b, C_NIGHT.b, kk)),
        a: lerp(0.5, nightA, kk)
      };
    }
  }

  function getState() {
    return {
      gameSeconds,
      paused,
      speedMultiplier,
      day: getDay(),
      year: getYear(),
      month: getMonth(),
      dayInMonth: getDayInMonth(),
      lunarDay: getLunarDay(),
      hour: getHour(),
      hours: getHours(),
      minutes: getMinutes(),
      moonPhase: getMoonPhase(),
      moonIllumination: getMoonIllumination(),
      moonPhaseName: getMoonPhaseName(),
      moonUp: isMoonUp()
    };
  }

  GeoSim.Time = {
    update,
    togglePause,
    cycleSpeed,
    stepSpeed,
    reset,
    getState,
    getHour,
    getYear,
    getMonth,
    getDayInMonth,
    getLunarDay,
    getMoonPhase,
    getMoonIllumination,
    getMoonPhaseName,
    isMoonUp,
    getTimeTint,
    isPaused: () => paused,
    getSpeed: () => speedMultiplier,
    GAME_SEC_PER_REAL_SEC,
    SPEEDS,
    DAYS_PER_MONTH,
    DAYS_PER_YEAR,
    MOON_RISE_HOUR,
    MOON_SET_HOUR
  };
})(window.GeoSim);