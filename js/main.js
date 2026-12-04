/**
 * js/main.js
 * Три экрана + игровой RAF-цикл + виджет времени + живой инспектор.
 * В игровом цикле: Time.update → Simulation.update → отрисовка (раз в ~33 мс)
 * → обновление виджета и инспектора (раз в ~100 мс).
 */

window.GeoSim = window.GeoSim || {};

(function (GeoSim) {
  'use strict';

  let canvas = null;
  let world = null;
  let isLoading = false;
  let loadingTimers = [];

  let rafId = null;
  let gameScreenActive = false;
  let lastFrameTime = 0;
  let lastDrawTime = 0;
  let lastUiUpdate = 0;
  let lastLunarDay = -1;

  // Последняя клетка, над которой был курсор (для живого обновления инспектора)
  let lastInspectCell = null;

  // ---------- Утилиты ----------

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function fmtCoord(v) { return v > 0 ? '+' + v : String(v); }
  function fmtTemp(t) {
    return (t >= 0 ? '+' : '') + t.toFixed(1) + ' °C';
  }

  function randomSeedString() {
    const A = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let s = '';
    for (let i = 0; i < 8; i++) s += A[Math.floor(Math.random() * A.length)];
    return s;
  }

  function showScreen(name) {
    const screens = document.querySelectorAll('.screen');
    for (let i = 0; i < screens.length; i++) screens[i].classList.remove('active');
    const target = document.getElementById('screen-' + name);
    if (target) target.classList.add('active');
    gameScreenActive = (name === 'game');
  }

  function fitCanvas() {
    if (!canvas) return;
    const pad = 40;
    const size = Math.max(240, Math.min(window.innerWidth - pad, window.innerHeight - pad));
    canvas.width = size;
    canvas.height = size;
    canvas.style.width = size + 'px';
    canvas.style.height = size + 'px';
    if (world) {
      GeoSim.Renderer.setTimeTint(GeoSim.Time.getTimeTint());
      GeoSim.Renderer.blit();
    }
  }

  function hideInspector() {
    lastInspectCell = null;
    const el = document.getElementById('inspector');
    if (el) el.classList.add('hidden');
  }

  // ---------- Инспектор ----------

  function fillInspector(gx, gy) {
    const cxOff = Math.floor(world.width / 2);
    const cyOff = Math.floor(world.height / 2);
    const dispX = gx - cxOff;
    const dispY = cyOff - gy;

    // Живое озеро: статичная чаша отделена от ТЕКУЩЕЙ воды.
    // inBasin — клетка в статичной чаше; wet — сейчас под водой.
    const sim = GeoSim.Simulation;
    const inBasin = world.isLakeBasin(gx, gy);
    const wet = (sim && typeof sim.isLakeWater === 'function')
              ? sim.isLakeWater(gx, gy)
              : inBasin;
    // Для мокрой клетки «высота» — ТЕКУЩИЙ уровень воды, не сухое дно.
    const waterLevelM = (sim && typeof sim.getLakeWaterLevelMeters === 'function')
                      ? sim.getLakeWaterLevelMeters()
                      : world.lakeLevelMeters;
    const elevM = wet ? waterLevelM : world.getElevationMeters(gx, gy);
    const depthM = (wet && sim && typeof sim.getLakeWaterDepthMeters === 'function')
                 ? sim.getLakeWaterDepthMeters(gx, gy)
                 : 0;
    const temp  = sim && sim.getTemperature ? sim.getTemperature(gx, gy) : null;

    let springText = '—';
    if (world.springs && GeoSim.Hydrology && typeof GeoSim.Hydrology.springAt === 'function') {
      const sp = GeoSim.Hydrology.springAt(world.springs, gx, gy);
      if (sp) {
        const flow = (sim && typeof sim.getSpringFlowRate === 'function') ? sim.getSpringFlowRate(sp.id) : 0;
        const active = flow > 0.00001;
        const kind = sp.kind === 'lake' ? 'дно озера' : (sp.label || 'ключ');
        springText = (sp.kind === 'lake' ? 'подземный ключ' : 'ключ') + ' (' + kind + ')' + (active ? '' : ', пересох');
      }
    }

    let riverText = '—';
    if (sim && typeof sim.isRiverCell === 'function' && sim.isRiverCell(gx, gy)) {
      const rs = (typeof sim.getRiverState === 'function') ? sim.getRiverState() : null;
      const strength = rs ? rs.visualStrength : 0;
      if (strength > 0.6) riverText = 'сильный сток';
      else if (strength > 0.2) riverText = 'сток';
      else if (strength > 0.00001) riverText = 'слабый сток';
      else riverText = 'сухое русло';
      if (rs && rs.reachesOcean === false) riverText += ' (не до океана)';
    } else if (world.river && world.river.source && world.river.source.x === gx && world.river.source.y === gy) {
      const rs = (sim && typeof sim.getRiverState === 'function') ? sim.getRiverState() : null;
      const strength = rs ? rs.visualStrength : 0;
      riverText = strength > 0.00001 ? 'исток, сток' : 'исток, сухо';
    }

    document.getElementById('inspXY').textContent    = '(' + fmtCoord(dispX) + ', ' + fmtCoord(dispY) + ')';
    document.getElementById('inspElev').textContent  = elevM + ' м';
    document.getElementById('inspDepth').textContent = wet ? depthM + ' м' : '—';
    document.getElementById('inspBiome').textContent = world.getBiomeLabel(gx, gy);
    document.getElementById('inspSpring').textContent = springText;
    document.getElementById('inspRiver').textContent  = riverText;
    document.getElementById('inspTemp').textContent  = temp == null ? '—' : fmtTemp(temp);
    document.getElementById('inspector').classList.remove('hidden');
  }

  function onMouseMove(e) {
    if (!world) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    if (mx < 0 || my < 0 || mx >= rect.width || my >= rect.height) {
      hideInspector();
      return;
    }
    const gx = Math.floor(mx / rect.width * world.width);
    const gy = Math.floor(my / rect.height * world.height);
    if (gx < 0 || gy < 0 || gx >= world.width || gy >= world.height) {
      hideInspector();
      return;
    }
    lastInspectCell = { x: gx, y: gy };
    fillInspector(gx, gy);
  }

  /** Живое обновление при течении времени, если курсор стоит на клетке. */
  function refreshInspector() {
    if (lastInspectCell && world) {
      fillInspector(lastInspectCell.x, lastInspectCell.y);
    }
  }

  // ---------- Виджет времени ----------

  function updateTimeWidget() {
    const s = GeoSim.Time.getState();

    document.getElementById('timeDayLabel').textContent =
      'Год ' + s.year + ' · Месяц ' + s.month + ' · День ' + s.dayInMonth;
    document.getElementById('timeClock').textContent = pad2(s.hours) + ':' + pad2(s.minutes);
    document.getElementById('moonPhaseText').textContent = s.moonPhaseName;

    document.getElementById('pauseLabel').classList.toggle('hidden', !s.paused);
    document.getElementById('pauseBtn').textContent = s.paused ? '▶' : '⏸';
    document.getElementById('speedLabel').textContent = s.speedMultiplier + 'x';

    const moonStatusEl = document.getElementById('moonStatus');
    const moonCanvasEl = document.getElementById('moonCanvas');
    if (s.moonUp) {
      moonStatusEl.textContent = 'Луна на небе (19:00–07:00)';
      moonCanvasEl.classList.remove('below-horizon');
    } else {
      moonStatusEl.textContent = 'Луна за горизонтом (07:00–19:00)';
      moonCanvasEl.classList.add('below-horizon');
    }

    if (s.lunarDay !== lastLunarDay) {
      GeoSim.Renderer.drawMoon(moonCanvasEl, s.moonPhase);
      lastLunarDay = s.lunarDay;
    }
  }

  // ---------- Игровой цикл ----------

  function startGameLoop() {
    if (rafId !== null) return;
    lastFrameTime = performance.now();
    lastDrawTime = 0;
    lastUiUpdate = 0;
    rafId = requestAnimationFrame(gameLoop);
  }

  function stopGameLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function gameLoop(now) {
    const dt = Math.min(0.1, (now - lastFrameTime) / 1000);
    lastFrameTime = now;

    GeoSim.Time.update(dt);

    // Физика погоды — каждый кадр (паузу/скорость разбирает Simulation внутри себя)
    if (GeoSim.Simulation && GeoSim.Simulation.update && world) {
      GeoSim.Simulation.update(dt, GeoSim.Time.getState());
    }

    if (gameScreenActive && world) {
      if (now - lastDrawTime >= 33) {
        GeoSim.Renderer.setTimeTint(GeoSim.Time.getTimeTint());
        GeoSim.Renderer.blit();
        lastDrawTime = now;
      }
      if (now - lastUiUpdate >= 100) {
        updateTimeWidget();
        refreshInspector();
        lastUiUpdate = now;
      }
    }

    rafId = requestAnimationFrame(gameLoop);
  }

  // ---------- Поток экранов ----------

  function createWorld(seed) {
    if (isLoading) return;
    isLoading = true;

    GeoSim.Time.reset();
    lastLunarDay = -1;
    hideInspector();

    const loaderCanvas = document.getElementById('loaderCanvas');
    showScreen('loading');
    GeoSim.Loader.start(loaderCanvas);

    loadingTimers.push(setTimeout(function () {
      world = GeoSim.World.generate(String(seed), GeoSim.World.DEFAULT_SIZE, GeoSim.World.DEFAULT_SIZE);

      // Симуляция — до рендера, чтобы первый blit уже увидел пустое облачное поле
      if (GeoSim.Simulation && GeoSim.Simulation.init) {
        GeoSim.Simulation.init(world);
      }

      GeoSim.Renderer.setWorld(world);
    }, 60));

    loadingTimers.push(setTimeout(function () {
      GeoSim.Loader.stop();
      showScreen('game');
      fitCanvas();
      updateTimeWidget();
      isLoading = false;
      startGameLoop();
    }, 3000));
  }

  function backToMenu() {
    stopGameLoop();
    GeoSim.Loader.stop();
    for (let i = 0; i < loadingTimers.length; i++) clearTimeout(loadingTimers[i]);
    loadingTimers = [];
    isLoading = false;
    hideInspector();
    showScreen('menu');
  }

  // ---------- События ----------

  function bindEvents() {
    const createBtn  = document.getElementById('createWorldBtn');
    const randomBtn  = document.getElementById('randomSeedBtn');
    const seedInput  = document.getElementById('seedInput');
    const backBtn    = document.getElementById('backToMenuBtn');
    const gridToggle = document.getElementById('gridToggle');
    const peakToggle = document.getElementById('peakToggle');
    const pauseBtn   = document.getElementById('pauseBtn');
    const speedBtn   = document.getElementById('speedBtn');

    createBtn.addEventListener('click', function () {
      const s = (seedInput.value || '').trim() || 'geosim';
      createWorld(s);
    });
    randomBtn.addEventListener('click', function () {
      seedInput.value = randomSeedString();
    });
    seedInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        const s = (seedInput.value || '').trim() || 'geosim';
        createWorld(s);
      }
    });
    backBtn.addEventListener('click', backToMenu);
    gridToggle.addEventListener('change', function () {
      GeoSim.Renderer.setGridVisible(gridToggle.checked);
    });
    peakToggle.addEventListener('change', function () {
      GeoSim.Renderer.setPeakVisible(peakToggle.checked);
    });
    pauseBtn.addEventListener('click', function () {
      GeoSim.Time.togglePause();
      updateTimeWidget();
    });
    speedBtn.addEventListener('click', function () {
      GeoSim.Time.cycleSpeed();
      updateTimeWidget();
    });
    speedBtn.addEventListener('wheel', function (e) {
      e.preventDefault();
      GeoSim.Time.stepSpeed(e.deltaY < 0 ? +1 : -1);
      updateTimeWidget();
    }, { passive: false });

    canvas.addEventListener('mousemove', onMouseMove);
    canvas.addEventListener('mouseleave', hideInspector);

    window.addEventListener('resize', function () {
      if (gameScreenActive) fitCanvas();
    });
  }

  // ---------- Старт ----------

  function start() {
    canvas = document.getElementById('worldCanvas');
    GeoSim.Renderer.init(canvas);

    const gridToggle = document.getElementById('gridToggle');
    GeoSim.Renderer.setGridVisible(gridToggle ? gridToggle.checked : true);

    const peakToggle = document.getElementById('peakToggle');
    GeoSim.Renderer.setPeakVisible(peakToggle ? peakToggle.checked : false);

    bindEvents();
    showScreen('menu');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }

  GeoSim.Main = {
    getWorld: () => world
  };
})(window.GeoSim);