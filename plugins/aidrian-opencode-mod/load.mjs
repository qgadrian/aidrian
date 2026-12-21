// OpenCode hashes every file a local plugin imports, twice per load, before the terminal is usable.
// The computed specifier keeps command-only modules out of that graph; they load on first use.
export const load = path => import(new URL(path, import.meta.url).href);
