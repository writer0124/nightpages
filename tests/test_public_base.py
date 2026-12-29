import unittest

import build
import serve


class PublicBaseTests(unittest.TestCase):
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
        legacy_url = build.PUBLIC_BASE + 'index.html'
        source = (f'<p><a href="{legacy_url}">writer0124.github.io...</a></p>'
                  f'<p>{legacy_url}</p><a href="{legacy_url}#anchor">其他連結</a>')
        self.assertEqual(build.convert_public_home_references(source, build.PUBLIC_BASE), source)
        fragment = build.convert_public_home_references(source, 'https://nightpages.hk/')
        self.assertIn('<p>https://nightpages.hk/</p>', fragment)
        self.assertIn(f'<a href="{legacy_url}#anchor">其他連結</a>', fragment)
        route = '/books/a-lifetime-away/example/'
        self.assertIn('<a href="../../../index.html">nightpages.hk</a>', build.convert_links(fragment, route))
        self.assertIn('<a href="#/">nightpages.hk</a>', build.convert_links(fragment, route, single=True))

    def test_preview_mounts_have_one_trailing_slash(self):
        self.assertEqual(serve.mount_prefix('/'), '/')
        self.assertEqual(serve.mount_prefix('/nightpages/'), '/nightpages/')
