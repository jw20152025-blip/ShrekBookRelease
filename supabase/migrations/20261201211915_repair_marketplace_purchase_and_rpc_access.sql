CREATE OR REPLACE FUNCTION public.purchase_shop_item(p_buyer_id uuid, p_item_id bigint)
RETURNS TABLE(
  item_price bigint,
  tax_amount bigint,
  seller_amount bigint,
  buyer_shrekcoins bigint,
  seller_id uuid
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $function$
DECLARE
  v_price bigint;
  v_seller_id uuid;
  v_buyer_balance bigint;
  v_tax_rate numeric := 0.125;
  v_house_reduction numeric := 0;
  v_tax bigint;
  v_seller_amount bigint;
BEGIN
  IF p_buyer_id IS NULL OR p_item_id IS NULL OR p_item_id <= 0 THEN
    RAISE EXCEPTION 'Invalid purchase request.';
  END IF;

  SELECT si.price, si.user_id INTO v_price, v_seller_id
  FROM public.shop_items si
  WHERE si.id = p_item_id AND si.active = true
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'This item is not currently for sale.'; END IF;
  IF v_seller_id IS NULL THEN RAISE EXCEPTION 'This item has no seller.'; END IF;
  IF v_seller_id = p_buyer_id THEN RAISE EXCEPTION 'You cannot purchase your own item.'; END IF;

  PERFORM 1
  FROM public.profiles p
  WHERE p.id IN (p_buyer_id, v_seller_id)
  ORDER BY p.id
  FOR UPDATE;

  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_seller_id) THEN
    RAISE EXCEPTION 'Seller profile not found.';
  END IF;

  SELECT p.shrekcoins INTO v_buyer_balance
  FROM public.profiles p WHERE p.id = p_buyer_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Buyer profile not found.'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_shop_items usi
    WHERE usi.user_id = p_buyer_id AND usi.item_id = p_item_id
  ) THEN
    RAISE EXCEPTION 'You already own this item.';
  END IF;

  SELECT COALESCE(MAX(ht.tax_reduction), 0) INTO v_house_reduction
  FROM public.house_members hm
  JOIN public.houses h ON h.id = hm.house_id
  JOIN public.house_types ht ON ht.id = h.house_type_id
  WHERE hm.user_id = p_buyer_id;

  SELECT GREATEST(
    COALESCE(v_house_reduction, 0),
    COALESCE((
      SELECT MAX(ht.tax_reduction)
      FROM public.houses h
      JOIN public.house_types ht ON ht.id = h.house_type_id
      WHERE h.owner_id = p_buyer_id
    ), 0)
  ) INTO v_house_reduction;

  v_tax_rate := GREATEST(0, 0.125 - COALESCE(v_house_reduction, 0));
  v_tax := FLOOR(v_price * v_tax_rate)::bigint;
  v_seller_amount := v_price - v_tax;

  IF v_buyer_balance < v_price THEN
    RAISE EXCEPTION 'You do not have enough ShrekCoins.';
  END IF;

  UPDATE public.profiles SET shrekcoins = shrekcoins - v_price WHERE id = p_buyer_id;
  UPDATE public.profiles SET shrekcoins = shrekcoins + v_seller_amount WHERE id = v_seller_id;

  DELETE FROM public.user_shop_items
  WHERE user_id = v_seller_id AND item_id = p_item_id;

  INSERT INTO public.user_shop_items(user_id, item_id, purchased_at, equipped)
  VALUES (p_buyer_id, p_item_id, now(), false);

  UPDATE public.shop_items SET active = false WHERE id = p_item_id;
  DELETE FROM public.marketplace_listings
  WHERE item_id = p_item_id AND seller_id = v_seller_id;

  INSERT INTO public.marketplace_sales(
    item_id, seller_id, buyer_id, price, tax, seller_amount, created_at
  )
  VALUES (p_item_id, v_seller_id, p_buyer_id, v_price, v_tax, v_seller_amount, now());

  RETURN QUERY
  SELECT v_price, v_tax, v_seller_amount, p.shrekcoins, v_seller_id
  FROM public.profiles p WHERE p.id = p_buyer_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.buy_shop_item(uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purchase_shop_item(uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.buy_shop_item(uuid, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.purchase_shop_item(uuid, bigint) TO service_role;
