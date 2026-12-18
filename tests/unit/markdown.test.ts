import { describe, expect, it } from 'vitest';
import { noteExcerpt } from '../../src/client/note-excerpt';
import { noteWriteSchema } from '../../src/shared/contracts';

function excerptText(markdown: string) {
  return noteExcerpt(markdown).map(part => part.text).join('');
}

describe('Markdown note bodies', () => {
  it('builds readable excerpts without losing escaped punctuation, code or links', () => {
    expect(noteExcerpt('## A heading\n\n**Bold** and `a * b` and \\*literal\\*\n\n[Guide](https://example.org)'))
      .toEqual([
        { text: 'A heading', strong: true }, { text: '\n' },
        { text: 'Bold', strong: true }, { text: ' and ' }, { text: 'a * b', code: true }, { text: ' and *literal*' },
        { text: '\n' }, { text: 'Guide', href: 'https://example.org/' },
      ]);
  });
  it('clips nested formatting without splitting emoji or styling the ellipsis', () => {
    const prefix = 'a'.repeat(509) + ' ';
    expect(noteExcerpt(`${prefix}***😀tail***`)).toEqual([{ text: prefix }, { text: '…' }]);
    expect(noteExcerpt('***both*** ~~old~~')).toEqual([
      { text: 'both', strong: true, emphasis: true }, { text: ' ' }, { text: 'old', strike: true },
    ]);
  });
  it('keeps unsafe links and URLs inside code inert', () => {
    expect(noteExcerpt('[unsafe](javascript:alert(1)) `https://example.org`')).toEqual([
      { text: 'unsafe' }, { text: ' ' }, { text: 'https://example.org', code: true },
    ]);
  });
  it('does not duplicate the destination of an automatically linked www URL', () => {
    expect(excerptText('Also www.example.org/path, thanks.')).toBe('Also www.example.org/path, thanks.');
  });
  it('represents tasks without adding interactive card controls', () => {
    expect(excerptText('- [ ] First\n- [x] Done')).toBe('☐ First\n☑ Done');
  });
  it('does not expose raw HTML or load images', () => {
    expect(excerptText('![Alt](https://example.org/image.png)\n\n<script>bad()</script>')).toBe('Alt');
  });
  it('preserves meaningful body whitespace during API validation', () => {
    const body = '    code\n\nHard break  \nNext\n';
    const parsed = noteWriteSchema.parse({
      id: crypto.randomUUID(), title: ' Title ', body, color: 'paper', pinned: false, expectedVersion: 0, retainedImageIds: [],
    });
    expect(parsed.body).toBe(body);
    expect(parsed.title).toBe('Title');
  });
});
