CREATE TABLE public.circuit_trial_credential (
  slot uuid PRIMARY KEY,
  sealed text NOT NULL CHECK (sealed ~ '^[0-9a-f]{32,512}$' AND length(sealed) % 2 = 0),
  expires_at timestamptz NOT NULL
);
ALTER TABLE public.circuit_trial_credential ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.circuit_trial_credential FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.circuit_trial_read(p_slot uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $body$
  SELECT sealed FROM public.circuit_trial_credential
  WHERE slot = p_slot AND expires_at > statement_timestamp()
$body$;
REVOKE ALL ON FUNCTION public.circuit_trial_read(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.circuit_trial_read(uuid) TO anon;
