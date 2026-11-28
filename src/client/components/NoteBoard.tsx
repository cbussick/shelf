import { props } from '@stylexjs/stylex';
import { memo, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { LocalImage, LocalNote, PendingNoteSync } from '../local-store';
import { imageSource } from '../local-store';
import { styles } from '../app.stylex';
import { Icon } from './Icon';
import { ImageMosaic } from './ImageMosaic';
import { Photo } from './Photo';
import { AudioPlayer } from './AudioPlayer';
import { LinkedText } from './LinkedText';
import { linkParts } from './link-parts';
import { noteExcerpt } from '../note-excerpt';

const within = (event: Pick<PointerEvent, 'clientX' | 'clientY'>, rect: DOMRect) => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;

export const NoteBoard = memo(function NoteBoard({ notes, pendingSync, uploadingMutation, heading, label, onOpen, onPin, onContextMenu, onReorder }: {
  notes: Array<LocalNote>; pendingSync?: Readonly<Record<string, PendingNoteSync>>; uploadingMutation?: string; heading?: string; label: string;
  onOpen: (note: LocalNote) => void; onPin: (note: LocalNote) => void;
  onContextMenu: (note: LocalNote, event: React.MouseEvent<HTMLButtonElement>) => void;
  onReorder: (source: string, target: string) => void;
}) {
  const board = useRef<HTMLUListElement>(null);
  const drag = useRef<{ source: string; pointerId: number; touch: boolean; active: boolean; startX: number; startY: number; origin: DOMRect } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const suppressClick = useRef<string | undefined>(undefined);
  const preview = useRef<{ source: string; target: string } | null>(null);
  const ghost = useRef<HTMLElement | null>(null);
  const slots = useRef<Array<{ id: string; rect: DOMRect }>>([]);
  const positions = useRef<Map<string, DOMRect> | null>(null);
  const [placement, setPlacement] = useState<{ source: string; target: string } | null>(null);
  const displayed = useMemo(() => {
    if (!placement) {return notes;}
    const ordered = [...notes];
    const from = ordered.findIndex(note => note.id === placement.source);
    const to = ordered.findIndex(note => note.id === placement.target);
    if (from >= 0 && to >= 0) {ordered.splice(to, 0, ...ordered.splice(from, 1));}
    return ordered;
  }, [notes, placement]);
  useMasonry(board, displayed);
  useLayoutEffect(() => {
    const before = positions.current;
    positions.current = null;
    if (!before || matchMedia('(prefers-reduced-motion: reduce)').matches) {return;}
    board.current?.querySelectorAll<HTMLElement>('[data-item-id]').forEach(item => {
      const id = item.dataset.itemId;
      if (!id) { throw new Error('A note card is missing its identity.'); }
      const old = before.get(id);
      if (!old || item.dataset.itemId === drag.current?.source) {return;}
      for (const animation of item.getAnimations()) {animation.cancel();}
      const next = item.getBoundingClientRect();
      const dx = old.left - next.left, dy = old.top - next.top;
      if (dx || dy) {item.animate([{ transform: `translate3d(${dx}px, ${dy}px, 0)` }, { transform: 'translate3d(0, 0, 0)' }], { duration: 180, easing: 'cubic-bezier(0.77, 0, 0.175, 1)' });}
    });
  }, [displayed]);
  const snapshot = () => {
    positions.current = new Map(Array.from(board.current?.querySelectorAll<HTMLElement>('[data-item-id]') ?? [], item => {
      const id = item.dataset.itemId;
      if (!id) { throw new Error('A note card is missing its identity.'); }
      return [id, item.getBoundingClientRect()] as const;
    }));
  };
  const removeGhost = () => { ghost.current?.remove(); ghost.current = null; };
  const activate = (id: string) => {
    const card = Array.from(board.current?.querySelectorAll<HTMLElement>('[data-item-id]') ?? []).find(item => item.dataset.itemId === id)?.querySelector<HTMLElement>(':scope > :first-child');
    if (!card) {return;}
    // Freeze document-space hit regions for this gesture. Animated/reflowing
    // cards must not change the destination under an almost stationary pointer.
    slots.current = Array.from(board.current?.querySelectorAll<HTMLElement>('[data-item-id]') ?? [], item => {
      const itemRect = item.getBoundingClientRect();
      return { id: item.dataset.itemId ?? '', rect: new DOMRect(itemRect.x + scrollX, itemRect.y + scrollY, itemRect.width, itemRect.height) };
    });
    const rect = card.getBoundingClientRect();
    // Native cloneNode preserves this HTMLElement's concrete element class;
    // lib.dom erases that guarantee to Node (it has no generic clone overload).
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const copy = card.cloneNode(true) as HTMLElement;
    copy.removeAttribute('data-note-id');
    copy.setAttribute('aria-hidden', 'true');
    Object.assign(copy.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, margin: '0', zIndex: '50', pointerEvents: 'none', boxShadow: '0 18px 42px #26363040', cursor: 'grabbing' });
    document.body.append(copy);
    ghost.current = copy;
    preview.current = { source: id, target: id };
    setPlacement(preview.current);
  };
  useEffect(() => {
    // Touch-action stays auto so a normal swipe can scroll. Once held, block scrolling while dragging.
    const preventScroll = (event: TouchEvent) => {
      if (drag.current?.touch && drag.current.active) {event.preventDefault();}
    };
    document.addEventListener('touchmove', preventScroll, { passive: false });
    return () => { document.removeEventListener('touchmove', preventScroll); clearTimeout(timer.current); removeGhost(); };
  }, []);
  const cancel = () => {
    clearTimeout(timer.current);
    drag.current = null;
    slots.current = [];
    removeGhost();
    if (preview.current) {snapshot();}
    preview.current = null;
    setPlacement(null);
  };
  const start = (event: React.PointerEvent<HTMLButtonElement>, id: string) => {
    if (event.button !== 0 || !event.isPrimary) {return;}
    cancel();
    event.currentTarget.setPointerCapture(event.pointerId);
    const touch = event.pointerType === 'touch';
    drag.current = { source: id, pointerId: event.pointerId, touch, active: false, startX: event.clientX, startY: event.clientY, origin: event.currentTarget.getBoundingClientRect() };
    if (touch) {timer.current = setTimeout(() => {
      if (drag.current?.pointerId === event.pointerId) {
        drag.current.active = true;
        suppressClick.current = id;
        activate(id);
      }
    }, 400);}
  };
  const noteAt = (event: Pick<PointerEvent, 'clientX' | 'clientY'>) => {
    return slots.current.find(slot => within({ clientX: event.clientX + scrollX, clientY: event.clientY + scrollY }, slot.rect))?.id;
  };
  const move = useEffectEvent((event: PointerEvent) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) {return;}
    if (!active.active) {
      if (Math.hypot(event.clientX - active.startX, event.clientY - active.startY) < 6) {return;}
      if (active.touch) { cancel(); return; } // A swipe before the hold is a scroll, not a drag.
      active.active = true;
      suppressClick.current = active.source;
      activate(active.source);
    }
    if (ghost.current) {ghost.current.style.transform = `translate3d(${event.clientX - active.startX}px, ${event.clientY - active.startY}px, 0)`;}
    // The target moves into the source's old slot during preview. Returning there must undo
    // the proposed reorder, not keep targeting the card now occupying that slot.
    if (within(event, active.origin)) {
      if (preview.current?.target !== active.source) {
        snapshot();
        preview.current = { source: active.source, target: active.source };
        setPlacement(preview.current);
      }
      return;
    }
    const id = noteAt(event);
    if (id && id !== active.source && id !== preview.current?.target) {
      snapshot();
      preview.current = { source: active.source, target: id };
      setPlacement(preview.current);
    }
  });
  const end = useEffectEvent((event: PointerEvent) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) {return;}
    const insideBoard = board.current?.getBoundingClientRect();
    const inBoard = insideBoard && within(event, insideBoard);
    // Commit exactly the displayed preview, not whatever animated card happens
    // to be under the pointer on release. Dropping outside still cancels.
    const destination = active.active && inBoard && !within(event, active.origin) ? preview.current?.target : undefined;
    // A committed preview already has the correct layout. Finish its visual
    // movement and do not animate it back through the old source on release.
    if (destination && destination !== active.source) {
      board.current?.querySelectorAll<HTMLElement>('[data-item-id]').forEach(item => {
        for (const animation of item.getAnimations()) {animation.finish();}
      });
    }
    cancel();
    if (destination && destination !== active.source) {
      positions.current = null;
      onReorder(active.source, destination);
    }
    if (active.active) {setTimeout(() => { if (suppressClick.current === active.source) {suppressClick.current = undefined;} }, 0);}
  });
  const onCancel = useEffectEvent(() => { cancel(); suppressClick.current = undefined; });
  // Captured pointers can be lost when React moves a card in the masonry grid.
  // Listen at the document so release and cancellation still finish the drag.
  useEffect(() => {
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', onCancel);
    return () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', end);
      document.removeEventListener('pointercancel', onCancel);
    };
  }, []);
  return <section {...props(styles.section)}>
    {heading && <h2 {...props(styles.sectionHeading)}>{heading}</h2>}
    <ul ref={board} aria-label={label} {...props(styles.board)}>
      {displayed.map((note) => <NoteCard key={note.id} note={note} sync={pendingSync?.[note.id]} uploading={uploadingMutation !== undefined && pendingSync?.[note.id]?.mutationId === uploadingMutation} onPin={onPin} onContextMenu={onContextMenu} dropTarget={placement?.source === note.id}
        onPointerDown={event => start(event, note.id)}
        onCardClick={() => { if (suppressClick.current === note.id) { suppressClick.current = undefined; return; } onOpen(note); }}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowUp' && event.key !== 'ArrowRight' && event.key !== 'ArrowDown') {return;}
          event.preventDefault();
          const index = notes.findIndex(item => item.id === note.id);
          const next = notes[index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1)];
          if (next) {onReorder(note.id, next.id);}
        }}/>) }
    </ul>
  </section>;
});

