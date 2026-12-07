-- Deleting a person by hand (a test account, a deletion request that cannot wait out the grace period).
--
-- A row in `users` can never be deleted with DELETE: the person's wallet and ledger entries reference it and the ledger is
-- append-only (0004), so the table editor answers `dyce:ledger_is_append_only`. That is by design: the money history
-- outlives the person. What deletion means here is `anonymise_account` (0023/0032/0034): open games cancelled, Pool stakes
-- returned, the balance cleared by one balanced ledger entry, the phone number, email, name, avatar and date of birth
-- forgotten, sessions and friendships removed, the account disabled, the username freed (it becomes `deleted_<hash>`).
--
-- The app does this after a 30 day grace period (Settings > Delete account). This is the same thing now, for the owner
-- to run in the SQL editor:
--   SELECT admin_delete_account('kemdi.plays');
-- It returns the new, anonymised username. It is one statement, so it is all or nothing: a person who still sits in a
-- waiting or live space cannot be deleted yet (`dyce:still_in_space`); let the game finish or remove them from it first.
CREATE FUNCTION admin_delete_account(p_username text) RETURNS text
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_user uuid;
  v_name text;
BEGIN
  SELECT id INTO v_user FROM profiles WHERE lower(username) = lower(btrim(p_username, ' @'));
  IF v_user IS NULL THEN RAISE EXCEPTION 'dyce:user_not_found'; END IF;

  PERFORM request_account_deletion(v_user); -- raises dyce:account_deleted for a person that is already gone
  UPDATE account_deletions SET execute_after = now() WHERE user_id = v_user AND completed_at IS NULL;
  IF NOT anonymise_account(v_user) THEN RAISE EXCEPTION 'dyce:still_in_space'; END IF;

  SELECT username INTO v_name FROM profiles WHERE id = v_user;
  RETURN v_name;
END;
$$;

-- Owner tooling: never reachable through the API's role.
REVOKE EXECUTE ON FUNCTION admin_delete_account(text) FROM PUBLIC;
