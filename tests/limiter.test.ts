import { describe, expect, it } from 'vitest';
import { Limiter } from '../server/db-postgres.ts';

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('Limiter (keeps queries in flight ≤ connections, so the pooler never sees pipelining)', () => {
  it('never runs more than the permits at once and runs everything in the end', async () => {
    const limiter = new Limiter(2);
    let running = 0;
    let peak = 0;
    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => limiter.run(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await tick();
      running -= 1;
      return n * 10;
    })));
    expect(peak).toBe(2);
    expect(results).toEqual([10, 20, 30, 40, 50]);
  });

  it('frees the slot when the task fails', async () => {
    const limiter = new Limiter(1);
    await expect(limiter.run(async () => { throw new Error('falhou'); })).rejects.toThrow('falhou');
    await expect(limiter.run(async () => 'ok')).resolves.toBe('ok');
  });
});
