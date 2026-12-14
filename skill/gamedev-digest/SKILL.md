---
name: gamedev-digest
description: Собрать ежедневную сводку новостей геймдева (Unity / C#) по правилам проекта GameDev Digest. Use when the user asks for the daily gamedev digest («дайджест», «сводка», «что нового в геймдеве») or when a scheduled task requests it.
---

# GameDev Digest

Все правила и память проекта живут в репозитории `lekta/gamedev_digest` на GitHub.
Этот скилл — только указатель: НЕ дублируй правила здесь, всегда читай их из репозитория.

## Порядок работы

1. **Прочитай правила** — `config.md` из репозитория:
   `https://raw.githubusercontent.com/lekta/gamedev_digest/master/config.md`
   Это единственный источник правил: тематика, структура, объём, язык, антиповторы, проверка фактов, первоисточники.

2. **Прочитай память** (тот же шаблон raw-ссылок, каталог `memory/`):
   - `memory/covered.md` — что уже освещено (антиповторы, 3-дневный кулдаун);
   - `memory/to_explore.md` — очередь тем на разбор;
   - `memory/sources.md` — реестр источников;
   - `reporters.md` (в корне) — ведущие выпуска.

3. **Собери дайджест** строго по `config.md`. Дата выпуска — сегодняшняя.

4. **Сохрани результат:**
   - новый выпуск → `digests/YYYY-MM-DD.md`;
   - обнови `memory/covered.md` (окно 3 дня) и `memory/to_explore.md` по правилам из `config.md`.

5. **Куда писать:**
   - Локальная папка проекта GameDev Digest — только сохранить файлы. Git-команд не выполнять: коммитит и пушит Игнат.
   - В облаке с GitHub-коннектором — закоммитить файлы прямо в репозиторий (ветка `master`, сообщение «Выпуск YYYY-MM-DD»).
   - Страницы сайта собирает `scripts/build_feed.py` (в GitHub Actions — сам, после сборки выпуска). Если выпуск попадает в репозиторий в обход workflow, перед коммитом запусти `python3 scripts/build_feed.py`, иначе на сайте он не появится. `index.html` и `digests/*.html` руками не правь.
