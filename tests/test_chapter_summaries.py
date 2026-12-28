import re
import unittest

import build


def exclusion(summary, *, title='回到原點', label='第 2 章', body='', category='長篇', count=1):
    chapter = dict(title=title, chapterLabel=label, summary=summary,
                   bodyHtml=build.md_to_html(body, title))
    book = dict(category=category, chapters=[chapter] * count)
    return build.summary_exclusion(book, chapter)


class SummaryEligibilityTests(unittest.TestCase):
    def test_structural_exclusions(self):
        self.assertEqual(exclusion('離開以後。', label='序幕'), 'prologue')
        self.assertEqual(exclusion('離開以後。', title='《作品》序章：黑房'), 'prologue')
        self.assertIsNone(exclusion('離開以後。', title='《作品》序幕第2章　黑房'))
        self.assertIsNone(exclusion('離開以後。', title='序幕：第2章　黑房'))
        self.assertEqual(exclusion('離開以後。', label='全文', category='短篇'), 'standalone-short')
        self.assertIsNone(exclusion('離開以後。', label='第 1 章'))
        self.assertIsNone(exclusion('離開以後。', label='終章'))
        self.assertIsNone(exclusion('離開以後。', category='短篇', count=2))

    def test_blank_and_title_only(self):
        self.assertEqual(exclusion('   \n…！'), 'empty')
        self.assertEqual(exclusion('《回到　原點》……'), 'title-only')
        self.assertEqual(exclusion('第 ２ 章'), 'title-only')
        self.assertEqual(exclusion('《回到原點》', title='《作品》第2章　回到原點'), 'title-only')
        self.assertIsNone(exclusion('回到原點以後的故事。'))

    def test_opening_uses_rendered_prose_and_substantial_anchored_match(self):
        opening = '清早的雨落在舊車站門前那條從來沒有人走過的長路上'
        body = '# 回到原點\n\n清早的雨落在**舊車站**門前那條從來沒有\n[人走過的長路](https://example.com/)上。\n\n找到了。'
        self.assertEqual(exclusion('《' + opening + '》……', body=body), 'opening-excerpt')
        self.assertIsNone(exclusion('清早的雨落在舊車站；後來的旅程慢慢改變了她。', body=body))
        self.assertIsNone(exclusion(opening, body='車站沒人。\n\n' + body))
        self.assertEqual(exclusion(opening, title='《作品》第2章　回到原點',
                                   body='第二章　回到原點\n\n' + body.split('\n\n', 1)[1]), 'opening-excerpt')
        long_opening = opening + '直到遠方的山脈與天空之間亮起了一點微光'
        self.assertEqual(exclusion(long_opening[:-1] + '火', body=long_opening), 'opening-excerpt')
        self.assertIsNone(exclusion(long_opening[:-4] + '開始改變', body=long_opening))
        self.assertEqual(exclusion('天快亮的時候下雪了…', body='天快亮的時候下雪了。\n\n路上只有我。'), 'opening-excerpt')
        self.assertIsNone(exclusion('天快亮的時候下雪了…', body='天快亮的時候下雪了，路上只有我。'))
        self.assertIsNone(exclusion('天快亮的時候下雪了', body='天快亮的時候下雪了。'))
        literal_angle_brackets = '車站的牌子寫著<清晨>後面的小路一直通到山上'
        self.assertEqual(exclusion(literal_angle_brackets, body=literal_angle_brackets), 'opening-excerpt')
        self.assertIsNone(exclusion(literal_angle_brackets.replace('<清晨>', ''), body=literal_angle_brackets))


class SummaryOutputTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = build.load_site_data(release=True)
        cls.pages = build.make_pages(cls.data)

    def assert_reader(self, body, chapter, gated=False):
        can_display = not gated and chapter['summaryExclusion'] is None
        panel = '<div id="chapter-summary" class="chapter-summary" data-nosnippet hidden>'
        toggle = 'data-action="chapter-summary" aria-expanded="false" aria-controls="chapter-summary"'
        self.assertEqual(body.count(panel), int(can_display))
        self.assertEqual(body.count(toggle), int(can_display))
        self.assertEqual(body.count('data-action="speech-open"'), int(not gated))
        body_start = '<div class="reader-body">'
        self.assertEqual(body.count(body_start), int(not gated))
        self.assertNotIn('文章簡介</h2>', body)
        if can_display:
            self.assertIn(panel + build.esc(chapter['summary']) + '</div>', body)
            self.assertIn('本章摘要（含劇透）</button>', body)
            self.assertLess(body.index(panel), body.index(body_start))
        if not gated:
            self.assertIn(body_start + chapter['bodyHtml'] + '</div>', body)

    def assert_toc(self, body, chapters):
        for removed in ('class="book-story"', 'id="book-story-text"', 'id="book-story-toggle"'):
            self.assertNotIn(removed, body)
        details = '<div class="book-sidebar__top">'
        action = '<div class="book-reading-action">'
        self.assertEqual(body.count(action), body.count(details))
        if details in body:
            self.assertRegex(body, r'<div class="book-latest-note">[^<]*</div></div></div>' + action)
        rows = re.findall(r'<li class="chapter-item"[^>]*data-chapter="([^"]+)"[^>]*>(.*?)</li>', body, re.S)
        self.assertEqual([slug for slug, _ in rows], [ch['slug'] for ch in chapters])
        panel = '</a><div class="toc-summary" data-nosnippet hidden>'
        switch = '<input id="toc-summaries" type="checkbox" autocomplete="off">顯示章節摘要（含劇透）'
        self.assertEqual(body.count('id="toc-summaries"'), int(any(ch['summaryExclusion'] is None for ch in chapters)))
        for ch, (_, row) in zip(chapters, rows):
            if ch['summaryExclusion'] is None:
                self.assertIn(panel + build.esc(ch['summary']) + '</div>', row)
                self.assertIn(switch, body)
            else:
                self.assertNotIn('class="toc-summary"', row)
            self.assertIn('class="chapter-link"', row)
            self.assertIn('class="read-badge"', row)

    def test_all_release_reader_and_toc_frames(self):
        for book in self.data['books']:
            page = self.pages[build.url(book)]
            ordered = sorted(book['chapters'], key=lambda ch: ch['ageRestricted'])
            public = [ch for ch in ordered if not ch['ageRestricted']]
            self.assert_toc(page['unlocked']['body'], ordered)
            self.assert_toc(page['default']['body'], public)
            if 'prompt' in page:
                self.assert_toc(page['prompt']['body'], [])
            for chapter in ordered:
                route = build.url(book, chapter)
                with self.subTest(route=route):
                    frame = self.pages[route]
                    self.assert_reader(frame['default']['body'], chapter, gated=chapter['ageRestricted'])
                    self.assert_reader(frame['unlocked']['body'], chapter)
                    if 'prompt' in frame:
                        self.assert_reader(frame['prompt']['body'], chapter, gated=True)

    def test_requested_examples(self):
        by_book = {b['slug']: b for b in self.data['books']}
        cases = [('a-lifetime-away', 'f9i421ho13n6', 'prologue'),
                 ('a-lifetime-away', 'chapter-018', None),
                 ('hou-lai-hai-you-ni', 'chapter-001', None),
                 ('hou-lai-hai-you-ni', 'chapter-040', None),
                 ('going-home', 'yqk0mcfb40c1', 'standalone-short'),
                 ('who-resonates-continuation', 'chapter-010', 'title-only')]
        for book, slug, reason in cases:
            chapter = next(ch for ch in by_book[book]['chapters'] if ch['slug'] == slug)
            self.assertEqual(chapter['summaryExclusion'], reason)

    def test_large_and_mixed_toc(self):
        book = next(b for b in self.data['books'] if b['slug'] == 'before-we-became-us')
        template = book['chapters'][0]
        summary = '秘密 <script>alert(1)</script> & "文字"\n第二行'
        chapters = [dict(template, slug=f'chapter-{i:03}', chapterNumber=i,
                         volume='一' if i < 51 else '二', order=i, summary=summary,
                         summaryExclusion=None, ageRestricted=(i == 101)) for i in range(1, 102)]
        book = build.summarize_book(book, chapters)
        self.assert_toc(build.book_view(book), chapters)
        ordinary = build.projection(dict(site=self.data['site'], books=[book]), ordinary=True)['books'][0]
        self.assert_toc(build.book_view(ordinary), chapters[:-1])
        with_no_public_summaries = build.summarize_book(book, [dict(chapters[0], summaryExclusion='empty'), chapters[-1]])
        self.assert_reader(build.chapter_view(with_no_public_summaries, 1), chapters[-1])
        pages = build.make_pages(dict(site=self.data['site'], books=[with_no_public_summaries], hasRestricted=True))
        toc = pages[build.url(book)]
        self.assert_toc(toc['default']['body'], with_no_public_summaries['chapters'][:1])
        self.assertNotIn(build.esc(summary), toc['default']['body'])
        self.assert_toc(toc['unlocked']['body'], with_no_public_summaries['chapters'])
        self.assert_toc(toc['prompt']['body'], [])


if __name__ == '__main__':
    unittest.main()
