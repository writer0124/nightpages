#!/usr/bin/env python3
"""零外部套件小說靜態建置；預設僅公開白名單，私稿須明確本機參數。"""
import hashlib
import base64
import argparse
import sys
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
import datetime as dt
import html
import json
import os
import posixpath
import re
import shutil
import stat
import tempfile
import unicodedata
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

ROOT = Path(__file__).resolve().parent
# Public collection endpoint only; set to '' to disable analytics in release builds.
GOATCOUNTER_ENDPOINT = 'https://nightpages.goatcounter.com/count'
PUBLIC_BASE = 'https://writer0124.github.io/nightpages/'
GOOGLE_SITE_VERIFICATION = 'PupxfJ6mz4_U9iswxZ7aCRflDXUJoY14dTs2KU96EEQ'
RESERVED = {'con', 'prn', 'aux', 'nul'} | {f'{p}{n}' for p in ('com', 'lpt') for n in range(1, 10)}


def fail(path, field, message):
    raise ValueError(f'{path}: {field} — {message}')


def parse_frontmatter(text):
    text = text.lstrip('\ufeff')
    match = re.match(r'\A---\r?\n(.*?)\r?\n---(?:\r?\n|$)', text, re.S)
    if not match:
        return {}, text
    meta = {}
    for line in match[1].splitlines():
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        if ':' not in line:
            raise ValueError('front matter 每行須為 key: value')
        key, value = (v.strip() for v in line.split(':', 1))
        if key in meta:
            raise ValueError(f'front matter 重複欄位 {key}')
        if len(value) >= 2 and value[0] == value[-1] and value[0] in '\"\'':
            value = json.loads(value) if value.startswith(chr(34)) else value[1:-1]
        elif value == 'true':
            value = True
        elif value == 'false':
            value = False
        elif re.fullmatch(r'-?\d+', value):
            value = int(value)
        meta[key] = value
    return meta, text[match.end():]


def esc(value):
    return html.escape(str(value), quote=True)


def inline(text, linkmap=None):
    linkmap = linkmap or {}
    tokens = []
    def token(value):
        tokens.append(value)
        return f'\x01{len(tokens)-1}\x02'
    text = re.sub(r'\\([\\`*{}\[\]()#+.!_>~-])', lambda m: token(esc(m[1])), text)
    def link(match):
        label, target = match[1], match[2]
        target = linkmap.get(target, target)
        if not (target.startswith('/') and not target.startswith('//')) and urlsplit(target).scheme not in ('https', 'http'):
            return token(esc(label))
        return token('<a href="' + esc(target) + '">' + esc(label) + '</a>')
    text = re.sub(r'\[([^\]\n]+)\]\(([^()\s]+)\)', link, text)
    result = esc(text)
    result = re.sub(r'\*\*(.+?)\*\*', r'<strong>\1</strong>', result)
    result = re.sub(r'\*(.+?)\*', r'<em>\1</em>', result)
    return re.sub(r'\x01(\d+)\x02', lambda m: tokens[int(m[1])], result)


def md_to_html(text, title='', sections=None, linkmap=None):
    # Omit duplicated export title and standalone terminal next-chapter hints only; source bytes remain intact.
    text = text.replace('\r\n', '\n')
    blocks = re.split(r'\n[ \t]*\n', text.strip())
    if blocks and blocks[0] == '# ' + title:
        blocks = blocks[1:]
    if blocks and re.fullmatch(r'下一章：〈(?:\[[^\]\r\n]+\]\([^()\s]+\)|[^〈〉\r\n]+)〉', blocks[-1].strip()):
        blocks = blocks[:-1]
    result, section_index = [], 0
    sections = sections or []
    for block in blocks:
        if not block.strip(): continue
        block = block.strip()
        if block in sections:
            section_index += 1
            result.append(f'<h2 id="section-{section_index}" class="reader-section">{esc(block)}</h2>')
        elif block == '<p><br class="smart"></p>':
            result.append('<p class="reader-blank" aria-hidden="true"><br></p>')
        elif block in ('---', '***', '* * *'):
            result.append('<hr class="reader-divider">')
        elif re.match(r'^#{1,3} ', block):
            heading, content = block.split(' ', 1)
            level = max(2, len(heading))
            result.append(f'<h{level}>{inline(content, linkmap)}</h{level}>')
        elif block.startswith('> '):
            result.append('<blockquote><p>' + '<br>'.join(inline(v[2:] if v.startswith('> ') else v, linkmap) for v in block.splitlines()) + '</p></blockquote>')
        else:
            result.append('<p>' + '<br>'.join(inline(v, linkmap) for v in block.splitlines()) + '</p>')
    if sections and section_index != len(sections): raise ValueError('Section headings do not match source')
    return '\n'.join(result)


def normalized_summary_text(text):
    text = unicodedata.normalize('NFKC', html.unescape(text)).casefold()
    return ''.join(char for char in text if not char.isspace() and not unicodedata.category(char).startswith('P'))


NUMBERED_CHAPTER_TITLE = r'(?:序幕|第[\d一二三四五六七八九十百千零〇兩]+部)?第[\d一二三四五六七八九十百千零〇兩]+章(.+)'


def normalized_html_text(markup):
    return normalized_summary_text(re.sub(r'<[^>]+>', '', markup))


def summary_openings(body, titles, chapter_name):
    yield body
    first, separator, rest = body.partition('\n')
    if separator:
        heading = normalized_html_text(first)
        # A standalone heading may use Chinese numerals where the exported title uses digits.
        heading_match = re.fullmatch(NUMBERED_CHAPTER_TITLE, heading)
        if heading and (heading in titles or (heading_match and heading_match[1] == chapter_name)):
            yield rest


