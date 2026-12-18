import { props } from '@stylexjs/stylex';
import { Fragment } from 'react';
import type { ReactNode } from 'react';
import { styles } from '../app.stylex';
import type { TextPart } from './link-parts';

function formatted(part: TextPart, index: number) {
  let content: ReactNode = part.text;
  if (part.code) {content = <code {...props(styles.noteCode)}>{content}</code>;}
  if (part.strike) {content = <del>{content}</del>;}
  if (part.emphasis) {content = <em>{content}</em>;}
  if (part.strong) {content = <strong>{content}</strong>;}
  return <Fragment key={index}>{content}</Fragment>;
}

export function LinkedText({ parts }: { parts: Array<TextPart> }) {
  const content: Array<ReactNode> = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (!part.href) {content.push(formatted(part, index)); continue;}
    // Formatting changes inside a link must not create extra tab stops.
    const start = index;
    while (parts[index + 1]?.href === part.href) {index++;}
    content.push(<a key={start} href={part.href} target="_blank" rel="noopener noreferrer" {...props(styles.noteLink)}>{parts.slice(start, index + 1).map(formatted)}</a>);
  }
  return <>{content}</>;
}
