CREATE EXTENSION IF NOT EXISTS pg_cron;
SELECT cron.schedule('purge-circuit-trial-20261203', '* * * * *', $job$
  DELETE FROM public.circuit_trial_credential WHERE expires_at <= statement_timestamp();
  SELECT cron.unschedule('purge-circuit-trial-20261203')
  WHERE statement_timestamp() >= TIMESTAMPTZ '2026-12-04 00:00:00+08';
$job$);
