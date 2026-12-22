export async function mapLimited(items, limit, worker) {
  const list = [...items];
  const results = new Array(list.length);
  let next = 0;
  const width = Math.max(1, Math.min(limit, list.length));
  await Promise.all(Array.from({ length: width }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= list.length) return;
      results[index] = await worker(list[index], index);
    }
  }));
  return results;
}
