-- Las funciones de trigger no son API: nadie las llama por RPC.
revoke all on function public.log_change(), public.events_living() from public, anon, authenticated;
