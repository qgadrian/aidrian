// The stdin of a command a test runs in its own process (test/cli-call.mjs, test/command-call.mjs): a reader of the text
// `input` that takes readFileSync's options. The first read gives all of it, in the encoding asked for or as bytes, and
// each later one gives nothing, as a pipe read to its end does. A read that throws takes nothing.
export function stdinReader(input) {
  if (typeof input !== 'string') throw new TypeError('`input` is text: a command that reads anything else runs as a process');
  let left = Buffer.from(input);
  return (options) => {
    const encoding = typeof options === 'string' ? options : options?.encoding;
    if (encoding && !Buffer.isEncoding(encoding)) throw new TypeError(`no such encoding: ${encoding}`);
    const read = encoding ? left.toString(encoding) : left;
    left = Buffer.alloc(0);
    return read;
  };
}
