#!/usr/bin/env python3
"""Собирает сайт из выпусков в digests/:

- digests/ДАТА.html — готовые страницы последнего выпуска и пяти предыдущих
  (по шаблону scripts/page.template.html); старые выпуски остаются только .md
  и открываются на главной динамически;
- index.html — копия страницы последнего выпуска с корневыми путями;
- digests/issues.json — все даты и даты с готовыми страницами (для переключателя);
- digests/index.json — старый список дат (для страниц, закэшированных у читателей);
- feed.xml — RSS 2.0 из последних выпусков.

Запуск из корня репозитория:
  python3 scripts/build_feed.py               всё
  python3 scripts/build_feed.py --pages-only  только страницы, index.html и issues.json
  python3 scripts/build_feed.py --all         ещё и перегенерировать все уже существующие digests/*.html
"""
import argparse
import datetime
import email.utils
import glob
import hashlib
import html
import json
import os
import re

import markdown
from markdown.extensions import Extension
from markdown.treeprocessors import Treeprocessor

SITE = "https://lekta.github.io/gamedev_digest/"
LIMIT = 14          # выпусков в RSS
PAGES_WINDOW = 6    # последний выпуск + 5 предыдущих получают собранные страницы
TEMPLATE = "scripts/page.template.html"
GENERATED = "<!-- Сгенерировано scripts/build_feed.py из scripts/page.template.html — руками не править -->\n"


def read_text(path):
    with open(path, encoding="utf-8") as fh:
        return fh.read().replace("\r\n", "\n").replace("\r", "\n")


def write_text(path, text):
    """Пишет UTF-8 с LF; файл не трогает, если содержимое не изменилось."""
    if os.path.exists(path):
        with open(path, encoding="utf-8", newline="") as fh:
            if fh.read() == text:
                return False
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    return True


# --- Оформление финала: то же, что делал JS сайта после marked.parse ---

def add_class(el, cls):
    classes = (el.get("class") or "").split()
    if cls not in classes:
        classes.append(cls)
    el.set("class", " ".join(classes))


class OutroProcessor(Treeprocessor):
    """Классы на верхнеуровневых элементах, структуру не меняет.

    outro — от последнего <hr> (если их больше одного) или от <h2> «На горизонте»/«…разбор…»
    и до конца; sign — последний элемент, если это <p> из одного <em> без другого текста.
    """

    def run(self, root):
        kids = list(root)
        hrs = [i for i, el in enumerate(kids) if el.tag == "hr"]
        start = None
        if len(hrs) > 1:
            start = hrs[-1]
        else:
            for i, el in enumerate(kids):
                if el.tag == "h2" and re.search(r"горизонте|разбор", "".join(el.itertext()), re.I):
                    start = i
                    break
        if start is not None:
            for el in kids[start:]:
                add_class(el, "outro")
        if kids:
            last = kids[-1]
            if (last.tag == "p" and len(last) == 1 and last[0].tag == "em"
                    and not (last.text or "").strip() and not (last[0].tail or "").strip()):
                add_class(last, "sign")


class OutroExtension(Extension):
    def extendMarkdown(self, md):
        # после inline-разбора (priority 20), чтобы видеть <em>
        md.treeprocessors.register(OutroProcessor(md), "gd_outro", 5)


def render_page_html(text):
    return markdown.markdown(text, extensions=[OutroExtension()])


# --- Метаданные страницы ---