function NoteCard({ note, sync, uploading, onCardClick, onPin, onContextMenu, dropTarget, onPointerDown, onKeyDown }: {
  note: LocalNote; sync?: PendingNoteSync; uploading: boolean; onCardClick: () => void; onPin: (note: LocalNote) => void; onContextMenu: (note: LocalNote, event: React.MouseEvent<HTMLButtonElement>) => void; dropTarget: boolean;
  onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const touchPress = useRef(false);
  const image = note.images[0];
  const titleParts = linkParts(note.title);
  // CSS line-clamping alone still lays out/exposes the entire document. Keep
  // compact card DOM and accessible names; opening/search/save use the source.
  const bodyParts = useMemo(() => linkParts(noteExcerpt(note.body), 512), [note.body]);
  const caption = note.title || bodyParts.map(part => part.text).join('') || image?.alt || note.audio[0]?.name || 'Image note';
  const label = linkParts(caption, 512).map(part => part.text).join('');
  const hasLinks = [...titleParts, ...bodyParts].some(part => part.href);
  const content = <>
    {note.images.length === 1 && <LocalPhoto image={image}/>}
    {note.images.length > 1 && <ImageMosaic images={note.images.map(item => <LocalPhoto key={item.id} image={item} crop className={props(styles.mosaicPhoto).className}/>)}/>}
    {(note.title || note.body) && <span {...props(styles.noteContent, image && styles.imageContent, hasLinks && styles.linkedContent)}>
      {note.title && <span {...props(styles.noteTitle)}>{hasLinks ? <LinkedText parts={titleParts}/> : note.title}</span>}
      {note.body && <span {...props(styles.noteBody)}><LinkedText parts={bodyParts}/></span>}
    </span>}
    {note.audio.length > 0 && <div {...props(styles.cardAudio)}>
      <AudioPlayer key={note.audio[0].id} audio={note.audio[0]} compact/>
      {note.audio.length > 1 && <button type="button" onClick={onCardClick} {...props(styles.audioMore)}>{note.audio.length - 1} more audio {note.audio.length === 2 ? 'file' : 'files'}</button>}
    </div>}
    {sync && <span id={`note-sync-${note.id}`} data-testid="note-card-sync" {...props(styles.noteSyncStatus, Boolean(sync.error) && styles.saveStatusWarning)}><Icon name={sync.error ? 'cloud-warning' : uploading ? 'refresh' : 'clock'} width={14} {...props(styles.noteSyncIcon)}/><span {...props(styles.noteSyncLabel)}>{sync.error ? 'Sync failed' : uploading ? 'Syncing…' : 'Waiting to sync'}</span></span>}
  </>;
  const buttonProps = {
    'data-note-id': note.id,
    'aria-label': `Open note: ${label}`,
    'aria-describedby': sync ? `note-sync-${note.id}` : undefined,
    title: 'Drag to reorder · arrow keys to move', onClick: onCardClick,
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      touchPress.current = event.pointerType === 'touch';
      onPointerDown(event);
    },
    onContextMenu: (event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      // Some browsers send a plain MouseEvent for a touch long-press.
      const native = event.nativeEvent;
      const fromTouch = 'pointerType' in native ? native.pointerType === 'touch' : touchPress.current;
      if (!fromTouch) {onContextMenu(note, event);}
    },
    onDragStart: (event: React.DragEvent<HTMLButtonElement>) => event.preventDefault(),
    onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
      touchPress.current = false;
      onKeyDown(event);
    },
  };
  return <li data-item-id={note.id} {...props(styles.noteItem, dropTarget && styles.dropTarget)}>
    {hasLinks || note.audio.length > 0 ? <div {...props(styles.noteCard, styles[note.color], dropTarget && styles.dragPlaceholder)}>
      <button type="button" {...buttonProps} {...props(styles.cardOverlay)}/>
      {content}
    </div> : <button type="button" {...buttonProps} {...props(styles.noteCard, styles[note.color], dropTarget && styles.dragPlaceholder)}>{content}</button>}
    {!dropTarget && <button type="button" data-pin-id={note.id} aria-label={`${note.pinned ? 'Unpin' : 'Pin'} note: ${label}`} aria-pressed={note.pinned} title={note.pinned ? 'Unpin note' : 'Pin note'} onClick={() => onPin(note)} {...props(styles.pin, styles.pinVisibility, note.pinned && styles.pinned)}><Icon name={note.pinned ? 'pin-filled' : 'pin'} width={18}/></button>}
  </li>;
}

