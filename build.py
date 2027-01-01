#!/usr/bin/env python3
"""零外部套件小說靜態建置；預設僅公開白名單，私稿須明確本機參數。"""
import hashlib
import gzip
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
import uuid
from email.utils import format_datetime
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

ROOT = Path(__file__).resolve().parent
# Public collection endpoint only; set to '' to disable analytics in release builds.
GOATCOUNTER_ENDPOINT = 'https://nightpages.goatcounter.com/count'
HK_BASE = 'https://nightpages.hk/'
# Keep the old address fixed when converting links in previously published material.
LEGACY_PUBLIC_BASE = 'https://writer0124.github.io/nightpages/'
PUBLIC_BASE = LEGACY_PUBLIC_BASE
# Published ownership proofs served only on the corresponding host.
HK_GOOGLE_VERIFICATION = 'hyN5sRlDfkOZzqHQOrDLU9xPvGrtV8mr5ymEyPQIPdI'
HK_INDEXNOW_KEY = '2cd4c3ab778f7be6f7cea75d72e2c538'
LEGACY_GOOGLE_VERIFICATION = 'PupxfJ6mz4_U9iswxZ7aCRflDXUJoY14dTs2KU96EEQ'
RESERVED = {'con', 'prn', 'aux', 'nul'} | {f'{p}{n}' for p in ('com', 'lpt') for n in range(1, 10)}


