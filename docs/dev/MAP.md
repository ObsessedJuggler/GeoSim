# GeoSim — Карта проекта

Навигация «вопрос → где ответ». Нужна, чтобы не читать код целиком:
сначала найди адрес здесь, потом открой нужное окно файла.

## Код

| Вопрос | Файл | Раздел TDD |
|---|---|---|
| Seed, ГПСЧ, шум, fbm | `js/rng.js` | §3.1 |
| Рельеф, биомы, берег, `world.peak` | `js/world.js` | §3.2 |
| Чаша горного озера, `lakeBasin`, `lakeLevel`, `lakeSpillPoint` | `js/lake.js` | §3.3 |
| Подземные воды, аквиферы, ключи, ручейки | `js/hydrology.js` | §3.3a |
| Река: чистое русло при генерации + вырезание желоба, `world.river`, `buildRiver`/`routeRiverChannel`/`carveRiverChannel`/`traceRiver` | `js/hydrology.js` | §3.3a |
| Река: сток/поток, `getRiverState`/`getRiverFlowRate`/`getRiverVisualStrength`/`getRiverPath`/`isRiverCell`, `RIVER_BASE_FLOW`, перелив `addLakeVolume`, `updateRiverFlow` | `js/simulation.js` | §3.4 |
| Река: отрисовка `Renderer.drawRiver`, слой после озера до ключей | `js/renderer.js` | §3.6 |
| Температура, бриз, облака, дождь, испарение, грунтовые воды | `js/simulation.js` | §3.4 |
| Часы, календарь, фазы Луны, суточный tint | `js/time.js` | §3.5 |
| Текстуры, hillshading, блит, диск Луны | `js/renderer.js` | §3.6 |
| Вода горного озера, `Renderer.drawLake`, динамический слой `lakeCanvas` | `js/renderer.js` | §3.6 |
| Живое озеро: текущая вода, дождь/испарение, ключи, `Simulation.getLakeState`/`isLakeWater`/`getAquifersState`, температура озера | `js/simulation.js` | §3.4 |
| Живое озеро: чистые функции уровня/объёма `GeoSim.Lake.volumeFromLevel`/`levelFromVolume`/`waterCellsAtLevel` | `js/lake.js` | §3.3 |
| Экран загрузки | `js/loader.js` | §3.7 |
| Экраны, RAF-цикл, ввод, HUD, инспектор | `js/main.js` | §3.8 |
| Цвета, шрифты, рамки интерфейса | `css/style.css` | §2 |
| Подключение скриптов и разметка | `index.html` | §2 |

## Документация

| Вопрос | Где |
|---|---|
| Что сейчас готово и что делать дальше | [STATE.md](STATE.md) |
| Как устроен мир: биомы, время, климат | [GDD.md](GDD.md) |
| Архитектура, модули, публичные API | [TDD.md](TDD.md) |
| Планы по этапам | [Roadmap.md](Roadmap.md) |
| Что было в каждой версии | [CHANGELOG.md](CHANGELOG.md) |
| Стиль кода, именование, правила Git | [CONVENTIONS.md](CONVENTIONS.md) |
| Почему сделано именно так | [../memory/Decisions.md](../memory/Decisions.md) |
| Известные баги | [../memory/Bugs.md](../memory/Bugs.md) |
| Неочевидные ловушки | [../memory/Gotchas.md](../memory/Gotchas.md) |

## Инварианты (не нарушать)

- Сетка `120×120`, координаты от центра `(0,0)`: `+X` восток, `+Y` север.
- `seaLevel = 0.30`; вода — `0 м`, суша — `1..1200 м`; пороги биомов `0.22 / 0.30 / 0.36 / 0.55 / 0.72`.
- `lakeLevel` всегда ниже `lakeSpillPoint.elevation`; `peak` и `lakeCenter` — разные точки.
- Совместимость с `file://`: без ES-модулей, CDN и внешних ассетов.
- Порядок скриптов: rng → world → lake → hydrology → simulation → time → renderer → loader → main.
