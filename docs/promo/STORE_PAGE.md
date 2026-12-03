# GeoSim — Тексты для страницы игры и анонсов (Store Page & Social Copy)

---

## 1. Короткий питч для друзей (для Telegram / WhatsApp / Discord)

> Зацените, что я собрал за пару вечеров — **GeoSim**! Это процедурный 2D-симулятор живого острова посреди океана («тамагочи-мир»). 
> 
> Вводишь любое слово или число (Seed) — и алгоритм генерирует уникальный остров с горой, лесами и пляжами. На склоне горы уже вырезана будущая чаша горного озера, а дальше мир начинает жить сам по себе: сменяются рассветы, дни, алые закаты и ночи, Луна проходит 28-суточный цикл (и от её фазы реально зависит, насколько светло ночью!), над прогретым океаном испаряется влага, дневной бриз гонит тучи к холодной вершине горы, они толкаются друг с другом и проливаются орографическим дождём. 
> 
> Работает прямо в браузере без установки и не грузит даже слабый ноут. Потыкайте разные сиды и покрутите скорость времени на `64x`–`256x`!

---

## 2. Описание для страницы игры на русском (itch.io / форумы)

**Слоган (Tagline):**  
Процедурный 2D-симулятор живого острова, климата и круговорота воды в браузере.

**Основное описание:**  
**GeoSim** — медитативная песочница-наблюдатель, в которой природа живёт по законам географии и термодинамики. Задайте любое зерно генерации (`Seed`), создайте собственный остров в океане и наблюдайте, как в реальном времени взаимодействуют рельеф, температура, ветер и свет.

### Что уже есть в текущей версии (v0.5.0):
- **Процедурный рельеф по Seed:** Уникальные острова с 6 биомами (Океан, Мелководье, Пляж, Трава, Лес, Скала), бесшовными текстурами и направленным освещением (hillshading).
- **Чаша горного озера:** На склоне выбирается площадка и вырезается неровная чаша с адаптивной глубиной. Уже рассчитаны будущий уровень воды, маска озера, глубина и точка перелива — основа для реки. Вода на карте пока не рисуется.
- **Живая термодинамика:** Температура воздуха рассчитывается для каждой клетки с учётом времени суток, высоты над уровнем моря (`0–1200 м`), теплоёмкости воды и тени от горных склонов.
- **Орографический дождь и ветра:** Днём морской бриз гонит испарившиеся над океаном облака к холодным горным вершинам. Тучи сталкиваются, образуют грозовые фронты и проливаются дождём.
- **Астрономия и освещение:** Плавные рассветы и закаты, 28-суточный лунный цикл с восходом Луны в `19:00` и заходом в `07:00` — ночная видимость на острове напрямую зависит от текущей фазы Луны.
- **Управление временем:** Свободная перемотка от `1x` до `256x` (включая прокрутку колёсиком мыши) и инспектор любой точки карты с высотой, глубиной озера, биомом и температурой.

---

## 3. English Version (для itch.io и Reddit — `r/proceduralgeneration`, `r/WebGames`)

**Tagline:**  
A cozy, procedural 2D island & micro-climate simulator running right in your browser.

**Description:**  
**GeoSim** is a lightweight procedural ecosystem and weather sandbox built with pure Vanilla JS and HTML5 Canvas. Enter any `Seed` to generate a unique island with topographical hillshading, and watch an autonomous micro-climate unfold in real time.

### Key Features (v0.5.0):
- **Seed-Based Island Generation:** 6 distinct biomes (Deep Ocean, Shallows, Beach, Grassland, Forest, Mountain Rock) with procedural textures and directional relief shading.
- **Mountain Lake Basin:** A natural basin is carved into the mountain slope with adaptive depth; its future water level, lake mask, depth, and spill point are already calculated as the basis for a river. Water is not rendered yet.
- **Real-Time Thermodynamics:** Every tile calculates air temperature dynamically based on the time of day, elevation (`0–1200 m`), water heat capacity, and mountain shadows.
- **Orographic Rain & Sea Breezes:** Moisture evaporates over warm ocean waters, forms clouds driven inland by daytime sea breezes, collides into dense storm fronts, and rains over cool slopes and forests.
- **Day/Night & 28-Day Lunar Cycle:** Smooth crimson-and-honey twilights plus a full lunar calendar where moon phases dictate nighttime visibility.
- **Zero-Install & Lightweight:** Runs smoothly on any laptop directly in the browser with time-warp controls up to `256x` and a tile inspector showing elevation, lake depth, biome, and live temperature.

**Рекомендуемые теги для itch.io:**  
`Simulation`, `Procedural Generation`, `Sandbox`, `2D`, `Relaxing`, `Nature`, `God Game`, `Browser`
