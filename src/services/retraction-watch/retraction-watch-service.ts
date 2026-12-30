/**
 * @fileoverview The reasons Retraction Watch records for each retraction, correction, or expression
 * of concern, held in memory by record ID. Crossref's REST API carries the ID and never the reason;
 * Crossref publishes the reasons in a CSV of about 70 MB, renewed every working day.
 *
 * The first call that needs a reason starts the download, and no call owns it: every caller waits on
 * the same one, and none can cancel it. Once a copy is held, it answers every call at once, and the
 * first call after a day renews it in the background. A copy that can't be renewed is kept. Nothing
 * here fails a call: a caller that gets no copy says so in its answer.
 *
 * Not a `BoundedCache`, which aborts a load when its last waiter leaves, holds callers up while an
 * expired value reloads, and has no conditional request.
 * @module services/retraction-watch/retraction-watch-service
 */

import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { serviceUnavailable, timeout } from '@cyanheads/mcp-ts-core/errors';
import { logger, requestContextService } from '@cyanheads/mcp-ts-core/utils';
import { causeOf } from '@/services/crossref/crossref-client.js';
import { CsvColumnReader } from './csv-columns.js';

const DATA_URL =
  'https://gitlab.com/crossref/retraction-watch-data/-/raw/main/retraction_watch.csv';

/** How long a copy answers for before the next call that needs it asks for a newer one. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** How long after a failed download the next one may start. */
const RETRY_AFTER_MS = 5 * 60 * 1000;

/**
 * How long after a download starts a call may still be waiting for it. The file takes about a second
 * to read on a fast connection, and up to four on a busy machine. Counted from the start of the
 * download, so a slow one holds up only the calls that arrive as it starts, not every call until it
 * ends.
 */
const MAX_WAIT_MS = 5_000;

/** The most one download may take: the file at about 2 Mbit/s. */
const DOWNLOAD_LIMIT_MS = 5 * 60 * 1000;

/** The longest a download may go without a byte, its first included. */
const IDLE_LIMIT_MS = 30_000;

/** What a Retraction Watch record says of the notice it is for. */
export interface RetractionRecord {
  /** `Retraction`, `Expression of concern`, `Correction`, or `Reinstatement`. */
  readonly nature: string;
  readonly reasons: readonly string[];
}

/** The records as read at one time. Shared by every caller, so read-only. */
export interface RetractionReasons {
  readonly byRecordId: ReadonlyMap<string, RetractionRecord>;
  /** When the file was read, or last found unchanged. */
  readonly readAt: Date;
}

/**
 * A reader that fills `byRecordId` from a Retraction Watch CSV body. A record's reasons are one
 * value, separated by semicolons. Most records share their nature and list with others, so each
 * distinct pair is held once, as is each reason.
 */
function recordsReader(byRecordId: Map<string, RetractionRecord>): CsvColumnReader {
  const records = new Map<string, RetractionRecord>();
  const reasons = new Map<string, string>();
  const heldOnce = (reason: string) => {
    const held = reasons.get(reason) ?? reason;
    reasons.set(reason, held);
    return held;
  };
  const columns = ['Record ID', 'RetractionNature', 'Reason'];
  return new CsvColumnReader(columns, ([recordId = '', nature = '', list = '']) => {
    const key = `${nature}\n${list}`;
    const record = records.get(key) ?? {
      nature: nature.trim(),
      reasons: list
        .split(';')
        .map((reason) => reason.trim())
        .filter((reason) => reason !== '')
        .map(heldOnce),
    };
    records.set(key, record);
    byRecordId.set(recordId, record);
  });
}

export class RetractionWatchService {
  private held: (RetractionReasons & { readonly etag: string | null }) | undefined;
  /** The download in progress. Its promise settles when it ends, whichever way, and never rejects. */
  private download: { readonly ended: Promise<void>; readonly startedAt: number } | undefined;
  /** Epoch milliseconds from which a call that needs the data starts a download. */
  private dueAt = 0;
  private readonly shutdown = new AbortController();
  /** What the data's host is told: the server and its version, never the operator's contact. */
  private readonly userAgent: string;

  constructor(userAgent: string) {
    this.userAgent = userAgent;
  }

