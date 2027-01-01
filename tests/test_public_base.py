import json
import re
import tempfile
import unittest
from pathlib import Path

import build
import serve
from tools import verify_release


class PublicBaseTests(unittest.TestCase):
    def test_site_name_is_scoped_to_the_root_and_escapes_script_text(self):
        site = {'title': 'Test </script>', 'subtitle': 'Sample'}
        for base in [build.HK_BASE, 'https://example.test/', build.LEGACY_PUBLIC_BASE]:
            with self.subTest(base=base):
                outputs = {'index.html': '<head></head>'}
                build.add_search_metadata(outputs, {'site': site, 'books': []}, base)
                records = re.findall(r'<script type="application/ld\+json">(.*?)</script>', outputs['index.html'])
                if base == build.LEGACY_PUBLIC_BASE:
                    self.assertEqual(records, [])
                else:
                    self.assertEqual([json.loads(record) for record in records], [
                        {'@type': 'WebSite', '@context': 'https://schema.org', 'name': site['title'],
                         'alternateName': 'Night Pages', 'url': base, 'inLanguage': 'zh-Hant'}])

    def test_public_chapter_descriptions_respect_summary_exclusions_and_age_gate(self):
        summary = 'Test & "quotes" <tag> </head>'
        cases = [('ok', None, summary), ('intro', 'prologue', 'Excluded'),
                 ('short', 'standalone-short', 'Excluded'), ('missing', 'empty', ''),
                 ('excerpt', 'body-excerpt', 'Excluded')]
        chapters = [dict(slug=slug, summaryExclusion=reason, summary=value, chapterNumber=n,
                         updatedAt='2026-01-01', updatedTimestamp=n, volume='', order=n,
                         ageRestricted=False, isDemo=False, privatePreview=False)
                    for n, (slug, reason, value) in enumerate(cases, 1)]
        book = dict(slug='public', title='Test', author={'penName': 'Author'}, chapterUnit='章',
                    ageRestricted=False, isDemo=False, chapters=chapters, shelfBlurb='Book & blurb',
                    synopsis='Synopsis')
        restricted = dict(book, slug='restricted', ageRestricted=True,
                          chapters=[dict(chapters[0], ageRestricted=True, summary='Private')])
        data = {'site': {'title': 'Test', 'subtitle': 'Sample'}, 'books': [book, restricted]}
        outputs = {'index.html': '<head></head>'}
        for entry in data['books']:
            for ch in [None, *entry['chapters']]:
                outputs[build.url(entry, ch).lstrip('/') + 'index.html'] = '<head></head>'
        build.add_search_metadata(outputs, data, build.PUBLIC_BASE)
        for slug, reason, value in cases:
            with self.subTest(slug=slug):
                parser = verify_release.Links()
                parser.feed(outputs[f'books/public/{slug}/index.html'])
                expected = value if reason is None else book['shelfBlurb']
                self.assertEqual(parser.descriptions, [expected])
                self.assertEqual(parser.social_descriptions, [expected])
        for path in ['books/restricted/index.html', 'books/restricted/ok/index.html']:
            parser = verify_release.Links()
            parser.feed(outputs[path])
            self.assertEqual(parser.robots, ['noindex, nofollow'])
            self.assertFalse(parser.descriptions or parser.social_descriptions or parser.social_urls)
            self.assertNotIn('Private', outputs[path])
            self.assertNotIn(path, outputs['sitemap.xml'])

    def test_warning_cover_is_linked_only_in_a_multi_page_release(self):
        slug, filename = next(iter(build.PUBLIC_RESTRICTED_COVERS.items()))
        teaser = dict(slug=slug, title='Test', penName='Author', coverImage=filename,
                      ageRestricted=True, coverAlt='Warning')
        fragment = build.restricted_shelf_teaser(teaser)
        book = f'books/{slug}/'
        for release, single in [(True, False), (False, False), (True, True), (False, True)]:
            with self.subTest(release=release, single=single):
                parser = verify_release.Links()
                parser.feed(build.convert_links(fragment, '/', single, release=release))
                linked = release and not single
                self.assertEqual(parser.cover_links, [book + 'cover.html'] if linked else [])
                gate = '#/' + book if single else book + 'index.html'
                self.assertEqual(parser.links.count(gate), 2 if linked else 3)
        self.assertNotIn('cover.html', build.restricted_shelf_teaser(dict(teaser, coverImage=None)))

    def test_production_defaults_use_the_project_path_for_sharing_and_subscriptions(self):
        self.assertEqual(build.PUBLIC_BASE, 'https://writer0124.github.io/nightpages/')
        self.assertEqual(serve.DEFAULT_BASE_PATH, '/nightpages/')
        book = dict(slug='sample', title='Test', author={'penName': 'Author'}, category='連載',
                    status='已收錄', chapterUnit='章', ageRestricted=False, isDemo=False,
                    chapters=[], coverImage='sample.webp', shelfBlurb='Blurb')
        links = build.library_books({'books': [book]}, {})['sample']
        self.assertEqual(links['publicURL'], 'https://writer0124.github.io/nightpages/books/sample/index.html')
        self.assertEqual(links['feedURL'], 'https://writer0124.github.io/nightpages/feeds/sample.xml')

    def test_search_files_match_only_their_own_site(self):
        data = {'site': {'title': 'Test', 'subtitle': 'Sample'}, 'books': []}
        for base, proof in [(build.HK_BASE, build.HK_GOOGLE_VERIFICATION),
                            (build.LEGACY_PUBLIC_BASE, build.LEGACY_GOOGLE_VERIFICATION),
                            ('https://example.test/project/', None)]:
            with self.subTest(base=base):
                outputs = {'index.html': '<head></head>'}
                build.add_search_metadata(outputs, data, base)
                head = outputs['index.html']
                self.assertIn(f'rel="canonical" href="{base}"', head)
                self.assertIn(f'<loc>{base}</loc>', outputs['sitemap.xml'])
                self.assertEqual(head.count('name="google-site-verification"'), int(proof is not None))
                if proof:
                    self.assertIn(f'name="google-site-verification" content="{proof}"', head)
                key = build.HK_INDEXNOW_KEY
                if base == 'https://nightpages.hk/':
                    self.assertIn('Sitemap: https://nightpages.hk/sitemap.xml', outputs['robots.txt'].splitlines())
                    self.assertEqual(outputs[key + '.txt'], key)
                else:
                    self.assertNotIn('robots.txt', outputs)
                    self.assertNotIn(key + '.txt', outputs)

    def test_default_verifier_identifies_an_old_build_before_checking_assets(self):
        with tempfile.TemporaryDirectory() as root:
            output = Path(root) / 'dist-release'
            output.mkdir()
            (output / 'index.html').write_text(
                '<head><link rel="canonical" href="https://nightpages.hk/"></head>',
                encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'Rebuild with python build.py --release --public-base https://writer0124.github.io/nightpages/'):
                verify_release.verify(root)

    def test_mixed_site_verification_is_rejected(self):
        with tempfile.TemporaryDirectory() as root:
            output = Path(root)
            (output / 'index.html').write_text(
                '<head><link rel="canonical" href="https://nightpages.hk/">'
                f'<meta name="google-site-verification" content="{build.LEGACY_GOOGLE_VERIFICATION}"></head>',
                encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'Google verification'):
                verify_release.verify_site_identity(output, build.HK_BASE)

    def test_normalizes_host_and_scope(self):
        self.assertEqual(build.normalize_public_base('HTTPS://NIGHTPAGES.HK'), 'https://nightpages.hk/')
        host = '夜行紙頁.香港'.encode('idna').decode('ascii')
        self.assertEqual(build.normalize_public_base('https://夜行紙頁.香港'), f'https://{host}/')
        self.assertEqual(build.normalize_public_base('https://example.test:443/project'), 'https://example.test/project/')

    def test_rejects_ambiguous_or_unsafe_urls(self):
        for value in ('http://example.test/', 'https://', 'https://user:password@example.test/',
                      'https://example.test/path?', 'https://example.test/#', 'https://example.test/%2f',
                      'https://example.test/a/../b', 'https://example.test/a//b', 'https://example.test/\n',
                      'https://example.test/a\\b', 'https://[v1.example]/', 'https://127.0.0.1/'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                build.normalize_public_base(value)

    def test_authored_home_reference_keeps_local_navigation(self):
        legacy_url = 'https://writer0124.github.io/nightpages/index.html'
        source = (f'<p><a href="{legacy_url}">writer0124.github.io...</a></p>'
                  f'<p>{legacy_url}</p><a href="{legacy_url}#anchor">其他連結</a>')
        self.assertEqual(build.convert_public_home_references(source, build.LEGACY_PUBLIC_BASE), source)
        fragment = build.convert_public_home_references(source, build.HK_BASE)
        self.assertEqual(build.convert_public_home_references(fragment, build.HK_BASE), fragment)
        self.assertIn('<p>https://nightpages.hk/</p>', fragment)
        self.assertIn(f'<a href="{legacy_url}#anchor">其他連結</a>', fragment)
        route = '/books/a-lifetime-away/example/'
        self.assertIn('<a href="../../../index.html">nightpages.hk</a>', build.convert_links(fragment, route))
        self.assertIn('<a href="#/">nightpages.hk</a>', build.convert_links(fragment, route, single=True))

    def test_preview_mounts_have_one_trailing_slash(self):
        self.assertEqual(serve.mount_prefix('/'), '/')
        self.assertEqual(serve.mount_prefix('/nightpages/'), '/nightpages/')
