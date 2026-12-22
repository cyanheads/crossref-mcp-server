/**
 * @fileoverview A best-effort read of an error response's body, bounded in bytes and in time.
 * @module services/crossref/bounded-text
 */

/**
 * The most of a 500's body read to classify it. Crossref's `ContentTooLongException` body is about
 * 2 KB; a body past this is cancelled and the 500 keeps its upstream classification.
 */
export const SERVER_ERROR_BODY_LIMIT_BYTES = 65_536;

/**
 * The longest a 500's body is read, from the start of the read. Crossref's `ContentTooLongException`
 * body arrives with its headers; a body not whole by then is cancelled and the 500 keeps its
 * upstream classification, so a body that never arrives costs a send this long at most, not the
 * attempt's `CROSSREF_TIMEOUT_MS` window, before the 500 is retried.
 */
export const SERVER_ERROR_BODY_LIMIT_MS = 2_000;

/**
 * A response body as text when it arrives whole within `maxBytes` and within `maxMs` of the start of
 * the read, else `undefined`: no body, one past either bound (the stream is cancelled when the bound
 * passes, releasing the connection), or a stream that fails mid-read — the attempt's window closing
 * or the caller cancelling among them; `CrossrefClient.request` turns the caller's cancellation into
 * `RequestCancelled` on its own. What arrived of a body that did not finish is never returned.
 * Consumes the body.
 */
export async function readBoundedText(
  response: Response,
  maxBytes: number,
  maxMs: number,
): Promise<string | undefined> {
  if (!response.body) return;
  const decoder = new TextDecoder();
  let text = '';
  let read = 0;
  const bound = new AbortController();
  const timer = setTimeout(() => bound.abort(), maxMs);
  try {
    // The pipe cancels the body, and waits for the cancel, when the time bound aborts it or the
    // byte bound refuses a chunk.
    await response.body.pipeTo(
      new WritableStream<Uint8Array>({
        write(chunk) {
          read += chunk.byteLength;
          if (read > maxBytes) throw new RangeError(`Body passed ${maxBytes} bytes.`);
          text += decoder.decode(chunk, { stream: true });
        },
      }),
      { signal: bound.signal },
    );
  } catch {
    return;
  } finally {
    clearTimeout(timer);
  }
  return text + decoder.decode();
}
