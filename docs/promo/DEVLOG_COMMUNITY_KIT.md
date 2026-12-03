# GeoSim — Devlog & Community Kit (Выпуск #1)

---

## 1. Первый пост-дневник разработки (Devlog #1 — для itch.io, Telegram, VK, DTF)

**Заголовок:** Devlog #1: Как я за пару вечеров собрал процедурный 2D-симулятор острова и климата без 3D-движков

Привет! Я начал работу над **GeoSim** — небольшим медитативным симулятором живого острова в океане. Мне всегда было интересно, как рельеф, высота и температура порождают погоду, поэтому захотелось сделать свой маленький «тамагочи-мир», который живёт по физическим правилам прямо в браузере.

### Что уже работает в текущей версии (v0.5.0):
1. **Генерация рельефа по Seed:** Вводите любое слово или число — и алгоритм на базе нескольких слоёв шума Симплекса собирает остров с 6 биомами (Океан, Мелководье, Пляж, Трава, Лес, Скала). Чтобы плоская карта выглядела объёмной, я добавил направленное освещение (hillshading) с юго-запада и бесшовные процедурные текстуры — ни одной внешней картинки, всё рисуется кодом.
2. **Честная география и термодинамика:** Координаты считаются от центра острова `(0, 0)`, а высота от уровня моря (`0–1200 м`). В каждой клетке в реальном времени считается температура воздуха: она зависит от времени суток, высоты над уровнем моря, теплоёмкости воды, тени деревьев и даже того, падает ли на склон тень от горы.
3. **Суточные бризы и орографический дождь:** Над прогретым океаном испаряется влага и рождаются облака. Днём морской бриз гонит их к центру острова. Причём тучи сделаны «плотными» — они мягко отталкиваются друг от друга, скапливаются перед горой в грозовой фронт, темнеют и проливают дождь не только на скалы, но и на предгорные леса.
4. **Астрономия и лунный календарь:** В сутках сменяются рассветы, дни, алые закаты и ночи, а Луна проходит полный 28-суточный цикл (восходит в 19:00 уже в новой фазе, заходит в 07:00). Яркость ночи на острове напрямую зависит от текущей фазы Луны.
5. **Чаша будущего горного озера:** На склоне горы появилась неровная чаша с адаптивной глубиной. Для каждого Seed уже рассчитаны будущий уровень воды, маска озера, глубина и самая низкая точка кромки — от неё позже побежит река. Вершина и флажок остаются на месте, а в инспекторе клетки можно посмотреть глубину будущего озера в метрах.

### Что дальше?
Следующий шаг — **вода в озере и река**: дождевая вода начнёт накапливаться в подготовленной чаше, а при переполнении побежит от точки перелива вниз по склону до самого океана.

Попробовать текущую сборку можно прямо в браузере (работает даже на слабых ноутбуках). Буду рад любым идеям и фидбеку!

---

## 2. Пост для Reddit (`r/proceduralgeneration` / `r/WebGames` / `r/IndieDev`)

**Title:** I built a lightweight 2D island & micro-climate simulator in pure Vanilla JS (mountain lake basin, orographic rain, sea breezes, and 28-day lunar lighting)

**Body:**  
Hey everyone! I've been working on **GeoSim**, a zero-dependency browser sandbox that simulates a tiny island ecosystem on a `120x120` grid using HTML5 Canvas 2D. The latest build also carves a natural mountain-lake basin into the slope and calculates its future water level, depth, and spill point.

**How it works under the hood:**
- **Terrain:** 4 layered 2D Simplex noise generators (`shape`, `detail`, `mountain`, `lake`) + radial falloff mask, directional SW hillshading, a carved mountain-lake basin, and offscreen procedural tile textures (no external image assets).
- **Thermodynamics:** Every tile calculates air temperature dynamically based on the time of day, elevation (`-0.8°C` per `100m`), biome heat capacity (water vs. sand vs. forest), and mountain slope shadows.
- **Orographic Rain & Cloud Collisions:** Evaporation over ocean tiles spawns clouds driven inland by daytime sea breezes. Clouds have soft collision radii so they stack up into dense storm fronts before the peak, cooling below their dew point and raining over both mountain slopes and foothills.
- **Lunar Cycle:** A 28-day lunar calendar where the moon rises at `19:00` in its new phase and directly controls night-time visibility from New Moon to Full Moon.

You can warp time up to `256x` (including scrolling the mouse wheel over the speed button) and inspect any tile's elevation, lake depth, biome, and live temperature.

Would love to hear your thoughts on the weather mechanics! Next up: accumulating rainwater in the prepared slope basin and carving a river down to the ocean.

---

## 3. Вопросы для сбора обратной связи (Community Prompts)

Используйте эти вопросы в конце постов или при отправке ссылки друзьям, чтобы людям было проще дать полезный ответ:

1. *«Какой самый необычный или красивый остров у вас сгенерировался? Скиньте ваш `Seed` в комментарии!»*
2. *«Попробуйте прокрутить время на `64x` или `128x`: понятно ли считывается, как работают бриз и орографический дождь?»*
3. *«Чего вам больше всего не хватает в инспекторе или в самом мире на следующем этапе — рек и озёр, живой растительности или возможности самому менять погоду/рельеф?»*

---

## 4. Чек-лист медиа перед публикацией поста
- [ ] Сделать 1 скриншот дневного острова (где хорошо видны тени горы и 6 биомов).
- [ ] Сделать 1 скриншот грозового фронта (тёмные тучи с дождём над склоном) или заката.
- [ ] Записать короткую GIF-анимацию (5–8 секунд) на скорости `64x`, где видно движение облаков от океана к горе и смену освещения (для Reddit посты с GIF набирают в 3–5 раз больше просмотров, чем просто текст).
