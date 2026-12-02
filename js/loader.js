/**
 * js/loader.js
 * Процедурная 2D-анимация на мини-холсте экрана загрузки (280×160).
 *
 * Композиция:
 *   — пасмурное серое небо на всю ширину;
 *   — массивный склон: приглушённый оливковый холм выходит с ~48% ширины
 *     у кромки воды и плавно (через градиент) переходит в серую скалу,
 *     уходящую вершиной и правой стороной за верхний и правый края холста;
 *   — вода во всю ширину в нижней трети, лёгкая рябь;
 *   — ОЧЕНЬ ШИРОКАЯ кучево-дождевая туча: правый край на месте,
 *     левый — вытянут за пределы холста; плоское основание;
 *     объём через вертикальный градиент «светлый пепел → свинцовый низ»;
 *   — тонкий косой дождь падает из основания тучи на ВСЮ видимую ширину:
 *     на океан слева, на склон горы справа.
 */

window.GeoSim = window.GeoSim || {};

(function (GeoSim) {
  'use strict';

  var canvas = null;
  var ctx = null;
  var rafId = null;
  var startTime = 0;
  var lastTime = 0;
  var drops = [];

  // Доли раскладки
  var LAND_START_X_RATIO   = 0.48;   // где начинается холм
  var SEA_TOP_RATIO        = 0.68;   // уровень воды (нижняя треть)
  var CLOUD_BOTTOM_Y_RATIO = 0.28;   // плоское основание тучи
  var RAIN_MAX_X_RATIO     = 0.84;   // правая граница разлёта капель

  // Кэш геометрии текущего кадра
  var geo = {};

  /** Пересчитывает геометрию под фактический размер canvas. */
  function computeGeometry() {
    var W = canvas.width;
    var H = canvas.height;
    geo.W = W;
    geo.H = H;
    geo.xStart        = W * LAND_START_X_RATIO;
    geo.seaTop        = H * SEA_TOP_RATIO;
    geo.cloudBottomY  = H * CLOUD_BOTTOM_Y_RATIO;
  }

  /**
   * Y-координата поверхности суши при данном x.
   * Слева от xStart — null (только небо и вода).
   * Справа — возрастающая кривая, уходящая выше верха холста.
   */
  function landSurfaceY(x) {
    if (x < geo.xStart) return null;
    var p = (x - geo.xStart) / (geo.W - geo.xStart);
    var y = geo.seaTop - p * p * (geo.seaTop + 70);
    y += Math.sin(p * 5  + 0.6) * 4 * (1 - p * 0.5)
       + Math.sin(p * 12 + 2.0) * 2 * (1 - p)
       + Math.sin(p * 3  + 1.5) * 3 * (1 - p);
    return y;
  }

  /** Инициализация массива капель дождя по всей ширине тучи. */
  function resetDrops() {
    drops.length = 0;
    for (var i = 0; i < 80; i++) {
      drops.push({
        x: -20 + Math.random() * (geo.W * RAIN_MAX_X_RATIO + 20),
        y: geo.cloudBottomY + 2 + Math.random() * 14,
        speed: 50 + Math.random() * 55,
        len: 5 + Math.random() * 6
      });
    }
  }

  // ---------- Сцена ----------

  function drawScene(now) {
    var dt = Math.min(0.05, (now - lastTime) / 1000) || 0;
    lastTime = now;
    var t = (now - startTime) / 1000;

    drawSky();
    drawMountain();
    drawWater(t);
    drawCloud(t);
    drawRain(dt);
  }

  /** 1. Небо — тёмно-серое, пасмурное. */
  function drawSky() {
    var W = geo.W, H = geo.H;
    var sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0,    '#33383f');
    sky.addColorStop(0.55, '#484e56');
    sky.addColorStop(1,    '#5a6068');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);
  }

  /**
   * 2. Массивный склон: оливковый холм → серая скала через градиент.
   * Вершина и правая сторона обрезаются краями холста.
   */
  function drawMountain() {
    var W = geo.W, H = geo.H;
    var xStart = geo.xStart;
    var seaTop = geo.seaTop;

    var landGrad = ctx.createLinearGradient(xStart, seaTop, W + 30, -40);
    landGrad.addColorStop(0.00, '#5a6048');
    landGrad.addColorStop(0.28, '#4f5541');
    landGrad.addColorStop(0.52, '#5a5f54');
    landGrad.addColorStop(0.75, '#6e7278');
    landGrad.addColorStop(1.00, '#868a90');

    ctx.beginPath();
    ctx.moveTo(xStart, H + 2);
    ctx.lineTo(xStart, seaTop);
    for (var x = xStart; x <= W; x += 2) {
      ctx.lineTo(x, landSurfaceY(x));
    }
    ctx.lineTo(W, H + 2);
    ctx.closePath();
    ctx.fillStyle = landGrad;
    ctx.fill();

    // Мягкая тень по правому склону для объёма
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(xStart, H + 2);
    ctx.lineTo(xStart, seaTop);
    for (var x2 = xStart; x2 <= W; x2 += 2) {
      ctx.lineTo(x2, landSurfaceY(x2));
    }
    ctx.lineTo(W, H + 2);
    ctx.closePath();
    ctx.clip();

    var shadeGrad = ctx.createLinearGradient(W, 0, xStart, H);
    shadeGrad.addColorStop(0,   'rgba(0, 0, 0, 0.18)');
    shadeGrad.addColorStop(0.6, 'rgba(0, 0, 0, 0.00)');
    ctx.fillStyle = shadeGrad;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  /** 3. Вода — во всю ширину, лёгкая спокойная рябь. */
  function drawWater(t) {
    var W = geo.W, H = geo.H, seaTop = geo.seaTop;

    ctx.beginPath();
    ctx.moveTo(0, H);
    for (var wx = 0; wx <= W; wx += 2) {
      var wy = seaTop
             + Math.sin(wx * 0.07 + t * 1.5) * 1.3
             + Math.sin(wx * 0.18 + t * 1.1) * 0.6;
      ctx.lineTo(wx, wy);
    }
    ctx.lineTo(W, H);
    ctx.closePath();
    var waterGrad = ctx.createLinearGradient(0, seaTop, 0, H);
    waterGrad.addColorStop(0, '#525c68');
    waterGrad.addColorStop(1, '#363d46');
    ctx.fillStyle = waterGrad;
    ctx.fill();

    ctx.strokeStyle = 'rgba(190, 205, 220, 0.10)';
    ctx.lineWidth = 1;
    for (var k = 0; k < 3; k++) {
      ctx.beginPath();
      for (var rx = 0; rx <= W; rx += 4) {
        var ry = seaTop + 9 + k * 11
               + Math.sin(rx * 0.08 + t * 0.9 + k * 0.7) * 1.1;
        if (rx === 0) ctx.moveTo(rx, ry); else ctx.lineTo(rx, ry);
      }
      ctx.stroke();
    }
  }

  /**
   * 4. Широкая кучево-дождевая туча.
   * 10 овалов с абсолютными X-долями; левый уходит за край холста,
   * правый совпадает с прежним (~0.88W). Обрезается по плоскому основанию.
   */
  function drawCloud(t) {
    var W = geo.W;
    var bottomY = geo.cloudBottomY;
    var drift = Math.sin(t * 0.15) * 2;

    // xR — доля ширины; yOff — смещение вверх от основания; rx/ry — радиусы
    var puffs = [
      { xR: 0.02, yOff:  -8, rx: 20, ry: 11 },  // выходит за левый край
      { xR: 0.10, yOff: -14, rx: 24, ry: 15 },
      { xR: 0.20, yOff: -10, rx: 22, ry: 13 },
      { xR: 0.30, yOff: -18, rx: 24, ry: 16 },
      { xR: 0.42, yOff: -24, rx: 28, ry: 19 },  // главный купол
      { xR: 0.54, yOff: -18, rx: 24, ry: 16 },
      { xR: 0.64, yOff: -26, rx: 22, ry: 15 },  // вторая «шапка»
      { xR: 0.72, yOff: -12, rx: 20, ry: 13 },
      { xR: 0.80, yOff:  -8, rx: 18, ry: 11 },
      { xR: 0.88, yOff: -16, rx: 16, ry: 11 }   // правый край (тот же, что был)
    ];

    var cloudGrad = ctx.createLinearGradient(0, bottomY - 46, 0, bottomY);
    cloudGrad.addColorStop(0.00, 'rgba(150, 155, 162, 0.88)');
    cloudGrad.addColorStop(0.45, 'rgba(100, 106, 114, 0.92)');
    cloudGrad.addColorStop(1.00, 'rgba( 48,  53,  60, 0.96)');

    // Клип по плоскому основанию: всё ниже bottomY — не рисуется
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, bottomY);
    ctx.clip();

    ctx.fillStyle = cloudGrad;
    for (var i = 0; i < puffs.length; i++) {
      var p = puffs[i];
      ctx.beginPath();
      ctx.ellipse(
        p.xR * W + drift, bottomY + p.yOff,
        p.rx, p.ry, 0, 0, Math.PI * 2
      );
      ctx.fill();
    }
    ctx.restore();

    // Тонкая тёмная линия — «срез» плоского основания
    ctx.strokeStyle = 'rgba(30, 34, 40, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-20 + drift, bottomY - 0.5);
    ctx.lineTo(W + drift,   bottomY - 0.5);
    ctx.stroke();
  }

  /** 5. Дождь: тонкие косые капли из основания тучи на всю видимую поверхность. */
  function drawRain(dt) {
    ctx.strokeStyle = 'rgba(175, 190, 205, 0.42)';
    ctx.lineWidth = 0.8;

    for (var i = 0; i < drops.length; i++) {
      var d = drops[i];
      d.y += d.speed * dt;
      d.x += d.speed * 0.10 * dt;

      // Поверхность: океан слева или склон горы справа
      var surf = landSurfaceY(d.x);
      if (surf === null) surf = geo.seaTop;
      if (surf < 2)      surf = geo.seaTop;   // скала ушла выше холста — ведём к океану

      if (d.y > surf) {
        d.x = -20 + Math.random() * (geo.W * RAIN_MAX_X_RATIO + 20);
        d.y = geo.cloudBottomY + 2 + Math.random() * 3;
      }

      ctx.beginPath();
      ctx.moveTo(d.x, d.y);
      ctx.lineTo(d.x - d.len * 0.15, d.y - d.len);
      ctx.stroke();
    }
  }

  // ---------- Жизненный цикл ----------

  function loop(now) {
    drawScene(now);
    rafId = requestAnimationFrame(loop);
  }

  function start(c) {
    canvas = c;
    if (!canvas) return;
    ctx = canvas.getContext('2d');
    computeGeometry();
    resetDrops();
    startTime = performance.now();
    lastTime = startTime;
    if (rafId !== null) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(loop);
  }

  function stop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  GeoSim.Loader = {
    start: start,
    stop: stop
  };
})(window.GeoSim);