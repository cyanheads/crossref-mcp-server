/**
 * @fileoverview A streaming CSV reader for a file too large to hold: it reads the bytes as they
 * arrive and hands over the named columns of each record, never the body. Everything that separates
 * one value from the next is ASCII, so the split runs on bytes, and a chunk can end anywhere: inside
 * a quoted value, between the two quotes of an escaped one, or inside a multi-byte character. Only
 * the wanted values are decoded, each into a string of its own, so nothing kept holds on to a chunk.
 * @module services/retraction-watch/csv-columns
 */

import { serializationError } from '@cyanheads/mcp-ts-core/errors';

const LF = 0x0a;
const CR = 0x0d;
const QUOTE = 0x22;
const COMMA = 0x2c;
const BYTE_ORDER_MARK = [0xef, 0xbb, 0xbf];

/**
 * Where the reader stands in the value it is on: before its first byte, inside it with or without
 * quotes, or past a `quote` inside a quoted one, which ends the value or is the first of two that
 * stand for one.
 */
type Position = 'start' | 'unquoted' | 'quoted' | 'quote';

/** The bytes of one value, gathered from as many chunks as it spans and decoded whole. */
class ValueBytes {
  private bytes = new Uint8Array(1024);
  private length = 0;
  private readonly decoder = new TextDecoder();

  append(run: Uint8Array): void {
    const length = this.length + run.length;
    if (length > this.bytes.length) {
      const grown = new Uint8Array(Math.max(length, this.bytes.length * 2));
      grown.set(this.bytes.subarray(0, this.length));
      this.bytes = grown;
    }
    this.bytes.set(run, this.length);
    this.length = length;
  }

  take(): string {
    const text = this.decoder.decode(this.bytes.subarray(0, this.length));
    this.length = 0;
    return text;
  }
}

/** Index of the first comma or line-ending byte at or past `from`, or the chunk's length. */
function separatorFrom(chunk: Uint8Array, from: number): number {
  let at = from;
  while (at < chunk.length) {
    const byte = chunk[at];
    if (byte === COMMA || byte === LF || byte === CR) break;
    at++;
  }
  return at;
}

/**
 * Reads a CSV body (RFC 4180, with any of the three line endings) one chunk at a time, calling
 * `onRecord` with the values each record holds under `columns`, in that order and in one array
 * filled anew for each. They are found by name in the first record, so their order in the file does
 * not matter.
 *
 * `push` and `end` throw when the body can't be the whole file: a column is missing, a record
 * has more or fewer values than the header, a quoted value never ends, or no record follows the
 * header. The records already handed over by then came from a body that failed, and are the caller's
 * to discard.
 */
export class CsvColumnReader {
  private readonly columns: readonly string[];
  private readonly onRecord: (values: readonly string[]) => void;
  private readonly bytes = new ValueBytes();
  private readonly header: string[] = [];
  /** The slot of `values` each wanted index of a record fills, once the header has been read. */
  private slots: ReadonlyMap<number, number> | undefined;
  private readonly values: string[];
  private records = 0;
  /** Index in the record of the value being read. */
  private index = 0;
  private position: Position = 'start';
  /** Bytes of a leading byte-order mark passed, or its whole length once there is none to pass. */
  private markBytes = 0;

  constructor(columns: readonly string[], onRecord: (values: readonly string[]) => void) {
    this.columns = columns;
    this.values = columns.map(() => '');
    this.onRecord = onRecord;
  }

  /** Read the next bytes of the body. */
  push(chunk: Uint8Array): void {
    let at = this.pastByteOrderMark(chunk);
    // Each turn reads one run: the rest of a quoted value, a quote, or bytes up to a separator.
    while (at < chunk.length) {
      if (this.position === 'quoted') {
        const quote = chunk.indexOf(QUOTE, at);
        const end = quote === -1 ? chunk.length : quote;
        this.keep(chunk, at, end);
        if (quote !== -1) this.position = 'quote';
        at = end + 1;
      } else if (chunk[at] === QUOTE && this.position !== 'unquoted') {
        // Two quotes inside a quoted value are one, and the value goes on.
        if (this.position === 'quote') this.keep(chunk, at, at + 1);
        this.position = 'quoted';
        at++;
      } else {
        const end = separatorFrom(chunk, at);
        if (end > at) {
          this.keep(chunk, at, end);
          this.position = 'unquoted';
        }
        if (chunk[end] === COMMA) this.endValue();
        else if (end < chunk.length) this.endRecord();
        at = end + 1;
      }
    }
  }

  /** The body is complete. */
  end(): void {
    if (this.position === 'quoted') {
      throw serializationError('The CSV body ends inside a quoted value.');
    }
    this.endRecord();
    if (this.records === 0) throw serializationError('The CSV body has no records.');
  }

  /** Where `chunk` starts once a byte-order mark opening the body, whole or split, is passed. */
  private pastByteOrderMark(chunk: Uint8Array): number {
    let at = 0;
    while (this.markBytes < BYTE_ORDER_MARK.length && at < chunk.length) {
      if (chunk[at] !== BYTE_ORDER_MARK[this.markBytes]) {
        this.markBytes = BYTE_ORDER_MARK.length;
        break;
      }
      this.markBytes++;
      at++;
    }
    return at;
  }

  /** Gather part of the value being read: any of the header's, then those of the wanted columns. */
  private keep(chunk: Uint8Array, from: number, to: number): void {
    if (this.slots === undefined || this.slots.has(this.index)) {
      this.bytes.append(chunk.subarray(from, to));
    }
  }

  private endValue(): void {
    if (this.slots === undefined) this.header.push(this.bytes.take());
    else {
      const slot = this.slots.get(this.index);
      if (slot !== undefined) this.values[slot] = this.bytes.take();
    }
    this.index++;
    this.position = 'start';
  }

  private endRecord(): void {
    // A blank line, or the second half of a CRLF.
    if (this.index === 0 && this.position === 'start') return;
    this.endValue();
    const { header } = this;
    if (this.slots === undefined) {
      const missing = this.columns.filter((column) => !header.includes(column));
      if (missing.length > 0) {
        throw serializationError(
          `The CSV header lacks ${missing.map((column) => `"${column}"`).join(', ')}.`,
        );
      }
      this.slots = new Map(this.columns.map((column, slot) => [header.indexOf(column), slot]));
    } else {
      this.records++;
      if (this.index !== header.length) {
        throw serializationError(
          `CSV record ${this.records} has ${this.index} values under a header of ${header.length}.`,
        );
      }
      this.onRecord(this.values);
    }
    this.index = 0;
  }
}
