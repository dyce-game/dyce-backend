-- Date of birth (replaces asking for a birth year). Asked once, in onboarding (optional, it can be skipped) or, if it
-- was skipped, the first time someone sends or accepts a Pool game; never asked again once it exists.
--
--   profiles.birth_date  the date itself. birth_year is still filled from it, because what already reads the year
--                        (the Pool "age answered" check, the data export) keeps working; is_adult is decided from the
--                        full date: 18 or older today.
--   onboarding.birthdate true when the step was skipped; an answered age (date or year) also counts as the step.

ALTER TABLE profiles ADD COLUMN birth_date date CHECK (birth_date IS NULL OR birth_date >= DATE '1900-01-01');

-- Set once, for both the date and the year. Without this a minor could retry dates until one passes.
-- It also fixes deleting the account of someone who had answered the age gate: anonymise_account clears the year, and
-- the old trigger (year only, no exception) refused that. Clearing is allowed only inside anonymise_account, which
-- says so with a transaction-local setting just before it clears the profile.
CREATE OR REPLACE FUNCTION profiles_birth_year_set_once() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('dyce.anonymising', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF (OLD.birth_year IS NOT NULL AND NEW.birth_year IS DISTINCT FROM OLD.birth_year)
     OR (OLD.birth_date IS NOT NULL AND NEW.birth_date IS DISTINCT FROM OLD.birth_date) THEN
    RAISE EXCEPTION 'dyce:age_already_set';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER profiles_birth_year_once ON profiles;
CREATE TRIGGER profiles_birth_year_once
  BEFORE UPDATE OF birth_year, birth_date ON profiles
  FOR EACH ROW EXECUTE FUNCTION profiles_birth_year_set_once();

-- Everyone who exists already is past onboarding: the new step must not send them back. (If they never gave an age,
-- the Pool age gate asks for the date the first time they use Pool.)
UPDATE profiles SET onboarding = onboarding || '{"birthdate": true}'::jsonb;

-- Deleting an account forgets the date of birth as well as the year (0032's function, with birth_date added).
CREATE OR REPLACE FUNCTION anonymise_account(p_user uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  d account_deletions;
  r record;
  v_old bytea;
  v_old_email bytea;
  v_balance bigint;
BEGIN
  SELECT * INTO d FROM account_deletions WHERE user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'dyce:no_deletion_request'; END IF;
  IF d.completed_at IS NOT NULL THEN RETURN true; END IF;
  IF d.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'dyce:deletion_cancelled'; END IF;

  IF EXISTS (SELECT 1 FROM space_members sm JOIN spaces s ON s.id = sm.space_id
              WHERE sm.user_id = p_user AND sm.left_at IS NULL AND s.status IN ('waiting', 'live')) THEN
    UPDATE account_deletions SET attempts = attempts + 1, last_note = 'still in a space' WHERE user_id = p_user;
    RETURN false;
  END IF;

  -- open games: cancel them; Pool stakes (both players') go back first
  FOR r IN
    SELECT m.id, m.mode FROM matches m JOIN match_players mp ON mp.match_id = m.id
     WHERE mp.user_id = p_user AND m.status IN ('invited', 'countered', 'active') AND m.space_id IS NULL
     ORDER BY m.id
  LOOP
    IF r.mode = 'pool' THEN
      PERFORM refund_match(r.id, 'cancelled');
    ELSE
      UPDATE matches SET status = 'cancelled', finished_at = coalesce(finished_at, now()) WHERE id = r.id;
    END IF;
  END LOOP;

  -- money requests that are still open
  FOR r IN SELECT code FROM payment_requests WHERE requester = p_user AND status = 'open' LOOP
    PERFORM cancel_payment_request(r.code, p_user);
  END LOOP;

  -- the balance goes to zero (it was virtual: nothing is paid out)
  PERFORM 1 FROM wallets WHERE user_id = p_user FOR UPDATE;
  SELECT balance_kobo INTO v_balance FROM wallets WHERE user_id = p_user;
  IF coalesce(v_balance, 0) > 0 THEN
    PERFORM _ledger_post(
      'adjust', 'account_delete:' || p_user, NULL,
      jsonb_build_object('reason', 'account_deleted', 'user_id', p_user),
      jsonb_build_array(
        jsonb_build_object('account', _wallet_account(p_user), 'amount', -v_balance),
        jsonb_build_object('account', _system_account('system_adjust'), 'amount', v_balance)
      )
    );
  END IF;

  -- the person: free the number and the name, drop everything personal that is not history
  SELECT phone_hash, email_hash INTO v_old, v_old_email FROM users WHERE id = p_user;
  DELETE FROM otp_challenges WHERE phone_hash = v_old OR email_hash = v_old_email;
  DELETE FROM sms_invites WHERE phone_hash = v_old OR inviter_id = p_user;
  UPDATE users
     SET disabled_at = coalesce(disabled_at, now()),
         phone_hash = decode(md5('deleted:' || p_user::text || random()::text), 'hex'),
         email_hash = NULL, email_hint = NULL, email_verified_at = NULL
   WHERE id = p_user;
  PERFORM set_config('dyce.anonymising', 'on', true); -- lets the age be cleared (profiles_birth_year_set_once)
  UPDATE profiles
     SET username = 'deleted_' || substr(md5(p_user::text), 1, 8), display_name = 'Deleted player',
         avatar = '{}'::jsonb, birth_year = NULL, birth_date = NULL, city = NULL, is_adult = false, show_online = false,
         request_policy = 'nobody', level = 1, xp = 0, last_seen_at = NULL
   WHERE id = p_user;
  DELETE FROM refresh_tokens WHERE user_id = p_user;
  DELETE FROM push_tokens WHERE user_id = p_user;
  DELETE FROM contact_links WHERE owner_id = p_user OR contact_user_id = p_user;
  DELETE FROM contact_lookups WHERE user_id = p_user;
  DELETE FROM friendships WHERE user_low = p_user OR user_high = p_user;
  DELETE FROM blocks WHERE blocker_id = p_user OR blocked_id = p_user;
  DELETE FROM notifications WHERE user_id = p_user;
  DELETE FROM notification_prefs WHERE user_id = p_user;
  DELETE FROM search_usage WHERE user_id = p_user;
  DELETE FROM quick_match_tickets WHERE user_id = p_user;
  DELETE FROM xp_events WHERE user_id = p_user;
  DELETE FROM streaks WHERE user_id = p_user;
  DELETE FROM user_badges WHERE user_id = p_user;

  UPDATE account_deletions SET completed_at = now(), last_note = NULL WHERE user_id = p_user;
  RETURN true;
END;
$$;
