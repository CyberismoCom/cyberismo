// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** An event stream being read, with the text read but not yet used. */
export interface EventStream {
  reader: ReadableStreamDefaultReader<Uint8Array>;
  text: string;
}

const open: EventStream[] = [];

/** Reads the event stream of `response`; cancelStreams ends it. */
export function eventStream(response: Response): EventStream {
  const stream = { reader: response.body!.getReader(), text: '' };
  open.push(stream);
  return stream;
}

/** Ends the event streams read since the last call. */
export async function cancelStreams(): Promise<void> {
  await Promise.all(open.splice(0).map(({ reader }) => reader.cancel()));
}

// Rejects with `message` if `read` takes longer than `timeoutMs`.
async function within<T>(
  read: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timer!: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  try {
    return await Promise.race([timeout, read]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The data of the next event `name` on the stream; earlier events are
 * skipped. Rejects if the stream ends first, or with `Missing <name>` if
 * no such event comes in `timeoutMs`.
 */
export function nextEvent(
  stream: EventStream,
  name: string,
  timeoutMs = 5000,
): Promise<Record<string, unknown>> {
  const decoder = new TextDecoder();
  return within(
    (async () => {
      for (;;) {
        const blocks = stream.text.split('\n\n');
        stream.text = blocks.pop()!;
        for (const [index, block] of blocks.entries()) {
          if (!block.includes(`event: ${name}\n`)) continue;
          stream.text = [...blocks.slice(index + 1), stream.text].join('\n\n');
          const data = block
            .split('\n')
            .find((line) => line.startsWith('data: '))!;
          return JSON.parse(data.slice(6));
        }
        const { value, done } = await stream.reader.read();
        if (done) throw new Error('Stream closed');
        stream.text += decoder.decode(value, { stream: true });
      }
    })(),
    timeoutMs,
    `Missing ${name}`,
  );
}

/** Resolves if the stream ends in `timeoutMs`, skipping what is left on it. */
export function ends(stream: EventStream, timeoutMs = 5000): Promise<void> {
  return within(
    (async () => {
      for (;;) {
        const { done } = await stream.reader.read();
        if (done) return;
      }
    })(),
    timeoutMs,
    'Stream did not end',
  );
}