def summary_exclusion(book, chapter):
    label = normalized_summary_text(chapter['chapterLabel'])
    title = normalized_summary_text(chapter['title'])
    prologue_labels = ('序幕', '序章')
    prologue = re.fullmatch(r'(?:《[^》]+》\s*)?(?:序幕|序章)(?:(?:\s*[:：·・—–-]\s*|\s+)(.*))?', chapter['title'].strip())
    if label in prologue_labels or title in prologue_labels or (
            prologue and not re.match(r'第\s*[\d一二三四五六七八九十百千零〇兩]+\s*章', prologue[1] or '')):
        return 'prologue'
    if len(book['chapters']) == 1 and book['category'].strip() in ('短篇', '短篇小說'):
        return 'standalone-short'
    summary = normalized_summary_text(chapter['summary'])
    if not summary:
        return 'empty'
    authored_title = normalized_summary_text(re.sub(r'^《[^》]+》\s*', '', chapter['title']))
    numbered = re.fullmatch(NUMBERED_CHAPTER_TITLE, authored_title)
    chapter_name = numbered[1] if numbered else ''
    titles = {title, label, authored_title, chapter_name}
    if summary in titles:
        return 'title-only'
    # Allow at most three changed trailing characters after a substantial exact match.
    tolerance = min(3, len(summary) // 25)
    prefix = summary[:-tolerance] if len(summary) >= 32 else summary
    short_excerpt = 8 <= len(summary) < 16 and re.fullmatch(r'[\u3400-\u9fff]+', summary) and chapter['summary'].rstrip().endswith(('…', '...'))
    if len(summary) < 16 and not short_excerpt:
        return None
    for opening in summary_openings(chapter['bodyHtml'], titles, chapter_name):
        if len(summary) >= 16 and normalized_html_text(opening).startswith(prefix):
            return 'opening-excerpt'
        first = opening.partition('\n')[0]
        if short_excerpt and first.startswith('<p>') and normalized_html_text(first) == summary:
            return 'opening-excerpt'
    return None


def text_field(meta, field, path, default=None):
    value = meta.get(field, default)
    if not isinstance(value, str) or (default is None and not value.strip()):
        fail(path, field, '必須是非空文字')
    return value


def slug_field(meta, path):
    value = text_field(meta, 'slug', path)
    if not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', value) or value in RESERVED:
        fail(path, 'slug', '只可用小寫英數與中間連字號，不能使用保留名稱')
    return value


def date_field(meta, path):
    value = text_field(meta, 'updatedAt', path)
    try:
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
            raise ValueError()
        dt.date.fromisoformat(value)
    except ValueError:
        fail(path, 'updatedAt', '必須為有效 YYYY-MM-DD 日期')
    return value


def within(path, parent):
    return path.resolve().is_relative_to(parent.resolve())


def eligible(meta):
    return meta.get('published') is True and meta.get('privatePreview', False) is False and str(meta.get('status', '')).strip().lower() != 'draft'


def bool_field(meta, field, path):
    value = meta.get(field, False)
    if type(value) is not bool:
        fail(path, field, '必須為 true 或 false')
    return value


DISCUSSION_PLATFORMS = {'facebook': 'Facebook', 'threads': 'Threads', 'instagram': 'Instagram', 'x': 'X'}
DISCUSSION_ICON_PATHS = {
    'facebook': '<path d="M14 21v-8h3l.5-4H14V7c0-1.2.4-2 2-2h2V1.4A25 25 0 0 0 15 1c-3 0-5 1.8-5 5v3H7v4h3v8z"/>',
    'threads': '<path d="M16.9 8.1c-.5-2.6-2.2-4.1-4.8-4.1C8.3 4 6 6.9 6 12s2.3 8 6.1 8c3.5 0 5.9-2.1 5.9-5.1 0-2.8-2.2-4.4-5.2-4.4-2.4 0-4 1.2-4 3 0 1.7 1.2 2.8 2.9 2.8 2.5 0 3.8-2.2 3.8-5.7 0-2.4-1.1-3.7-3.2-3.7-1.4 0-2.5.6-3.1 1.7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    'instagram': '<rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="17.5" cy="6.5" r="1"/>',
    'x': '<path d="M18.9 2H22l-6.8 7.8L23.2 22H17l-4.9-7.4L5.6 22H2.4l8.2-9.4L.8 2h6.4l4.5 6.8L18.9 2zm-1.1 18h1.7L6.2 4H4.4l13.4 16z"/>',
}
DISCUSSION_HOSTS = {
    'facebook': {'facebook.com', 'www.facebook.com', 'm.facebook.com'},
    'instagram': {'instagram.com', 'www.instagram.com'},
    'threads': {'threads.com', 'www.threads.com', 'threads.net', 'www.threads.net'},
    'x': {'x.com', 'www.x.com'},
}


def discussion_links(meta, path):
    value = meta.get('discussionLinks', {})
    if not isinstance(value, dict) or any(key not in DISCUSSION_PLATFORMS for key in value):
        fail(path, 'discussionLinks', '必須是 facebook、threads、instagram、x 貼文網址的物件')
    result = {}
    for platform in DISCUSSION_PLATFORMS:
        if platform not in value:
            continue
        link = value[platform]
        field = 'discussionLinks.' + platform
        if not isinstance(link, str) or not link or any(ord(c) <= 32 or ord(c) == 127 for c in link) or '\\' in link:
            fail(path, field, '必須是完整 HTTPS 貼文網址')
        try:
            parsed = urlsplit(link)
            valid = (parsed.scheme == 'https' and parsed.hostname in DISCUSSION_HOSTS[platform]
                     and not parsed.username and not parsed.password and parsed.port in (None, 443))
        except ValueError:
            valid = False
        if not valid:
            fail(path, field, '請使用對應平台的 HTTPS 貼文永久連結')
        route = unquote(parsed.path)
        if any(ord(c) <= 32 or ord(c) == 127 for c in route) or '\\' in route:
            fail(path, field, '貼文路徑不可含空白或控制字元')
        if platform == 'facebook':
            query = parse_qs(parsed.query)
            post = bool(re.fullmatch(r'/(?:[^/]+/)?posts/[^/]+/?', route)
                        or re.fullmatch(r'/groups/[^/]+/(?:posts|permalink)/[^/]+/?', route)
                        or re.fullmatch(r'/share/[prv]/[^/]+/?', route)
                        or (route in ('/permalink.php', '/story.php') and query.get('story_fbid') and query.get('id')))
        elif platform == 'instagram':
            post = bool(re.fullmatch(r'/(?:[A-Za-z0-9_.]+/)?(?:p|reel)/[A-Za-z0-9_-]+/?', route))
        elif platform == 'threads':
            post = bool(re.fullmatch(r'/(?:@[^/]+/post|share)/[A-Za-z0-9_-]+/?', route))
        else:
            post = bool(re.fullmatch(r'/[A-Za-z0-9_]{1,15}/status/[0-9]+/?', route))
        if not post:
            fail(path, field, '請填貼文永久連結，不是個人主頁、登入或分享對話框')
        result[platform] = link
    return result


def cover_files(book):
    return [book[key] for key in ('coverImage', 'coverThumbnail') if book.get(key)]


def cover_mime(name):
    return 'image/webp' if name.endswith('.webp') else ('image/png' if name.endswith('.png') else 'image/jpeg')


def check_cover(root, name, path, field):
    if not isinstance(name, str) or not re.fullmatch(r'[a-z0-9-]+\.(?:png|jpg|jpeg|webp)', name):
        fail(path, field, '須為本機 PNG／JPEG／WebP 檔名')
    image = root / 'src/covers' / name
    if not image.is_file() or not within(image, root) or not within(image, root / 'src/covers'):
        fail(path, field, '找不到安全的本機封面')
    binary = image.read_bytes()
    if name.endswith('.webp'):
        valid = (len(binary) >= 20 and binary[:4] == b'RIFF' and binary[8:12] == b'WEBP'
                 and int.from_bytes(binary[4:8], 'little') + 8 == len(binary)
                 and binary[12:16] in (b'VP8 ', b'VP8L', b'VP8X'))
    elif name.endswith('.png'):
        valid = binary.startswith(b'\x89PNG\r\n\x1a\n')
    else:
        valid = binary.startswith(b'\xff\xd8\xff') and binary.endswith(b'\xff\xd9')
    if not valid:
        fail(path, field, '封面副檔名與圖片格式不符')
    return name


def summarize_book(book, chapters):
    result = dict(book)
    result.update(chapters=chapters, chapterCount=len(chapters), firstChapter=chapters[0], latestChapter=chapters[-1],
                  updatedAt=max(ch['updatedAt'] for ch in chapters), updatedTimestamp=max(ch['updatedTimestamp'] for ch in chapters))
    result['volumes'] = []
    for name in dict.fromkeys(ch['volume'] for ch in chapters):
        matches = [ch for ch in chapters if ch['volume'] == name]
        result['volumes'].append(dict(name=name, start=matches[0]['chapterNumber'] or matches[0]['chapterLabel'], end=matches[-1]['chapterNumber'] or matches[-1]['chapterLabel']))
    return result


def follow_links(meta, path):
    value = meta.get('followLinks', {})
    if not isinstance(value, dict) or any(key not in DISCUSSION_PLATFORMS for key in value):
        fail(path, 'followLinks', '必須是 facebook、threads、instagram、x 帳戶網址的物件')
    result = {}
    for platform in DISCUSSION_PLATFORMS:
        if platform not in value: continue
        link = value[platform]
        field = 'followLinks.' + platform
        if not isinstance(link, str) or not link or any(ord(c) <= 32 or ord(c) == 127 for c in link) or '\\' in link:
            fail(path, field, '必須是完整 HTTPS 帳戶網址')
        try:
            parsed = urlsplit(link)
            valid = (parsed.scheme == 'https' and parsed.hostname in DISCUSSION_HOSTS[platform]
                     and not parsed.username and not parsed.password and parsed.port in (None, 443) and not parsed.fragment)
        except ValueError: valid = False
        if not valid: fail(path, field, '請使用對應平台的 HTTPS 帳戶網址')
        route = parsed.path
        if platform == 'facebook':
            query = parse_qs(parsed.query, keep_blank_values=True)
            profile = route == '/profile.php' and set(query) == {'id'} and len(query['id']) == 1 and bool(re.fullmatch(r'[0-9]+', query['id'][0]))
        else:
            pattern = r'/[A-Za-z0-9_]{1,15}/?' if platform == 'x' else (r'/@[A-Za-z0-9_.]{1,30}/?' if platform == 'threads' else r'/[A-Za-z0-9_.]{1,30}/?')
            profile = not parsed.query and bool(re.fullmatch(pattern, route))
        if not profile: fail(path, field, '請填帳戶主頁，不是貼文或含額外參數的網址')
        result[platform] = link
    return result


def projection(data, ordinary=False):
    books = []
    for book in data['books']:
        chapters = [ch for ch in book['chapters'] if not ordinary or not ch['ageRestricted']]
        if chapters and (not ordinary or not book['ageRestricted']):
            books.append(summarize_book(book, chapters))
    books.sort(key=lambda b: (b['updatedTimestamp'], b['slug']), reverse=True)
    books.sort(key=lambda b: all(ch['ageRestricted'] for ch in b['chapters']))
    updates = [dict(book=b, chapter=ch) for b in books for ch in b['chapters']]
    updates.sort(key=lambda u: (u['chapter']['updatedTimestamp'], u['chapter']['order'], u['book']['slug']), reverse=True)
    return dict(site=data['site'], books=books, recentUpdates=updates[:6], hasRestricted=any(ch['ageRestricted'] for b in data['books'] for ch in b['chapters']))


def private_overlay(root, private_content):
    if private_content is None: return {}
    supplied=Path(private_content)
    if not supplied.is_absolute(): supplied=root/supplied
    supplied=Path(os.path.abspath(supplied))
    resolved=supplied.resolve()
    if resolved!=supplied or not resolved.is_dir() or resolved.is_relative_to(root.resolve()):
        raise ValueError('私人內容須為專案以外的實際資料夾，不可為連結')
    result={}
    for entry in sorted(resolved.iterdir()):
        if entry.resolve()!=entry or not entry.resolve().is_relative_to(resolved):
            raise ValueError('私人內容不可含連結或越界路徑')
        if entry.is_file() and entry.name in ('audit.json','README.md','README'): continue
        if not entry.is_dir() or not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*',entry.name):
            raise ValueError('私人內容根目錄只接受作品資料夾及核對說明')
        files=[]
        for file in sorted(entry.iterdir()):
            if file.resolve()!=file or not file.resolve().is_relative_to(resolved) or not file.is_file() or file.suffix!='.md':
                raise ValueError('私人作品資料夾只接受未連結的 Markdown 章節')
            files.append(file)
        if not files: raise ValueError('私人作品資料夾沒有章節：'+entry.name)
        result[entry.name]=files
    if not result: raise ValueError('私人內容沒有章節')
    return result


def editorial_warning(source, message):
    print(f'警告：{source} — {message}', file=sys.stderr)


def flag(meta, key, source, default=False):
    value = meta.get(key, default)
    if type(value) is not bool:
        editorial_warning(source, f'{key} 須為 true 或 false，已停用')
        return False
    return value


def recommendation_config(raw):
    source = 'data/authors.json site.recommendations'
    if not isinstance(raw, dict):
        editorial_warning(source, '設定須為物件，已停用')
        raw = {'enabled': False}
    enabled = flag(raw, 'enabled', source, True)
    config = {}
    for key, limit in [('hotPick', 1), ('editorPick', 1), ('newRelease', 2), ('mostRead', 1)]:
        item = raw.get(key, {})
        name = f'{source}.{key}'
        if not isinstance(item, dict):
            editorial_warning(name, '設定須為物件，已停用')
            item = {'enabled': False}
        active = flag(item, 'enabled', name, key != 'mostRead')
        if key == 'mostRead' and active:
            editorial_warning(name, '尚未支援閱讀統計推薦，保持停用')
            active = False
        count = item.get('maxBooks', limit)
        if type(count) is not int or not 1 <= count <= limit:
            editorial_warning(name, f'maxBooks 須為 1 至 {limit}，已停用')
            active = False
        config[key] = count if enabled and active else 0
    new = raw.get('newRelease', {})
    days = new.get('durationDays', 30) if isinstance(new, dict) else 30
    if type(days) is not int or days < 1:
        editorial_warning(source, 'durationDays 須為正整數，已停用 NEW')
        days, config['newRelease'] = 30, 0
    config['durationDays'] = days
    return config


def editorial_fields(meta, path):
    fields = {key: flag(meta, key, path) for key in ('featured', 'editorPick', 'newEligible')}
    for key in ('shelfBlurb', 'featuredLabel', 'featuredCategory', 'featuredQuote',
                'featuredDescription', 'featuredTheme'):
        value = meta.get(key, '')
        if not isinstance(value, str):
            editorial_warning(path, f'{key} 須為文字，已忽略')
            value = ''
        fields[key] = value.strip()
    theme = fields['featuredTheme'] or 'warm-gold'
    if theme not in ('warm-gold', 'cool-blue', 'soft-green'):
        editorial_warning(path, '未知 featuredTheme，改用 warm-gold')
        theme = 'warm-gold'
    fields['featuredTheme'] = theme
    date = meta.get('firstPublishedAt')
    if fields['newEligible'] or 'firstPublishedAt' in meta:
        try:
            if not isinstance(date, str) or dt.date.fromisoformat(date).isoformat() != date:
                raise ValueError
        except ValueError:
            editorial_warning(path, 'firstPublishedAt 須為有效 YYYY-MM-DD 日期，已停用 NEW')
            fields['newEligible'] = False
            date = None
    fields['firstPublishedAt'] = date
    return fields


def assign_recommendations(books, config):
    # Resolve once before the age-filtered projection. Never reorder the shelf.
    eligible_books = []
    for book in books:
        book['badge'] = ''
        if (not book['ageRestricted'] and not book['isDemo'] and book['chapters']
                and not any(ch['ageRestricted'] or ch['isDemo'] or ch['privatePreview']
                            for ch in book['chapters'])):
            eligible_books.append(book)
    for field, key in [('featured', 'hotPick'), ('editorPick', 'editorPick')]:
        if not config[key]:
            continue
        choices = sorted((b for b in eligible_books if b[field]), key=lambda b: b['slug'])
        if len(choices) > 1:
            editorial_warning(field, '重複選取：' + ', '.join(b['slug'] for b in choices)
                              + '，採用 ' + choices[0]['slug'])
        if choices:
            chosen = choices[0]
            if chosen['badge']:
                editorial_warning(chosen['slug'], '同時選取 featured 和 editorPick，保留 HOT PICK')
            else:
                chosen['badge'] = key
    if config['newRelease']:
        for book in eligible_books:
            if not book['badge'] and book['newEligible'] and book['firstPublishedAt']:
                book['badge'] = 'newRelease'  # Candidate only. The browser applies the HK date and quota.


def load_site_data(root=ROOT, release=False, private_content=None):
    if release and private_content is not None:
        raise ValueError('--release 不接受私人內容；請分開建置公開輸出')
    root = Path(root).resolve()
    overlay=private_overlay(root,private_content)
    remaining=set(overlay)
    raw = json.loads((root / 'data/authors.json').read_text(encoding='utf-8'))
    site = {key: text_field(raw['site'], key, 'data/authors.json') for key in ('title', 'subtitle', 'intro')}
    site['recommendations'] = recommendation_config(raw['site'].get('recommendations', {}))
    site['preview'] = not release
    site['demoNotice'] = ''
    site['followLinks'] = follow_links(raw['site'], 'data/authors.json')
    content = root / 'content/published'
    books, book_slugs = [], set()
    for directory in sorted(content.iterdir()):
        if not directory.is_dir() or not within(directory, content):
            continue
        path = directory / 'book.json'
        if not path.is_file() or not within(path, directory):
            continue
        meta = json.loads(path.read_text(encoding='utf-8'))
        if not eligible(meta) or (release and meta.get('isDemo') is not False):
            continue
        slug = slug_field(meta, path)
        if slug in book_slugs:
            fail(path, 'slug', f'重複作品 slug {slug}')
        book_slugs.add(slug)
        aid = text_field(meta, 'authorId', path)
        if aid not in raw['authors']:
            fail(path, 'authorId', f'找不到公開署名 {aid}')
        author = {key: text_field(raw['authors'][aid], key, path, '' if key == 'bio' else None) for key in ('penName', 'bio')}
        book = {key: text_field(meta, key, path, default) for key, default in (
            ('title', None), ('subtitle', ''), ('status', ''), ('category', ''), ('synopsis', ''), ('storyBlurb', ''),
            ('chapterUnit', '章'), ('coverTone', 'indigo'), ('coverEmblem', '書'))}
        cover = meta.get('coverImage', '')
        thumbnail = meta.get('coverThumbnail', '')
        if cover:
            book.update(coverImage=check_cover(root, cover, path, 'coverImage'), coverAlt=text_field(meta, 'coverAlt', path))
            if thumbnail:
                book['coverThumbnail'] = check_cover(root, thumbnail, path, 'coverThumbnail')
        elif thumbnail:
            fail(path, 'coverThumbnail', '縮圖必須同時設定 coverImage')
        if book['coverTone'] not in ('indigo', 'vermilion', 'ochre'):
            fail(path, 'coverTone', '只可用 indigo、vermilion、ochre')
        book.update(editorial_fields(meta, path))
        book.update(slug=slug, author=author,
                    discussionLinks=discussion_links(meta, path), ageRestricted=bool_field(meta, 'ageRestricted', path), isDemo=meta.get('isDemo') is not False, demoLabel='示範內容（佔位文字）' if meta.get('isDemo') is not False else '')
        chapters, slugs, orders, numbers = [], set(), set(), set()
        public_count=0
        private_files=overlay.get(slug,[])
        if private_files: remaining.discard(slug)
        chapter_files=[(md,False) for md in sorted(directory.glob('*.md'))]+[(md,True) for md in private_files]
        for md,is_private in chapter_files:
            if not is_private and not within(md, directory):
                continue
            try:
                fm, body = parse_frontmatter(md.read_text(encoding='utf-8'))
            except ValueError as error:
                fail(md, 'front matter', str(error))
            if is_private:
                if not public_count: fail(md,'privatePreview','只能延伸已有公開章節的作品')
                if fm.get('privatePreview') is not True or fm.get('published') is not False or str(fm.get('status','')).strip().lower()=='draft':
                    fail(md,'privatePreview','只接受明確 privatePreview: true、published: false 且非 draft 的章節')
            elif not eligible(fm) or (release and fm.get('isDemo') is True):
                continue
            cs = slug_field(fm, md)
            order = fm.get('order')
            if type(order) is not int or order <= 0:
                fail(md, 'order', '必須為正整數，不接受布林、浮點或字串')
            if cs in slugs:
                fail(md, 'slug', f'重複章節 slug {cs}')
            if order in orders:
                fail(md, 'order', f'重複章序 {order}')
            slugs.add(cs)
            orders.add(order)
            number = fm.get('chapterNumber', order)
            if 'chapterLabel' in fm and 'chapterNumber' not in fm: number = None
            if number is not None:
                if type(number) is not int or number <= 0 or number in numbers: fail(md, 'chapterNumber', '章號必須為不重複的正整數')
                numbers.add(number)
            sections = text_field(fm, 'sectionHeadings', md, '').split('|') if fm.get('sectionHeadings') else []
            if sections and sections != ['一','二','三','四','五','六']: fail(md, 'sectionHeadings', '只支援明確指定的原文六節')
            timestamp = text_field(fm, 'updatedTimestamp', md, date_field(fm, md) + 'T00:00:00Z')
            try:
                parsed_timestamp = dt.datetime.fromisoformat(timestamp.replace('Z','+00:00'))
                if parsed_timestamp.tzinfo is None: raise ValueError()
            except ValueError: fail(md, 'updatedTimestamp', '日期時間格式錯誤')
            chapters.append(dict(slug=cs, order=order, chapterNumber=number, chapterLabel=text_field(fm,'chapterLabel',md, f'第 {number} 章'), title=text_field(fm, 'title', md),
                                 volume=text_field(fm, 'volume', md, ''), summary=text_field(fm, 'summary', md, ''), updatedAt=date_field(fm, md), updatedTimestamp=timestamp,
                                 _body=body, privatePreview=is_private, sectionHeadings=sections, sourceUrl=text_field(fm,'sourceUrl',md,''), charCount=len(re.sub(r'\s', '', body)),
                                 isDemo=book['isDemo'] or fm.get('isDemo') is True, ageRestricted=bool_field(fm, 'ageRestricted', md) or book['ageRestricted']))
            if not is_private: public_count+=1
        if not chapters:
            continue
        chapters.sort(key=lambda ch: ch['order'])
        books.append(summarize_book(book, chapters))
    if remaining: raise ValueError('私人內容指向未知或未公開的作品：'+', '.join(sorted(remaining)))
    linkmap = {ch['sourceUrl']: url(book, ch) for book in books for ch in book['chapters'] if ch['sourceUrl']}
    for book in books:
        for ch in book['chapters']:
            ch['bodyHtml'] = md_to_html(ch.pop('_body'), ch['title'], ch['sectionHeadings'], linkmap)
            ch['summaryExclusion'] = summary_exclusion(book, ch)
    assign_recommendations(books, site['recommendations'])
    return projection(dict(site=site, books=books))


def url(book=None, chapter=None):
    return '/' if book is None else '/books/' + book['slug'] + '/' + (chapter['slug'] + '/' if chapter else '')


def a(href, label, cls='', extra=''):
    return f'<a class="{cls}" href="{href}" {extra}>{label}</a>'


def plate(book):
    if book.get('coverImage'):
        return f'<div class="bookplate bookplate--image cover-art--{book["slug"]}" role="img" aria-label="{esc(book["coverAlt"])}"></div>'
    return f'<div class="bookplate bookplate--{book["coverTone"]}" aria-hidden="true"><span class="bookplate__emblem">{esc(book["coverEmblem"])}</span><span class="bookplate__tag">{esc(book["status"])}</span></div>'


def actions(book, featured=False, show_toc=True):
    return '<div class="action-row">' + a(url(book, book['firstChapter']) + '?start=1', '從頭閱讀', 'btn btn--primary') + a(url(book, book['latestChapter']), ('直達' if featured else '') + '最新一' + esc(book['chapterUnit']), 'btn btn--quiet') + a(url(book), '繼續閱讀', 'btn btn--quiet continue-reading', 'hidden data-book="'+esc(book['slug'])+'" data-chapters="'+esc(json.dumps([ch['slug'] for ch in book['chapters']]))+'"') + (a(url(book), '查看目錄 →', 'btn btn--link') if show_toc else '') + '</div>'


def discussion_section(book):
    links = book.get('discussionLinks', {})
    if not links:
        return ''
    anchors = ''.join(a(esc(links[key]), '<svg class="discussion-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + DISCUSSION_ICON_PATHS[key] + '</svg><span>到 ' + label + ' 留言</span>', 'discussion-link', 'target="_blank" rel="noopener noreferrer"')
                      for key, label in DISCUSSION_PLATFORMS.items() if key in links)
    return '<section class="discussion-section" aria-label="本作品讀後交流"><h2 class="section-title">讀後交流</h2><p class="discussion-invitation">讀到這裏，有甚麼想說？歡迎到以下貼文留言，分享你的閱讀感受。</p><div class="discussion-links">' + anchors + '</div></section>'


def age_entry(toc=False):
    label = '部分章節限 18 歲以上閱讀' if toc else '18+ 作品或章節'
    action = '確認年齡' if toc else '確認年齡後顯示'
    return '<p class="age-context js-only"><span>' + label + '</span> <button type="button" class="text-action" data-action="show-age">' + action + '</button></p>'


# Only these warning-stamped covers may appear before age confirmation.
PUBLIC_RESTRICTED_COVERS = {'who-resonates-sequel-adult': 'who-resonates-sequel-adult.webp'}


def public_cover(book):
    name = PUBLIC_RESTRICTED_COVERS.get(book['slug'])
    if name and book['ageRestricted'] and name == book.get('coverImage'):
        return name


def restricted_shelf_teaser(teaser):
    # This record intentionally has no chapter, summary, timestamp, status or bio.
    title=esc(teaser['title'])
    cover = cover_image(teaser) if teaser.get("coverImage") else '<div class="bookplate bookplate--indigo" aria-hidden="true"><span class="bookplate__emblem">18+</span></div>'
    return '<article class="catalog-item restricted-book-teaser"><div class="catalog-item__top">'+a(url(teaser),cover,'restricted-cover-link')+'<div class="book-info"><div class="kicker">18+</div><h3 class="book-title">'+a(url(teaser),title)+'</h3><div class="book-byline">署名：'+esc(teaser['penName'])+'</div><div class="action-row">'+a(url(teaser),'確認年齡後閱讀','btn btn--quiet')+'</div></div></div></article>'


def home_reading_candidate(book):
    chapters = {ch['slug']: ch['title'] for ch in book['chapters']}
    label = '繼續閱讀《' + esc(book['title']) + '》'
    link = a(url(book), '繼續閱讀 →', 'home-resume-link', f'aria-label="{label}" title="{label}"')
    return (f'<template class="home-reading-candidate" data-book="{esc(book["slug"])}" '
            f'data-restricted="false" data-chapters="{esc(json.dumps(chapters, ensure_ascii=False))}">'
            f'{link}</template>')


def cover_image(book, featured=False):
    if not book.get('coverImage'):
        return plate(book)
    name = book['coverImage'] if book['badge'] == 'hotPick' else book.get('coverThumbnail', book['coverImage'])
    # Both instances of the featured asset must share the eager request in WebKit.
    loading = 'fetchpriority="high"' if featured else ('loading="eager"' if book['badge'] == 'hotPick' else 'loading="lazy"')
    ratio = '1 / 1' if book['ageRestricted'] else '2 / 3'
    return (f'<img class="shelf-image" src="/assets/covers/{esc(name)}" alt="{esc(book["coverAlt"])}" '
            f'style="aspect-ratio:{ratio}" {loading}>')


def publication_status(book):
    if book['category'] == '連載' and book['status'] == '已收錄':
        return '連載中'
    return book['status']


def hot_pick(book):
    label = esc(book['featuredLabel'] or '本月推薦')
    category = book['featuredCategory'] or book['category']
    meta = '　·　'.join(esc(value) for value in (book['author']['penName'], category, publication_status(book)) if value)
    quote = f'<blockquote>{esc(book["featuredQuote"])}</blockquote>' if book['featuredQuote'] else ''
    copy = book['featuredDescription'] or book['shelfBlurb'] or book['storyBlurb'] or book['synopsis']
    description = '<br>'.join(esc(line) for line in copy.splitlines())
    start = a(url(book, book['firstChapter']) + '?start=1', '開始閱讀　→', 'btn pick-start')
    toc = a(url(book), '查看目錄', 'btn pick-toc')
    backdrop = f' cover-art--{book["slug"]}' if book.get('coverImage') else ''
    return f"""<section class="hot-pick {book['featuredTheme']}" aria-labelledby="pick-title">
        <div class="pick-backdrop{backdrop}" aria-hidden="true"></div>
        {a(url(book), cover_image(book, True), 'pick-cover')}
        <div class="pick-info">
          <div class="pick-label"><span>HOT PICK</span>{label}</div>
          <h2 id="pick-title">{a(url(book), esc(book['title']))}</h2>
          <div class="pick-meta">{meta}</div>{quote}<p>{description}</p>
          <div class="pick-actions">{start}{toc}</div>
        </div></section>"""


BADGES = {'hotPick': ('HOT PICK', '本月主打推薦'), 'newRelease': ('NEW', '新書上架'),
          'editorPick': ("EDITOR'S PICK", '編輯推薦'), 'mostRead': ('MOST READ', '最多人閱讀')}


def catalog_card(book):
    badge = ''
    if book['badge']:
        key = book['badge']
        label, description = BADGES[key]
        extra = f' hidden data-published="{book["firstPublishedAt"]}" data-slug="{book["slug"]}"' if key == 'newRelease' else ''
        badge = f'<span class="book-badge {key}" role="img" aria-label="{description}"{extra}>{label}</span>'
    cover = a(url(book), badge + cover_image(book), 'shelf-cover')
    status = '18+ · ' if all(ch['ageRestricted'] for ch in book['chapters']) else ''
    status += esc(publication_status(book))
    latest = book['latestChapter']
    latest_link = a(url(book, latest), esc(latest['title']))
    synopsis = esc(book['shelfBlurb'] or book['synopsis'])
    return f"""<article class="catalog-item"><div class="catalog-item__top">{cover}
        <div class="book-info"><div class="kicker">{status} · {book['chapterCount']} {esc(book['chapterUnit'])}</div>
        <h3 class="book-title">{a(url(book), esc(book['title']))}</h3>
        <div class="book-byline">{esc(book['author']['penName'])}</div>
        <p class="book-synopsis">{synopsis}</p>
        <div class="book-latest-note">最近更新 {book['updatedAt']} ・ {latest_link}</div>
        {actions(book)}</div></div></article>"""


def recent_updates(updates):
    if not updates:
        return ''
    book, chapter = updates[0]['book'], updates[0]['chapter']
    preview = a(url(book, chapter), f'<span>《{esc(book["title"])}》 {esc(chapter["title"])}</span>'
                f'<time>{chapter["updatedAt"].replace("-", ".")}</time>', 'latest-link')
    rows = []
    for update in updates:
        b, ch = update['book'], update['chapter']
        text = (f'<span>《{esc(b["title"])}》 {esc(ch["title"])}</span>'
                f'<small>{esc(b["author"]["penName"])} · {ch["updatedAt"]}</small>')
        rows.append('<li>' + a(url(b, ch), text, 'update-link') + '</li>')
    return f"""<aside class="editorial-sidebar home-updates" aria-label="最近更新">
        <div class="latest-row"><strong>最近更新</strong>{preview}</div>
        <details><summary aria-label="全部最近更新"></summary>
        <ul class="update-list">{''.join(rows)}</ul></details></aside>"""


def follow_section(site):
    links = site.get('followLinks', {})
    if not links: return ''
    anchors = ''.join(a(esc(links[key]), '<svg class="follow-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">'+DISCUSSION_ICON_PATHS[key]+'</svg><span>'+label+'</span>', 'follow-link', 'target="_blank" rel="noopener noreferrer"') for key,label in DISCUSSION_PLATFORMS.items() if key in links)
    return '<section class="follow-section" aria-labelledby="follow-heading"><h2 id="follow-heading" class="section-title">追蹤最新消息</h2><p class="discussion-invitation">想知道作品何時更新？歡迎在以下平台追蹤夜行紙頁。</p><div class="discussion-links">'+anchors+'</div></section>'


def home(data, ordinary=False, restricted_teasers=(), contextual_restriction=False):
    site = data['site']
    ordinary_data = projection(data, True)
    ordinary_books = ordinary_data['books']
    restricted_books = [b for b in data['books'] if all(ch['ageRestricted'] for ch in b['chapters'])]
    books = ordinary_books + restricted_books
    notice = ('<p class="masthead-demo">Matters 網址已改為 '
              '<a class="text-action" href="https://matters.icu/" target="_blank" rel="noopener noreferrer">matters.icu</a></p>')
    if site['demoNotice']:
        notice += f'<p class="masthead-demo">{esc(site["demoNotice"])}</p>'
    mast = f'<section class="masthead-bar" aria-label="刊頭簡介"><p class="masthead-intro">{esc(site["intro"])}</p>' + notice + '</section>'
    if not books and not restricted_teasers:
        return mast + '<h1 class="hero-title">作品書架</h1><p class="empty-state">目前沒有已上架的作品。</p>' + follow_section(site)
    updates = recent_updates(ordinary_data['recentUpdates'])
    featured = next((hot_pick(b) for b in ordinary_books if b['badge'] == 'hotPick'), '')
    candidates = ''.join(home_reading_candidate(book) for book in ordinary_books)
    rows = [catalog_card(book) for book in books]
    rows.extend(restricted_shelf_teaser(teaser) for teaser in restricted_teasers)
    revoke = '<div class="home-age-controls"><button type="button" class="btn btn--quiet js-only home-age-revoke" data-action="hide-age" hidden>重新隱藏 18+ 內容</button></div>' if data['hasRestricted'] and not ordinary else ''
    config = site['recommendations']
    return f"""<div class="home-grid">{updates}
        <div class="home-mast">{notice}</div>{featured}
        <section class="home-catalog" aria-labelledby="shelf-heading">
          <div class="section-head"><h1 id="shelf-heading" class="section-title" data-home-heading>作品書架</h1>
            <span id="last-read-hero" hidden></span>
            <span class="section-meta">全部 {len(rows)} 部作品</span></div>
          {candidates}<div class="catalog-list" data-new-days="{config['durationDays']}" data-new-max="{config['newRelease']}">{''.join(rows)}</div>
          {age_entry() if ordinary and contextual_restriction else ''}{revoke}
        </section>
        <div class="colophon-note">{esc(site['intro'])} 每部作品各自保留公開署名；不自動串聯其他筆名或社交帳戶。</div>
        </div>""" + follow_section(site)


def book_view(book, concealed=False):
    controls = ''
    if book['chapterCount'] >= 12:
        controls = '<button id="toc-search-toggle" class="text-action js-only" type="button" aria-expanded="false" aria-controls="toc-search-panel">搜尋章節</button>'
    ordinary_chapters = [ch for ch in book['chapters'] if not ch['ageRestricted']]
    mixed = bool(ordinary_chapters) and len(ordinary_chapters) < len(book['chapters'])
    entry_chapters = ordinary_chapters if mixed else book['chapters']
    latest = a(url(book, entry_chapters[-1]), '最新一' + esc(book['chapterUnit']), 'text-action toc-latest') if book['chapterCount'] > 1 else ''
    search = '<div id="toc-search-panel" class="toc-search-panel" hidden><label for="toc-search">輸入章號或章名</label><input id="toc-search" class="toc-input" type="search" placeholder="例如 87 或章名" autocomplete="off"><p id="toc-status" class="toc-status" role="status"></p></div>' if controls else ''
    rows = []
    has_summaries = False
    previous_volume = None
    display_chapters = sorted(book['chapters'], key=lambda ch: ch['ageRestricted']) if mixed else book['chapters']
    group = 0
    restricted_started = False
    for ch in display_chapters:
        if mixed and ch['ageRestricted'] and not restricted_started:
            rows.append('<li class="chapter-age-heading"><h3>18+ 章節</h3></li>')
            restricted_started = True
            previous_volume = None
        volume = ch['volume']
        if volume and volume != previous_volume:
            group += 1
            rows.append('<li class="chapter-volume-heading" data-group="' + str(group) + '" data-volume="' + esc(volume) + '"><h3>' + esc(volume) + '</h3></li>')
        previous_volume = volume
        number = str(ch['chapterNumber']).zfill(2) if ch['chapterNumber'] else ch['chapterLabel']
        label = '<span class="chapter-link__main"><span class="chapter-num">' + esc(number) + '</span><span class="chapter-title">' + esc(ch['title']) + '</span></span><span class="chapter-date">' + ch['updatedAt'] + '</span>' + private_preview_tag(ch) + '<span class="read-badge" hidden>已讀</span><span class="last-read-badge" hidden>上次讀到</span>'
        summary = ''
        if ch['summaryExclusion'] is None:
            summary = '<div class="toc-summary" data-nosnippet hidden>' + esc(ch['summary']) + '</div>'
            has_summaries = True
        rows.append('<li class="chapter-item" data-group="' + str(group) + '" data-restricted="' + str(ch['ageRestricted']).lower() + '" data-volume="' + esc(volume) + '" data-book="' + esc(book['slug']) + '" data-chapter="' + esc(ch['slug']) + '" data-order="' + esc(ch['chapterNumber'] or '') + '" data-title="' + esc(ch['title']) + '">' + a(url(book, ch), label, 'chapter-link') + summary + (section_nav(book, ch) if mixed else '') + '</li>')
    if has_summaries:
        controls += '<label class="toc-summary-toggle js-only"><input id="toc-summaries" type="checkbox" autocomplete="off">顯示章節摘要（含劇透）</label>'
    synopsis = esc(book.get('storyBlurb') or book['synopsis'])
    primary = a(url(book, entry_chapters[0]) + '?start=1', '開始閱讀', 'btn btn--primary book-reading-link', 'data-book="' + esc(book['slug']) + '" data-ordinary-only="' + str(mixed).lower() + '"')
    author = '<p class="author-card">' + esc(book['author']['bio']) + '</p>' if book['author']['bio'] else ''
    share = '<div class="share-row"><button class="tool-btn" type="button" data-action="copy-link" data-copy-scope="book">複製本書固定連結</button></div>'
    return f'''<nav class="breadcrumb" aria-label="位置導覽">{a('/', '書架')} / <span aria-current="page">《{esc(book['title'])}》</span></nav><div class="book-layout"><aside class="book-sidebar"><div class="book-sidebar__top">{plate(book)}<div class="book-info"><h1 class="hero-title">{esc(book['title'])}</h1><div class="hero-byline">公開署名：{esc(book['author']['penName'])}</div><div class="book-latest-note">共 {book['chapterCount']} {esc(book['chapterUnit'])} ・ 更新於 {book['updatedAt']}</div></div></div><div class="book-story"><p id="book-story-text" class="book-story-text">{synopsis}</p><button id="book-story-toggle" type="button" class="text-action" aria-expanded="false" aria-controls="book-story-text" hidden>展開</button></div><div class="book-reading-action">{primary}<p class="book-resume-note" data-book="{esc(book['slug'])}" hidden></p></div>{author}</aside><section class="book-toc" aria-labelledby="toc-heading"><div class="section-head"><h2 id="toc-heading" class="section-title">章節目錄</h2><div class="toc-heading-actions">{latest}{controls}</div></div>{age_entry(True) if concealed else ''}{search}{''.join(section_nav(book,ch) for ch in book['chapters']) if not mixed else ''}<ol id="chapter-list" class="chapter-list" data-unit="{esc(book['chapterUnit'])}">{''.join(rows)}</ol><div id="toc-empty" class="empty-state" hidden>找不到符合條件的章節。</div></section></div>{offline_controls(book)}{share}{discussion_section(book)}'''


def section_nav(book, chapter):
    if not chapter['sectionHeadings']: return ''
    links = ''.join(a(url(book, chapter) + '#section-' + str(i), label) for i,label in enumerate(chapter['sectionHeadings'],1))
    return '<nav class="section-nav" aria-label="全文六節導覽"><span>跳至</span>' + links + '</nav>'


def offline_controls(book):
    return '<section class="offline-controls" data-offline-book="'+esc(book['slug'])+'"><button type="button" class="btn btn--quiet" data-action="offline-save">儲存整本供離線閱讀</button><p class="offline-status" role="status">離線功能準備中。</p></section>'


def speech_rate_options(compact=False):
    return ''.join('<option value="'+rate+'"'+(' selected' if rate == '1' else '')+'>'+rate+('×' if compact else ' 倍')+'</option>' for rate in ('0.75', '1', '1.25', '1.5', '1.75', '2', '3'))


def speech_controls():
    return '<section class="speech-controls" aria-label="本章朗讀設定" hidden><div class="speech-settings" data-speech="settings"><div class="speech-row"><button type="button" class="btn btn--quiet" data-speech="play">朗讀本章</button><button type="button" class="btn btn--quiet" data-speech="pause">暫停</button><button type="button" class="btn btn--quiet" data-speech="stop">停止</button><button type="button" class="text-action" data-action="speech-close">關閉朗讀</button></div><div class="speech-row"><label>聲音 <select data-speech="voice" aria-label="本機中文聲音"></select></label><label>速度 <select data-speech="rate" aria-label="朗讀速度">'+speech_rate_options()+'</select></label><button type="button" class="text-action" data-speech="retry">重新檢查聲音</button></div><div class="speech-row"><label>起始段落 <select data-speech="initial-paragraph" aria-label="起始朗讀段落"></select></label><button type="button" class="btn btn--quiet" data-speech="initial-seek">從這段朗讀</button></div><p data-speech="status" role="status"></p></div><div class="speech-toolbar" data-speech="toolbar" role="region" aria-label="朗讀控制" hidden><div class="speech-toolbar-row"><button type="button" class="btn btn--quiet" data-speech="toggle">暫停</button><button type="button" class="btn btn--quiet" data-speech="choose" aria-expanded="false">選段</button><select class="speech-toolbar-rate" data-speech="toolbar-rate" aria-label="朗讀速度">'+speech_rate_options(compact=True)+'</select><button type="button" class="btn btn--quiet" data-speech="exit" aria-label="結束朗讀">結束</button></div><div class="speech-picker" data-speech="picker" hidden><p data-speech="position" class="speech-position"></p><label>選擇朗讀段落 <select data-speech="paragraph" aria-label="選擇朗讀段落"></select></label><div class="speech-row"><button type="button" class="btn btn--quiet" data-speech="seek">從這段朗讀</button><button type="button" class="text-action" data-speech="picker-close">取消選段</button></div></div></div></section>'


def reading_tools(chapter):
    toggle = panel = ''
    if chapter['summaryExclusion'] is None:
        toggle = '<button type="button" class="text-action js-only" data-action="chapter-summary" aria-expanded="false" aria-controls="chapter-summary"><span class="chapter-summary-arrow" aria-hidden="true"></span>本章摘要（含劇透）</button>'
        panel = '<div id="chapter-summary" class="chapter-summary" data-nosnippet hidden>' + esc(chapter['summary']) + '</div>'
    speech = '<button type="button" class="text-action" data-action="speech-open" aria-expanded="false"><span aria-hidden="true">🔊</span> 朗讀</button>'
    return '<div class="reading-tools">' + toggle + speech + '</div>' + panel + speech_controls()


def private_preview_tag(chapter):
    return '<span class="private-preview-tag">未公開・私人預覽</span>' if chapter.get('privatePreview') else ''


def next_chapter_callout(book, chapter, ordinary=False):
    if chapter is None: return ''
    if ordinary and chapter['ageRestricted']:
        label='下一章（18+）'
    else:
        number=chapter['chapterNumber']
        label='第 '+str(number)+' 章' if number is not None else chapter['chapterLabel']
        title=chapter['title']
        # Strip only the exact authored chapter label followed by whitespace.
        prefix=chapter['chapterLabel']
        labelled=re.fullmatch(re.escape(prefix)+r'\s+(.+)',title) if prefix else None
        if labelled: title=labelled[1]
        if number is not None:
            pattern=r'^《'+re.escape(book['title'])+r'》(?:(?:第[一二三四五六七八九十百0-9]+部|序幕)\s*)?第0*'+str(number)+r'章\s+(.+)$'
            match=re.fullmatch(pattern,title)
            if match: title=match[1]
        label='下一章：'+label+'〈'+title+'〉'
    return '<p class="next-chapter-callout">'+a(url(book,chapter),esc(label))+'</p>'


def chapter_view(book, index, ordinary=False):
    ch = book['chapters'][index]
    prev = a(url(book, book['chapters'][index - 1]), '← 上一章（18+）' if ordinary and book['chapters'][index - 1]['ageRestricted'] else '← 上一章', 'btn btn--quiet') if index else '<span class="chapter-nav__disabled">已是首章</span>'
    next_chapter = book['chapters'][index + 1] if index + 1 < book['chapterCount'] else None
    nxt = a(url(book, book['chapters'][index + 1]), '下一章（18+）→' if ordinary and book['chapters'][index + 1]['ageRestricted'] else '下一章 →', 'btn btn--primary') if index + 1 < book['chapterCount'] else '<span class="chapter-nav__disabled">已是最新一章</span>'
    demo = '（示範佔位）' if ch['isDemo'] else ''
    return f'''<nav class="breadcrumb" aria-label="位置導覽">{a('/', '書架')} / {a(url(book), '《' + esc(book['title']) + '》')} / <span aria-current="page">{esc(ch['chapterLabel'])}</span></nav><article class="reader-article" data-book="{esc(book['slug'])}" data-chapter="{esc(ch['slug'])}"><header class="reader-header-meta">{a(url(book), '《' + esc(book['title']) + '》・' + esc(ch['volume']), 'reader-book-label')}<h1 class="reader-chapter-title">{esc(ch['title'])}</h1><div class="reader-chapter-info"><span>署名：{esc(book['author']['penName'])}</span><span>{'私人收錄' if ch.get('privatePreview') else '更新'}：{ch['updatedAt']}</span>{private_preview_tag(ch)}<span>約 {ch['charCount']} 字{demo}</span></div></header>{reading_tools(ch)}{section_nav(book,ch)}<div class="reader-body">{ch['bodyHtml']}</div></article>{next_chapter_callout(book,next_chapter,ordinary)}<hr class="reader-divider"><nav class="chapter-nav" aria-label="章節翻頁導覽">{prev}{a(url(book), '目錄', 'btn btn--quiet')}{nxt}</nav><div class="reading-state"><button type="button" class="btn btn--quiet" data-action="toggle-read">標為已讀</button><span class="reading-state-status" role="status"></span></div><div class="share-row"><button class="tool-btn" type="button" data-action="copy-link">複製本章固定連結</button></div>{discussion_section(book)}'''


def age_gate():
    return '<section class="age-gate" aria-labelledby="age-heading"><p class="kicker">18+ 閱讀設定</p><h1 id="age-heading" tabindex="-1">請先確認年齡</h1><p>這部分內容僅供年滿 18 歲的讀者閱讀。</p><div class="age-gate__actions"><button type="button" class="btn btn--primary js-only" data-action="confirm-age">我已年滿 18 歲</button>' + a('/', '未滿 18 歲或離開', 'btn btn--quiet', 'data-action="decline-age"') + '</div><noscript><p>18+ 內容目前隱藏；啟用 JavaScript 後才可確認年齡。一般作品仍可閱讀。</p></noscript></section>'


def make_pages(data):
    site = data['site']
    ordinary = projection(data, True)
    safe_books = {b['slug']: b for b in ordinary['books']}
    gate = dict(title='18+ 年齡確認', mode='home', header=a('/', '<span class="brand-title">← 書架</span>', 'brand-link'), body=age_gate())
    full = {'/': dict(title=site['title'] + ' — ' + site['subtitle'], mode='home', header=a('/', f'<span class="brand-title">{esc(site["title"])}</span><span class="brand-sub">{esc(site["subtitle"])}</span>', 'brand-link'), body=home(data))}
    # Only explicitly allowed discovery metadata reaches the ordinary shelf.
    teasers=[dict(slug=b['slug'],title=b['title'],penName=b['author']['penName'],
                  coverImage=public_cover(b),coverAlt='《'+b['title']+'》封面',ageRestricted=True,badge='')
             for b in data['books'] if b['slug'] not in safe_books]
    mixed_restriction=any(b['slug'] in safe_books and len(safe_books[b['slug']]['chapters'])<len(b['chapters']) for b in data['books'])
    safe = {'/': dict(full['/'], body=home(ordinary, True, teasers, mixed_restriction))}
    for b in data['books']:
        full[url(b)] = dict(title=b['title'] + ' — ' + site['title'], mode='book', header=a('/', '<span class="brand-title">← 書架</span><span class="brand-sub">' + esc(b['title']) + '</span>', 'brand-link'), body=book_view(b))
        visible = safe_books.get(b['slug'])
        safe[url(b)] = dict(full[url(b)], body=book_view(visible, len(visible['chapters']) < len(b['chapters']))) if visible else dict(gate)
        for index, ch in enumerate(b['chapters']):
            route = url(b, ch)
            full[route] = dict(title=ch['title'] + ' — ' + b['title'], mode='reading', header=a(url(b), '<span class="brand-title">← 目錄</span><span class="brand-sub">' + esc(b['title']) + '</span>', 'brand-link'), body=chapter_view(b, index))
            safe[route] = dict(gate) if ch['ageRestricted'] else dict(full[route], body=chapter_view(b, index, True))
    pages = {}
    for route, frame in full.items():
        pages[route] = dict(default=safe[route], unlocked=frame, **({'prompt':gate} if data['hasRestricted'] else {}), hasRestricted=data['hasRestricted'])
    return pages


PREFS = '''<script>(function(){try{['theme','font'].forEach(function(k){var v=localStorage.getItem('paper_shelf_'+k+'_v1');if((k==='theme'?['light','dark']:['normal','large','xlarge']).indexOf(v)>=0)document.documentElement.setAttribute(k==='theme'?'data-theme':'data-font-size',v);});}catch(e){}})();</script>'''
TOOLS = '<button class="tool-btn" type="button" data-action="preferences-open" aria-expanded="false" aria-controls="reading-preferences" id="preferences-toggle">閱讀設定</button><button class="tool-btn" type="button" data-action="toggle-theme" aria-pressed="false">夜間</button>'


def shell(page, site, css, js, single=False, has_restricted=False, preference_source=""):
    cls = 'container' + (' container--' + page['mode'] if page['mode'] in ('book', 'reading') else '')
    pwa = '' if single else '<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" sizes="180x180" href="/icons/icon-180.png"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="夜行紙頁"><meta name="theme-color" content="#213145">'
    preference_script = '<script>'+preference_source+'</script>' if single else '<script src="/assets/reader-preferences.js"></script>'
    panel = '<section id="reading-preferences" class="reading-preferences" aria-labelledby="preferences-heading" hidden tabindex="-1"><div class="container container--reading"><h2 id="preferences-heading">閱讀設定</h2><div class="preferences-grid"><label>字級<select data-pref="size"><option value="18">18 px</option><option value="21">21 px</option><option value="24">24 px</option><option value="28">28 px</option></select></label><label>字體<select data-pref="face"><option value="serif">宋／明體</option><option value="sans">黑體</option></select></label><label>行距<select data-pref="leading"><option value="1.7">緊湊</option><option value="1.98">標準</option><option value="2.2">寬鬆</option></select></label><label>外觀<select data-pref="theme"><option value="system">跟隨系統</option><option value="light">日間</option><option value="dark">夜間</option></select></label></div><p class="preferences-status" role="status">關閉設定後返回原閱讀位置。</p><div class="preferences-actions"><button type="button" class="btn btn--quiet" data-action="preferences-reset">還原預設</button><button type="button" class="btn btn--primary" data-action="preferences-close">關閉設定</button></div></div></section>'
    return f'''<!doctype html><html lang="zh-Hant" data-theme="light" data-font-size="normal"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover"><meta name="color-scheme" content="light dark"><title>{esc(page['title'])}</title>{pwa}{preference_script}{css}</head><body><div id="reading-progress" class="reading-progress" aria-hidden="true"></div><header class="site-header"><div id="header-inner" class="{cls} site-header__inner"><div id="header-left">{page['header']}</div><div class="header-actions">{TOOLS}</div></div></header>{panel}<main class="site-main"><div id="main-inner" class="{cls}">{page['body']}</div></main><footer class="site-footer"><div id="footer-inner" class="{cls}"><div>{esc(site['title'])} ・ {'私人設計預覽' if site['preview'] else '作品閱讀站'}</div><div>各作品署名獨立維護。</div>{'<button type="button" class="text-action js-only age-revoke" data-action="hide-age" hidden>隱藏 18+ 內容</button>' if has_restricted else ''}</div></footer><div id="app-toast" class="toast" role="status" aria-live="polite"></div>{js}</body></html>'''


def convert_links(fragment, route, single=False):
    def replace(match):
        target = html.unescape(match[2])
        if target.startswith(('/assets/','/icons/')) or target == '/manifest.webmanifest':
            value = posixpath.relpath(target.lstrip('/'), route.lstrip('/') or '.')
        elif single:
            value = '#' + target
        else:
            parts = urlsplit(target)
            value = posixpath.relpath(parts.path.lstrip('/') + 'index.html', route.lstrip('/') or '.') + ('?' + parts.query if parts.query else '') + ('#' + parts.fragment if parts.fragment else '')
        return match[1] + esc(value) + match[3]
    return re.sub(r'((?:href|value|src)=")(/[^"<>]*)(")', replace, fragment)


def add_book_metadata(outputs, book):
    path = url(book).lstrip('/') + 'index.html'
    canonical = PUBLIC_BASE + path
    title = book['title']
    author = book['author']['penName']
    blurb = book.get('storyBlurb') or book['synopsis']
    description = f'《{title}》由{author}創作，於夜行紙頁線上閱讀。{blurb}'
    info = {'@context': 'https://schema.org', '@type': 'Book',
            'name': title, 'author': {'@type': 'Person', 'name': author},
            'url': canonical, 'inLanguage': 'zh-Hant', 'description': blurb}
    if book.get('coverImage'):
        info['image'] = PUBLIC_BASE + 'assets/covers/' + book['coverImage']
    payload = json.dumps(info, ensure_ascii=False).replace('<', '\\u003c')
    head = (f'<link rel="canonical" href="{esc(canonical)}">'
            f'<meta name="description" content="{esc(description)}">'
            '<link rel="icon" href="../../icons/icon-192.png" type="image/png" sizes="192x192">'
            f'<script type="application/ld+json">{payload}</script>')
    outputs[path] = outputs[path].replace('</head>', head + '</head>', 1)


def cover_page(title, site_title, canonical, image):
    # A standalone document, with no reader payload or unlocked book data.
    title = esc(title)
    return f"""<!doctype html>
<html lang="zh-Hant"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title} — {esc(site_title)}</title>
<meta name="robots" content="max-image-preview:large">
<link rel="canonical" href="{esc(canonical)}">
<meta property="og:title" content="{title}">
<meta property="og:image" content="{esc(PUBLIC_BASE + image)}">
<meta property="og:image:alt" content="《{title}》封面">
<link rel="icon" href="../../icons/icon-192.png" sizes="192x192">
<script src="../../assets/reader-preferences.js"></script>
<link rel="stylesheet" href="../../assets/style.css">
<style>
body {{ display:grid; place-items:center; min-height:100vh; min-height:100svh; }}
main {{ padding:2rem 0; text-align:center; }}
img {{ display:block; width:min(78vw,384px); height:auto; margin:auto; border-radius:4px; box-shadow:1px 5px 18px #231c1321; }}
h1 {{ font:600 clamp(1.25rem,5.4vw,1.85rem)/1.5 var(--font-serif); margin:1.35rem 0; }}
.actions {{ display:flex; justify-content:center; flex-wrap:wrap; gap:.7rem; }}
</style></head>
<body><main>
<img src="../../{esc(image)}" width="384" height="384" alt="《{title}》封面">
<h1>{title}</h1>
<div class="actions" data-nosnippet>
<a class="btn btn--primary" href="index.html">確認年齡後閱讀</a>
<a class="btn btn--quiet" href="../../index.html">返回書架</a>
</div></main></body></html>"""


def add_search_metadata(outputs, data):
    # Match internal links and leave chapter HTML unchanged for offline readers.
    books = projection(data, ordinary=True)['books']
    locations = [PUBLIC_BASE]
    for book in books:
        add_book_metadata(outputs, book)
        for chapter in [None, *book['chapters']]:
            path = url(book, chapter).lstrip('/') + 'index.html'
            if path not in outputs:
                raise ValueError(f'Missing sitemap target: {path}')
            locations.append(PUBLIC_BASE + path)
    cover_entries = []
    readable = set(locations)
    for book in data['books']:
        for chapter in [None, *book['chapters']]:
            path = url(book, chapter).lstrip('/') + 'index.html'
            if PUBLIC_BASE + path not in readable:
                robots = '<meta name="robots" content="noindex, nofollow">'
                outputs[path] = outputs[path].replace('</head>', robots + '</head>', 1)
        name = public_cover(book)
        if name:
            path = url(book).lstrip('/') + 'cover.html'
            image = 'assets/covers/' + name
            canonical = PUBLIC_BASE + path
            outputs[path] = cover_page(book['title'], data['site']['title'], canonical, image)
            cover_entries.append(f'  <url><loc>{esc(canonical)}</loc><image:image>'
                                 f'<image:loc>{esc(PUBLIC_BASE + image)}</image:loc></image:image></url>')
    outputs['sitemap.xml'] = '\n'.join([
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">',
        *(f'  <url><loc>{esc(loc)}</loc></url>' for loc in locations),
        *cover_entries,
        '</urlset>', ''
    ])
    site = data['site']
    titles = '、'.join('《' + book['title'] + '》' for book in books[:6])
    description = f"{site['title']}收錄{site['subtitle']}。線上閱讀{titles}，查看各部作品的目錄與最新章節。"
    head = ('<link rel="icon" href="icons/icon-192.png" type="image/png" sizes="192x192">'
            f'<link rel="canonical" href="{esc(PUBLIC_BASE)}">'
            f'<meta name="description" content="{esc(description)}">'
            f'<meta name="google-site-verification" content="{esc(GOOGLE_SITE_VERIFICATION)}">')
    outputs['index.html'] = outputs['index.html'].replace('</head>', head + '</head>', 1)


def add_service_worker(outputs, data, root, release):
    template=(root/'src/service-worker.js').read_text(encoding='utf-8')
    digests={name:hashlib.sha256(value if isinstance(value,bytes) else value.encode('utf-8')).hexdigest() for name,value in outputs.items() if not name.startswith('.')}
    books={book['slug']:['books/'+book['slug']+'/index.html']+['books/'+book['slug']+'/'+ch['slug']+'/index.html' for ch in book['chapters']]+['assets/covers/'+name for name in cover_files(book)] for book in data['books']}
    core=['index.html','offline.html','manifest.webmanifest']+[name for name in digests if name.startswith(('assets/','icons/')) and not name.startswith('assets/covers/')]
    config={'mode':'release' if release else 'preview','digests':digests,'books':books,'core':core}
    revision=hashlib.sha256((template+json.dumps(config,sort_keys=True)).encode('utf-8')).hexdigest()[:20]
    config['revision']=revision
    outputs['sw.js']=template.replace('__NIGHT_PAGES_CONFIG__',json.dumps(config,ensure_ascii=False))


def build(root=ROOT, release=False, single_file=None, private_content=None):
    if release and private_content is not None:
        raise ValueError('--release 不接受私人內容；請分開建置公開輸出')
    root = Path(root).resolve()
    data = load_site_data(root, release, private_content)
    pages = make_pages(data)
    logo = (root / 'nightpages.png').read_bytes()
    # Keep the same masthead when the reader restores a different age state.
    for frame in ('default', 'unlocked'):
        home_header = pages['/'][frame]
        home_header['header'] = a('/', '<img class="site-logo" src="/assets/nightpages.png" '
                                  'width="2186" height="719" alt="' + esc(data['site']['title']) +
                                  '"><span class="brand-sub">' + esc(data['site']['subtitle']) +
                                  '</span>', 'brand-link')
    css = (root / 'src/assets/style.css').read_text(encoding='utf-8')
    app = (root / 'src/assets/app.js').read_text(encoding='utf-8')
    covers = {name:(root/'src/covers'/name).read_bytes() for b in data['books'] for name in cover_files(b)}
    cover_css = ''.join('.cover-art--'+b['slug']+'{background-image:url("covers/'+b.get('coverThumbnail',b['coverImage'])+'")}' for b in data['books'] if b.get('coverImage'))
    cover_css += '@media(min-width:820px){' + ''.join('.featured-hero .cover-art--'+b['slug']+',.book-sidebar .cover-art--'+b['slug']+'{background-image:url("covers/'+b['coverImage']+'")}' for b in data['books'] if b.get('coverThumbnail')) + '}'
    cover_css += ''.join('.pick-backdrop.cover-art--'+b['slug']+'{background-image:url("covers/'+b['coverImage']+'")}' for b in data['books'] if b['badge']=='hotPick' and b.get('coverImage'))
    css += '\n' + cover_css
    css += '''
.site-logo { display:block; width:clamp(106px, 34vw, 148px); height:auto; }
html[data-theme="dark"] .site-logo { filter:brightness(0) invert(.94); }
'''
    # The standalone preview stores each cover only once, including its decorative use.
    single_css = css
    for index, (name, image) in enumerate(covers.items()):
        var = f'--preview-cover-{index}'
        single_css = single_css.replace(f'url("covers/{name}")', f'var({var})')
        single_css += f':root{{{var}:url("data:{cover_mime(name)};base64,{base64.b64encode(image).decode("ascii")}")}}'
    preview_images = {name: f'var(--preview-cover-{i})' for i, name in enumerate(covers)}
    # Keep HTML bytes stable so a PWA update can migrate downloaded chapters.
    # The standalone preview always uses the original app source below.
    release_app = app
    if release and GOATCOUNTER_ENDPOINT:
        analytics = (root / 'src/assets/goatcounter.js').read_text(encoding='utf-8')
        release_app = analytics.replace('__GOATCOUNTER_ENDPOINT__', json.dumps(GOATCOUNTER_ENDPOINT)) + '\n' + app
    outputs = {'.nojekyll': '', 'assets/style.css': css, 'assets/app.js': release_app}
    outputs['assets/nightpages.png'] = logo
    outputs.update({'assets/covers/'+name:image for name,image in covers.items()})
    def converted_record(record, route, single=False):
        result = {key: {**record[key], 'header': convert_links(record[key]['header'], route, single), 'body': convert_links(record[key]['body'], route, single)} for key in ('default', 'unlocked', 'prompt') if key in record}
        if single and route == '/':
            inline_logo = 'data:image/png;base64,' + base64.b64encode(logo).decode('ascii')
            for key in ('default', 'unlocked'):
                result[key]['header'] = result[key]['header'].replace('assets/nightpages.png', inline_logo)
                result[key]['body'] = re.sub(
                    r'<img class="shelf-image" src="assets/covers/([^"]+)" alt="([^"]*)" style="([^"]+)" [^>]*>',
                    lambda m: f'<span class="shelf-image" role="img" aria-label="{m[2]}" style="{m[3]};background: center/contain no-repeat {preview_images[m[1]]}"></span>',
                    result[key]['body'])
        result['hasRestricted'] = record['hasRestricted']
        return result
    def json_script(identifier, value):
        payload = json.dumps(value, ensure_ascii=False).replace('<', '\\u003c')
        return '<script id="' + identifier + '" type="application/json">' + payload + '</script>'
    for route, record in pages.items():
        rel = posixpath.relpath('assets/', route.lstrip('/') or '.') + '/'
        converted = converted_record(record, route)
        scripts = json_script('paper-page', converted) + ''.join(f'<script src="{rel}{module}" defer></script>' for module in ('reader-speech.js','reading-state.js','offline-client.js','app.js'))
        outputs[route.lstrip('/') + 'index.html'] = shell(converted['default'], data['site'], f'<link rel="stylesheet" href="{rel}style.css">', scripts, has_restricted=data['hasRestricted'])
        outputs[route.lstrip('/') + 'index.html'] = convert_links(outputs[route.lstrip('/') + 'index.html'], route)
    outputs.update({f'assets/{name}':(root/'src/assets'/name).read_text(encoding='utf-8') for name in ('reader-speech.js','reader-preferences.js','reading-state.js','offline-client.js')})
    outputs.update({f'icons/icon-{n}.png':(root/f'src/icons/icon-{n}.png').read_bytes() for n in (180,192,512)})
    outputs['manifest.webmanifest'] = json.dumps({'id':'./','name':'夜行紙頁','short_name':'夜行紙頁','lang':'zh-Hant','start_url':'./index.html','scope':'./','display':'standalone','background_color':'#FAF9F6','theme_color':'#213145','icons':[{'src':f'icons/icon-{n}.png','sizes':f'{n}x{n}','type':'image/png','purpose':'any'} for n in (192,512)]},ensure_ascii=False)
    outputs['offline.html'] = '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><base href="__APP_BASE__"><meta name="viewport" content="width=device-width,initial-scale=1"><title>尚未儲存此頁 — 夜行紙頁</title><link rel="stylesheet" href="assets/style.css"></head><body><main class="container"><h1>這一頁尚未儲存供離線閱讀</h1><p>連線後開啟作品，或先儲存整本作品。</p><a class="btn" href="index.html">返回書架</a></main></body></html>'
    if release:
        add_search_metadata(outputs, data)
    add_service_worker(outputs, data, root, release)
    outputs['.literary-build'] = 'Generated output only.\n'
    converted = {route: converted_record(record, route, True) for route, record in pages.items()}
    single_html = shell(converted['/']['default'], data['site'], '<style>' + single_css + '.offline-controls{display:none!important}</style>', json_script('preview-pages', converted) + ''.join('<script>'+(root/'src/assets'/module).read_text(encoding='utf-8')+'</script>' for module in ('reader-speech.js','reading-state.js')) + '<script>' + app + '</script>', True, has_restricted=data['hasRestricted'], preference_source=(root/'src/assets/reader-preferences.js').read_text(encoding='utf-8'))
    standard_preview = root / ('preview-release.html' if release else 'preview.html')
    preview_paths = [standard_preview]
    if single_file:
        custom_preview = Path(single_file)
        if not custom_preview.is_absolute():
            custom_preview = root / custom_preview
        if custom_preview.resolve() != standard_preview.resolve():
            preview_paths.append(custom_preview)
    for single_path in preview_paths:
        if single_path.suffix.lower() != '.html' or any(within(single_path, root / folder) for folder in ('content', 'data', 'src', 'dist', 'dist-release')):
            raise ValueError('單檔預覽須為輸出目錄以外的 HTML 檔，不能放入原稿／設定／程式目錄')
    destination = root / ('dist-release' if release else 'dist')
    with tempfile.TemporaryDirectory(prefix='.build-', dir=root) as temporary:
        stage = Path(temporary) / 'output'
        stage.mkdir()
        for name, text in outputs.items():
            path = stage / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(text if isinstance(text, bytes) else text.encode('utf-8'))
        # Fixed generator directories only; all validation/rendering finished first.
        if destination.exists():
            if destination.is_symlink() or destination.resolve().parent != root:
                raise ValueError('拒絕替換非本專案的輸出目錄')
            def writable_remove(function, path, _error):
                os.chmod(path, stat.S_IWRITE)
                function(path)
            shutil.rmtree(destination, onerror=writable_remove)
        shutil.move(str(stage), destination)
    for single_path in preview_paths:
        single_path.parent.mkdir(parents=True, exist_ok=True)
        temporary = single_path.with_suffix('.html.tmp')
        temporary.write_bytes(single_html.encode('utf-8'))
        os.replace(temporary, single_path)
    return data


def main():
    parser = argparse.ArgumentParser(description='零外部套件小說靜態建置')
    parser.add_argument('--release', action='store_true', help='正式輸出至 dist-release，排除全部示範；作品須 isDemo: false')
    parser.add_argument('--private-content', default=None, help='明確加入站外私人章節到本機 dist／單檔；不可與 --release 同用')
    parser.add_argument('--single-file', default='', help='額外匯出指定 HTML；標準 preview.html／preview-release.html 每次一律同步')
    args = parser.parse_args()
    try:
        data = build(release=args.release, single_file=args.single_file or None, private_content=args.private_content)
    except (ValueError, KeyError, OSError, json.JSONDecodeError) as error:
        parser.exit(1, f'建置失敗：{error}\n')
    print(f'完成 {"dist-release" if args.release else "dist"}：{len(data["books"])} 部作品、{sum(b["chapterCount"] for b in data["books"])} 章。')
    if args.private_content is not None: print('此 dist／單檔包含未公開私人章節，只供本機預覽。')
    print(f'完成標準單檔預覽：{"preview-release.html" if args.release else "preview.html"}')
    if args.single_file:
        print(f'完成指定匯出：{args.single_file}')


if __name__ == '__main__':
    main()
