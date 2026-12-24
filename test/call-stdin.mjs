// The stdin of a command a test runs in its own process (test/cli-call.mjs, test/command-call.mjs): a reader of `input`,
// text or bytes, that takes readFileSync's options. The first read gives all of it, in the encoding asked for or as bytes,
// and each later one gives nothing, as a pipe read to its end does.
export function stdinReader(input) {
  let left = Buffer.from(input);
  return (options) => {
    const bytes = left;
    left = Buffer.alloc(0);
    const encoding = typeof options === 'string' ? options : options?.encoding;
    return encoding ? bytes.toString(encoding) : bytes;
  };
}
