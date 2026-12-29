import contextlib
import io
import unittest

import build
from tools.update_book import merge_metadata


def book(slug, **meta):
    return dict(slug=slug, ageRestricted=False, isDemo=False,
                chapters=[dict(ageRestricted=False, isDemo=False, privatePreview=False)],
                **build.editorial_fields(meta, slug))


def badges(books, **settings):
    build.assign_recommendations(books, build.recommendation_config(settings))
    return [b['badge'] for b in books]


class RecommendationTests(unittest.TestCase):
    def test_duplicate_selections_and_priority(self):
        books = [book('z', featured=True), book('a', featured=True, editorPick=True),
                 book('b', editorPick=True)]
        with contextlib.redirect_stderr(io.StringIO()) as warnings:
            self.assertEqual(badges(books), ['', 'hotPick', ''])
        self.assertIn('featured', warnings.getvalue())
        self.assertIn('editorPick', warnings.getvalue())
        self.assertEqual([b['slug'] for b in books], ['z', 'a', 'b'])

    def test_manual_over_new_and_disabled(self):
        new = dict(newEligible=True, firstPublishedAt='2026-12-24')
        books = [book('h', featured=True, **new), book('e', editorPick=True, **new)]
        self.assertEqual(badges(books), ['hotPick', 'editorPick'])
        self.assertEqual(badges(books, hotPick={'enabled': False}), ['newRelease', 'editorPick'])
        self.assertEqual(badges(books, editorPick={'enabled': False}), ['hotPick', 'newRelease'])
        self.assertEqual(badges(books, enabled=False), ['', ''])
        books[0]['featured'] = False
        self.assertEqual(badges(books), ['newRelease', 'editorPick'])

    def test_invalid_settings_most_read_and_archives(self):
        with contextlib.redirect_stderr(io.StringIO()) as warnings:
            config = build.recommendation_config(dict(mostRead={'enabled': True},
                newRelease={'maxBooks': 3}, hotPick={'maxBooks': 2}))
            self.assertEqual(config['mostRead'], 0)
            self.assertEqual(config['hotPick'], 0)
            self.assertEqual(config['newRelease'], 0)
            self.assertEqual(badges([book('archive', firstPublishedAt='2026-12-24'),
                                    book('wrong', newEligible='true', featured=1)]), ['', ''])
        self.assertIn('mostRead', warnings.getvalue())

    def test_missing_and_invalid_dates(self):
        with contextlib.redirect_stderr(io.StringIO()) as warnings:
            for date in (None, '2026-02-29', '2026-1-1', '20261224', 123, '2026-12-24T00:00Z'):
                self.assertEqual(badges([book('test', newEligible=True, firstPublishedAt=date)]), [''])
            self.assertEqual(badges([book('missing', newEligible=True)]), [''])
        self.assertIn('firstPublishedAt', warnings.getvalue())

    def test_exclusions(self):
        for field in ('featured', 'editorPick', 'newEligible'):
            for key in ('ageRestricted', 'isDemo', 'privatePreview'):
                b = book('test', **{field: True}, firstPublishedAt='2026-12-24')
                b['chapters'][0][key] = True
                self.assertEqual(badges([b]), [''])
                if key != 'privatePreview':
                    b['chapters'][0][key] = False
                    b[key] = True
                    self.assertEqual(badges([b]), [''])
        for overrides in (dict(published=False), dict(privatePreview=True), dict(status='draft')):
            self.assertFalse(build.eligible({'published': True, **overrides}))

    def test_rebuild_and_chapter_update(self):
        old = dict(slug='test', firstPublishedAt='2026-12-24', newEligible=True, featured=True,
                   featuredTheme='cool-blue', editorPick=False, shelfBlurb='原文')
        update = dict(slug='test', firstPublishedAt='2027-01-15', newEligible=False,
                      featured=False, editorPick=True, synopsis='new count')
        self.assertEqual(merge_metadata(old, update), dict(old, synopsis='new count'))
        self.assertNotIn('newEligible', merge_metadata({'slug': 'test'}, update))
        with self.assertRaises(ValueError):
            merge_metadata(old, {'slug': 'other'})

    def test_home_sync_and_order(self):
        data = build.load_site_data(release=True)
        before = [b['slug'] for b in data['books']]
        for b in data['books']:
            b['featured'] = False
        public = build.projection(data, True)['books']
        if not public:
            self.skipTest('No books')
        slug = public[-1]['slug']
        for b in data['books']:
            b['featured'] = b['slug'] == slug
            b['editorPick'] = False
        badges(data['books'])
        self.assertEqual([b['slug'] for b in build.projection(data)['books']], before)
        for source in (data, build.projection(data, True)):
            body = build.home(source)
            self.assertEqual(body.count('class="hot-pick '), 1)
            self.assertEqual(body.count('class="book-badge hotPick"'), 1)
            card = next(card for card in body.split('</article>') if f'data-book="{slug}" data-shelf-tags=' in card)
            self.assertIn(f'class="shelf-cover" href="/books/{slug}/"', card)
            self.assertLess(card.index('class="book-info"'), card.index('class="book-badge hotPick"'))
            hero = body.split('<section class="hot-pick ', 1)[1].split('</section>', 1)[0]
            self.assertIn('class="pick-art pick-art--live"', hero)
            self.assertIn(f'href="/books/{slug}/"', hero)
            self.assertNotIn('/assets/covers/', hero)
            self.assertEqual(body.count(f'class="shelf-cover" href="/books/{slug}/"'), 1)
            self.assertNotIn('book-badge mostRead', body)
        badges(data['books'], enabled=False)
        body = build.home(data)
        self.assertNotIn('class="hot-pick ', body)
        self.assertNotIn('class="book-badge ', body)


if __name__ == '__main__':
    unittest.main()
