export function* slugs(base: string, limit: number) {
  for (let n = 1; n <= limit; n++) {
    const suffix = n === 1 ? "" : `-${n}`;
    yield base.slice(0, 64 - suffix.length).replace(/-+$/, "") + suffix;
  }
}
