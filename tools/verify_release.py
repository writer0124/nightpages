#!/usr/bin/env python3
"""Portable stdlib release checks for public URLs, eligible routes, privacy and mounts."""
import argparse,gzip,hashlib,http.client,json,posixpath,re,sys,threading
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin,urlsplit,unquote
from xml.etree import ElementTree as ET
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
import build,serve
from http.server import ThreadingHTTPServer

def require(condition,message):
    if not condition:raise ValueError(message)
def check_workflow(root):
    path=Path(root)/'.github/workflows/pages.yml';text=path.read_text(encoding='utf-8')
    event=re.search(r'^on:\n((?:[ \t].*\n|\n)+)',text,re.M)
    require(event is not None and event[1].strip()=='workflow_dispatch:','Workflow must be manual workflow_dispatch only')
    require(not re.search(r'^\s*(?:push|pull_request|schedule|workflow_run|repository_dispatch):',text,re.M),'Automatic publishing event found')
    for action in ('checkout@v6','setup-python@v6','configure-pages@v5','upload-pages-artifact@v4','deploy-pages@v4'):
        require('actions/'+action in text,'Missing expected official action '+action)
    require('path: ./dist-release' in text and 'run: python build.py --release' in text and 'run: python tools/verify_release.py' in text,'Workflow must build, verify and upload release only')
    require('contents: read' in text and 'pages: write' in text and 'id-token: write' in text,'Missing workflow permissions')

class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = []
        self.ids = set()
        self.toc = False
        self.discussion = []
        self.discussion_icons = []
        self.follow = []
        self.follow_icons = []
        self.copy_controls = []
        self.shelf_images = set()
        self.canonicals = []
        self.google_verifications = []
        self.rss = []
        self.social_urls = []
        self.descriptions = []
        self.social_descriptions = []
        self.cover_links = []
        self.robots = []
    def handle_starttag(self,tag,attrs):
        attrs=dict(attrs)
        if tag=='base':return
        if tag=='link' and attrs.get('rel')=='canonical':self.canonicals.append(attrs.get('href'))
        if tag=='meta' and attrs.get('name')=='google-site-verification':self.google_verifications.append(attrs.get('content'))
        if tag=='link' and attrs.get('type')=='application/rss+xml':self.rss.append(attrs.get('href'))
        if tag=='meta' and attrs.get('property') in ('og:url','og:image'):self.social_urls.append((attrs['property'],attrs.get('content')))
        if tag=='meta' and attrs.get('name')=='description':self.descriptions.append(attrs.get('content'))
        if tag=='meta' and attrs.get('property')=='og:description':self.social_descriptions.append(attrs.get('content'))
        if tag=='a' and attrs.get('href','').endswith('/cover.html'):self.cover_links.append(attrs['href'])
        if tag=='meta' and attrs.get('name')=='robots':self.robots.append(attrs.get('content',''))
        if tag=='a' and attrs.get('class')=='discussion-link':self.discussion.append(attrs)
        if tag=='svg' and attrs.get('class')=='discussion-icon':self.discussion_icons.append(attrs)
        if tag=='a' and attrs.get('class')=='follow-link':self.follow.append(attrs)
        if tag=='svg' and attrs.get('class')=='follow-icon':self.follow_icons.append(attrs)
        if tag=='img' and attrs.get('class')=='shelf-image':self.shelf_images.add(attrs['src'])
        if attrs.get('data-action')=='copy-link':self.copy_controls.append((tag,attrs))
        if tag=='select':self.toc=attrs.get('id')=='toc-select'
        if attrs.get('id'):self.ids.add(attrs['id'])
        for key in ('href','src','srcset'):
            if attrs.get(key):self.links.append(attrs[key])
        if tag=='option' and self.toc and attrs.get('value'):self.links.append(attrs['value'])
    def handle_endtag(self,tag):
        if tag=='select':self.toc=False

