CREATE TABLE public.circuit_trial_lease (
  slot uuid PRIMARY KEY,
  sealed text NOT NULL CHECK (sealed ~ '^[0-9a-f]+$' AND length(sealed) BETWEEN 32 AND 512 AND length(sealed) % 2 = 0),
  expires_at timestamptz NOT NULL
);
ALTER TABLE public.circuit_trial_lease ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.circuit_trial_lease FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.circuit_trial_read(p_slot uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $body$
  SELECT sealed FROM public.circuit_trial_lease
  WHERE slot = p_slot AND expires_at > statement_timestamp()
$body$;

SELECT cron.schedule('purge-circuit-trial-20261203', '* * * * *', $job$
  DELETE FROM public.circuit_trial_lease WHERE expires_at <= statement_timestamp();
  SELECT cron.unschedule('purge-circuit-trial-20261203')
  WHERE statement_timestamp() >= TIMESTAMPTZ '2026-12-04 00:00:00+08';
$job$);
