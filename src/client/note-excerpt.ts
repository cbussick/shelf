import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { clipParts } from './components/link-parts';
import type { TextPart } from './components/link-parts';
import { safeNoteLink } from './note-link';

const parser = unified().use(remarkParse).use(remarkGfm);
type Root = ReturnType<typeof parser.parse>;
type Node = Root | Root['children'][number];

// Keep the card a single clamped run of inline content. Block elements and
// interactive checkboxes don't belong inside the button that opens the note.
export function noteExcerpt(markdown: string): Array<TextPart> {
  const parts: Array<TextPart> = [];
  function visit(node: Node, marks: Omit<TextPart, 'text'>) {
    let separator = '';
    switch (node.type) {
      case 'html': case 'definition': case 'yaml': case 'footnoteReference': return;
      case 'thematicBreak': parts.push({ text: '———' }); return;
      case 'image': case 'imageReference':
        if (node.alt) {parts.push({ ...marks, text: node.alt });}
        return;
      case 'break': parts.push({ text: '\n' }); return;
      case 'text': parts.push({ ...marks, text: node.value }); return;
      case 'inlineCode': case 'code': parts.push({ ...marks, code: true, text: node.value }); return;
      case 'heading': case 'strong': marks = { ...marks, strong: true }; break;
      case 'emphasis': marks = { ...marks, emphasis: true }; break;
      case 'delete': marks = { ...marks, strike: true }; break;
      case 'link': {
        // Milkdown can serialize bare www addresses as [www.…](http://www.…).
        const [label] = node.children;
        const www = node.children.length === 1 && label.type === 'text' && label.value.startsWith('www.') && node.url === `http://${label.value}`;
        const href = safeNoteLink(www ? `https://${label.value}` : node.url);
        if (href) {marks = { ...marks, href };}
        break;
      }
      case 'blockquote': parts.push({ text: '│ ' }); separator = '\n'; break;
      case 'root': case 'list': case 'listItem': case 'table': case 'footnoteDefinition': separator = '\n'; break;
      case 'tableRow': separator = ' | '; break;
      case 'paragraph': case 'tableCell': case 'linkReference': break;
    }
    const start = parts.length;
    for (const [index, child] of node.children.entries()) {
      const before = parts.length;
      if (node.type === 'list' && child.type === 'listItem') {
        const bullet = node.ordered ? `${(node.start ?? 1) + index}. ` : '• ';
        parts.push({ text: typeof child.checked === 'boolean' ? child.checked ? '☑ ' : '☐ ' : bullet });
      }
      visit(child, marks);
      if (separator && before > start && parts.length > before) {parts.splice(before, 0, { text: separator });}
    }
  }
  visit(parser.parse(markdown), {});
  return clipParts(parts, 512);
}
