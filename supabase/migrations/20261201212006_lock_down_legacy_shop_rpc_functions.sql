-- Legacy balance mutation and inventory lookup functions must never be callable
-- directly by browser roles. The Node application uses its service-role client.
REVOKE ALL ON FUNCTION public.increment_shrekcoins(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_shrekcoins(uuid, integer) TO service_role;

REVOKE ALL ON FUNCTION public.get_user_inventory(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_user_inventory(uuid) TO service_role;