def record(text):
    match=re.search(r'<script id="paper-page" type="application/json">(.*?)</script>',text,re.S)
    page=json.loads(match[1]) if match else None
    if page and 'homeAge' in page:
        require('body' not in page['default'] and 'body' not in page['unlocked'], 'Homepage body should be serialized once')
        _, marker, body=text.partition('<div id="main-inner"')
        require(marker and '</div></main>' in body, 'Static homepage content missing')
        body=body.split('>',1)[1].split('</div></main>',1)[0]
        page['default']['body']=body
        page['unlocked']['body']=re.sub(r'<!--np-age:(cards|controls)-->.*?<!--/np-age:\1-->', lambda m: page['homeAge'][m[1]], body, flags=re.S)
    return page

def gated_page(page):
    return bool(page and page.get('analyticsRestricted') is True and 'class="age-gate"' in page['default']['body'])

def verify_home_footer(text, expected):
    main, separator, footer = text.partition('<footer class="site-footer">')
    require(separator and '</main>' in main, 'Homepage footer is missing or precedes content')
    footer = footer.split('</footer>', 1)[0]
    parser = Links(); parser.feed(footer)
    content = main.split('<main ', 1)[1]
    require('follow-section' not in content and 'Matters 網址已改為' not in content, 'Footer notices must follow homepage content')
    require([link['href'] for link in parser.follow] == expected, 'Homepage follow links differ')
    require(len(parser.follow_icons) == len(expected), 'Follow icon count differs')
    require(parser.links.count('https://matters.icu/') == 1, 'Matters notice is missing or repeated')
    for link in parser.follow:
        require(link.get('target') == '_blank' and set(link.get('rel', '').split()) == {'noopener', 'noreferrer'}, 'Unsafe follow link')
    for icon in parser.follow_icons:
        require(icon.get('aria-hidden') == 'true' and icon.get('focusable') == 'false', 'Follow icon must be decorative')


def verify_site_identity(output, public_base):
    # Report a stale build directly, before the bundled analytics check fails on a different origin.
    head = Links()
    head.feed((output / 'index.html').read_text(encoding='utf-8').split('</head>', 1)[0])
    require(head.canonicals == [public_base],
            f'Expected homepage {public_base}, found {head.canonicals}. '
            f'Rebuild with python build.py --release --public-base {public_base}')
    expected_verification = {
        build.HK_BASE: [build.HK_GOOGLE_VERIFICATION],
        build.LEGACY_PUBLIC_BASE: [build.LEGACY_GOOGLE_VERIFICATION],
    }.get(public_base, [])
    require(head.google_verifications == expected_verification, 'Google verification does not match the public base')
    key = build.HK_INDEXNOW_KEY
    key_file = output / (key + '.txt')
    if public_base == build.HK_BASE:
        robots = (output / 'robots.txt').read_text(encoding='utf-8')
        require(f'Sitemap: {public_base}sitemap.xml' in robots.splitlines(), 'Missing sitemap in robots.txt')
        require(key_file.read_text(encoding='utf-8') == key, 'IndexNow verification failed')
    else:
        require(not key_file.exists(), 'Unexpected nightpages.hk IndexNow key')


