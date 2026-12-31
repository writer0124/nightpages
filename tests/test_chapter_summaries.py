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

    def assert_toc(self, body, book, chapters, gated=False, *, short_edition=False):
        for summary_markup in ('id="toc-summaries"', 'class="toc-summary', '顯示章節摘要（含劇透）'):
            self.assertNotIn(summary_markup, body)
        details = '<div class="book-sidebar__top">'
        action = '<div class="book-reading-action">'
        story = '<div class="book-story">'
        story_text = '<p id="book-story-text" class="book-story-text">'
        story_button = '<button id="book-story-toggle" type="button" class="text-action" aria-expanded="false" aria-controls="book-story-text" hidden>展開</button>'
        self.assertEqual(body.count('class="age-gate"'), int(gated))
        for markup in (details, action, story, story_text, story_button):
            self.assertEqual(body.count(markup), int(not gated))
        if not gated:
            synopsis = build.esc(book.get('storyBlurb') or book['synopsis'])
            introduction = story + story_text + synopsis + '</p>' + story_button + '</div>'
            if short_edition:
                self.assertEqual(body.count('class="book-layout book-layout--short-edition"'), 1)
                self.assertEqual(body.count('id="toc-heading"'), 1)
                metadata = (f'<div class="book-latest-note"><span>短篇 ・ {build.opening_reading_time(book)}</span>'
                            f'<span>{book["updatedAt"]} 更新</span></div>')
                toc = '<div class="book-toc" id="toc-heading">'
                navigation = ('<nav class="book-sections" aria-labelledby="book-sections-heading">'
                              '<h2 id="book-sections-heading">六節導覽</h2><ol>')
                layout = re.search(re.escape(metadata) + r'\s*</div></div>'
                                   + re.escape(introduction + '</header>') + r'\s*' + re.escape(toc)
                                   + r'\s*' + re.escape(navigation) + r'(.*?)</ol></nav>' + re.escape(action),
                                   body, re.S)
                self.assertIsNotNone(layout, 'The short edition synopsis must precede all six sections and the reading action.')
                links = re.findall(r'<a class="book-section-link" href="([^"]+)" data-section-jump>', layout[1])
                self.assertEqual(links, [build.url(book, chapters[0]) + f'#section-{index}' for index in range(1, 7)])
            else:
                self.assertRegex(body, r'<div class="book-latest-note">[^<]*</div></div></div>'
                                 + re.escape(introduction + action))
        rows = re.findall(r'<li class="chapter-item"[^>]*data-chapter="([^"]+)"[^>]*>(.*?)</li>', body, re.S)
        self.assertEqual([slug for slug, _ in rows], [ch['slug'] for ch in chapters])
        for _, row in rows:
            self.assertIn('class="chapter-link"', row)
            self.assertIn('class="read-badge"', row)

    def test_all_release_reader_and_toc_frames(self):
        for book in self.data['books']:
            page = self.pages[build.url(book)]
            ordered = sorted(book['chapters'], key=lambda ch: ch['ageRestricted'])
            public = [ch for ch in ordered if not ch['ageRestricted']]
            gated = book['ageRestricted'] or not public
            short_edition = book['slug'] == 'going-home'
            self.assert_toc(page['unlocked']['body'], book, ordered, short_edition=short_edition)
            self.assert_toc(page['default']['body'], book, [] if gated else public, gated=gated, short_edition=short_edition)
            if 'prompt' in page:
                self.assert_toc(page['prompt']['body'], book, [], gated=True)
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
                 ('going-home', 'yqk0mcfb40c1', 'standalone-short')]
        for book, slug, reason in cases:
            chapter = next(ch for ch in by_book[book]['chapters'] if ch['slug'] == slug)
            self.assertEqual(chapter['summaryExclusion'], reason)

    def test_continuation_has_summaries_for_all_published_chapters(self):
        book = next(b for b in self.data['books'] if b['slug'] == 'who-resonates-continuation')
        for chapter in book['chapters']:
            with self.subTest(slug=chapter['slug']):
                self.assertIsNone(chapter['summaryExclusion'])

    def test_book_story_blurb_and_synopsis_fallback(self):
        template = self.data['books'][0]
        chapters = sorted(template['chapters'], key=lambda ch: ch['ageRestricted'])
        for story_blurb in ('作品簡介 <新> & "書"', ''):
            with self.subTest(story_blurb=story_blurb):
                book = dict(template, storyBlurb=story_blurb, synopsis='後備簡介 <原> & "書"')
                self.assert_toc(build.book_view(book), book, chapters)

    def test_large_and_mixed_toc(self):
        book = next(b for b in self.data['books'] if b['slug'] == 'before-we-became-us')
        template = book['chapters'][0]
        summary = '秘密 <script>alert(1)</script> & "文字"\n第二行'
        chapters = [dict(template, slug=f'chapter-{i:03}', chapterNumber=i,
                         volume='一' if i < 51 else '二', order=i, summary=summary,
                         summaryExclusion=None, ageRestricted=(i == 101)) for i in range(1, 102)]
        restricted_summary = '18+ 章節專用摘要 <秘密> & "文字"'
        chapters[-1]['summary'] = restricted_summary
        book = build.summarize_book(book, chapters)
        self.assert_toc(build.book_view(book), book, chapters)
        ordinary = build.projection(dict(site=self.data['site'], books=[book]), ordinary=True)['books'][0]
        self.assert_toc(build.book_view(ordinary), ordinary, chapters[:-1])
        with_no_public_summaries = build.summarize_book(book, [dict(chapters[0], summaryExclusion='empty'), chapters[-1]])
        pages = build.make_pages(dict(site=self.data['site'], books=[with_no_public_summaries], hasRestricted=True))
        toc = pages[build.url(book)]
        self.assert_toc(toc['default']['body'], book, with_no_public_summaries['chapters'][:1])
        self.assert_toc(toc['unlocked']['body'], book, with_no_public_summaries['chapters'])
        self.assert_toc(toc['prompt']['body'], book, [], gated=True)
        for frame in ('default', 'unlocked', 'prompt'):
            self.assertNotIn(build.esc(restricted_summary), toc[frame]['body'])
        reader = pages[build.url(book, chapters[-1])]
        self.assert_reader(reader['default']['body'], chapters[-1], gated=True)
        self.assert_reader(reader['unlocked']['body'], chapters[-1])


if __name__ == '__main__':
    unittest.main()
