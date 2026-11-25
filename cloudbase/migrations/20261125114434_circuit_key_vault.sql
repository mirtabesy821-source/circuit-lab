CREATE TABLE public.circuit_key_vault (
  owner_id text PRIMARY KEY DEFAULT auth.uid(),
  iv text NOT NULL CHECK (length(iv) = 16),
  ciphertext text NOT NULL CHECK (length(ciphertext) BETWEEN 24 AND 4096)
);
ALTER TABLE public.circuit_key_vault ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.circuit_key_vault FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.circuit_key_vault TO authenticated;
CREATE POLICY circuit_key_owner ON public.circuit_key_vault
  FOR ALL TO authenticated USING (owner_id = (SELECT auth.uid()))
  WITH CHECK (owner_id = (SELECT auth.uid()));