def verify_public_metadata(output, data, public_base, source_records, preview_text):
    indexed_books = build.projection(data, ordinary=True)['books']
    shareable = {book['slug'] for book in data['books'] if build.library_eligible(book)}
    serials = {book['slug']: book for book in data['books']
               if book['slug'] in shareable and build.publication_status(book) == '連載中'}
    sitemap = {public_base: None}
    canonical = {'index.html': public_base}
    social = {'index.html': [('og:url', public_base), ('og:image', public_base + 'assets/window.webp')]}
    descriptions = {}
    cover_pages = []
    structured = {}
    rss_links = {}
    library_urls = {}
    for book in data['books']:
        slug = book['slug']
        book_path = build.url(book).lstrip('/') + 'index.html'
        cover = build.public_cover(book)
        if cover:
            path = build.url(book).lstrip('/') + 'cover.html'
            cover_pages.append(path)
            canonical[path] = public_base + path
            image = public_base + 'assets/covers/' + cover
            sitemap[canonical[path]] = image
            social[path] = [('og:image', image)]
        if slug in shareable:
            urls = {}
            if book.get('coverImage') and book['shelfBlurb']:
                urls['publicURL'] = public_base + book_path
            if slug in serials:
                urls['feedURL'] = public_base + build.serial_feed_path(book)
                for chapter in [None, *book['chapters']]:
                    rss_links[build.url(book, chapter).lstrip('/') + 'index.html'] = [urls['feedURL']]
            library_urls[slug] = urls
    for book in indexed_books:
        cover = book.get('coverImage')
        cover_path = 'assets/covers/' + cover if cover else None
        book_path = build.url(book).lstrip('/') + 'index.html'
        structured[book_path] = (public_base + book_path, public_base + cover_path if cover_path else None)
        image = f'assets/vignettes/{book["slug"]}.webp'
        if not (output / image).is_file():
            image = cover_path or 'assets/window.webp'
        for chapter in [None, *book['chapters']]:
            path = build.url(book, chapter).lstrip('/') + 'index.html'
            canonical[path] = public_base + path
            sitemap[canonical[path]] = public_base + cover_path if chapter is None and cover_path else None
            if book['slug'] in shareable:
                social[path] = [('og:url', canonical[path]), ('og:image', public_base + image)]
                if chapter:
                    summary = chapter['summary'].strip() if chapter['summaryExclusion'] is None else ''
                    descriptions[path] = summary or book['shelfBlurb'] or f'{book["author"]["penName"]}的作品，可於夜行紙頁閱讀。'

    require(sorted(source_records['index.html'][0].cover_links) == sorted(cover_pages),
            'Static bookshelf must link once to each approved warning cover')
    require(all(path not in preview_text for path in cover_pages), 'Standalone preview links to an external cover page')

    namespace = {'site':'http://www.sitemaps.org/schemas/sitemap/0.9',
                 'image':'http://www.google.com/schemas/sitemap-image/1.1'}
    entries = ET.parse(output / 'sitemap.xml').findall('site:url', namespace)
    actual_sitemap = {entry.findtext('site:loc', namespaces=namespace):
                      entry.findtext('image:image/image:loc', namespaces=namespace) for entry in entries}
    require(len(entries) == len(sitemap) and actual_sitemap == sitemap, 'Sitemap public URLs differ')
    require({p.name for p in output.glob('feeds/*.xml')} == {slug + '.xml' for slug in serials},
            'Generated serial RSS feeds differ')
    for book in serials.values():
        path = build.serial_feed_path(book)
        channel = ET.parse(output / path).find('channel')
        require(channel is not None, 'RSS channel missing: ' + path)
        atom = channel.find('{http://www.w3.org/2005/Atom}link')
        require(atom is not None and atom.attrib == {'href':public_base + path, 'rel':'self', 'type':'application/rss+xml'},
                'RSS self URL differs: ' + path)
        require(channel.findtext('link') == public_base + build.url(book).lstrip('/') + 'index.html',
                'RSS book URL differs: ' + path)
        expected = {public_base + build.url(book, chapter).lstrip('/') + 'index.html':
                    build.serial_entry_guid(book, chapter) for chapter in book['chapters']}
        items = channel.findall('item')
        actual = {item.findtext('link'): item.findtext('guid') for item in items}
        require(len(items) == len(expected) and actual == expected, 'RSS episode URLs or GUIDs differ: ' + path)
        require(all(item.find('guid').get('isPermaLink') == 'false' for item in items), 'RSS GUID must be independent of its URL')

    def read_library(text):
        match = re.search(r'<script id="nightpages-library" type="application/json">(.*?)</script>', text, re.S)
        require(match is not None, 'Reader library metadata missing')
        return {slug: {key: value for key, value in book.items() if key in ('publicURL', 'feedURL')}
                for slug, book in json.loads(match[1]).items()}

    old_home = re.compile(re.escape(build.LEGACY_PUBLIC_BASE + 'index.html') + r'(?=["<]|\\(?:u003c|"))')
    for path, (parser, page) in source_records.items():
        require(parser.canonicals == ([canonical[path]] if path in canonical else []), 'Canonical URL differs: ' + path)
        require(parser.social_urls == social.get(path, []), 'Social URLs differ: ' + path)
        if path in descriptions:
            require(parser.descriptions == parser.social_descriptions == [descriptions[path]],
                    'Chapter search or sharing description differs: ' + path)
        if path not in canonical or path in cover_pages:
            require(not parser.descriptions and not parser.social_descriptions, 'Unexpected public description: ' + path)
        require(parser.rss == rss_links.get(path, []), 'RSS discovery URL differs: ' + path)
        if page and path not in canonical:
            require(parser.robots == ['noindex, nofollow'], 'Non-indexable route lacks noindex, nofollow: ' + path)
        if not page:
            continue
        text = (output / path).read_text(encoding='utf-8')
        if public_base != build.LEGACY_PUBLIC_BASE:
            require(not old_home.search(text), 'Old homepage address remains: ' + path)
        records = re.findall(r'<script type="application/ld\+json">(.*?)</script>', text, re.S)
        if path == 'index.html' and urlsplit(public_base).path == '/':
            expected_site = {'@context': 'https://schema.org', '@type': 'WebSite',
                             'name': data['site']['title'], 'alternateName': 'Night Pages',
                             'url': public_base, 'inLanguage': 'zh-Hant'}
            require(len(records) == 1 and json.loads(records[0]) == expected_site, 'Website name or URL differs')
        elif path in structured:
            require(len(records) == 1, 'Book structured metadata missing or repeated: ' + path)
            book_data = json.loads(records[0])
            require((book_data.get('url'), book_data.get('image')) == structured[path], 'Structured public URLs differ: ' + path)
        else:
            require(not records, 'Unexpected structured book metadata: ' + path)
        slug = path.split('/')[1] if path.startswith('books/') else None
        expected = library_urls if slug is None else {slug: library_urls[slug]} if slug in library_urls else {}
        require(read_library(text) == expected, 'Book card or subscription URLs differ: ' + path)
    require(read_library(preview_text) == library_urls, 'Single-file book card or subscription URLs differ')
    if public_base != build.LEGACY_PUBLIC_BASE:
        require(not old_home.search(preview_text), 'Old homepage address remains in single-file preview')