  /**
   * The reasons held, once any download due has been started. Waits only when none are held, for the
   * download in progress and no longer than `MAX_WAIT_MS` past its start; `undefined` when that
   * passes, the download fails, or the last one failed too recently to try again. Rejects only with
   * the reason of `signal`, the caller's own, which ends its wait and leaves the download running.
   */
  async read(signal: AbortSignal): Promise<RetractionReasons | undefined> {
    signal.throwIfAborted();
    if (!this.download && Date.now() >= this.dueAt && !this.shutdown.signal.aborted) {
      const ended = this.refresh().finally(() => {
        this.download = undefined;
      });
      this.download = { ended, startedAt: Date.now() };
    }
    if (!this.held && this.download) {
      const { ended, startedAt } = this.download;
      const { promise: givenUp, resolve: giveUp } = Promise.withResolvers<void>();
      const stop = () => giveUp();
      const timer = setTimeout(stop, Math.max(0, startedAt + MAX_WAIT_MS - Date.now()));
      signal.addEventListener('abort', stop, { once: true });
      await Promise.race([ended, givenUp]);
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      signal.throwIfAborted();
    }
    return this.held;
  }

  /** Stop the download in progress, and start no other. Resolves once it has ended. */
  async close(): Promise<void> {
    this.shutdown.abort();
    await this.download?.ended;
  }

  /** Replace what is held with the file as it is now, or keep it when that fails. */
  private async refresh(): Promise<void> {
    const context = requestContextService.createRequestContext({
      operation: 'readRetractionWatch',
    });
    const startedAt = Date.now();
    try {
      this.held = await this.fetchReasons();
      this.dueAt = Date.now() + MAX_AGE_MS;
      logger.info(
        `Retraction Watch data read: ${this.held.byRecordId.size} records in ${Date.now() - startedAt} ms.`,
        context,
      );
    } catch (err) {
      if (this.shutdown.signal.aborted) return;
      this.dueAt = Date.now() + RETRY_AFTER_MS;
      logger.warning(`Retraction Watch data not read: ${causeOf(err)}`, context);
    }
  }

  /** Request the file, conditionally when a copy is held, and read it as it arrives. */
  private async fetchReasons(): Promise<NonNullable<typeof this.held>> {
    const limit = new AbortController();
    const abortAfter = (ms: number, message: string) =>
      setTimeout(() => limit.abort(timeout(message)), ms);
    const idle = () =>
      abortAfter(IDLE_LIMIT_MS, `No byte arrived for ${IDLE_LIMIT_MS / 1000} seconds.`);
    const totalTimer = abortAfter(
      DOWNLOAD_LIMIT_MS,
      `The download did not end within ${DOWNLOAD_LIMIT_MS / 1000} seconds.`,
    );
    let idleTimer = idle();
    try {
      const response = await fetch(DATA_URL, {
        signal: AbortSignal.any([this.shutdown.signal, limit.signal]),
        headers: {
          'User-Agent': this.userAgent,
          // A compressed body that is cut off can end without an error; a plain one can't.
          'Accept-Encoding': 'identity',
          ...(this.held?.etag && { 'If-None-Match': this.held.etag }),
        },
      });
      if (response.status === 304 && this.held) return { ...this.held, readAt: new Date() };
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw serviceUnavailable(`The data's host answered HTTP ${response.status}.`);
      }
      const byRecordId = new Map<string, RetractionRecord>();
      const reader = recordsReader(byRecordId);
      for await (const chunk of response.body) {
        clearTimeout(idleTimer);
        idleTimer = idle();
        reader.push(chunk);
      }
      reader.end();
      return { byRecordId, readAt: new Date(), etag: response.headers.get('etag') };
    } finally {
      clearTimeout(totalTimer);
      clearTimeout(idleTimer);
    }
  }
}

// --- Init/accessor pattern ---

let _service: RetractionWatchService | undefined;

export function initRetractionWatchService(
  config: Pick<AppConfig, 'mcpServerName' | 'mcpServerVersion'>,
): void {
  _service = new RetractionWatchService(`${config.mcpServerName}/${config.mcpServerVersion}`);
}

export function getRetractionWatchService(): RetractionWatchService {
  if (!_service) {
    throw new Error(
      'RetractionWatchService not initialized — call initRetractionWatchService() in setup()',
    );
  }
  return _service;
}
