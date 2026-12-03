# GeoSim — Состояние проекта

> Снимок для быстрого входа в новую сессию. Читать первым, затем [MAP.md](MAP.md).
> Обновляется в конце каждой сессии.

**Обновлено:** 2026-12-03 · **Версия:** v0.7.0 · **Коммит кода:** `9a89842`

«Коммит кода» — последний коммит, менявший `js/`, `css/`, `index.html`. Снимок свеж,
пока после него ничего из кода не менялось; документационные коммиты хеш не меняют.
Проверка: `git diff 9a89842..HEAD -- js css index.html` (пусто — свежо; не пусто — верить коду).

## Готово
- Этап 1 (ландшафт, время, атмосфера) — **100%**: чек-лист `[x]`, консоль чистая, smoke-тест модулей и сценарий меню→загрузка→мир прогнаны headless.
- Этап 2, шаг 1: чаша горного озера (`lakeCenter`, `lakeBasin`, `lakeDepth`,
  `lakeLevel`, `lakeSpillPoint`, `lakePlacement`).
- Этап 2, шаг 2a: видимая вода в чаше — слой `Renderer.drawLake`, вода в инспекторе и теплоёмкость воды в температуре.
- Этап 2, шаг 2b (Plan B «Живое озеро», v0.7.0): **статичная чаша отделена от текущей воды**.
  Статика в `world` не меняется; текущая вода — отдельный слой `GeoSim.Simulation`
  (`lakeVolume`, `lakeWaterLevel`, `lakeWaterCells`; `getLakeState`, `isLakeWater`, `getLakeWaterLevel(Meters)`,
  `getLakeWaterDepth(Meters)`, `getLakeWaterVolume`, `getLakeWaterCells`/`Count`). Дождь из модели облаков наполняет
  (`LAKE_RAIN_SCALE`, туча над чашей), испарение уменьшает (`LAKE_EVAP_RATE`); уровень и берег меняются во времени;
  уровень `[minBottom, spill)`, объём `[0, capacity]`, без NaN. Пауза останавливает; тот же `effDt`/`maxStep`, скорости `1x–256x`.
  Чистые хелперы `GeoSim.Lake.volumeFromLevel`/`levelFromVolume`/`waterCellsAtLevel`/`isWaterAtLevel`/`depthAtLevel`/`levelToMeters`.
  Рендер: отдельный offscreen `lakeCanvas`, `Renderer.drawLake(ctx, world[, waterLevel[, waterCells]])`, берег по краю воды.
  Температура и инспектор — по текущей воде (`Simulation.isLakeWater`, текущий уровень). Озеро не биом; реки нет.
  Публичный API `GeoSim.World` не изменён.

## В работе
- Ничего не осталось в работе; v0.7.0 закоммичено.

## Известные проблемы
- Нет известных багов.

## Проверки (эта сессия)
- `node --check` по всем `js/*.js`; браузерный smoke headless Chrome + CDP по `file://` (меню→загрузка→мир, пауза, скорость, инспектор, консоль чистая, `pageErrors: []`).
- seeds `15–200`: инварианты чаши (`14–50`, `peak` вне воды, `lakeLevel < lakeSpillPoint`, `lakePlacement === 'slope'`, `lakeBasin ⊆ суша`) + динамики (границы уровня/объёма, мокрые ⊆ чаша, согласованность `isLakeWater`, без NaN), пауза, скорости `1x–256x`. `world` не мутируется.

## Следующий шаг
- Этап 2, шаг 3: река от `lakeSpillPoint` к океану (сток с `waterLevel > spill`), затем влажность почвы.
  Опорные данные: `world.lakeSpillPoint`, текущий `Simulation.getLakeWaterLevel()`, `lakeCapacity`.

## Где смотреть
- Навигация по коду и документам → [MAP.md](MAP.md).
- Планы → [Roadmap.md](Roadmap.md). История версий → [CHANGELOG.md](CHANGELOG.md).
