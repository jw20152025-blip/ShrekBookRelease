-- Marketplace data is accessed through authenticated Node API routes only.
-- Browser pages do not query these tables directly; the server uses service_role.
REVOKE ALL ON TABLE
  public.shop_items,
  public.marketplace_listings,
  public.marketplace_sales,
  public.user_shop_items,
  public.user_items,
  public.user_inventory
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  public.shop_items,
  public.marketplace_listings,
  public.marketplace_sales,
  public.user_shop_items,
  public.user_items,
  public.user_inventory
TO service_role;

ALTER FUNCTION public.increment_shrekcoins(uuid, integer)
SET search_path = public;
