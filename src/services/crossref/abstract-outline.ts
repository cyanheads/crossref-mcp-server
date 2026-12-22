/**
 * @fileoverview The structure of a deposited abstract — its headings, sections, list items, and
 * tables. `outlineRecorder` notes where each sits as the strip pass in `markup-text` removes its
 * tags, and `readOutline` writes the text between them as the one line `normalizeAbstract`
 * returns, with what a reader needs to tell a heading from its text, an item from the next, and
 * a value from the column beside it.
 * @module services/crossref/abstract-outline
 */

/**
 * Where an abstract's structure sits in the text the strip pass returns, as offsets into that
 * text: each outermost heading's content, each section's end, each list item's two ends, and the
 * ends, row groups, rows, and cells of each outermost table. Sections, lists, and items carry ids
 * from one counter, so a later-opened one always has the larger id, and a heading names the
 * innermost section open where it starts (-1 at the root), an item the innermost list (-1 outside
 * any list).
 */
export type OutlineMark =
  | { kind: 'title'; start: number; end: number; section: number }
  | { kind: 'section-end'; at: number; section: number }
  | { kind: 'item-start' | 'item-end'; at: number; item: number; list: number }
  | { kind: 'table-start' | 'table-end' | 'row-group' | 'row-start' | 'row-end'; at: number }
  | { kind: 'cell-start'; at: number; colspan: number; rowspan: number };

/** A tag the strip pass removed: what it was, and where it sat in the text the pass returns. */
interface RemovedTag {
  readonly at: number;
  readonly close: boolean;
  /** The local name, in lower case. */
  readonly name: string;
  /** How many characters the pass left in the tag's place. */
  readonly replaced: number;
  readonly selfClose: boolean;
  /** The tag as deposited. */
  readonly source: string;
}

/** The most columns of one row that spans can hold open, which bounds what a row can add. */
const MAX_SPANNED_COLUMNS = 100;

