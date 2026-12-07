import { createTestDb, balanceOf, type TestDb } from '../testing/testDb.ts';
import { expectLedgerClean, expectPermissionDenied, fundedUser } from './helpers.ts';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

describe('admin_delete_account', () => {
  it('explains the problem first: a user with ledger history cannot be DELETEd', async () => {
    const u = await fundedUser(db);
    await expect(db.admin.query('DELETE FROM users WHERE id = $1', [u.id])).rejects.toThrow();
  });

  it('deletes a funded person at once, keeps the ledger balanced and frees the username', async () => {
    const u = await fundedUser(db);
    const r = await db.admin.query<{ name: string }>('SELECT admin_delete_account($1) AS name', [
      `@${u.username.toUpperCase()}`,
    ]);
    expect(r.rows[0]!.name).toMatch(/^deleted_/);

    const gone = await db.admin.query<{ disabled: boolean }>(
      'SELECT disabled_at IS NOT NULL AS disabled FROM users WHERE id = $1',
      [u.id],
    );
    expect(gone.rows[0]!.disabled).toBe(true);
    expect(await balanceOf(db, u.id)).toBe(0);
    await expectLedgerClean(db);

    // the old username is free again
    const taken = await db.admin.query('SELECT 1 FROM profiles WHERE lower(username) = $1', [
      u.username.toLowerCase(),
    ]);
    expect(taken.rowCount).toBe(0);
  });

  it('refuses an unknown name and a person who is already deleted', async () => {
    await expect(db.admin.query(`SELECT admin_delete_account('nobody_here_1234')`)).rejects.toThrow(
      'dyce:user_not_found',
    );
    const u = await fundedUser(db);
    await db.admin.query('SELECT admin_delete_account($1)', [u.username]);
    // the name is now anonymised, so the old name no longer finds anybody
    await expect(db.admin.query('SELECT admin_delete_account($1)', [u.username])).rejects.toThrow(
      'dyce:user_not_found',
    );
  });

  it('is not available to the API role', async () => {
    const u = await fundedUser(db);
    await expectPermissionDenied(db.app.query('SELECT admin_delete_account($1)', [u.username]));
  });
});
