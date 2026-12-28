#!/usr/bin/env python3
"""Portable stdlib release checks: eligible routes, safe gate, assets and project subpaths."""
import argparse,hashlib,http.client,json,posixpath,re,sys,threading
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin,urlsplit,unquote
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
    def __init__(self):super().__init__();self.links=[];self.ids=set();self.toc=False;self.discussion=[];self.discussion_icons=[];self.follow=[];self.follow_icons=[];self.copy_controls=[]
    def handle_starttag(self,tag,attrs):
        attrs=dict(attrs)
        if tag=='base':return
        if tag=='a' and attrs.get('class')=='discussion-link':self.discussion.append(attrs)
        if tag=='svg' and attrs.get('class')=='discussion-icon':self.discussion_icons.append(attrs)
        if tag=='a' and attrs.get('class')=='follow-link':self.follow.append(attrs)
        if tag=='svg' and attrs.get('class')=='follow-icon':self.follow_icons.append(attrs)
        if attrs.get('data-action')=='copy-link':self.copy_controls.append((tag,attrs))
        if tag=='select':self.toc=attrs.get('id')=='toc-select'
        if attrs.get('id'):self.ids.add(attrs['id'])
        for key in ('href','src'):
            if attrs.get(key):self.links.append(attrs[key])
        if tag=='option' and self.toc and attrs.get('value'):self.links.append(attrs['value'])
    def handle_endtag(self,tag):
        if tag=='select':self.toc=False

def record(text):
    match=re.search(r'<script id="paper-page" type="application/json">(.*?)</script>',text,re.S)
    return json.loads(match[1]) if match else None