def normalize_public_base(value):
    error = '公開基址須為 HTTPS 網址，並使用安全的網域名稱與路徑'
    if not isinstance(value, str) or re.search(r'[\s\\%?#@\x00-\x1f\x7f]', value):
        raise ValueError(error)
    try:
        parts = urlsplit(value)
        host = (parts.hostname or '').encode('idna').decode('ascii').lower()
        port = parts.port
    except (ValueError, UnicodeError) as cause:
        raise ValueError(error) from cause
    labels = host.split('.')
    if (parts.scheme != 'https' or len(host) > 253 or len(labels) < 2
            or not re.fullmatch(r'[a-z].*', labels[-1])
            or any(not re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', label) for label in labels)
            or any(character in parts.netloc for character in '[]') or parts.netloc.endswith(':') or port == 0):
        raise ValueError(error)
    path = parts.path.rstrip('/')
    if (not re.fullmatch(r'(?:/[A-Za-z0-9._~-]+)*', path) or '//' in parts.path
            or any(segment in ('.', '..') for segment in path.split('/'))):
        raise ValueError(error)
    origin = 'https://' + host
    if port is not None and port != 443:
        origin += f':{port}'
    return origin + path + '/'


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


def catalog_toc_href(book):
    gated = book['ageRestricted'] or all(ch['ageRestricted'] for ch in book['chapters'])
    return url(book) if gated else url(book) + '#toc-heading'


def actions(book):
    marker = ' <span class="catalog-read-arrow" aria-hidden="true">→</span>'
    resume = a(url(book), '繼續閱讀' + marker, 'btn catalog-read continue-reading',
               'hidden data-book="'+esc(book['slug'])+'" data-chapters="'+esc(json.dumps([ch['slug'] for ch in book['chapters']]))+'"')
    start_url = url(book, book['firstChapter']) + '?start=1'
    start = a(start_url, '開始閱讀' + marker, 'btn catalog-read catalog-start')
    toc = a(catalog_toc_href(book), '查看目錄', 'catalog-toc')
    restart = a(start_url, '從頭閱讀', 'catalog-restart')
    more = (f'<details class="catalog-options"><summary aria-label="更多《{esc(book["title"])}》選項">'
            '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="5" cy="12" r="2"/>'
            '<circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></summary>'
            f'<div class="catalog-options__items">{toc}{restart}</div></details>')
    return '<div class="action-row">' + resume + start + '<div data-catalog-wanted></div>' + more + '</div>'


def discussion_section(book, shared_threads=False, collapsed=False):
    links = book.get('discussionLinks', {})
    if not links:
        return ''
    def discussion_label(key, platform):
        shared = key == 'threads' and shared_threads
        if collapsed:
            return platform + (' 共用串' if shared else ' 留言')
        return '到 ' + platform + (' 共用串留言' if shared else ' 留言')

    anchors = ''.join(a(esc(links[key]), '<svg class="discussion-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + DISCUSSION_ICON_PATHS[key] + '</svg><span>' + discussion_label(key, label) + '</span>', 'discussion-link', 'target="_blank" rel="noopener noreferrer"')
                      for key, label in DISCUSSION_PLATFORMS.items() if key in links)
    if collapsed:
        icons = ''.join('<svg viewBox="0 0 24 24" focusable="false">' + DISCUSSION_ICON_PATHS[key] + '</svg>'
                        for key in DISCUSSION_PLATFORMS if key in links)
        return (f'<section class="discussion-section" aria-label="本作品讀後交流"><details>'
                f'<summary>讀後交流<span class="reader-discussion__platforms" aria-hidden="true">{icons}</span>{folio_icon("chevron")}</summary>'
                f'<div class="discussion-links">{anchors}</div></details></section>')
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
    cover_url = url(teaser) + 'cover.html' if public_cover(teaser) else url(teaser)
    return ('<article class="catalog-item restricted-book-teaser"><div class="catalog-item__top">'+a(cover_url,cover,'restricted-cover-link')
            + '<div class="book-info"><div class="kicker">18+</div><h3 class="book-title">'+a(url(teaser),title)+'</h3>'
            + '<div class="book-byline">'+esc(teaser['penName'])+'</div></div><div class="catalog-item__links"><div class="action-row">'
            + a(url(teaser),'確認年齡後閱讀','btn catalog-gate')+'</div></div></div></article>')


def home_reading_candidate(book):
    chapters = {ch['slug']: chapter_display_title(book, ch) for ch in book['chapters']}
    title = esc(book['title'])
    label = f'繼續閱讀《{title}》'
    link = a(url(book), '<span class="resume-action">繼續閱讀<span aria-hidden="true"> →</span></span>'
             f'<span class="resume-work">{title}</span><span class="home-last-chapter"></span>',
             'home-resume-link', f'aria-label="{label}"')
    return (f'<template class="home-reading-candidate" data-book="{esc(book["slug"])}" '
            f'data-restricted="false" data-chapters="{esc(json.dumps(chapters, ensure_ascii=False))}">'
            f'{link}</template>')


def shelf_cover_name(book):
    if book['ageRestricted']:
        return book.get('coverImage')
    return book.get('coverThumbnail', book.get('coverImage'))


def cover_image(book):
    name = shelf_cover_name(book)
    if not name:
        return plate(book)
    ratio = '1 / 1' if book['ageRestricted'] else '2 / 3'
    return (f'<img class="shelf-image" src="/assets/covers/{esc(name)}" alt="{esc(book["coverAlt"])}" '
            f'style="aspect-ratio:{ratio}" loading="lazy" fetchpriority="low">')


def publication_status(book):
    if book['category'] == '連載' and book['status'] == '已收錄':
        return '連載中'
    return book['status']


PICK_ART = '<span class="pick-art pick-art--live"></span>'


def hot_pick(book):
    label = esc(book['featuredLabel'] or '本月推薦')
    category = book['featuredCategory'] or book['category']
    meta = ''.join(f'<span>{esc(value)}</span>' for value in (book['author']['penName'], category, publication_status(book)) if value)
    quote = f'<blockquote>{esc(book["featuredQuote"])}</blockquote>' if book['featuredQuote'] else ''
    copy = book['featuredDescription'] or book['shelfBlurb'] or book['storyBlurb'] or book['synopsis']
    description = '<br>'.join(esc(line) for line in copy.splitlines())
    start = a(url(book, book['firstChapter']) + '?start=1', '開始閱讀 <span aria-hidden="true">↗</span>', 'btn pick-start')
    toc = a(url(book), '查看目錄', 'btn pick-toc')
    return f"""<section class="hot-pick {book['featuredTheme']}" aria-labelledby="pick-title">
        <div class="pick-backdrop" aria-hidden="true">{PICK_ART}</div>
        <div class="pick-info">
          <div class="pick-label">{label}<span>HOT PICK</span></div>
          <h2 id="pick-title">{a(url(book), esc(book['title']))}</h2>
          <div class="pick-meta">{meta}</div>{quote}<p>{description}</p>
          <div class="pick-actions">{start}{toc}</div>
        </div>
        </section>"""


BADGES = {'hotPick': ('HOT PICK', '本月主打推薦'), 'newRelease': ('NEW', '新書上架'),
          'editorPick': ("EDITOR'S PICK", '編輯推薦'), 'mostRead': ('MOST READ', '最多人閱讀')}


def catalog_card(book, series_note=''):
    badge = ''
    if book['badge']:
        key = book['badge']
        label, description = BADGES[key]
        extra = f' hidden data-published="{book["firstPublishedAt"]}" data-slug="{book["slug"]}"' if key == 'newRelease' else ''
        badge = f'<span class="book-badge {key}" role="img" aria-label="{description}"{extra}>{label}</span>'
    cover = a(url(book), cover_image(book), 'shelf-cover')
    restricted = all(ch['ageRestricted'] for ch in book['chapters'])
    publication = publication_status(book)
    status = ('18+ · ' if restricted else '') + esc(publication or book['category'])
    tags = ' '.join(tag for tag, matches in (
        ('serial', publication == '連載中'), ('complete', publication == '已完結'),
        ('short', book['category'] in ('短篇', '短篇小說')),
    ) if matches)
    latest = book['latestChapter']
    latest_title = chapter_display_title(book, latest)
    if publication == '已完結':
        latest_link = a(catalog_toc_href(book), '查看目錄與更新', 'catalog-latest')
    else:
        latest_link = a(url(book, latest), esc(latest_title), 'catalog-latest',
                        f'aria-label="最新一{esc(book["chapterUnit"])}：{esc(latest_title)}"')
    synopsis = esc(book['shelfBlurb'] or book['synopsis'])
    series = f'<p class="catalog-series">{esc(series_note)}</p>' if series_note else ''
    private = ' data-library-private' if restricted else ''
    kind = f'{esc(book["category"])} · ' if book['category'] and book['category'] not in (publication, '連載') else ''
    return f"""<article class="catalog-item" data-book="{esc(book['slug'])}" data-shelf-tags="{tags}"{private}>
        <div class="catalog-item__top">{cover}
        <div class="book-info"><div class="kicker"><span>{kind}{status} · {book['chapterCount']} {esc(book['chapterUnit'])}</span>{badge}</div>
        <div class="catalog-heading"><h3 class="book-title">{a(url(book), esc(book['title']))}</h3></div>
        <div class="book-byline">{esc(book['author']['penName'])}</div>
        <p class="book-synopsis">{synopsis}</p>{series}<p class="catalog-estimate" hidden></p></div>
        <div class="catalog-item__links"><div class="book-latest-note"><span class="catalog-update-label">最近更新</span><span class="catalog-update-label-mobile">最新</span>{latest_link}<time datetime="{latest['updatedAt']}">{latest['updatedAt'].replace('-', '.')}</time></div>
        {actions(book)}</div></div></article>"""


def recent_updates(updates):
    if not updates:
        return '<aside id="latest-updates" hidden></aside>'
    def update_label(book, chapter):
        title = '查看目錄' if publication_status(book) == '已完結' else chapter_display_title(book, chapter)
        return (f'<span class="update-title"><span class="update-work">{esc(book["title"])}</span>'
                f'<span class="update-chapter">{esc(title)}</span></span>')

    book, chapter = updates[0]['book'], updates[0]['chapter']
    def update_url(book, chapter):
        return catalog_toc_href(book) if publication_status(book) == '已完結' else url(book, chapter)

    preview = a(update_url(book, chapter), update_label(book, chapter) +
                f'<time datetime="{chapter["updatedAt"]}">{chapter["updatedAt"].replace("-", ".")}</time>', 'latest-link')
    rows = []
    for update in updates[1:]:
        b, ch = update['book'], update['chapter']
        text = (update_label(b, ch) + f'<time datetime="{ch["updatedAt"]}">{ch["updatedAt"].replace("-", ".")}</time>')
        rows.append('<li>' + a(update_url(b, ch), text, 'update-link') + '</li>')
    more = f'<details><summary aria-label="更多最近更新"></summary><ul class="update-list">{"".join(rows)}</ul></details>' if rows else ''
    return f"""<aside id="latest-updates" class="editorial-sidebar home-updates" aria-label="最近更新">
        <div class="latest-row"><strong>最近更新</strong>{preview}</div>
        {more}</aside>"""


def reading_picker(books):
    eligible = [book for book in books if library_eligible(book)]
    if not eligible:
        return ''
    pace = 400
    def minutes(chars):
        return max(1, (chars + pace - 1) // pace)
    def duration(total):
        hours, remainder = divmod(total, 60)
        return ' '.join(part for part in (f'{hours} 小時' if hours else '', f'{remainder} 分鐘' if remainder else '') if part)
    authors = dict.fromkeys(book['author']['penName'] for book in eligible)
    author_options = ''.join(f'<option value="{esc(name)}">{esc(name)}</option>' for name in authors)
    time_options = ''.join(f'<option value="{limit}">{limit} 分鐘內</option>' for limit in (10, 20, 45, 90, 180))
    entries = []
    for book in eligible:
        first = book['firstChapter']
        total = minutes(sum(ch['charCount'] for ch in book['chapters']))
        opening = minutes(first['charCount'])
        name = book['author']['penName']
        title = a(url(book), esc(book['title']), 'picker-book-title')
        unit = '全篇' if book['category'] in ('短篇', '短篇小說') else ('已刊' if publication_status(book) == '連載中' else '全書')
        start_url = url(book, first) + '?start=1'
        start = a(start_url, f'讀開篇 · 約 {duration(opening)}', 'picker-opening', 'hidden')
        read = a(start_url, '開始閱讀', 'picker-read', 'hidden')
        words = ','.join(str(ch['charCount']) for ch in book['chapters'])
        entries.append(f'<li data-picker-author="{esc(name)}" data-picker-book="{esc(book["slug"])}" '
                       f'data-picker-chars="{words}" data-picker-total="{total}" data-picker-opening="{opening}">'
                       f'<div>{title}<span class="picker-byline">{esc(name)}</span></div>'
                       f'<span class="picker-time" data-picker-unit="{unit}">{unit} · 約 {duration(total)}</span>{start}{read}</li>')
    return f'''<details class="reading-picker" data-picker-pace="{pace}"><summary>今晚讀甚麼</summary>
      <div class="picker-body"><div class="picker-controls" hidden>
        <label>作者 <select data-picker-by><option value="">所有作者</option>{author_options}</select></label>
        <label>今晚可讀 <select data-picker-limit><option value="">不限時間</option>{time_options}</select></label>
      </div><p class="picker-note">選書沿用書架篩選。以已刊字數及每分鐘 {pace} 字估算。</p>
      <div class="picker-scope"><p class="picker-context" data-picker-context role="status"></p><button type="button" class="text-action" data-picker-relax-time hidden>不限閱讀時間</button><button type="button" class="text-action" data-picker-reset hidden>清除所有篩選</button></div>
      <div class="picker-whole"><p class="picker-group" hidden>這段時間讀得完</p><ul class="picker-list">{''.join(entries)}</ul></div>
      <div class="picker-sample" hidden><p class="picker-group">先讀開篇或接續一章</p><ul class="picker-list"></ul></div>
      <div class="picker-empty" hidden><p>目前沒有符合條件的公開作品。</p></div></div></details>'''


def follow_section(site):
    links = site.get('followLinks', {})
    if not links: return ''
    anchors = ''.join(a(esc(links[key]), '<svg class="follow-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">'+DISCUSSION_ICON_PATHS[key]+'</svg><span>'+label+'</span>', 'follow-link', 'target="_blank" rel="noopener noreferrer"') for key,label in DISCUSSION_PLATFORMS.items() if key in links)
    return '<section class="follow-section" aria-labelledby="follow-heading"><h2 id="follow-heading">追蹤最新消息</h2><div class="discussion-links">'+anchors+'</div></section>'


def home(data, ordinary=False, restricted_teasers=(), contextual_restriction=False):
    site = data['site']
    ordinary_data = projection(data, True)
    ordinary_books = ordinary_data['books']
    restricted_books = [b for b in data['books'] if all(ch['ageRestricted'] for ch in b['chapters'])]
    mast = (f'<div class="home-mast"><h1 class="home-edition">窗裏還有燈</h1>'
            f'<p class="home-byline">{esc(site["subtitle"])}</p></div>')
    updates = recent_updates(ordinary_data['recentUpdates'])
    featured = next((hot_pick(b) for b in ordinary_books if b['badge'] == 'hotPick'), '')
    candidates = ''.join(home_reading_candidate(book) for book in ordinary_books)
    order_notes = {}
    titles = {book['slug']:book['title'] for book in ordinary_books}
    if {'who-resonates-sequel', 'who-resonates-continuation'} <= titles.keys():
        order_notes['who-resonates-continuation'] = f'前作《{titles["who-resonates-sequel"]}》'
        order_notes['who-resonates-sequel'] = f'接續篇《{titles["who-resonates-continuation"]}》'
    public_rows = [catalog_card(book, order_notes.get(book['slug'], '')) for book in ordinary_books]
    age_rows = [catalog_card(book, order_notes.get(book['slug'], '')) for book in restricted_books]
    age_rows.extend(restricted_shelf_teaser(teaser) for teaser in restricted_teasers)
    rows = public_rows + age_rows
    revoke = '<div class="home-age-controls"><button type="button" class="btn btn--quiet js-only home-age-revoke" data-action="hide-age" hidden>重新隱藏 18+ 內容</button></div>' if data['hasRestricted'] and not ordinary else ''
    config = site['recommendations']
    filters = ''.join(f'<button type="button" class="shelf-filter" data-shelf-filter="{key}" aria-pressed="{str(key == "all").lower()}">{label}</button>'
                      for key, label in [('all', '全部'), ('serial', '連載'), ('complete', '完結'), ('short', '短篇')])
    return f"""<div class="home-grid">{mast}
        <div id="last-read-hero" hidden></div>{candidates}{featured}{updates}
        <section class="home-catalog" aria-labelledby="shelf-heading">
          <div class="section-head"><h2 id="shelf-heading" class="section-title" data-home-heading>作品書架</h2>
            <span class="section-meta" data-shelf-count role="status">{len(rows)} 部作品</span><div data-library-entry></div></div>
          <div class="shelf-tools"><div class="shelf-filters" role="group" aria-label="篩選作品" hidden>{filters}</div>
            <label class="shelf-search" hidden><span>搜尋書架</span><input type="search" data-shelf-search placeholder="書名或作者"></label>
            {reading_picker(ordinary_books)}</div>
          <div class="shelf-colophon">{folio_colophon('shelf')}<a class="shelf-colophon__resume" hidden></a></div>
          <div class="catalog-list" data-new-days="{config['durationDays']}" data-new-max="{config['newRelease']}">{''.join(public_rows)}<!--np-age:cards-->{''.join(age_rows)}<!--/np-age:cards--></div>
          <div class="shelf-empty" data-shelf-empty{' hidden' if rows else ''}><p class="empty-state" data-shelf-empty-message role="status">目前沒有已上架的作品。</p><button type="button" class="text-action" data-shelf-reset hidden>清除所有篩選</button></div>
          <!--np-age:controls-->{age_entry() if ordinary and contextual_restriction else ''}{revoke}<!--/np-age:controls-->
        </section>
        </div>"""


FOLIO_ICON_PATHS = {
    'right': '<path d="M4 12h15m-6-6 6 6-6 6"/>',
    'left': '<path d="M20 12H5m6-6-6 6 6 6"/>',
    'up': '<path d="M12 20V5m-6 6 6-6 6 6"/>',
    'chevron': '<path d="m6 9 6 6 6-6"/>',
    'search': '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/>',
    'audio': '<path d="M4 9v6h4l5 4V5L8 9H4m12 0a4 4 0 0 1 0 6m2-8a7 7 0 0 1 0 10"/>',
    'bookmark': '<path d="M6 4h12v16l-6-4-6 4V4Z"/>',
    'contents': '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
    'window': '<path d="M5 3.5h14v17H5zm7 0v17M5 12h14"/><path fill="var(--folio-lamp)" stroke="none" d="M6.5 5H11v5.5H6.5z"/>',
    'save': '<path d="M12 4v11m-4-4 4 4 4-4M5 16v4h14v-4"/>',
    'link': '<path d="m10 14 4-4m-6 4-1 1a3 3 0 1 0 4 4l3-3a3 3 0 0 0 0-4m2-2 1-1a3 3 0 1 0-4-4l-3 3a3 3 0 0 0 0 4"/>',
    'share': '<path d="M12 15V3m-4 4 4-4 4 4M8 11H5v9h14v-9h-3"/>',
}


def folio_icon(name):
    return '<svg class="folio-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + FOLIO_ICON_PATHS[name] + '</svg>'


def folio_colophon(position):
    return (f'<span class="folio-colophon folio-colophon--{esc(position)}" aria-hidden="true">'
            '<svg viewBox="0 0 72 30" focusable="false" xmlns="http://www.w3.org/2000/svg">'
            '<path d="M2 25 38 13l29 14M3 20l35-9M3 15l35-6M5 15v8m8-10v8m8-9v6m8-8v6m8-7v5"/>'
            '<path d="M39 9 53 5v13L39 13m14-8 10-2v19l-10-4m10-15 7 2v20l-7-3m-10-10 17 5"/>'
            '<path class="folio-colophon__light" d="M55 6l6-1v7l-6-1.5z"/></svg></span>')


def chapter_contents_url(book, chapter):
    return url(book) + '#toc-chapter-' + chapter['slug']


def toc_chapter_title(book, chapter):
    label, title = chapter['chapterLabel'], chapter['title'].strip()
    work = f'《{book["title"]}》'
    if label == '全文' and title == f'短篇小說｜{work}（全文）':
        return label
    title = title.removeprefix(work).strip() or label
    separator = r'(?:\s*[:：·・—–-]\s*|\s+)'
    labelled = re.fullmatch(re.escape(label) + separator + r'(.+)', title) if label else None
    if labelled:
        return labelled[1]
    numbered = re.fullmatch(
        r'(?:(?:第[\d一二三四五六七八九十百千零〇兩廿]+部|序幕)\s*)?'
        r'第\s*([\d一二三四五六七八九十百千零〇兩廿]+)\s*章(?:' + separator + r'(.+))?', title)
    if numbered and matches_chapter_number(numbered[1], chapter['chapterNumber']):
        return numbered[2] or label
    return title


def chapter_display_title(book, chapter):
    label, title = chapter['chapterLabel'], toc_chapter_title(book, chapter)
    return f'{label}　{title}' if label and title != label else title


def reader_running_title(book, chapter):
    work = esc(book['title'])
    title = esc(chapter_display_title(book, chapter))
    lines = (f'<span class="reader-running-work">{work}</span>'
             f'<span class="reader-running-chapter">{title}</span>')
    number = chapter['chapterNumber']
    label = esc(f'第{number}章' if number else chapter['chapterLabel'] or '本章')
    caption = f'<span class="reader-location-prefix">第</span>{number}章' if number else label
    return (f'<div class="reader-running-title">{lines}</div>'
            f'<details class="reader-location"><summary aria-label="{label}，本章位置">{folio_icon("window")}<span class="reader-location-caption">{caption}</span></summary>'
            f'<div class="reader-location-panel">{lines}</div></details>')


def reader_title(book, chapter):
    if chapter['chapterLabel'] == '全文' and chapter['title'] == f'短篇小說｜《{book["title"]}》（全文）':
        return book['title'], chapter['chapterLabel']
    title = toc_chapter_title(book, chapter)
    label = chapter['chapterLabel'] if title != chapter['chapterLabel'] else ''
    return title, label


def matches_chapter_number(label, number):
    label = unicodedata.normalize('NFKC', label)
    if label.isascii() and label.isdecimal():
        return int(label) == number
    if not number or number >= 10000:
        return False
    digits = '零一二三四五六七八九'
    spelling = ''
    gap = False
    for place, unit in ((1000, '千'), (100, '百'), (10, '十'), (1, '')):
        digit, number = divmod(number, place)
        if not digit:
            gap = bool(spelling)
            continue
        if gap:
            spelling += '零'
            gap = False
        if place != 10 or digit != 1 or spelling:
            spelling += digits[digit]
        spelling += unit
    label = label.replace('〇', '零').replace('兩', '二').replace('廿', '二十')
    return label == spelling or (spelling.startswith('十') and label == '一' + spelling)


def duplicate_opening_title(book, chapter, title):
    # Only a whole plain-text opening block can serve as the displayed title.
    opening = re.match(r'<(p|h2|h3)>([^<]+)</\1>', chapter['bodyHtml'])
    if not opening:
        return False
    text = ' '.join(html.unescape(opening[2]).split())
    title = ' '.join(title.split())
    work = re.escape('《' + book['title'] + '》')
    volume = re.escape(chapter['volume']) if chapter['volume'] else '序幕'
    numbered = re.fullmatch(
        r'(?:' + work + r'\s*)?(?:(?:' + volume + r')\s*)?第\s*([0-9０-９一二三四五六七八九十百千零〇兩廿]+)\s*章\s+(.+)',
        text)
    return bool(numbered and numbered[2] == title and matches_chapter_number(numbered[1], chapter['chapterNumber']))


def folio_vignette(book):
    if not library_eligible(book):
        return ''
    return f'<span class="folio-vignette book-vignette--{esc(book["slug"])}" aria-hidden="true"></span>'


def book_series_nav(series):
    if not series:
        return ''
    number, total, peer = series
    direction = '看續作' if number == 1 else '看前作'
    text = f'站內系列 {number}／{total} ・ {direction}'
    label = esc(f'站內系列第 {number} 部，共 {total} 部，{direction}《{peer["title"]}》')
    return '<nav class="book-series-nav" aria-label="有誰共鳴系列閱讀次序">' + a(
        url(peer), esc(text) + folio_icon('right'), 'book-series-link', f'aria-label="{label}"') + '</nav>'


def book_front_title(title):
    series = re.fullmatch(r'(有誰共鳴)(・(?:再續|續))?(（18\+）)?', title)
    breaks = {
        '成為我們之前': ('成為我們', '之前'),
        '不必變成另一個人': ('不必變成', '另一個人'),
        '後來還有你': ('後來', '還有你'),
    }
    phrases = tuple(part for part in series.groups() if part) if series else breaks.get(title, (title,))
    return '<wbr>'.join(f'<span class="book-title-phrase">{esc(phrase)}</span>' for phrase in phrases)


def book_view(book, concealed=False, series=None, shared_threads=False, has_scene=False):
    controls = search = ''
    if book['chapterCount'] > 1:
        controls = '<button id="toc-search-toggle" class="text-action js-only" type="button" aria-expanded="false" aria-controls="toc-search-panel">' + folio_icon('search') + '<span>搜尋章節</span></button>'
        search = '<div id="toc-search-panel" class="toc-search-panel" hidden><label for="toc-search">輸入章號或章名</label><input id="toc-search" class="toc-input" type="search" placeholder="例如 3 或章名" autocomplete="off"><p id="toc-status" class="toc-status" role="status"></p></div>'
    ordinary_chapters = [ch for ch in book['chapters'] if not ch['ageRestricted']]
    mixed = bool(ordinary_chapters) and len(ordinary_chapters) < len(book['chapters'])
    entry_chapters = ordinary_chapters if mixed else book['chapters']
    latest = a(url(book, entry_chapters[-1]), '最新一' + esc(book['chapterUnit']) + folio_icon('right'), 'text-action toc-latest') if book['chapterCount'] > 1 else ''
    rows = []
    volume_links = []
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
            heading_id = 'toc-volume-' + str(group)
            rows.append(f'<li class="chapter-volume-heading" data-group="{group}" data-volume="{esc(volume)}"><h3 id="{heading_id}" tabindex="-1">{esc(volume)}</h3></li>')
            short_name = re.match(r'^(第[^部]+部)[〈《]', volume)
            caption = esc(volume)
            if short_name:
                caption = f'<span class="toc-volume-caption">{caption}</span><span class="toc-volume-short" aria-hidden="true">{esc(short_name[1])}</span>'
            volume_links.append(a('#' + heading_id, caption, 'toc-volume-link', f'data-folio-volume="{heading_id}" aria-label="{esc(volume)}"'))
        previous_volume = volume
        number = ch['chapterLabel']
        title = toc_chapter_title(book, ch)
        number_markup = '<span class="chapter-num">' + esc(number) + '</span>' if number and number != title else ''
        title_markup = '<span class="chapter-title" hidden>' + esc(ch['title']) + '</span><span class="toc-chapter-name">' + esc(title) + '</span>' if title != ch['title'] else '<span class="chapter-title">' + esc(title) + '</span>'
        marks = private_preview_tag(ch) + '<span class="read-badge" hidden>已讀</span><span class="last-read-badge" hidden>上次讀到</span>'
        timestamp = '<time class="chapter-date" datetime="' + esc(ch['updatedAt']) + '">' + esc(ch['updatedAt']) + '</time>'
        label = '<span class="chapter-link__main">' + number_markup + title_markup + '</span><span class="chapter-status">' + marks + timestamp + '</span>' + folio_icon('right')
        rows.append('<li class="chapter-item" id="toc-chapter-' + esc(ch['slug']) + '" tabindex="-1" data-group="' + str(group) + '" data-restricted="' + str(ch['ageRestricted']).lower() + '" data-volume="' + esc(volume) + '" data-book="' + esc(book['slug']) + '" data-chapter="' + esc(ch['slug']) + '" data-order="' + esc(ch['chapterNumber'] or '') + '" data-title="' + esc(ch['title']) + '" data-display-title="' + esc(chapter_display_title(book, ch)) + '">' + a(url(book, ch), label, 'chapter-link') + (section_nav(book, ch) if mixed else '') + '</li>')
    synopsis = esc(book.get('storyBlurb') or book['synopsis'])
    primary = a(url(book, entry_chapters[0]) + '?start=1', '開始閱讀', 'btn btn--primary book-reading-link', 'data-book="' + esc(book['slug']) + '" data-ordinary-only="' + str(mixed).lower() + '"')
    author = '<p class="author-card">' + esc(book['author']['bio']) + '</p>' if book['author']['bio'] else ''
    share = '<div class="share-row"><button class="tool-btn js-only" type="button" data-action="copy-link" data-copy-scope="book">' + folio_icon('link') + '複製本書固定連結</button></div>'
    volumes = '<nav class="toc-volume-links" aria-label="分部目錄">' + ''.join(volume_links) + '</nav>' if len(volume_links) > 1 else ''
    short_navigation = len(entry_chapters) == 1 and book['category'] in ('短篇', '短篇小說') and not mixed
    short_edition = book['slug'] == 'going-home' and has_scene and not concealed
    short_sections = book_section_nav(book, entry_chapters[0], standalone=short_edition) if short_navigation else ''
    toc_title = '目錄' if short_sections else '章節目錄'
    work_extent = '全篇六節' if short_sections else f'{book["chapterCount"]} {esc(book["chapterUnit"])}'
    section_links = ''.join(section_nav(book, ch) for ch in book['chapters']) if not mixed and not short_sections else ''
    status = publication_status(book)
    category = book.get('featuredCategory') or book['category']
    edition = status if status.startswith(category) else category + ' ・ ' + status
    edition_markup = book_series_nav(series) or f'<p class="book-edition">{esc(edition)}</p>'
    scene_class = f' book-vignette--{esc(book["slug"])}' if has_scene and not concealed else ' book-sidebar--fallback'
    has_window = has_scene and not concealed
    art = ('<div class="book-front-window" aria-hidden="true"></div>' if has_window else plate(book))
    if has_window:
        art = '<div class="book-window-frame">' + art + folio_colophon('front') + '</div>'
    story = f'<div class="book-story"><p id="book-story-text" class="book-story-text">{synopsis}</p><button id="book-story-toggle" type="button" class="text-action" aria-expanded="false" aria-controls="book-story-text" hidden>展開</button></div>'
    reading_action = f'<div class="book-reading-action">{primary}<p class="book-resume-note" data-book="{esc(book["slug"])}" hidden></p></div>'
    chapter_list = f'<ol id="chapter-list" class="chapter-list" data-unit="{esc(book["chapterUnit"])}">{"".join(rows)}</ol>'
    bookmark_stamp = f'<template id="chapter-bookmark-stamp">{folio_colophon("bookmark")}</template>'
    services = f'<div class="book-services">{author}<div class="book-utility-bar">{offline_controls(book)}{share}</div>{discussion_section(book, shared_threads)}</div>'
    if short_edition and short_sections:
        return f'''<div class="book-layout book-layout--short-edition">
      <header class="book-sidebar{scene_class}"><div class="book-sidebar__top">{art}<div class="book-info">
        <h1 class="hero-title">{book_front_title(book['title'])}</h1><p class="hero-byline">{esc(book['author']['penName'])}</p>
        <div class="book-latest-note"><span>短篇 ・ {opening_reading_time(book)}</span><span>{book['updatedAt']} 更新</span></div>
      </div></div>{story}</header>
      <div class="book-toc" id="toc-heading">
        {short_sections}{reading_action}
        {chapter_list}{bookmark_stamp}
      </div>
      {services}
    </div>'''
    return f'''<div class="book-layout">
      <header class="book-sidebar{scene_class}"><div class="book-sidebar__top">{art}<div class="book-info">
        {edition_markup}
        <h1 class="hero-title">{book_front_title(book['title'])}</h1><div class="hero-byline">{esc(book['author']['penName'])}</div>
        <div class="book-latest-note">{work_extent} ・ {book['updatedAt']} 更新</div></div></div>{story}{reading_action}</header>
      <section class="book-toc" aria-labelledby="toc-heading">
        <div class="section-head"><h2 id="toc-heading" class="section-title">{toc_title}</h2><div class="toc-heading-actions">{controls}{latest}</div></div>
        {age_entry(True) if concealed else ''}{search}{volumes}{section_links}
        {chapter_list}
        {bookmark_stamp}
        {short_sections}
        <div id="toc-empty" class="empty-state" hidden>找不到符合條件的章節。</div>
      </section>
      {services}
    </div>'''


def book_section_nav(book, chapter, *, standalone=False):
    if not chapter['sectionHeadings']:
        return ''
    sections = re.split(r'<h2 id="section-\d+" class="reader-section">[^<]*</h2>', chapter['bodyHtml'])[1:]
    items = []
    for index, heading in enumerate(chapter['sectionHeadings'], 1):
        section_text = html.unescape(re.sub(r'<[^>]*>', '', sections[index-1]))
        count = len(re.sub(r'\s+', '', section_text))
        minutes = max(1, (count+200)//400)
        context = f'<span class="book-section-label">{esc(heading)}</span><span class="book-section-time">約 {minutes} 分鐘</span>'
        link = a(url(book, chapter) + f'#section-{index}', context + folio_icon('right'), 'book-section-link', 'data-section-jump')
        items.append(f'<li>{link}</li>')
    heading_tag = 'h2' if standalone else 'h3'
    return f'<nav class="book-sections" aria-labelledby="book-sections-heading"><{heading_tag} id="book-sections-heading">六節導覽</{heading_tag}><ol>{"".join(items)}</ol></nav>'


def section_nav(book, chapter):
    if not chapter['sectionHeadings']: return ''
    links = ''.join(a(url(book, chapter) + '#section-' + str(i), label, extra='data-section-jump') for i,label in enumerate(chapter['sectionHeadings'],1))
    return '<nav class="section-nav" aria-label="全文六節導覽"><span>跳至</span>' + links + '</nav>'


def offline_controls(book):
    return ('<div class="offline-controls js-only" data-offline-book="'+esc(book['slug'])+'">'
            '<div class="offline-actions"><button type="button" class="tool-btn" data-action="offline-save">'
            + folio_icon('save') + '離線儲存</button>'
            '<button type="button" class="text-action offline-clear" data-action="offline-clear" aria-haspopup="dialog" hidden>清除本書離線副本</button></div>'
            '<p class="offline-status" role="status">離線功能準備中。</p><p class="offline-error" role="alert" hidden></p></div>')


def speech_rate_options(compact=False):
    return ''.join('<option value="'+rate+'"'+(' selected' if rate == '1' else '')+'>'+rate+('×' if compact else ' 倍')+'</option>' for rate in ('0.75', '1', '1.25', '1.5', '1.75', '2', '3'))


def speech_controls():
    return f'''<section id="reader-speech" class="speech-controls" aria-label="本章朗讀設定" hidden>
      <div class="speech-settings" data-speech="settings">
        <div class="speech-heading"><h2>{folio_icon('audio')}本章朗讀</h2><button type="button" class="text-action" data-action="speech-close">關閉朗讀</button></div>
        <div class="speech-row speech-fields">
          <label>聲音 <select data-speech="voice" aria-label="本機中文聲音"></select></label>
          <label>速度 <select data-speech="rate" aria-label="朗讀速度">{speech_rate_options()}</select></label>
        </div>
        <div class="speech-row speech-fields">
          <label>起始段落 <select data-speech="initial-paragraph" aria-label="起始朗讀段落"></select></label>
          <button type="button" class="btn btn--quiet" data-speech="initial-seek">從這段朗讀</button>
        </div>
        <div class="speech-row speech-actions">
          <button type="button" class="btn btn--primary" data-speech="play">朗讀本章</button><button type="button" class="btn btn--quiet" data-speech="pause">暫停</button><button type="button" class="btn btn--quiet" data-speech="stop">停止</button>
          <button type="button" class="text-action" data-speech="retry">重新檢查聲音</button>
        </div>
        <p data-speech="status" role="status"></p>
      </div>
      <div class="speech-toolbar" data-speech="toolbar" role="region" aria-label="朗讀控制" hidden>
        <div class="speech-toolbar-row">
          <button type="button" class="btn btn--quiet" data-speech="toggle">暫停</button>
          <button type="button" class="btn btn--quiet" data-speech="choose" aria-expanded="false">選段</button>
          <select class="speech-toolbar-rate" data-speech="toolbar-rate" aria-label="朗讀速度">{speech_rate_options(compact=True)}</select>
          <button type="button" class="btn btn--quiet" data-speech="exit" aria-label="結束朗讀">結束</button>
        </div>
        <div class="speech-picker" data-speech="picker" hidden><p data-speech="position" class="speech-position"></p>
          <label>選擇朗讀段落 <select data-speech="paragraph" aria-label="選擇朗讀段落"></select></label>
          <div class="speech-row"><button type="button" class="btn btn--quiet" data-speech="seek">從這段朗讀</button><button type="button" class="text-action" data-speech="picker-close">取消選段</button></div>
        </div>
      </div>
    </section>'''


def reading_tools(chapter, from_start=''):
    toggle = panel = ''
    if chapter['summaryExclusion'] is None:
        toggle = '<button type="button" class="text-action js-only" data-action="chapter-summary" aria-expanded="false" aria-controls="chapter-summary"><span class="chapter-summary-arrow" aria-hidden="true"></span>本章摘要（含劇透）</button>'
        panel = '<div id="chapter-summary" class="chapter-summary" data-nosnippet hidden>' + esc(chapter['summary']) + '</div>'
    speech = '<button type="button" class="text-action js-only" data-action="speech-open" aria-expanded="false" aria-controls="reader-speech">' + folio_icon('audio') + '朗讀</button>'
    resume = '<button type="button" class="text-action folio-return" data-folio-return hidden>' + folio_icon('bookmark') + '返回上次位置</button>'
    return '<div class="reading-tools">' + resume + speech + toggle + from_start + '</div>' + panel + speech_controls()


def private_preview_tag(chapter):
    return '<span class="private-preview-tag">未公開・私人預覽</span>' if chapter.get('privatePreview') else ''


def next_chapter_callout(book, chapter, ordinary=False):
    vignette = folio_vignette(book)
    if chapter is None:
        if book['category'] in ('短篇', '短篇小說'):
            message = '全文完'
        elif book['status'] in ('已完結', '完結'):
            message = '全書完'
        elif publication_status(book) == '連載中':
            message = '已讀到最新一章'
        else:
            message = '本書目前收錄至此'
        end_art_class = ' book-vignette--' + esc(book['slug']) if vignette else ''
        return (f'<div class="reader-ending"><div class="folio-end-rule{end_art_class}" aria-hidden="true">'
                f'{vignette}{folio_colophon("close")}</div><p class="reader-latest">{message}</p></div>')
    if ordinary and chapter['ageRestricted']:
        label = '<span class="next-chapter-label">下一章（18+）</span><span class="next-chapter-name">確認年齡後閱讀</span>'
    else:
        title = toc_chapter_title(book, chapter)
        context = ' ・ ' + esc(chapter['chapterLabel']) if chapter['chapterLabel'] and title != chapter['chapterLabel'] else ''
        label = '<span class="next-chapter-label">下一章' + context + '</span> <span class="next-chapter-name">' + esc(title) + '</span>'
    art = '<span class="next-chapter-art" aria-hidden="true">' + vignette + '</span>'
    arrow = '<span class="next-chapter-arrow" aria-hidden="true">' + folio_icon('right') + '</span>'
    return '<div class="next-chapter-callout">' + a(url(book, chapter), art + '<span class="next-chapter-text">' + label + '</span>' + arrow) + '</div>'


def prologue_continuation(book):
    chapters = book['chapters']
    if book['slug'] != 'a-lifetime-away' or [ch['slug'] for ch in chapters[:2]] != ['f9i421ho13n6', '0jcgmikpan1e']:
        return 0, False
    prologue, opening = (ch['bodyHtml'].splitlines() for ch in chapters[:2])
    # The first chapter has an opening label before the repeated prologue.
    continuation = 1 + len(prologue)
    if (len(prologue) >= 5 and continuation < len(opening)
            and re.fullmatch(r'序[幕章言]|楔子|引言|前言|開場', normalized_html_text(opening[0]))
            and all(paragraph.startswith('<p>') for paragraph in prologue)
            and opening[1:continuation] == prologue):
        decorate_rule = continuation == 9 and opening[continuation] == '<p>---</p>'
        for index in range(continuation, len(opening)):
            text = html.unescape(re.sub(r'<[^>]+>', '', opening[index])).strip()
            if text and not re.fullmatch(r'(?:[-‐‑‒–—―_*＊·•]\s*){2,}', text):
                return index, decorate_rule
    return 0, False


RELATED_HOUSEHOLDS = {
    'who-resonates-sequel': 'no-need-to-be-someone-else',
    'who-resonates-continuation': 'no-need-to-be-someone-else',
}


def opening_reading_time(book):
    first = book['firstChapter']
    body = first['bodyHtml']
    if duplicate_opening_title(book, first, reader_title(book, first)[0]):
        body = body.partition('\n')[2]
    rendered = html.unescape(re.sub(r'<[^>]+>', '', body))
    minutes = max(1, (len(re.sub(r'\s+', '', rendered)) + 399) // 400)
    label = '全文' if book['chapterCount'] == 1 else '開篇'
    return f'{label}約 {minutes} 分鐘'


def reader_recommendations(choices):
    if not choices:
        return ''
    links = []
    for book, reason in choices:
        summary = esc(book['shelfBlurb'] or book['storyBlurb'] or book['synopsis'])
        category = book['category']
        status = publication_status(book)
        meta = ' ・ '.join(dict.fromkeys((category, status, f'{book["chapterCount"]} {book["chapterUnit"]}')))
        details = f'''<span class="reader-recommendation__details">
          <span class="reader-recommendation__reason">{esc(reason)}</span>
          <span class="reader-recommendation__title">{esc(book['title'])}</span>
          <span class="reader-recommendation__meta">{esc(meta)}</span>
          <span class="reader-recommendation__time">{opening_reading_time(book)}</span>
          <span class="reader-recommendation__summary">{summary}</span>
        </span>'''
        artwork = '<span class="reader-recommendation__cover" aria-hidden="true">' + cover_image(book) + '</span>'
        links.append(a(url(book), artwork + details + folio_icon('right'), 'reader-recommendation__link'))
    return '<section class="reader-recommendation" aria-labelledby="recommendation-heading"><h2 id="recommendation-heading">接下來讀甚麼</h2>' + ''.join(links) + '</section>'


def chapter_view(book, index, ordinary=False, recommendations=(), shared_threads=False):
    ch = book['chapters'][index]
    previous = book['chapters'][index - 1] if index else None
    prev_label = '上一章（18+）' if ordinary and previous and previous['ageRestricted'] else '上一章'
    prev = a(url(book, previous), folio_icon('left') + prev_label, 'tool-btn') if previous else ''
    next_chapter = book['chapters'][index + 1] if index + 1 < book['chapterCount'] else None
    demo = '（示範佔位）' if ch['isDemo'] else ''
    title, chapter_label = reader_title(book, ch)
    source_title = duplicate_opening_title(book, ch, title)
    article_class = 'reader-article reader-article--source-title' if source_title else 'reader-article'
    continuation, decorate_rule = prologue_continuation(book) if index < 2 else (0, False)
    continuation_target = f' data-folio-after-prologue="{continuation}"' if index == 1 and continuation else ''
    if continuation_target and decorate_rule:
        continuation_target += ' data-folio-prologue-rule'
    continuation_link = ''
    if index == 0 and continuation and next_chapter and not next_chapter['ageRestricted']:
        continuation_link = a(url(book, next_chapter) + '?after-prologue=1', '略過重複的序幕，接讀第 1 章',
                              'tool-btn js-only next-chapter-continuation')
    series = esc(book['title']) + (' ・ ' + esc(ch['volume']) if ch['volume'] else '')
    contents = chapter_contents_url(book, ch)
    series_link = a(contents, series, 'reader-book-label', 'data-chapter-contents') if title != book['title'] else ''
    label_markup = f'<p class="reader-chapter-number">{esc(chapter_label)}</p>' if chapter_label else ''
    first = next((chapter for chapter in book['chapters'] if not ordinary or not chapter['ageRestricted']), None)
    from_start = (a(url(book, first) + '?start=1', '從頭讀', 'text-action reader-from-start',
                    'title="從本書第一章開始"') if first and first != ch else '')
    byline = esc(book['author']['penName'])
    update_label = '私人收錄' if ch.get('privatePreview') else '更新'
    return f'''<article class="{article_class}" data-book="{esc(book['slug'])}" data-chapter="{esc(ch['slug'])}"{continuation_target}>
      <header class="reader-header-meta">
        {folio_colophon('opening')}
        {series_link}
        {label_markup}<h1 class="reader-chapter-title" tabindex="-1">{esc(title)}</h1>
        <div class="reader-chapter-info"><span>{byline}</span><span>{ch['updatedAt']} {update_label}</span>{private_preview_tag(ch)}<span>約 {ch['charCount']} 字{demo}</span></div>
      </header>
      {reading_tools(ch, from_start)}{section_nav(book,ch)}
      <div class="reader-body">{ch['bodyHtml']}</div>
    </article>
    <div class="folio-rail" hidden>
      <button type="button" class="tool-btn folio-top" data-folio-top aria-label="回到章首" title="回到章首"><span class="folio-percent" aria-hidden="true">0%</span>{folio_icon('up')}</button>
    </div>
    <div class="reader-colophon">
      {next_chapter_callout(book, next_chapter, ordinary)}
      {continuation_link}
      <div class="reader-tools">
        <nav class="chapter-nav" aria-label="章節翻頁導覽">{prev}{a(contents, folio_icon('contents') + '章節目錄', 'tool-btn chapter-nav__contents', 'data-chapter-contents')}</nav>
        <details class="reading-state">
          <summary class="tool-btn"><span>閱讀進度<span class="reading-state-status" role="status">尚未儲存</span></span>{folio_icon('chevron')}</summary>
          <div class="reading-state-actions"><button type="button" class="tool-btn" data-action="toggle-read">標為已讀</button></div>
        </details>
      </div>
      <p class="reader-progress-warning" hidden>閱讀進度未能儲存。關閉或重新開啟後可能遺失。</p>
      <div class="reader-end-actions">
        <div class="share-row"><button class="tool-btn js-only" type="button" data-action="copy-link">{folio_icon('link')}複製本章固定連結</button><template data-reader-share-icon>{folio_icon('share')}</template></div>
      </div>
      {reader_recommendations(recommendations) if next_chapter is None else ''}
      {discussion_section(book, shared_threads, collapsed=True)}
    </div>'''


def age_gate():
    return '<section class="age-gate" aria-labelledby="age-heading"><div class="folio-window" aria-hidden="true"></div><h1 id="age-heading" tabindex="-1">請先確認年齡</h1><p>這部分內容僅供年滿 18 歲的讀者閱讀。</p><p class="age-offline-note js-only">重新隱藏 18+ 內容只會關閉顯示。若曾將本書儲存至這個瀏覽器，可確認年齡後在作品頁清除離線副本。</p><div class="age-gate__actions"><button type="button" class="btn btn--primary js-only" data-action="confirm-age">我已年滿 18 歲</button>' + a('/', '返回書架', 'btn btn--quiet', 'data-action="decline-age"') + '</div><noscript><p>啟用 JavaScript 後可確認年齡。一般作品可直接閱讀。</p></noscript></section>'


def related_books(book, shelf, series):
    choices = []
    if series:
        number, _, peer = series
        choices.append((peer, '接讀續作' if number == 1 else '回看前作'))
    remaining = [other for other in shelf if other['slug'] != book['slug']
                 and not any(other['slug'] == selected['slug'] for selected, _ in choices)]
    same_author = [other for other in remaining if other['author'] == book['author']]
    for other in same_author[:2 - len(choices)]:
        choices.append((other, '同作者短篇' if other['category'].startswith('短篇') else '同作者作品'))
    if len(choices) < 2:
        household = RELATED_HOUSEHOLDS.get(book['slug'])
        other = next((other for other in remaining if other['slug'] == household and other['author'] != book['author']), None)
        if other:
            choices.append((other, '一起生活的日常'))
    return choices


def make_pages(data, vignettes=None):
    site = data['site']
    ordinary = projection(data, True)
    safe_books = {b['slug']: b for b in ordinary['books']}
    shelf_label = '<span class="header-arrow" aria-hidden="true">←</span><span class="brand-title">書架</span>'
    toc_label = '<span class="header-arrow" aria-hidden="true">←</span><span class="brand-title">目錄</span>'
    gate = dict(title='18+ 年齡確認', mode='home', header=a('/#shelf-heading', shelf_label, 'brand-link header-trail', 'data-site-jump="shelf-heading"'), body=age_gate())
    full = {'/': dict(title=site['title'] + ' — ' + site['subtitle'], mode='home', header=a('/', f'<span class="brand-title">{esc(site["title"])}</span><span class="brand-sub">{esc(site["subtitle"])}</span>', 'brand-link'), body=home(data))}
    # Only explicitly allowed discovery metadata reaches the ordinary shelf.
    teasers=[dict(slug=b['slug'],title=b['title'],penName=b['author']['penName'],
                  coverImage=public_cover(b),coverAlt='《'+b['title']+'》警告封面',ageRestricted=True,badge='')
             for b in data['books'] if b['slug'] not in safe_books]
    mixed_restriction=any(b['slug'] in safe_books and len(safe_books[b['slug']]['chapters'])<len(b['chapters']) for b in data['books'])
    safe = {'/': dict(full['/'], body=home(ordinary, True, teasers, mixed_restriction))}
    recommendation_shelf = sorted((b for b in data['books'] if library_eligible(b)),
                                  key=lambda b: (b['updatedAt'], b['slug']), reverse=True)
    public_books = {b['slug']: b for b in recommendation_shelf}
    if vignettes is None:
        vignettes = {slug for slug in public_books if (ROOT / 'src/assets/vignettes' / f'{slug}.webp').is_file()}
    series_order = ['who-resonates-sequel', 'who-resonates-continuation']
    series_books = [public_books[slug] for slug in series_order if slug in public_books]
    threads_counts = {}
    for book in ordinary['books']:
        threads = book['discussionLinks'].get('threads')
        if threads:
            threads_counts[threads] = threads_counts.get(threads, 0) + 1
    for b in data['books']:
        series = None
        if len(series_books) == 2 and b['slug'] in series_order:
            position = series_order.index(b['slug'])
            series = (position + 1, len(series_books), series_books[1 - position])
        shared_threads = threads_counts.get(b['discussionLinks'].get('threads'), 0) > 1
        has_scene = b['slug'] in vignettes
        full[url(b)] = dict(title=b['title'] + ' — ' + site['title'], mode='book', header=a('/#shelf-heading', shelf_label + '<span class="brand-sub">' + esc(b['title']) + '</span>', 'brand-link header-trail', 'data-site-jump="shelf-heading"'), body=book_view(b, series=series, shared_threads=shared_threads, has_scene=has_scene))
        visible = safe_books.get(b['slug'])
        safe[url(b)] = dict(full[url(b)], body=book_view(visible, len(visible['chapters']) < len(b['chapters']), series, shared_threads, has_scene)) if visible else dict(gate)
        recommendations = related_books(b, recommendation_shelf, series)
        for index, ch in enumerate(b['chapters']):
            route = url(b, ch)
            header = a(chapter_contents_url(b, ch), toc_label, 'brand-link header-trail', 'data-chapter-contents') + reader_running_title(b, ch)
            full[route] = dict(title=ch['title'] + ' — ' + b['title'], mode='reading', header=header,
                               body=chapter_view(b, index, recommendations=recommendations, shared_threads=shared_threads))
            safe[route] = dict(gate) if ch['ageRestricted'] else dict(full[route], body=chapter_view(b, index, True, recommendations, shared_threads))
    restricted_routes = {url(book) for book in data['books']
                         if book['ageRestricted'] or any(ch['ageRestricted'] for ch in book['chapters'])}
    restricted_routes.update(url(book, ch) for book in data['books'] for ch in book['chapters']
                             if book['ageRestricted'] or ch['ageRestricted'])
    pages = {}
    for route, frame in full.items():
        pages[route] = dict(default=safe[route], unlocked=frame, **({'prompt':gate} if data['hasRestricted'] else {}),
                            hasRestricted=data['hasRestricted'], analyticsRestricted=route in restricted_routes)
    return pages


PREFS = '''<script>(function(){try{['theme','font'].forEach(function(k){var v=localStorage.getItem('paper_shelf_'+k+'_v1');if((k==='theme'?['light','dark']:['normal','large','xlarge']).indexOf(v)>=0)document.documentElement.setAttribute(k==='theme'?'data-theme':'data-font-size',v);});}catch(e){}})();</script>'''
TOOLS = ('<button class="tool-btn header-tool js-only" type="button" data-action="preferences-open" title="閱讀設定" '
         'aria-expanded="false" aria-haspopup="dialog" aria-controls="reading-preferences" id="preferences-toggle">閱讀設定</button>'
         '<button class="tool-btn header-tool js-only" type="button" data-action="toggle-theme" title="切換外觀" aria-pressed="false">夜間</button>')


def shell(page, site, css, js, single=False, has_restricted=False, preference_source=""):
    cls = 'container' + (' container--' + page['mode'] if page['mode'] in ('book', 'reading') else '')
    pwa = '' if single else '<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" sizes="180x180" href="/icons/icon-180.png"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="夜行紙頁"><meta name="theme-color" content="#213145">'
    art_preload = ('''<script>(function(){var save=navigator.connection&&navigator.connection.saveData;
    if(save)document.documentElement.setAttribute('data-save-data','');
    var small=save||matchMedia('(max-width: 670px), (prefers-reduced-data: reduce)').matches;
    var link=document.createElement('link');link.rel='preload';link.as='image';
    link.href=small?'assets/window-mobile.webp':'assets/window-wide.webp';document.head.appendChild(link);})();</script>'''
                   if not single and 'class="hot-pick ' in page['body'] else '')
    preference_script = '<script>'+preference_source+'</script>' if preference_source else '<script src="/assets/reader-preferences.js"></script>'
    panel = '''<dialog id="reading-preferences" class="reading-preferences" aria-modal="true" aria-labelledby="preferences-heading" hidden>
      <div class="preferences-heading"><h2 id="preferences-heading">閱讀設定</h2><button type="button" class="btn btn--primary" data-action="preferences-close">關閉設定</button></div>
      <div class="preferences-content"><div class="preferences-preview"><p>試讀這一行。</p><p>看看段距。</p></div>
      <div class="preferences-grid">
        <label>字級<select data-pref="size"><option value="18">18 px</option><option value="21">21 px</option><option value="24">24 px</option><option value="28">28 px</option></select></label>
        <label>字體<select data-pref="face"><option value="serif">宋／明體</option><option value="sans">黑體</option></select></label>
        <label>行距<select data-pref="leading"><option value="1.7">緊湊</option><option value="1.98">標準</option><option value="2.2">寬鬆</option></select></label>
        <label>段距<select data-pref="spacing"><option value="compact">緊湊</option><option value="standard">標準</option><option value="wide">寬鬆</option></select></label>
        <label>外觀<select data-pref="theme"><option value="system">跟隨系統</option><option value="light">日間</option><option value="dark">夜間</option></select></label>
      </div>
      <p class="preferences-status" role="status">關閉設定後返回原閱讀位置。</p>
      <div class="preferences-actions"><button type="button" class="btn btn--quiet" data-action="preferences-reset">還原預設</button></div></div>
    </dialog>'''
    home_href = '#/' if single else '/'
    demo = f'<p class="masthead-demo">{esc(site["demoNotice"])}</p>' if site['demoNotice'] else ''
    if site['preview']:
        demo += '<p class="masthead-demo">私人設計預覽</p>'
    revoke = '<button type="button" class="text-action js-only age-revoke" data-action="hide-age" hidden>隱藏 18+ 內容</button>' if has_restricted else ''
    full_footer = single or 'class="home-grid"' in page['body']
    footer_intro = f'<p class="footer-home-only">{esc(site["intro"])}</p>{demo}' if full_footer else ''
    matters = ('<p class="footer-home-only">Matters 網址已改為 <a href="https://matters.icu/" '
               'target="_blank" rel="noopener noreferrer">matters.icu</a></p>') if full_footer else ''
    early_assets = css + art_preload + preference_script if art_preload else preference_script + css
    return f'''<!doctype html><html lang="zh-Hant" data-theme="light" data-font-size="normal"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover"><meta name="color-scheme" content="light dark"><title>{esc(page['title'])}</title>{pwa}{early_assets}</head><body>
<a class="skip-link" href="#site-content" data-site-jump="site-content">跳到內容</a>
<div id="reading-progress" class="reading-progress" aria-hidden="true"></div>
<header class="site-header"><div id="header-inner" class="{cls} site-header__inner"><div id="header-left">{page['header']}</div><nav class="site-nav" aria-label="站內導覽"><a href="{home_href}#shelf-heading" data-site-jump="shelf-heading">作品書架</a><a href="{home_href}#latest-updates" data-site-jump="latest-updates">最近更新</a></nav><div class="header-actions">{TOOLS}</div></div></header>
{panel}<main class="site-main" id="site-content" tabindex="-1"><div id="main-inner" class="{cls}">{page['body']}</div></main>
<footer class="site-footer"><div id="footer-inner" class="{cls}"><div class="footer-grid"><div class="footer-about"><a href="{home_href}" class="footer-brand">{esc(site['title'])}<span lang="en">NIGHT PAGES</span></a>{footer_intro}</div>{follow_section(site) if full_footer else ''}</div><div class="footer-colophon"><p>各作品署名獨立維護。</p>{matters}{revoke}</div></div></footer>
<div id="reader-storage-alert" class="reader-storage-alert" role="status"></div><div id="app-toast" class="toast" role="status" aria-live="polite"></div>{js}</body></html>'''


def convert_links(fragment, route, single=False, *, release=False):
    def replace(match):
        target = html.unescape(match[2])
        # The standalone warning cover exists only in a multi-page release.
        if target.endswith('/cover.html') and (single or not release):
            target = target.removesuffix('cover.html')
        if target.startswith(('/assets/','/icons/')) or target == '/manifest.webmanifest' or target.endswith('/cover.html'):
            value = posixpath.relpath(target.lstrip('/'), route.lstrip('/') or '.')
        elif single:
            value = '#' + target
        else:
            parts = urlsplit(target)
            value = posixpath.relpath(parts.path.lstrip('/') + 'index.html', route.lstrip('/') or '.') + ('?' + parts.query if parts.query else '') + ('#' + parts.fragment if parts.fragment else '')
        return match[1] + esc(value) + match[3]
    return re.sub(r'((?:href|value|src|srcset)=")(/[^"<>]*)(")', replace, fragment)


def structured_metadata(info):
    payload = json.dumps(info, ensure_ascii=False).replace('<', '\\u003c')
    return f'<script type="application/ld+json">{payload}</script>'


def add_book_metadata(outputs, book, public_base):
    path = url(book).lstrip('/') + 'index.html'
    canonical = public_base + path
    title = book['title']
    author = book['author']['penName']
    blurb = book.get('storyBlurb') or book['synopsis']
    description = f'《{title}》由{author}創作，於夜行紙頁線上閱讀。{blurb}'
    info = {'@context': 'https://schema.org', '@type': 'Book',
            'name': title, 'author': {'@type': 'Person', 'name': author},
            'url': canonical, 'inLanguage': 'zh-Hant', 'description': blurb}
    if book.get('coverImage'):
        info['image'] = public_base + 'assets/covers/' + book['coverImage']
    head = (f'<link rel="canonical" href="{esc(canonical)}">'
            f'<meta name="description" content="{esc(description)}">'
            '<link rel="icon" href="../../icons/icon-192.png" type="image/png" sizes="192x192">'
            + structured_metadata(info))
    outputs[path] = outputs[path].replace('</head>', head + '</head>', 1)


def cover_page(title, site_title, canonical, image, public_base):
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
<meta property="og:image" content="{esc(public_base + image)}">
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


def open_graph(title, description, canonical, image, image_alt, public_base):
    props = {
        'og:site_name': '夜行紙頁',
        'og:locale': 'zh_HK',
        'og:type': 'website',
        'og:title': title,
        'og:description': description,
        'og:url': canonical,
        'og:image': public_base + image,
        'og:image:type': cover_mime(image),
        'og:image:alt': image_alt,
    }
    return (''.join(f'<meta property="{key}" content="{esc(value)}">' for key, value in props.items())
            + '<meta name="twitter:card" content="summary_large_image">')


def add_search_metadata(outputs, data, public_base):
    books = projection(data, ordinary=True)['books']
    shareable = {book['slug'] for book in data['books'] if library_eligible(book)}
    locations = [public_base]
    cover_images = {}
    for book in books:
        add_book_metadata(outputs, book, public_base)
        for chapter in [None, *book['chapters']]:
            path = url(book, chapter).lstrip('/') + 'index.html'
            if path not in outputs:
                raise ValueError(f'Missing sitemap target: {path}')
            canonical = public_base + path
            locations.append(canonical)
            if chapter is None and book.get('coverImage'):
                cover_images[canonical] = public_base + 'assets/covers/' + book['coverImage']
            head = f'<link rel="canonical" href="{esc(canonical)}">' if chapter else ''
            if book['slug'] not in shareable:
                if head:
                    outputs[path] = outputs[path].replace('</head>', head + '</head>', 1)
                continue
            title = f'《{book["title"]}》'
            description = book['shelfBlurb'] or f'{book["author"]["penName"]}的作品，可於夜行紙頁閱讀。'
            image = f'assets/vignettes/{book["slug"]}.webp'
            alt = title + '作品插畫'
            if image not in outputs:
                image = 'assets/covers/' + book['coverImage'] if book.get('coverImage') else 'assets/window.webp'
                alt = title + '封面' if book.get('coverImage') else '窗裏還有燈：香港的夜景'
            if chapter:
                number = chapter['chapterNumber']
                title += f'・第 {number} {book["chapterUnit"]}' if number is not None else '・篇章'
                if chapter['summaryExclusion'] is None:
                    description = chapter['summary'].strip() or description
                head += f'<meta name="description" content="{esc(description)}">'
            head += open_graph(title + '｜夜行紙頁', description, canonical, image, alt, public_base)
            outputs[path] = outputs[path].replace('</head>', head + '</head>', 1)
    readable = set(locations)
    for book in data['books']:
        for chapter in [None, *book['chapters']]:
            path = url(book, chapter).lstrip('/') + 'index.html'
            if public_base + path not in readable:
                robots = '<meta name="robots" content="noindex, nofollow">'
                outputs[path] = outputs[path].replace('</head>', robots + '</head>', 1)
        name = public_cover(book)
        if name:
            path = url(book).lstrip('/') + 'cover.html'
            image = 'assets/covers/' + name
            canonical = public_base + path
            outputs[path] = cover_page(book['title'], data['site']['title'], canonical, image, public_base)
            locations.append(canonical)
            cover_images[canonical] = public_base + image

    def sitemap_entry(loc):
        image = cover_images.get(loc)
        tag = f'<image:image><image:loc>{esc(image)}</image:loc></image:image>' if image else ''
        return f'  <url><loc>{esc(loc)}</loc>{tag}</url>'

    outputs['sitemap.xml'] = '\n'.join([
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">',
        *(sitemap_entry(loc) for loc in locations),
        '</urlset>', ''
    ])
    site = data['site']
    titles = '、'.join('《' + book['title'] + '》' for book in books[:6])
    description = f"{site['title']}收錄{site['subtitle']}。線上閱讀{titles}，查看各部作品的目錄與最新章節。"
    verification = None
    if public_base == HK_BASE:
        verification = HK_GOOGLE_VERIFICATION
        outputs['robots.txt'] = f'User-agent: *\nAllow: /\n\nSitemap: {public_base}sitemap.xml\n'
        outputs[HK_INDEXNOW_KEY + '.txt'] = HK_INDEXNOW_KEY
    elif public_base == LEGACY_PUBLIC_BASE:
        verification = LEGACY_GOOGLE_VERIFICATION
    head = ('<link rel="icon" href="icons/icon-192.png" type="image/png" sizes="192x192">'
            f'<link rel="canonical" href="{esc(public_base)}">'
            f'<meta name="description" content="{esc(description)}">')
    if verification:
        head += f'<meta name="google-site-verification" content="{esc(verification)}">'
    if urlsplit(public_base).path == '/':
        head += structured_metadata({'@context': 'https://schema.org', '@type': 'WebSite',
                                     'name': site['title'], 'alternateName': 'Night Pages',
                                     'url': public_base, 'inLanguage': 'zh-Hant'})
    head += open_graph(site['title'] + '｜窗裏還有燈', description, public_base,
                       'assets/window.webp', '窗裏還有燈：香港的夜景', public_base)
    outputs['index.html'] = outputs['index.html'].replace('</head>', head + '</head>', 1)


def add_service_worker(outputs, data, root, release):
    template=(root/'src/service-worker.js').read_text(encoding='utf-8')
    books={}
    auto_pages=[]
    packed_tocs={}
    for book in data['books']:
        slug=book['slug']
        paths=['books/'+slug+'/index.html']+['books/'+slug+'/'+ch['slug']+'/index.html' for ch in book['chapters']]
        if not book['ageRestricted']:
            if not any(ch['ageRestricted'] for ch in book['chapters']):
                auto_pages.append(paths[0])
                packed_tocs[paths[0]]=f'assets/offline-toc/{slug}.bin'
                outputs[packed_tocs[paths[0]]]=gzip.compress(outputs[paths[0]].encode('utf-8'),mtime=0)
            auto_pages.extend(path for path, ch in zip(paths[1:], book['chapters']) if not ch['ageRestricted'])
        paths.extend('assets/covers/'+name for name in cover_files(book))
        vignette='assets/vignettes/'+slug+'.webp'
        if vignette in outputs:
            paths.append(vignette)
        qr_script='assets/library.qrcode.js'
        if qr_script in outputs and library_eligible(book) and book.get('coverImage') and book['shelfBlurb']:
            paths.extend((qr_script, 'assets/masthead.webp'))
        books[slug]=paths
    shelf_names={shelf_cover_name(book) for book in projection(data, True)['books']}
    shelf_names.update(public_cover(book) for book in data['books'])
    core=['index.html','offline.html','assets/style.css','assets/reader.css','assets/app.js','assets/library.js','assets/reader-speech.js',
          'assets/reader-preferences.js','assets/reading-state.js','assets/offline-client.js']
    runtime_pack='assets/runtime-pack.bin'
    outputs[runtime_pack]=gzip.compress(json.dumps({path:outputs[path] for path in core if path.startswith('assets/')},
                                                   ensure_ascii=False,separators=(',',':')).encode('utf-8'),mtime=0)
    shelf=['manifest.webmanifest','icons/icon-180.png','icons/icon-192.png','assets/masthead.webp','assets/window-mobile.webp']
    shelf.extend('assets/covers/'+name for name in sorted(shelf_names - {None}))
    digests={name:hashlib.sha256(value if isinstance(value,bytes) else value.encode('utf-8')).hexdigest() for name,value in outputs.items() if not name.startswith('.')}
    config={'mode':'release' if release else 'preview','digests':digests,'books':books,'core':core,'shelf':shelf,'autoPages':auto_pages,
            'packedHome':'assets/home-pack.bin','packedRuntime':runtime_pack,'packedTocs':packed_tocs}
    revision=hashlib.sha256((template+json.dumps(config,sort_keys=True)).encode('utf-8')).hexdigest()[:20]
    config['revision']=revision
    outputs['sw.js']=template.replace('__NIGHT_PAGES_CONFIG__',json.dumps(config,ensure_ascii=False))


PRESENTATION_MODULES = ('facade', 'folio')


def bundled_asset(root, name, extension, modules=PRESENTATION_MODULES):
    paths = [root / 'src/assets' / f'{name}.{extension}']
    paths.extend(root / 'src/assets' / f'{module}.{extension}' for module in modules)
    return '\n'.join(path.read_text(encoding='utf-8') for path in paths)


def library_eligible(book):
    return (not book['ageRestricted'] and not book['isDemo']
            and not any(ch['ageRestricted'] or ch['isDemo'] or ch['privatePreview'] for ch in book['chapters']))


def serial_feed_path(book):
    return f'feeds/{book["slug"]}.xml'


def serial_entry_guid(book, chapter):
    return uuid.uuid5(uuid.NAMESPACE_OID, f'nightpages/rss/{book["slug"]}/{chapter["slug"]}').urn


def add_serial_feeds(outputs, data, public_base):
    for book in data['books']:
        if not library_eligible(book) or publication_status(book) != '連載中':
            continue
        title = f'《{book["title"]}》｜夜行紙頁'
        path = serial_feed_path(book)
        feed_url = public_base + path
        book_url = public_base + url(book).lstrip('/') + 'index.html'
        dated_chapters = [(dt.datetime.fromisoformat(ch['updatedTimestamp'].replace('Z', '+00:00')), ch)
                          for ch in book['chapters']]
        dated_chapters.sort(key=lambda pair: (pair[0], pair[1]['order']), reverse=True)
        items = []
        for updated, chapter in dated_chapters:
            chapter_url = public_base + url(book, chapter).lstrip('/') + 'index.html'
            chapter_title = f'{title} 更新'
            if chapter['chapterNumber'] is not None:
                chapter_title = f'《{book["title"]}》第 {chapter["chapterNumber"]} {book["chapterUnit"]}'
            when = format_datetime(updated)
            items.append(
                '<item>'
                f'<title>{esc(chapter_title)}</title><link>{esc(chapter_url)}</link>'
                f'<guid isPermaLink="false">{serial_entry_guid(book, chapter)}</guid><pubDate>{esc(when)}</pubDate>'
                '<description>夜行紙頁已更新，可在線上閱讀。</description>'
                '</item>'
            )
        outputs[path] = ('<?xml version="1.0" encoding="UTF-8"?>\n'
                         '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>'
                         f'<title>{esc(title)}</title><link>{esc(book_url)}</link>'
                         '<description>夜行紙頁的連載更新通知。</description><language>zh-hk</language>'
                         f'<atom:link href="{esc(feed_url)}" rel="self" type="application/rss+xml"/>'
                         + ''.join(items) + '</channel></rss>\n')
        if not data['site']['preview']:
            alternate = (f'<link rel="alternate" type="application/rss+xml" '
                         f'title="{esc(title)}" href="{esc(feed_url)}">')
            for entry in [None, *book['chapters']]:
                html_path = url(book, entry).lstrip('/') + 'index.html'
                outputs[html_path] = outputs[html_path].replace('</head>', alternate + '</head>', 1)


def library_books(data, vignettes, preview_images=None, *, public_base=PUBLIC_BASE):
    books = {}
    for book in data['books']:
        if not library_eligible(book):
            continue
        record = {
            'title': book['title'],
            'author': book['author']['penName'],
            'serial': publication_status(book) == '連載中',
            'unit': book['chapterUnit'],
            'chapters': [(ch['slug'], chapter_display_title(book, ch)) for ch in book['chapters']],
        }
        if record['serial']:
            record['feedURL'] = public_base + serial_feed_path(book)
        if book['slug'] in vignettes:
            record['scene'] = '--preview-vignette-' + book['slug'] if preview_images is not None else book['slug']
        if book.get('coverImage'):
            cover = book['coverImage']
            thumb = book.get('coverThumbnail', cover)
            record['cover'] = preview_images[cover] if preview_images is not None else cover
            record['thumbnail'] = preview_images[thumb] if preview_images is not None else thumb
            if book['shelfBlurb']:
                record['blurb'] = book['shelfBlurb']
                record['publicURL'] = public_base + url(book).lstrip('/') + 'index.html'
        books[book['slug']] = record
    return books


def release_analytics(root, public_base):
    source = (root / 'src/assets/goatcounter.js').read_text(encoding='utf-8')
    parts = urlsplit(public_base)
    config = {'endpoint': GOATCOUNTER_ENDPOINT, 'origin': f'https://{parts.netloc}', 'basePath': parts.path}
    return source.replace('__GOATCOUNTER_CONFIG__', json.dumps(config))


def convert_public_home_references(fragment, public_base):
    if public_base == LEGACY_PUBLIC_BASE:
        return fragment
    legacy_home = esc(LEGACY_PUBLIC_BASE + 'index.html')
    legacy_host = urlsplit(LEGACY_PUBLIC_BASE).netloc
    host = esc(urlsplit(public_base).netloc)
    fragment = fragment.replace(f'href="{legacy_home}">{legacy_host}...</a>', f'href="/">{host}</a>')
    fragment = fragment.replace(f'href="{legacy_home}"', 'href="/"')
    return fragment.replace(f'>{legacy_home}<', f'>{esc(public_base)}<')


def build(root=ROOT, release=False, single_file=None, private_content=None, *, public_base=PUBLIC_BASE):
    if release and private_content is not None:
        raise ValueError('--release 不接受私人內容；請分開建置公開輸出')
    public_base = normalize_public_base(public_base)
    root = Path(root).resolve()
    data = load_site_data(root, release, private_content)
    vignettes = {}
    for book in data['books']:
        slug = book['slug']
        path = root / 'src/assets/vignettes' / f'{slug}.webp'
        if library_eligible(book) and path.is_file():
            vignettes[slug] = path.read_bytes()
    pages = make_pages(data, vignettes)
    logo = (root / 'src/assets/masthead.webp').read_bytes()
    # Keep the same masthead when the reader restores a different age state.
    for frame in ('default', 'unlocked'):
        home_header = pages['/'][frame]
        home_header['header'] = a('/', '<img class="site-logo" src="/assets/masthead.webp" '
                                  'width="560" height="184" alt="' + esc(data['site']['title']) +
                                  '"><span class="brand-edition" lang="en" aria-hidden="true">NIGHT PAGES</span>', 'brand-link brand-link--mast')
    css = bundled_asset(root, 'style', 'css')
    app = bundled_asset(root, 'app', 'js')
    library_source = (root / 'src/assets/library.js').read_text(encoding='utf-8')
    library_css = (root / 'src/assets/library.css').read_text(encoding='utf-8')
    preference_source = (root / 'src/assets/reader-preferences.js').read_text(encoding='utf-8')
    qr_source = (root / 'src/assets/library.qrcode.js').read_text(encoding='utf-8')
    window_art = (root / 'src/assets/window.webp').read_bytes()
    css += '\n:root{--window-art:url("window.webp")}\n'
    for slug in vignettes:
        css += (f'.book-vignette--{slug}{{--book-vignette:url("vignettes/{slug}.webp");'
                '--book-vignette-display:block;--book-vignette-fallback:none}\n')
    covers = {name:(root/'src/covers'/name).read_bytes() for b in data['books'] for name in cover_files(b)}
    cover_css = ''.join('.cover-art--'+b['slug']+'{background-image:url("covers/'+b.get('coverThumbnail',b['coverImage'])+'")}' for b in data['books'] if b.get('coverImage'))
    cover_css += '@media(min-width:820px){' + ''.join('.featured-hero .cover-art--'+b['slug']+',.book-sidebar .cover-art--'+b['slug']+'{background-image:url("covers/'+b['coverImage']+'")}' for b in data['books'] if b.get('coverThumbnail')) + '}'
    css += '\n' + cover_css
    css += '''
.site-logo { display:block; width:clamp(106px, 34vw, 148px); height:auto; }
html[data-theme="dark"] .site-logo { filter:brightness(0) invert(.94); }
'''
    # Keep the original cascade on chapter pages, omitting shelf and TOC styles.
    reader_css = re.sub(r'(?m)^/\* catalogue-only \*/\n.*?^/\* end catalogue-only \*/\n', '', css, flags=re.S)
    css = re.sub(r'(?m)^/\* (?:end )?catalogue-only \*/\n', '', css)
    # The standalone preview stores each cover only once, including its decorative use.
    single_css = css + '\n' + library_css
    inline_window = base64.b64encode(window_art).decode('ascii')
    single_css = single_css.replace('url("window.webp")', f'url("data:image/webp;base64,{inline_window}")')
    for slug, image in vignettes.items():
        var = f'--preview-vignette-{slug}'
        single_css = single_css.replace(f'url("vignettes/{slug}.webp")', f'var({var})')
        single_css += f':root{{{var}:url("data:image/webp;base64,{base64.b64encode(image).decode("ascii")}")}}'
    for index, (name, image) in enumerate(covers.items()):
        var = f'--preview-cover-{index}'
        single_css = single_css.replace(f'url("covers/{name}")', f'var({var})')
        single_css += f':root{{{var}:url("data:{cover_mime(name)};base64,{base64.b64encode(image).decode("ascii")}")}}'
    preview_images = {name: f'var(--preview-cover-{i})' for i, name in enumerate(covers)}
    # Keep HTML bytes stable so a PWA update can migrate downloaded chapters.
    # The standalone preview always uses the original app source below.
    release_app = app
    if release and GOATCOUNTER_ENDPOINT:
        release_app = release_analytics(root, public_base) + '\n' + app
    # Create the library styles before rendering its JS-only controls.
    library_style = json.dumps(library_css, ensure_ascii=False)
    library_runtime = ("(function(){var style=document.createElement('style');"
                       f"style.textContent={library_style};document.head.appendChild(style);}})();\n"
                       + library_source)
    outputs = {'.nojekyll': '', 'assets/app.js': release_app, 'assets/library.js': library_runtime}
    # Keep the source styles readable and omit indentation and blank lines from the network copy.
    for name, source in (('style', css), ('reader', reader_css)):
        outputs[f'assets/{name}.css'] = ('\n'.join(line.strip() for line in source.splitlines() if line.strip())
                                         if release else source)
    outputs['assets/library.qrcode.js'] = qr_source
    outputs['assets/masthead.webp'] = logo
    outputs['assets/window.webp'] = window_art
    outputs['assets/window-mobile.webp'] = (root / 'src/assets/window-mobile.webp').read_bytes()
    outputs['assets/window-wide.webp'] = (root / 'src/assets/window-wide.webp').read_bytes()
    outputs.update({f'assets/vignettes/{slug}.webp': image for slug, image in vignettes.items()})
    outputs.update({'assets/covers/'+name:image for name,image in covers.items()})
    library = library_books(data, vignettes, public_base=public_base)
    age_progress = [book['slug'] for book in data['books'] if book['ageRestricted']
                    or any(ch['ageRestricted'] for ch in book['chapters'])]
    def frame_links(fragment, route, single):
        return convert_links(convert_public_home_references(fragment, public_base), route, single, release=release)

    def converted_record(record, route, single=False):
        result = {key: {**record[key], 'header': frame_links(record[key]['header'], route, single),
                        'body': frame_links(record[key]['body'], route, single)}
                  for key in ('default', 'unlocked', 'prompt') if key in record}
        if single:
            for frame in result.values():
                frame['body'] = frame['body'].replace('<div class="offline-controls js-only"', '<div class="offline-controls js-only" hidden')
        if route == '/':
            for key in ('default', 'unlocked'):
                result[key]['body'] = re.sub(
                    r'(<template class="home-reading-candidate"[^>]*?) data-chapters="[^"]*"',
                    r'\1', result[key]['body'])
        if not single and route.startswith('/books/'):
            slug = route.split('/')[2]
            entry = library.get(slug)
            if entry and entry['serial'] and route == f'/books/{slug}/{entry["chapters"][-1][0]}/':
                chapters = esc(json.dumps(entry['chapters'], ensure_ascii=False))
                for key in ('default', 'unlocked'):
                    result[key]['body'] = result[key]['body'].replace(
                        '<p class="reader-latest">', f'<p class="reader-latest" data-follow-chapters="{chapters}">', 1)
        if single and route == '/':
            inline_logo = 'data:image/webp;base64,' + base64.b64encode(logo).decode('ascii')
            for key in ('default', 'unlocked'):
                result[key]['header'] = result[key]['header'].replace('assets/masthead.webp', inline_logo)
                result[key]['body'] = result[key]['body'].replace(convert_links(PICK_ART, route, single), '<span class="pick-art pick-art--inline"></span>')
                result[key]['body'] = re.sub(
                    r'<img class="shelf-image" src="assets/covers/([^"]+)" alt="([^"]*)" style="([^"]+)" [^>]*>',
                    lambda m: f'<span class="shelf-image" role="img" aria-label="{m[2]}" style="{m[3]};background: center/contain no-repeat {preview_images[m[1]]}"></span>',
                    result[key]['body'])
        result['hasRestricted'] = record['hasRestricted']
        result['analyticsRestricted'] = record['analyticsRestricted']
        return result
    def json_script(identifier, value, compact=False):
        payload = json.dumps(value, ensure_ascii=False, separators=(',', ':') if compact else None).replace('<', '\\u003c')
        return '<script id="' + identifier + '" type="application/json">' + payload + '</script>'
    for route, record in pages.items():
        rel = posixpath.relpath('assets/', route.lstrip('/') or '.') + '/'
        converted = converted_record(record, route)
        is_chapter = converted['unlocked']['mode'] == 'reading'
        if route == '/':
            library_page = library
        else:
            slug = route.split('/')[2]
            library_page = {}
            if slug in library:
                entry = library[slug]
                library_page[slug] = entry if route == f'/books/{slug}/' else {
                    key: value for key, value in entry.items() if key not in ('chapters', 'unit')}
        payload = converted
        if route == '/':
            payload = {**converted, 'default': {**converted['default']}, 'unlocked': {**converted['unlocked']}}
            pattern = r'<!--np-age:(cards|controls)-->(.*?)<!--/np-age:\1-->'
            payload['homeAge'] = dict(re.findall(pattern, payload['unlocked'].pop('body'), re.S))
            payload['default'].pop('body')
        scripts = json_script('paper-page', payload, route == '/') + json_script('nightpages-library', library_page, route == '/') + json_script('nightpages-age-progress', age_progress)
        if route == '/':
            scripts += r'''<script>(function(){
              var record=document.getElementById('paper-page'),page=JSON.parse(record.textContent);
              var shelf=document.getElementById('main-inner').innerHTML;
              page.default.body=shelf;
              page.unlocked.body=shelf.replace(/<!--np-age:(cards|controls)-->([\s\S]*?)<!--\/np-age:\1-->/g,function(slot,key){return page.homeAge[key]||'';});
              delete page.homeAge;
              record.textContent=JSON.stringify(page);
              var started=false,timer=setTimeout(start,4000);
              function start(){if(started)return;started=true;clearTimeout(timer);
                ['reading-state.js','offline-client.js','app.js','library.js'].forEach(function(name){
                  var script=document.createElement('script');script.async=false;script.fetchPriority='low';script.src='assets/'+name;
                  document.body.appendChild(script);
                });
              }
              window.addEventListener('load',function(){requestAnimationFrame(start);},{once:true});
            })();</script>'''
        else:
            modules = ('reader-speech.js', 'reading-state.js', 'offline-client.js', 'app.js')
            priority = ' fetchpriority="low"' if is_chapter else ''
            scripts += ''.join(f'<script src="{rel}{module}" defer{priority}></script>' for module in modules)
            if is_chapter:
                # The reader's progress and controls can initialize before the library.
                scripts += f"""<script>document.addEventListener('DOMContentLoaded',function(){{
                  var script=document.createElement('script');
                  script.src='{rel}library.js';document.body.appendChild(script);
                }},{{once:true}});</script>"""
            else:
                scripts += f'<script src="{rel}library.js" defer></script>'
        style = 'reader.css' if is_chapter else 'style.css'
        outputs[route.lstrip('/') + 'index.html'] = shell(
            converted['default'], data['site'], f'<link rel="stylesheet" href="{rel}{style}">',
            scripts, has_restricted=data['hasRestricted'], preference_source=preference_source if is_chapter else '')
        outputs[route.lstrip('/') + 'index.html'] = convert_links(outputs[route.lstrip('/') + 'index.html'], route)
    outputs.update({f'assets/{name}':(root/'src/assets'/name).read_text(encoding='utf-8') for name in ('reader-speech.js','reader-preferences.js','reading-state.js','offline-client.js')})
    outputs.update({f'icons/icon-{n}.png':(root/f'src/icons/icon-{n}.png').read_bytes() for n in (180,192,512)})
    outputs['manifest.webmanifest'] = json.dumps({'id':'./','name':'夜行紙頁','short_name':'夜行紙頁','lang':'zh-Hant','start_url':'./index.html','scope':'./','display':'standalone','background_color':'#FAF9F6','theme_color':'#213145','icons':[{'src':f'icons/icon-{n}.png','sizes':f'{n}x{n}','type':'image/png','purpose':'any'} for n in (192,512)]},ensure_ascii=False)
    outputs['offline.html'] = '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><base href="__APP_BASE__"><meta name="viewport" content="width=device-width,initial-scale=1"><title>尚未儲存此頁 — 夜行紙頁</title><link rel="stylesheet" href="assets/style.css"></head><body><main class="container"><h1>這一頁尚未儲存供離線閱讀</h1><p>重新連線後可以重試原頁，也可返回書架。</p><button type="button" class="btn btn--primary" onclick="location.reload()">重試原頁</button> <a class="btn" href="index.html">返回書架</a></main></body></html>'
    if release:
        add_search_metadata(outputs, data, public_base)
    add_serial_feeds(outputs, data, public_base)
    outputs['assets/home-pack.bin'] = gzip.compress(outputs['index.html'].encode('utf-8'), mtime=0)
    add_service_worker(outputs, data, root, release)
    outputs['.literary-build'] = 'Generated output only.\n'
    converted = {route: converted_record(record, route, True) for route, record in pages.items()}
    single_library = (json_script('nightpages-library', library_books(data, vignettes, preview_images, public_base=public_base))
                      + json_script('nightpages-age-progress', age_progress) + '<script>' + qr_source + '</script>')
    single_html = shell(converted['/']['default'], data['site'], '<style>' + single_css + '.offline-controls{display:none!important}</style>', json_script('preview-pages', converted) + single_library + ''.join('<script>'+(root/'src/assets'/module).read_text(encoding='utf-8')+'</script>' for module in ('reader-speech.js','reading-state.js')) + '<script>' + app + '\n' + library_source + '</script>', True, has_restricted=data['hasRestricted'], preference_source=preference_source)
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
    parser.add_argument('--public-base', default=PUBLIC_BASE, help='canonical、分享及訂閱使用的公開 HTTPS 基址（預設 %(default)s）')
    args = parser.parse_args()
    try:
        data = build(release=args.release, single_file=args.single_file or None,
                     private_content=args.private_content, public_base=args.public_base)
    except (ValueError, KeyError, OSError, json.JSONDecodeError) as error:
        parser.exit(1, f'建置失敗：{error}\n')
    print(f'完成 {"dist-release" if args.release else "dist"}：{len(data["books"])} 部作品、{sum(b["chapterCount"] for b in data["books"])} 章。')
    if args.private_content is not None: print('此 dist／單檔包含未公開私人章節，只供本機預覽。')
    print(f'完成標準單檔預覽：{"preview-release.html" if args.release else "preview.html"}')
    if args.single_file:
        print(f'完成指定匯出：{args.single_file}')


if __name__ == '__main__':
    main()
