import { Readable } from 'stream';

/**
 * Collects serialized rows and hands them to a ClickHouse insert in chunks.
 *
 * The HTTP client writes whatever it is given straight to the socket, so a row at a time means one chunked-encoding
 * frame per row: at mainnet size that is 2.4M socket writes for a single epoch. Rows are therefore accumulated into
 * a string and pushed once it is worth a write.
 *
 * `push` is synchronous and `flush` is where the producer waits for the consumer, so a caller can serialize a run of
 * rows and then yield once.
 */
export class RowSink {
  public readonly stream: Readable;

  private rows = '';
  private resume: (() => void) | null = null;
  private failure: Error | null = null;
  private ended = false;

  /** @param chunkBytes the smallest buffer worth a socket write. */
  public constructor(private readonly chunkBytes: number) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const sink = this;
    this.stream = new Readable({
      read() {
        sink.wake();
      },
      destroy(error, callback) {
        // The insert failed, or the client tore the request down: stop the producer instead of waiting for a
        // 'read' that will never come. A stream closing itself once the body is complete is not a failure.
        if (error || !sink.ended) sink.fail(error ?? new Error('insert stream was destroyed'));
        callback(error);
      },
    });
    // A destroyed stream emits 'error', and an 'error' nobody listens to takes the process down. The insert
    // promise and `failure` already carry the reason, so this listener only keeps the event from being unhandled
    // in the window before the client pipes the stream into its request.
    this.stream.on('error', () => undefined);
  }

  /** Queues a row. Nothing reaches the socket until `flush`. */
  public push(row: string): void {
    this.rows += row;
  }

  /** Writes the queued rows out when they are worth a chunk, and waits if the consumer is behind. */
  public async flush(force = false): Promise<void> {
    if (this.failure) throw this.failure;
    if (!this.rows.length || (!force && this.rows.length < this.chunkBytes)) return;
    const chunk = this.rows;
    this.rows = '';
    if (!this.stream.push(chunk)) await this.wait();
  }

  /** Writes whatever is left and closes the request body. */
  public async end(): Promise<void> {
    await this.flush(true);
    this.ended = true;
    this.stream.push(null);
  }

  /** Releases a producer waiting in `flush` and makes every later call throw. */
  public fail(error: Error): void {
    this.failure ??= error;
    this.wake();
  }

  private wake(): void {
    const resume = this.resume;
    this.resume = null;
    resume?.();
  }

  private wait(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.resume = () => (this.failure ? reject(this.failure) : resolve());
    });
  }
}
