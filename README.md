# Yandex-Music-UnCensored-Data (Mag1c3R)

Индекс треков для [расширения](https://github.com/Mag1c3R/Yandex-Music-UnCensored-Extension) и [macOS-версии](https://github.com/Mag1c3R/Yandex-Music-UnCensored-macOS) Yandex-Music-UnCensored. Собран тем же способом, что и [база автора мода Iakovyt](https://github.com/Iakovyt/Yandex-Music-UnCensored-Data), но своим сборщиком.

**Здесь только номера треков (ID), аудиофайлов нет.** Файлы остаются в исходных репозиториях.

## Откуда данные

| Ключ | Источник | Что берётся |
|---|---|---|
| `legacy` | [Hazzz895/FckCensorData](https://github.com/Hazzz895/FckCensorData) | ID из `list.json` |
| `v2` | [fcensor-data/FkCensorData](https://github.com/fcensor-data/FkCensorData) | ID из `list_v2.json` (файлы в хранилищах `FkCensorData_01…`) |

У обоих источников лицензия не указана, разрешение их авторов не подтверждено.

## Чем отличается от базы автора

- В индекс попадают только ID, у которых аудиофайл **действительно есть** в репозитории-источнике. Сборщик сверяет каждый ID со списком файлов. Ссылки из списков, ведущие в пустоту, отбрасываются и перечисляются в [`data/report.json`](data/report.json).
- База **пополняется сама**: раз в 6 часов GitHub Actions перечитывает источники и, если набор треков изменился, коммитит новый `index.json` с увеличенной версией.

## Файлы

- `index.json` — индекс: `project`, `schemaVersion: 1`, `version`, `counts`, `sources`, `tracks[]` с `id`, `kind`, `sources`, `status`. Формат совместим с проверкой в расширении.
- `catalog.json` — каталог треков с подтверждёнными правами (поле `provenance`). Пока пустой.
- `index.sha256`, `catalog.sha256` — контрольные суммы.
- `data/report.json` — по каждому источнику: коммит, сколько ID в списке, сколько с файлом, каких файлов нет.
- `scripts/build.mjs` — сборщик (Node 18+, без зависимостей): `node scripts/build.mjs`. С переменной `GITHUB_TOKEN` выше лимит запросов к API.

## Если автообновление остановилось

GitHub отключает задания по расписанию в репозиториях без активности 60 дней. Если источники долго не меняются, откройте вкладку **Actions → Update index** и нажмите **Enable workflow**. Там же есть **Run workflow**, чтобы собрать базу вручную.

## Как подключить

Сейчас расширение и macOS-версия берут индекс у Iakovyt. Чтобы они брали этот, в их `core.js` достаточно заменить адрес `PROJECT_BASE` (а в расширении ещё `OWN` в `worker.js`, в macOS — в `service/index.cjs`) на `https://raw.githubusercontent.com/Mag1c3R/Yandex-Music-UnCensored-Data/refs/heads/main/`.

Неофициальный проект, не связан с Яндексом.
