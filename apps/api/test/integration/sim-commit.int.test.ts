import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../../src/db/client.js';
import { seed } from '../../src/db/seed/seed.js';
import { commitDelivery, ensureCycle } from '../../src/modules/sim/commit.js';
import { openTestDb } from '../helpers/db.js';
import { createStream, isContiguous, projectionMismatches, streamSeqs } from '../helpers/sim.js';

let h: DbHandle;
beforeAll(async () => {
  h = openTestDb();
  await seed(h.pool);
});
afterAll(async () => {
  await h.close();
});

describe('commitDelivery', () => {
  it('IT-01: 300 deliveries give contiguous seqs and projections equal to a rebuild from balls', async () => {
    const { streamId } = await createStream(h.pool);
    await ensureCycle(h.pool, streamId);
    for (let i = 0; i < 300; i++) await commitDelivery(h.pool, streamId, { source: 'admin' });
    const seqs = await streamSeqs(h.pool, streamId);
    expect(seqs).toHaveLength(300);
    expect(isContiguous(seqs)).toBe(true);
    const stream = await h.pool.query<{ last_seq: number }>(
      'SELECT last_seq FROM match_streams WHERE id = $1',
      [streamId],
    );
    expect(stream.rows[0]?.last_seq).toBe(300);
    const innings = await h.pool.query<{ id: string }>(
      `SELECT i.id FROM innings i JOIN matches m ON m.id = i.match_id WHERE m.stream_id = $1`,
      [streamId],
    );
    expect(innings.rows.length).toBeGreaterThanOrEqual(2);
    for (const { id } of innings.rows) expect(await projectionMismatches(h.pool, id)).toEqual([]);
  }, 120_000);
});
