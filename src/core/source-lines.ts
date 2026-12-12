/**
 * Each parser makes a few ordered passes over the same UTF-16 source.
 * Count newlines once per pass, restarting only when a match moves backwards.
 */
export function createLineLookup(source: string): (offset: number) => number {
  let cursor = 0;
  let line = 1;
  return (offset) => {
    if (offset < cursor) {
      cursor = 0;
      line = 1;
    }
    while (cursor < offset && cursor < source.length) {
      if (source.charCodeAt(cursor++) === 10) line++;
    }
    return line;
  };
}