def verify(root=ROOT,base_path='nightpages'):
    root=Path(root).resolve();output=root/'dist-release';require((output/'index.html').is_file(),'Build with python build.py --release first')
    check_workflow(root);data=build.load_site_data(root,release=True);pages=build.make_pages(data)
    app=(output/'assets/app.js').read_text(encoding='utf-8')
    if build.GOATCOUNTER_ENDPOINT:
        analytics=(root/'src/assets/goatcounter.js').read_text(encoding='utf-8').replace('__GOATCOUNTER_ENDPOINT__',json.dumps(build.GOATCOUNTER_ENDPOINT))
        require(app==analytics+'\n'+(root/'src/assets/app.js').read_text(encoding='utf-8'),'Release analytics/runtime source differs')
        require(build.GOATCOUNTER_ENDPOINT not in (root/'preview-release.html').read_text(encoding='utf-8'),'Standalone preview must not include analytics')
    require('goatcounter' not in (output/'offline.html').read_text(encoding='utf-8'),'Offline fallback must not include analytics')
    expected={route.lstrip('/')+'index.html' for route in pages}
    actual={p.relative_to(output).as_posix() for p in output.glob('books/*/*/index.html')}|{p.relative_to(output).as_posix() for p in output.glob('books/*/index.html')}|{'index.html'}
    require(expected==actual,'Eligible page routes differ from generated files')
    safe=build.projection(data,True);require('私人設計預覽' not in (output/'index.html').read_text(encoding='utf-8'),'Release footer must not say private preview')
    source_records={}
    for path in output.rglob('*.html'):
        text=path.read_text(encoding='utf-8');parser=Links();parser.feed(text);page=record(text)
        if page:
            for frame in ('default','unlocked','prompt'):
                if frame in page:parser.feed(page[frame]['header']+page[frame]['body'])
        else:
            require(not parser.copy_controls,'Share control outside a book or chapter: '+path.name)
        source_records[path.relative_to(output).as_posix()]=(parser,page)
    covers={name for b in data['books'] for name in build.cover_files(b)}
    require({p.name for p in (output/'assets/covers').iterdir()}==covers,'Missing or extra release cover')
    for name in covers:require((output/'assets/covers'/name).read_bytes()==(root/'src/covers'/name).read_bytes(),'Cover bytes differ')
    discussion_pages=0;discussion_links=0
    for frame in ('default','unlocked'):
        require('discussion-section' not in pages['/'][frame]['body'],'Homepage must not include book discussion')
    expected_follow=list(data['site']['followLinks'].values())
    for route in pages:
        page=source_records[route.lstrip('/')+'index.html'][1]
        for frame in ('default','unlocked','prompt'):
            if frame not in page:continue
            parser=Links();body=page[frame]['body'];parser.feed(body)
            expected=expected_follow if route=='/' and frame!='prompt' else []
            require([link['href'] for link in parser.follow]==expected,'Homepage follow links differ or appear elsewhere')
            if route=='/' or frame=='prompt':
                require(not parser.copy_controls,'Share control on homepage or age prompt: '+route)
            require(len(parser.follow_icons)==len(expected),'Follow icon count differs')
            for link in parser.follow:require(link.get('target')=='_blank' and set(link.get('rel','').split())=={'noopener','noreferrer'},'Unsafe follow link')
            for icon in parser.follow_icons:require(icon.get('aria-hidden')=='true' and icon.get('focusable')=='false','Follow icon must be decorative')
            if route=='/' and frame!='prompt' and data['books']:
                require(body.index('home-updates')<body.index('home-mast')<body.index('home-catalog'),'Home content order differs')
                if expected:require(body.index('follow-section')>body.index('home-catalog'),'Follow section must finish homepage')
    for b in data['books']:
        expected_links=list(b['discussionLinks'].values())
        for ch in [None]+b['chapters']:
            route=build.url(b,ch)
            page=source_records[route.lstrip('/')+'index.html'][1]
            if ch is None:
                for frame in ('default','unlocked'):require('查看目錄' not in page[frame]['body'],'Book page must omit redundant TOC action')
            for frame in ('default','unlocked'):
                parser=Links();body=page[frame]['body'];parser.feed(body)
                gated=frame=='default' and (b['ageRestricted'] or ch and ch['ageRestricted'])
                require(len(parser.copy_controls)==(0 if gated else 1),'Share control count differs: '+route)
                if not gated:
                    tag,attrs=parser.copy_controls[0]
                    scope,label,previous=('book','本書','offline-controls') if ch is None else (None,'本章','reading-state')
                    require(tag=='button' and attrs.get('type')=='button' and attrs.get('class')=='tool-btn'
                            and attrs.get('data-copy-scope')==scope and '複製'+label+'固定連結</button>' in body,
                            'Share control differs: '+route)
                    share=body.index('<div class="share-row">')
                    require(body.index('class="'+previous+'"')<share and (not expected_links or share<body.index('<section class="discussion-section"')),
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
    for name,digest in config['digests'].items():
        require(not name.startswith('/') and '..' not in Path(name).parts,'Unsafe worker resource')
        require((output/name).is_file() and hashlib.sha256((output/name).read_bytes()).hexdigest()==digest,'Worker digest mismatch: '+name)
    for b in data['books']:
        expected_book={'books/'+b['slug']+'/index.html'}|{'books/'+b['slug']+'/'+ch['slug']+'/index.html' for ch in b['chapters']}|{'assets/covers/'+name for name in build.cover_files(b)}
        require(set(config['books'][b['slug']])==expected_book,'Worker book list differs from eligible chapters')
    css=(output/'assets/style.css').read_text(encoding='utf-8');css_links=re.findall(r'url\([\"\']?([^\"\')]+)',css)
    checked=0
    for prefix in ('/','/'+base_path.strip('/')+'/'):
        origin='http://localhost'+prefix
        def local_url(value,current):
            resolved=urlsplit(urljoin(current,value))
            if resolved.scheme in ('data','mailto'):return None
            if resolved.netloc!='localhost':return None # Authored external navigation is not fetched.
            require(resolved.path.startswith(prefix),'Link escaped project prefix: '+value)
            relative=unquote(resolved.path[len(prefix):]);candidate=output/relative
            if resolved.path.endswith('/'):candidate=candidate/'index.html'
            require(candidate.resolve().is_relative_to(output) and candidate.is_file(),'Missing local target: '+value)
            if resolved.fragment:
                target=Links();target.feed(candidate.read_text(encoding='utf-8'));require(resolved.fragment in target.ids,'Missing section anchor')
            return resolved
        for name,(parser,_) in source_records.items():
            for link in parser.links:local_url(link,origin+name);checked+=1
        for link in css_links:
            require(not urlsplit(link).scheme,'Styles must use local covers');local_url(link,origin+'assets/style.css')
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
    try:
        conn=http.client.HTTPConnection('127.0.0.1',server.server_port)
        requests={'/':200,'/'+base_path+'/':200,'/'+base_path+'/data/authors.json':404,'/'+base_path+'/../data/authors.json':404}
        for b in data['books']:
            for ch in b['chapters']:
                route=build.url(b,ch)
                requests['/'+base_path+route+'index.html']=200
            requests['/'+base_path+build.url(b,b['firstChapter'])]=200
        for path,status in requests.items():
            conn.request('GET',path);res=conn.getresponse();require(res.status==status,'HTTP status mismatch: '+path);res.read();http_checks+=1
        for filename,mime in [('manifest.webmanifest','application/manifest+json'),('assets/app.js','application/javascript')]+[('assets/covers/'+name,build.cover_mime(name)) for name in covers]:
            conn.request('GET','/'+base_path+'/'+filename);res=conn.getresponse();require(res.status==200 and res.getheader('Content-Type','').split(';')[0]==mime,'Asset MIME mismatch');res.read();http_checks+=1
    finally:server.shutdown();server.server_close();thread.join()
    return dict(books=len(data['books']),chapters=sum(b['chapterCount'] for b in data['books']),ordinaryReadableBooks=len(safe['books']),ordinaryReadableChapters=sum(b['chapterCount'] for b in safe['books']),covers=len(covers),discussionPages=discussion_pages,discussionLinks=discussion_links,linksChecked=checked,httpChecks=http_checks,basePath='/'+base_path+'/')
if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--root',type=Path,default=ROOT);parser.add_argument('--base-path',default='nightpages');args=parser.parse_args()
    try:result=verify(args.root,args.base_path)
    except (ValueError,OSError,KeyError) as error:parser.exit(1,'Release verification failed: '+str(error)+'\n')
    print('Release verified: '+json.dumps(result,ensure_ascii=False))
