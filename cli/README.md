# Сборка и подключение игр

Команды выполняются из `game-sdk` после `bun run dg -- init` на Bun 1.5.0. Один раз установите зависимости через `bun install --frozen-lockfile`. Если существующий Vite-проект использует свои зависимости или плагины, установите их по его lock-файлу в каталоге проекта.

## Новая игра

```sh
bun run dg -- new fireflies --template canvas
bun run dg -- dev fireflies
bun run dg -- build fireflies
bun run dg -- sync portal

Первая команда создаёт рабочую игру в `games/fireflies/` и регистрирует её в `workspace.json`. Доступны шаблоны `canvas`, `phaser` и `react`. В каждом есть начало партии, финальный результат и повторная игра. Отредактируйте механику, описание и схему очков в `game.json`. Игра на React получает SDK в свойстве `sdk`, в HTML и Phaser он доступен через `window.MauriGames`.

Для существующего HTML- или Vite-проекта выполните `bun run dg -- add ../my-game`. Ключ `--slug fireflies` задаёт идентификатор при создании манифеста. Команда распознаёт корневой `index.html`, конфигурацию Vite или готовый `dist/index.html`. Повторный вызов использует имеющийся `game.json`. В точках жизненного цикла существующей игры подключите вызовы SDK.

```js
const sdk = window.MauriGames;
sdk.ready();                        // К этому моменту игрок видит управление.
playButton.onclick = () => sdk.startRun();
onVictory = (points) => sdk.finish({ points }, "completed");
```

## Манифест

```json
{
  "slug": "fireflies",
  "title": "Светлячки",
  "genre": "Аркады",
  "description": "Собирайте светлячков до заката.",
  "controls": "Касайтесь светлячков на экране.",
  "build": "1.0.0",
  "rulesVersion": "1",
  "score": [{ "field": "points", "order": "desc" }],
  "metrics": ["misses"],
  "source": { "kind": "static" }
}
```

- `source.kind` принимает `static`, `vite` или `react`. Для готового HTML-билда в подпапке укажите `source.root`. Статические игры должны использовать переносимые относительные ссылки на файлы. Внешние архивы и портал размещают игры под разными URL.
- Для React укажите путь к `source.entry` относительно `source.root`, например `Game.tsx`. По умолчанию берётся экспорт `default`. Для именованного экспорта укажите `source.export`, для общих стилей — массив `source.styles`. Сборщик создаст компонент каталога и самостоятельную HTML-версию для площадок.
- `source.types` обновляет декларацию SDK внутри игры при сборке. Для TypeScript-проекта можно указать `src/dg-sdk.d.ts`. Новые шаблоны получают её автоматически.
- Порядок полей `score` задаёт приоритет сравнения. Для `desc` выигрывает большее значение, для `asc` — меньшее. Дополнительные показатели перечисляются в `metrics`. Передавайте неотрицательные целые результаты через `finish(score, reason, metrics)`. При смене схемы увеличьте `rulesVersion`. Поле `build` обозначает релиз игры.
- Для обложки задайте `cover` относительно манифеста. `tag` и `type` меняют подписи в каталоге. Между HTML-игрой и порталом автоматически подключается канал SDK.
- `leaderboard` задаёт идентификатор таблицы площадки. Для конкретной площадки можно переопределить его в `platforms.<target>.leaderboard`. `platforms.<target>.enableLeaderboard` и `enableAds` управляют интеграциями. Для CrazyGames обе возможности включаются явно после настройки в кабинете. Поле `leaderboardEncryptionKey` относится к публичной клиентской настройке этой площадки.
- Для счётчика Яндекс Метрики задайте числовой `platforms.yandex.metricaId`. В `playgama` можно передать клиентскую конфигурацию Bridge. Параметры в манифесте попадают в скачиваемые файлы. Ключи серверного доступа для импорта отчётов настраиваются в Go API.

## Результат

| Команда | Результат |
| --- | --- |
| `bun run dg -- dev fireflies --target yandex --port 5174` | Локальный предпросмотр с выбранным адаптером и перезагрузкой после правок игры или SDK |
| `bun run dg -- build fireflies --target playgama` | `out/fireflies/playgama/` и `out/fireflies/fireflies-playgama.zip` с корневым `index.html` |
| `bun run dg -- build --all` | Для каждой игры формируются портал и архивы Яндекс Игр, Playgama и CrazyGames. Для Go API создаются схемы рекордов `out/rules.json` и каталог `out/catalog.json` |
| `bun run dg -- sync portal` | Обновляет игры, каталог, компоненты React и SDK в исходном дереве портала. Из портала команду можно вызвать как `bun run sync:portal` |

SDK площадки выбирается при сборке. Для Яндекс Игр архив ссылается на предоставляемый площадкой `/sdk.js`. В Playgama архив содержит закреплённую версию Bridge и её конфигурацию. CrazyGames загружает официальный SDK v3 с CDN. Рекламу, авторизацию и платформенные таблицы проверяют в кабинете площадки с зарегистрированными для игры настройками.

`bun test` проверяет SDK и сборку пяти временных проектов. Для проверки готовых шаблонов в установленном Chrome используйте `MAURI_BROWSER_TEST=1 bun test`.

## Публикация на R2 и Vercel

```sh
dg publish fireflies --check
dg publish fireflies
dg publish --all --updated
```

Укажите в workspace.json поле `publication` с путём к доверенному локальному модулю сборки каталога. Игры и шаблоны принадлежат сайту. SDK строит и проверяет пакеты, загружает их в R2 через cf, сверяет SHA-256, MIME и CORS через публичный CDN и проверяет подготовленный деплой Vercel перед переключением домена.

Модуль экспортирует `origin`, `cdn`, `bucket`, `project`, необязательный `projectRoot`, путь `link` к локальному JSON с полями account и vercel, массив `slugs` и три функции.

- `versions({workspace,selected,readGame})` возвращает номера сборок по ключам игр для режима --updated. Сравниваются три числовых компонента версии.
- `build({workspace,selected,out,readGame,buildGames})` возвращает по каждому ключу объект `{dir,build,card}`. В каталоге dir нужны index.html с head и dg-sdk/config.js для target portal. Поля card общедоступны.
- `render({output,games})` пишет config.json и страницы в static по формату Build Output v3. SDK формирует HTML запуска с base и static/releases.json. Для первого деплоя нового сайта подготовьте его манифест через merge и stage. Следующие публикации требуют согласованного публичного releases.json.

Ограничения одного выпуска игры составляют 999 файлов и 300 МиБ на файл. Новое содержимое получает отдельный путь. Если сборка не менялась, повторная загрузка не выполняется. Флаг --check проверяет локальный пакет без обращения к облачным службам. Без --updated можно выпустить исправление с тем же номером.