def strip_tags(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", s))).strip()


def description_of(body):
    """Первый непустой абзац выпуска без тегов, ~200 знаков по границе слова."""
    for m in re.finditer(r"<p[^>]*>(.*?)</p>", body, re.S):
        text = strip_tags(m.group(1))
        if text:
            break
    else:
        text = "Ежедневная сводка новостей геймдева для Unity/C#-разработчика."
    if len(text) > 200:
        cut = text[:200]
        if " " in cut:
            cut = cut[: cut.rindex(" ")]
        text = cut.rstrip(" ,;:—–-") + "…"
    return html.escape(text, quote=True)


def og_image_of(body):
    m = re.search(r'<img[^>]*\ssrc="([^"]+)"', body)
    if not m:
        return ""
    return f'<meta property="og:image" content="{m.group(1)}">\n'  # src уже экранирован markdown


def asset_version():
    h = hashlib.sha1()
    for name in ("site.css", "site.js"):
        with open(name, "rb") as fh:
            h.update(fh.read())
    return h.hexdigest()[:8]


def build_page(template, date, body, home, asset_v):
    y, m, d = date.split("-")
    values = {
        "generated": GENERATED,
        "root": "" if home else "../",
        "home_href": "./" if home else "../",
        "home": "1" if home else "",
        "date": date,
        "title": f"GameDev Digest — {d}.{m}.{y}",
        "description": description_of(body),
        "canonical": SITE if home else f"{SITE}digests/{date}.html",
        "og_type": "website" if home else "article",
        "og_image": og_image_of(body),
        "asset_v": asset_v,
    }
    page = template
    for key, val in values.items():
        page = page.replace("{{" + key + "}}", val)
    page = page.replace("{{content}}", body.strip("\n"))  # последним: в тексте выпуска плейсхолдеры не подставляются
    left = re.findall(r"\{\{\w+\}\}", template.replace("{{content}}", ""))
    unknown = sorted(set(k for k in left if k[2:-2] not in values))
    if unknown:
        raise SystemExit(f"В шаблоне неизвестные плейсхолдеры: {', '.join(unknown)}")
    return page


def build_pages(dates, rebuild_all):
    template = read_text(TEMPLATE)
    asset_v = asset_version()
    targets = list(dates[:PAGES_WINDOW])
    if rebuild_all:
        existing = {os.path.basename(p)[:-5] for p in glob.glob("digests/[0-9]*.html")}
        targets += [d for d in dates if d in existing and d not in targets]
    changed = 0
    for date in targets:
        body = render_page_html(read_text(f"digests/{date}.md"))
        changed += write_text(f"digests/{date}.html", build_page(template, date, body, False, asset_v))
        if date == dates[0]:
            changed += write_text("index.html", build_page(template, date, body, True, asset_v))
    print(f"страницы: {len(targets)} собрано, {changed} файлов изменилось")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pages-only", action="store_true", help="не трогать feed.xml и digests/index.json")
    ap.add_argument("--all", action="store_true", help="перегенерировать все существующие digests/*.html")
    args = ap.parse_args()

    dates = sorted((os.path.basename(p)[:-3] for p in glob.glob("digests/[0-9]*.md")), reverse=True)
    dates = [d for d in dates if re.fullmatch(r"\d{4}-\d{2}-\d{2}", d)]
    if not dates:
        raise SystemExit("В digests/ нет выпусков")

    build_pages(dates, args.all)

    pages = [d for d in dates if os.path.exists(f"digests/{d}.html")]
    write_text("digests/issues.json", json.dumps({"dates": dates, "pages": pages}) + "\n")
    print(f"digests/issues.json: {len(dates)} выпусков, {len(pages)} страниц")

    if args.pages_only:
        return

    items = []
    for date in dates[:LIMIT]:
        body = markdown.markdown(read_text(f"digests/{date}.md")).replace("]]>", "]]&gt;")
        dt = datetime.datetime.strptime(date, "%Y-%m-%d").replace(
            hour=7, tzinfo=datetime.timezone.utc
        )
        link = f"{SITE}digests/{date}.html" if date in pages else f"{SITE}#{date}"
        items.append(
            "<item>"
            f"<title>Выпуск {date}</title>"
            f"<link>{link}</link>"
            f'<guid isPermaLink="false">gamedev-digest-{date}</guid>'
            f"<pubDate>{email.utils.format_datetime(dt)}</pubDate>"
            f"<description><![CDATA[{body}]]></description>"
            "</item>"
        )

    feed = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<rss version="2.0"><channel>'
        "<title>GameDev Digest</title>"
        f"<link>{SITE}</link>"
        "<description>Ежедневная сводка новостей геймдева для Unity/C#-разработчика</description>"
        "<language>ru</language>"
        + "".join(items)
        + "</channel></rss>\n"
    )
    write_text("feed.xml", feed)
    print(f"feed.xml: {len(items)} выпусков")

    # Старый список выпусков: его читают страницы, закэшированные у читателей до перехода на issues.json
    write_text("digests/index.json", json.dumps(dates) + "\n")
    print(f"digests/index.json: {len(dates)} выпусков")


if __name__ == "__main__":
    main()