def verify(root=ROOT,base_path=serve.DEFAULT_BASE_PATH,*,public_base=build.PUBLIC_BASE):
    root=Path(root).resolve();output=root/'dist-release';require((output/'index.html').is_file(),'Build with python build.py --release first')
    public_base=build.normalize_public_base(public_base)
    mount=serve.mount_prefix(base_path)
    verify_site_identity(output, public_base)
    prefixes=('/', mount) if mount != '/' else ('/',)
    check_workflow(root);data=build.load_site_data(root,release=True);pages=build.make_pages(data)
    app=(output/'assets/app.js').read_text(encoding='utf-8')
    preview_text=(root/'preview-release.html').read_text(encoding='utf-8')
    if build.GOATCOUNTER_ENDPOINT:
        analytics=build.release_analytics(root,public_base)
        require(app==analytics+'\n'+build.bundled_asset(root,'app','js'),'Release analytics/runtime source differs')
        require(build.GOATCOUNTER_ENDPOINT not in preview_text,'Standalone preview must not include analytics')
    require('goatcounter' not in (output/'offline.html').read_text(encoding='utf-8'),'Offline fallback must not include analytics')
    expected={route.lstrip('/')+'index.html' for route in pages}
    actual={p.relative_to(output).as_posix() for p in output.glob('books/*/*/index.html')}|{p.relative_to(output).as_posix() for p in output.glob('books/*/index.html')}|{'index.html'}
    require(expected==actual,'Eligible page routes differ from generated files')
    safe=build.projection(data,True);require('私人設計預覽' not in (output/'index.html').read_text(encoding='utf-8'),'Release footer must not say private preview')
    source_records={}
    source_links={}
    ssr_anchors={}
    unlocked_anchors={}
    for path in output.rglob('*.html'):
        text=path.read_text(encoding='utf-8');parser=Links();parser.feed(text);page=record(text)
        name=path.relative_to(output).as_posix()
        ssr_anchors[name]=frozenset(parser.ids)
        links=[(link,False) for link in parser.links]
        if page:
            for frame in ('default','unlocked','prompt'):
                if frame in page:
                    frame_parser=Links();frame_parser.feed(page[frame]['header']+page[frame]['body'])
                    gated_unlocked=frame=='unlocked' and gated_page(page)
                    links.extend((link,gated_unlocked) for link in frame_parser.links)
                    if gated_unlocked:
                        unlocked_anchors[name]=frozenset(frame_parser.ids)
                    parser.links.extend(frame_parser.links)
                    parser.ids.update(frame_parser.ids)
                    for attribute in ('discussion','discussion_icons','follow','follow_icons','copy_controls'):
                        getattr(parser,attribute).extend(getattr(frame_parser,attribute))
                    parser.shelf_images.update(frame_parser.shelf_images)
        else:
            require(not parser.copy_controls,'Share control outside a book or chapter: '+path.name)
        source_records[name]=(parser,page)
        source_links[name]=links
    verify_public_metadata(output, data, public_base, source_records, preview_text)
    covers={name for b in data['books'] for name in build.cover_files(b)}
    require({p.name for p in (output/'assets/covers').iterdir()}==covers,'Missing or extra release cover')
    for name in covers:require((output/'assets/covers'/name).read_bytes()==(root/'src/covers'/name).read_bytes(),'Cover bytes differ')
    discussion_pages=0;discussion_links=0
    for frame in ('default','unlocked'):
        require('discussion-section' not in pages['/'][frame]['body'],'Homepage must not include book discussion')
    expected_follow=list(data['site']['followLinks'].values())
    verify_home_footer((output/'index.html').read_text(encoding='utf-8'), expected_follow)
    verify_home_footer(preview_text, expected_follow)
    for route in pages:
        rendered, page=source_records[route.lstrip('/')+'index.html']
        require(isinstance(page.get('analyticsRestricted'), bool) and page['analyticsRestricted'] == pages[route]['analyticsRestricted'],
                'Analytics privacy policy missing or different: '+route)
        if route != '/':
            require(not rendered.follow and not rendered.follow_icons, 'Follow links on a non-home route: '+route)
        for frame in ('default','unlocked','prompt'):
            if frame not in page:continue
            parser=Links();body=page[frame]['body'];parser.feed(body)
            require(not parser.follow and not parser.follow_icons, 'Follow links outside the site footer')
            if route=='/' or frame=='prompt':
                require(not parser.copy_controls,'Share control on homepage or age prompt: '+route)
            if route=='/' and frame!='prompt':
                sections = ['home-mast','last-read-hero']
                if data['recentUpdates'] and safe['recentUpdates']:
                    if any(book['badge'] == 'hotPick' for book in safe['books']):
                        sections.append('class="hot-pick ')
                    sections.append('home-updates')
                sections.extend(('home-catalog','shelf-colophon'))
                positions = [body.find(section) for section in sections]
                require(all(position >= 0 for position in positions) and positions == sorted(positions), 'Home content order differs')
    for b in data['books']:
        expected_links=list(b['discussionLinks'].values())
        for ch in [None]+b['chapters']:
            route=build.url(b,ch)
            page=source_records[route.lstrip('/')+'index.html'][1]
            restricted = (b['ageRestricted'] or (ch['ageRestricted'] if ch else any(item['ageRestricted'] for item in b['chapters'])))
            require(page['analyticsRestricted'] == restricted, 'Restricted route could send analytics: '+route)
            if ch is None:
                for frame in ('default','unlocked'):require('查看目錄' not in page[frame]['body'],'Book page must omit redundant TOC action')
            for frame in ('default','unlocked'):
                parser=Links();body=page[frame]['body'];parser.feed(body)
                gated=frame=='default' and (b['ageRestricted'] or ch and ch['ageRestricted'])
                require(len(parser.copy_controls)==(0 if gated else 1),'Share control count differs: '+route)
                if not gated:
                    tag,attrs=parser.copy_controls[0]
                    scope,label,previous=('book','本書','offline-controls') if ch is None else (None,'本章','reading-state')
                    require(tag=='button' and attrs.get('type')=='button' and 'tool-btn' in attrs.get('class','').split()
                            and attrs.get('data-copy-scope')==scope and '複製'+label+'固定連結</button>' in body,
                            'Share control differs: '+route)
                    share=body.index('<div class="share-row">')
                    previous_element=re.search(r'class="[^"]*\b'+previous+r'\b[^"]*"',body)
                    require(previous_element and previous_element.start()<share and (not expected_links or share<body.index('<section class="discussion-section"')),
                            'Share control order differs: '+route)
                expected=[] if gated else expected_links
                require([link['href'] for link in parser.discussion]==expected,'Discussion mapping or age gate differs: '+route)
                require(len(parser.discussion_icons)==len(expected),'Discussion icon count differs')
                for link in parser.discussion:
                    require(link.get('target')=='_blank' and set(link.get('rel','').split())=={'noopener','noreferrer'},'Unsafe discussion navigation')
                for icon in parser.discussion_icons:
                    require(icon.get('aria-hidden')=='true' and icon.get('focusable')=='false','Decorative discussion icon must not receive focus')
            if 'prompt' in page:require('discussion-section' not in page['prompt']['body'],'Age prompt exposes discussion')
            if expected_links:discussion_pages+=1;discussion_links+=len(expected_links)
    for b in data['books']:
        if b['ageRestricted']:
            require('restricted-book-teaser' in pages['/']['default']['body'],'Restricted book discovery card missing')
            for ch in b['chapters']:
                page=source_records[build.url(b,ch).lstrip('/')+'index.html'][1]
                require('age-gate' in page['default']['body'] and 'reader-body' not in page['default']['body'],'Restricted SSR must be gated')
                require('reader-body' in page['unlocked']['body'],'Confirmed reader missing')
    manifest=json.loads((output/'manifest.webmanifest').read_text(encoding='utf-8'))
    config=json.loads(re.search(r'const CONFIG=(.*?);\n',(output/'sw.js').read_text(encoding='utf-8'))[1])
    require(config['mode']=='release','Worker must use release namespace')
    initial_core={
        'index.html','offline.html','assets/style.css','assets/reader.css','assets/app.js','assets/library.js','assets/reader-speech.js',
        'assets/reader-preferences.js','assets/reading-state.js','assets/offline-client.js',
    }
    home_parser=Links();home_parser.feed((output/'index.html').read_text(encoding='utf-8'))
    known_shelf=home_parser.shelf_images|{
        'manifest.webmanifest','icons/icon-180.png','icons/icon-192.png','assets/masthead.webp','assets/window-mobile.webp',
    }
    require(set(config['core'])==initial_core and len(config['core'])==len(initial_core),'Worker shared reader files differ')
    require(set(config['shelf'])==known_shelf and len(config['shelf'])==len(known_shelf),'Worker initial shelf assets differ from the public homepage')
    require((initial_core|known_shelf)<=config['digests'].keys(),'Worker initial files must be version verified')
    require('assets/window.webp' in config['digests'] and 'assets/window.webp' not in config['shelf'], 'Wide artwork must be available on demand')
    require('assets/window-wide.webp' in config['digests'] and 'assets/window-wide.webp' not in config['shelf'], 'Responsive wide image should be available on demand')
    require(gzip.decompress((output/config['packedHome']).read_bytes())==(output/'index.html').read_bytes(), 'Packed offline homepage differs from the navigation')
    packed_runtime=json.loads(gzip.decompress((output/config['packedRuntime']).read_bytes()))
    require(set(packed_runtime)=={name for name in initial_core if name.startswith('assets/')}, 'Packed runtime must contain the shared assets only')
    for name,value in packed_runtime.items():
        require(value.encode('utf-8')==(output/name).read_bytes(), 'Packed runtime asset differs: '+name)
    public_tocs={build.url(book).lstrip('/')+'index.html' for book in data['books']
                 if not book['ageRestricted'] and not any(ch['ageRestricted'] for ch in book['chapters'])}
    require(set(config['packedTocs'])==public_tocs, 'Only fully public TOCs may be packed')
    for toc, archive in config['packedTocs'].items():
        require(gzip.decompress((output/archive).read_bytes())==(output/toc).read_bytes(), 'Packed TOC differs: '+toc)
    for name,digest in config['digests'].items():
        require(not name.startswith('/') and '..' not in Path(name).parts,'Unsafe worker resource')
        require((output/name).is_file() and hashlib.sha256((output/name).read_bytes()).hexdigest()==digest,'Worker digest mismatch: '+name)
    for b in data['books']:
        expected_book={'books/'+b['slug']+'/index.html'}|{'books/'+b['slug']+'/'+ch['slug']+'/index.html' for ch in b['chapters']}|{'assets/covers/'+name for name in build.cover_files(b)}
        vignette='assets/vignettes/'+b['slug']+'.webp'
        if (output/vignette).is_file():expected_book.add(vignette)
        qr_script='assets/library.qrcode.js'
        if (output/qr_script).is_file() and build.library_eligible(b) and b.get('coverImage') and b['shelfBlurb']:
            expected_book.update((qr_script, 'assets/masthead.webp'))
        require(set(config['books'][b['slug']])==expected_book and expected_book<=config['digests'].keys(),'Worker book list differs from eligible chapters or assets')
    require(set(config['books'])=={book['slug'] for book in data['books']},'Unexpected work in the worker books list')
    css='\n'.join((output/'assets'/name).read_text(encoding='utf-8') for name in ('style.css','reader.css'))
    css_urls=re.finditer(r'''url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'\"]*))\s*\)''',css,re.I)
    css_links=[]
    sun_mask=("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' "
              "stroke='#000' stroke-width='1.55' stroke-linecap='round'><circle cx='12' cy='12' r='4.2'/>"
              "<path d='M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5'/></svg>")
    for match in css_urls:
        link=next(value for value in match.groups() if value is not None).strip()
        if unquote(link)==sun_mask and re.search(r'[;{]\s*mask\s*:\s*$',css[max(0,match.start()-35):match.start()]):
            continue
        require(not urlsplit(link).scheme,'Styles must use local covers')
        css_links.append(link)
    checked=0
    targets={}
    for prefix in prefixes:
        origin='http://localhost'+prefix
        def local_url(value,current,source_unlocked=False):
            resolved=urlsplit(urljoin(current,value))
            if resolved.scheme in ('data','mailto'):return None
            if resolved.netloc!='localhost':return None # Authored external navigation is not fetched.
            require(resolved.path.startswith(prefix),'Link escaped project prefix: '+value)
            relative=unquote(resolved.path[len(prefix):]);candidate=output/relative
            if resolved.path.endswith('/'):candidate=candidate/'index.html'
            if candidate not in targets:
                require(candidate.resolve().is_relative_to(output) and candidate.is_file(),'Missing local target: '+value)
                targets[candidate]=candidate.relative_to(output).as_posix()
            if resolved.fragment:
                name=targets[candidate]
                if name not in ssr_anchors:
                    target=Links();target.feed(candidate.read_text(encoding='utf-8'))
                    ssr_anchors[name]=frozenset(target.ids)
                ids=ssr_anchors[name]
                allowed=resolved.fragment in ids or (source_unlocked and 'age-heading' in ids and resolved.fragment in unlocked_anchors.get(name, ()))
                require(allowed,'Missing section anchor: '+resolved.geturl())
            return resolved
        for name,links in source_links.items():
            for link,source_unlocked in links:local_url(link,origin+name,source_unlocked);checked+=1
        for link in css_links:
            local_url(link,origin+'assets/style.css')
        manifest_url=origin+'manifest.webmanifest'
        for key in ('id','scope','start_url'):
            target=urlsplit(urljoin(manifest_url,manifest[key]));require(target.path.startswith(prefix),'Manifest escaped scope')
        require(urlsplit(urljoin(manifest_url,manifest['scope'])).path==prefix,'Manifest scope must match project prefix')
        for icon in manifest['icons']:local_url(icon['src'],manifest_url)
        script_url=origin+'assets/offline-client.js';script_base=urljoin(script_url,'../');require(script_base==origin,'Offline worker base mismatch')
        require(urljoin(script_base,'sw.js')==origin+'sw.js','Worker escaped project prefix')
        for path in config['digests']:local_url(path,script_base)
        for path in config['digests']:
            if path.endswith('/index.html'):require(urljoin(origin,path[:-10]).endswith('/'),'Directory canonicalization mismatch')
    # Real loopback checks for exact production prefix, deep URLs and MIME. No remote network.
    handler=serve.make_handler(output,root/'preview-release.html',base_path)
    class Quiet(handler):
        def log_message(self,*args):pass
    server=ThreadingHTTPServer(('127.0.0.1',0),Quiet);thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start();http_checks=0
    conn=http.client.HTTPConnection('127.0.0.1',server.server_port)
    try:
        page_routes={''}
        for book in data['books']:
            page_routes.update(build.url(book,ch).lstrip('/')+'index.html' for ch in [None,*book['chapters']])
            page_routes.add(build.url(book,book['firstChapter']).lstrip('/'))
            if build.public_cover(book):
                page_routes.add(build.url(book).lstrip('/')+'cover.html')
        assets=[('manifest.webmanifest','application/manifest+json'),('assets/app.js','application/javascript'),
                ('assets/library.js','application/javascript'),('assets/reader.css','text/css'),
                ('sw.js','application/javascript'),('sitemap.xml','application/xml')]
        assets.extend(('assets/covers/'+name,build.cover_mime(name)) for name in covers)
        assets.extend((path.relative_to(output).as_posix(),'application/rss+xml') for path in output.glob('feeds/*.xml'))
        if public_base == build.HK_BASE:
            assets.extend([('robots.txt','text/plain'),(build.HK_INDEXNOW_KEY+'.txt','text/plain')])
        for prefix in prefixes:
            for filename in ('data/authors.json','../data/authors.json','%2e%2e/data/authors.json'):
                path=prefix+filename
                conn.request('GET',path);res=conn.getresponse();require(res.status==404,'Private path accessible: '+path);res.read();http_checks+=1
            for filename,mime in [(route,'text/html') for route in sorted(page_routes)]+assets:
                path=prefix+filename
                conn.request('GET',path);res=conn.getresponse()
                require(res.status==200 and res.getheader('Content-Type','').split(';')[0]==mime,'HTTP status or MIME mismatch: '+path)
                res.read();http_checks+=1
    finally:conn.close();server.shutdown();server.server_close();thread.join()
    return dict(books=len(data['books']),chapters=sum(b['chapterCount'] for b in data['books']),ordinaryReadableBooks=len(safe['books']),ordinaryReadableChapters=sum(b['chapterCount'] for b in safe['books']),covers=len(covers),discussionPages=discussion_pages,discussionLinks=discussion_links,linksChecked=checked,httpChecks=http_checks,basePath=mount,publicBase=public_base)
if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',type=Path,default=ROOT)
    parser.add_argument('--base-path',default=serve.DEFAULT_BASE_PATH,help='Local mount path (default: %(default)s)')
    parser.add_argument('--public-base',default=build.PUBLIC_BASE,help='Expected HTTPS base (default: %(default)s)')
    args=parser.parse_args()
    try:result=verify(args.root,args.base_path,public_base=args.public_base)
    except (ValueError,OSError,KeyError,ET.ParseError) as error:parser.exit(1,'Release verification failed: '+str(error)+'\n')
    print('Release verified: '+json.dumps(result,ensure_ascii=False))