export function LocalPhoto({ image, className, crop, controls }: { image: LocalImage; className?: string; crop?: boolean; controls?: boolean }) {
  const [source, setSource] = useState(image.url);
  useEffect(() => {
    let objectUrl = '';
    let active = true;
    void imageSource(image).then(url => {
      if (image.blobId) {objectUrl = url;}
      if (active) {setSource(url);}
      else if (objectUrl) {URL.revokeObjectURL(objectUrl);}
    });
    return () => { active = false; if (objectUrl) {URL.revokeObjectURL(objectUrl);} };
  }, [image]);
  return <Photo src={source} alt={image.alt} mimeType={image.mimeType} controls={controls} width={image.width} height={image.height} rotation={image.rotation} crop={crop} className={className ?? props(styles.photo).className}/>;
}

function useMasonry(ref: React.RefObject<HTMLUListElement | null>, notes: Array<LocalNote>) {
  useLayoutEffect(() => {
    const board = ref.current;
    if (!board) {return;}
    const layout = () => {
      const columns = Number(getComputedStyle(board).getPropertyValue('--columns')) || 4;
      const heights = Array<number>(columns).fill(0);
      const gap = innerWidth <= 700 ? 12 : innerWidth <= 1100 ? 16 : 20;
      for (const element of board.querySelectorAll<HTMLElement>(':scope > *')) {
        const column = heights.indexOf(Math.min(...heights));
        const content = element.firstElementChild;
        if (!content) { throw new Error('A note card is missing its measured content.'); }
        const height = Math.ceil(content.getBoundingClientRect().height);
        element.style.gridColumn = String(column + 1);
        element.style.gridRow = `${heights[column] + 1} / span ${height + gap}`;
        heights[column] += height + gap;
      }
    };
    const observer = new ResizeObserver(layout);
    observer.observe(board);
    // Grid row spans keep the board size fixed when a card's content changes.
    // Observe the measured cards too, including async image loads and audio errors.
    for (const item of board.children) {
      if (item.firstElementChild) {observer.observe(item.firstElementChild);}
    }
    layout();
    return () => observer.disconnect();
  }, [ref, notes]);
}
