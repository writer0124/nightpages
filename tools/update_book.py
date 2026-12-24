"""Merge regenerated metadata into an existing book without resetting editorial fields."""
import argparse
import json
from pathlib import Path


def merge_metadata(original, generated):
    if not original.get('slug') or original['slug'] != generated.get('slug'):
        raise ValueError('作品 slug 不符')
    result = original.copy()
    for key, value in generated.items():
        if key.startswith('featured') or key in ('firstPublishedAt', 'newEligible', 'editorPick', 'shelfBlurb'):
            continue
        result[key] = value
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('book', type=Path, help='Existing book.json')
    parser.add_argument('generated', type=Path, help='Regenerated JSON for the same book')
    args = parser.parse_args()
    original = json.loads(args.book.read_text(encoding='utf-8'))
    generated = json.loads(args.generated.read_text(encoding='utf-8'))
    updated = merge_metadata(original, generated)
    if updated != original:
        args.book.write_text(json.dumps(updated, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