const COLSPAN = /\scolspan\s*=\s*["']?(\d+)/i;
const ROWSPAN = /\srowspan\s*=\s*["']?(\d+)/i;

/** How many columns or rows a cell's tag says it covers: at least one, and one when it names none. */
function spanOf(source: string, attribute: RegExp): number {
  return Math.max(1, Number(attribute.exec(source)?.[1] ?? 1));
}

/**
 * A recorder that appends to `marks` the structure each removed tag opens or closes. It is given
 * every deposited tag the pass removed, in document order, a closing tag only beside the opener
 * the pass paired it with, so the outline never disagrees with which tags came out.
 *
 * A `title` nested in another belongs to the outer one's content, and one the deposit never closes
 * keeps an `end` of -1. A table nested in another is text of the cell it sits in, so only the
 * outermost one is outlined. A self-closing row or cell is an empty one and holds its place; any
 * other self-closing tag opens nothing.
 */
export function outlineRecorder(marks: OutlineMark[]): (tag: RemovedTag) => void {
  let ids = 0;
  let titleDepth = 0;
  let tableDepth = 0;
  // Replaced at every outermost opener, before the closer that ends it can be reached.
  let heading: Extract<OutlineMark, { kind: 'title' }> = {
    kind: 'title',
    start: 0,
    end: -1,
    section: -1,
  };
  const sections: number[] = [];
  const lists: number[] = [];
  const items: Array<{ item: number; list: number }> = [];

  return ({ at, close, name, replaced, selfClose, source }) => {
    switch (name) {
      case 'tr':
        if (tableDepth !== 1) return;
        if (!close) marks.push({ kind: 'row-start', at });
        if (close || selfClose) marks.push({ kind: 'row-end', at });
        return;
      case 'td':
      case 'th':
        if (tableDepth !== 1 || close) return;
        marks.push({
          kind: 'cell-start',
          at,
          colspan: spanOf(source, COLSPAN),
          rowspan: spanOf(source, ROWSPAN),
        });
        return;
    }
    if (selfClose) return;
    switch (name) {
      case 'title':
        if (!close && titleDepth++ === 0) {
          heading = {
            kind: 'title',
            start: at + replaced,
            end: -1,
            section: sections.at(-1) ?? -1,
          };
          marks.push(heading);
        } else if (close && --titleDepth === 0) {
          heading.end = at;
        }
        break;
      case 'sec':
        if (close) marks.push({ kind: 'section-end', at, section: sections.pop() as number });
        else sections.push(ids++);
        break;
      case 'list':
        if (close) lists.pop();
        else lists.push(ids++);
        break;
      case 'list-item':
        if (close) {
          marks.push({ kind: 'item-end', at, ...(items.pop() as (typeof items)[number]) });
        } else {
          const opened = { item: ids++, list: lists.at(-1) ?? -1 };
          items.push(opened);
          marks.push({ kind: 'item-start', at, ...opened });
        }
        break;
      case 'table':
        if (!close && tableDepth++ === 0) marks.push({ kind: 'table-start', at });
        else if (close && --tableDepth === 0) marks.push({ kind: 'table-end', at });
        break;
      case 'thead':
      case 'tbody':
      case 'tfoot':
        if (tableDepth === 1) marks.push({ kind: 'row-group', at });
        break;
    }
  };
}

/** A position in a table's grid, `table` and `row` counted from the first of each. */
interface Cell {
  readonly column: number;
  readonly row: number;
  readonly table: number;
}

/** A heading or a run of text, and the table cell it sits in, if it sits in one. */
interface Piece {
  readonly cell: Cell | undefined;
  text: string;
}

/**
 * Follows an abstract's tables and says which cell the walk is in. A cell takes the first column of
 * its row that no span from a row above holds. A span ends with the row group it is in, as it does
 * in the table a browser draws, and holds nothing past `MAX_SPANNED_COLUMNS`; a deposited cell
 * takes its column wherever the row has reached.
 */
function gridReader(): { cell: Cell | undefined; read: (mark: OutlineMark) => void } {
  let table = 0;
  let row = 0;
  let column = 0;
  /** Per column, the first row no span from above holds it in. */
  let freeFrom: number[] = [];
  const grid = {
    cell: undefined as Cell | undefined,
    read(mark: OutlineMark): void {
      switch (mark.kind) {
        case 'table-start':
          table++;
          column = 0;
          freeFrom = [];
          break;
        case 'row-group':
          freeFrom = [];
          grid.cell = undefined;
          break;
        case 'table-end':
        case 'row-end':
          grid.cell = undefined;
          break;
        case 'row-start':
          row++;
          column = 0;
          grid.cell = { table, row, column };
          break;
        case 'cell-start': {
          while ((freeFrom[column] ?? 0) > row) column++;
          grid.cell = { table, row, column };
          const next = column + 1;
          const end = Math.max(next, Math.min(column + mark.colspan, MAX_SPANNED_COLUMNS));
          for (; column < end; column++) {
            if (column < MAX_SPANNED_COLUMNS) freeFrom[column] = row + mark.rowspan;
          }
          break;
        }
      }
    },
  };
  return grid;
}

/**
 * The pieces on one line, joined by spaces, with each table's marks between them: `||` before a
 * row's first piece and after the table's last, and one `|` for every column between a piece and
 * the one before it in its row, or the row's start. Marks are written only on the way to a piece, so
 * an empty cell counts where a later one holds text and nowhere else, and a row or table with no
 * text writes none.
 */
function joinPieces(pieces: readonly Piece[]): string {
  const line: string[] = [];
  let last: Cell | undefined;
  for (const { cell, text } of pieces) {
    if (last && last.table !== cell?.table) line.push('||');
    if (cell) {
      const from = last?.table === cell.table && last.row === cell.row ? last.column : undefined;
      if (from === undefined) line.push('||');
      for (let column = from ?? 0; column < cell.column; column++) line.push('|');
    }
    line.push(text);
    last = cell;
  }
  if (last) line.push('||');
  return line.join(' ');
}

/** The marks that already separate a list item from the one after it. */
const ITEM_END = /[.,;:?!]/;

/**
 * Read `stripped`, the text the strip pass returned, by the structure `marks` found in it, or
 * `undefined` when it holds no text. `normalize` is the baseline pass each piece of text between
 * two marks goes through on its own.
 *
 * Every outlined tag is a block boundary and no character reference spans a tag, so the pieces
 * joined by a space read exactly as the whole would: nothing changes but the headings, the item
 * delimiters, and the table marks, and nothing is decoded twice. A heading is held until text
 * reaches its section or the section ends, so each is decided once, in one walk of the marks.
 */
export function readOutline(
  stripped: string,
  marks: readonly OutlineMark[],
  normalize: (text: string) => string,
): string | undefined {
  const pieces: Piece[] = [];
  const grid = gridReader();
  /** Headings still waiting for text in their section, the innermost section's last. */
  const pending: Array<Piece & { section: number }> = [];
  /** Per open item, how many text pieces had been kept when it started. */
  const itemStart = new Map<number, number>();
  /** Per list, the value of `recorded` when its last item that carried text ended. */
  const itemEnd = new Map<number, number>();
  /** The item that owes its list's delimiter before its first text, if one does. */
  let owed: number | undefined;
  /** Text pieces kept and headings recorded so far: nothing came between two equal readings. */
  let recorded = 0;
  let texts = 0;
  let cursor = 0;

  /** Keep the text up to `end`, and decide everything waiting on whether there is any. */
  const flush = (end: number): void => {
    if (end <= cursor) return;
    const text = normalize(stripped.slice(cursor, end));
    cursor = end;
    if (text === '') return;
    if (owed !== undefined) {
      const earlier = pieces.at(-1) as Piece;
      if (!ITEM_END.test(earlier.text.charAt(earlier.text.length - 1))) earlier.text += ';';
      owed = undefined;
    }
    for (const heading of pending) {
      if (pieces.length === 0 && /^abstract$/i.test(heading.text)) continue;
      if (!/[.:?!]$/.test(heading.text)) heading.text += ':';
      pieces.push(heading);
    }
    pending.length = 0;
    pieces.push({ text, cell: grid.cell });
    recorded++;
    texts++;
  };

  for (const mark of marks) {
    switch (mark.kind) {
      case 'title': {
        if (mark.end < 0) break;
        flush(mark.start);
        const text = normalize(stripped.slice(mark.start, mark.end));
        cursor = mark.end;
        if (text === '') break;
        pending.push({ text, cell: grid.cell, section: mark.section });
        recorded++;
        break;
      }
      case 'section-end':
        flush(mark.at);
        // A section opened after this one, still waiting here, is nested inside it.
        while ((pending.at(-1)?.section ?? -1) >= mark.section) pending.pop();
        break;
      case 'item-start':
        flush(mark.at);
        itemStart.set(mark.item, texts);
        if (itemEnd.get(mark.list) === recorded) owed = mark.item;
        break;
      case 'item-end':
        flush(mark.at);
        if (texts > (itemStart.get(mark.item) as number)) itemEnd.set(mark.list, recorded);
        itemStart.delete(mark.item);
        if (owed === mark.item) owed = undefined;
        break;
      default:
        flush(mark.at);
        grid.read(mark);
    }
  }
  flush(stripped.length);
  return pieces.length > 0 ? joinPieces(pieces) : undefined;
}
