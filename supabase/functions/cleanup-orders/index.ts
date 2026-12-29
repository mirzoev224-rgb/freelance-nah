import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const supabase = createClient(supabaseUrl, serviceKey);

const MAX_AGE_DAYS = 30;
const LINK_CHECK_BATCH = 30;
const RECHECK_AFTER_DAYS = 3;

Deno.serve(async () => {
  const results: Record<string, unknown> = {};

  // 1. удаляем заказы старше 30 дней
  const cutoff = new Date(Date.now() - MAX_AGE_DAYS * 86400000).toISOString();
  const { data: deletedOld, error: ageError } = await supabase
    .from("orders")
    .delete()
    .lt("created_at", cutoff)
    .select("id");

  results.deletedByAge = ageError ? { error: ageError.message } : (deletedOld?.length ?? 0);

  // 2. проверяем часть заказов на дохлую ссылку (не старше 3 дней с прошлой проверки)
  const recheckCutoff = new Date(Date.now() - RECHECK_AFTER_DAYS * 86400000).toISOString();
  const { data: toCheck, error: selectError } = await supabase
    .from("orders")
    .select("id, original_url, link_checked_at")
    .or(`link_checked_at.is.null,link_checked_at.lt.${recheckCutoff}`)
    .order("link_checked_at", { ascending: true, nullsFirst: true })
    .limit(LINK_CHECK_BATCH);

  if (selectError) {
    results.linkCheck = { error: selectError.message };
    return new Response(JSON.stringify(results, null, 2), { headers: { "Content-Type": "application/json" } });
  }

  let deadLinks = 0;
  let checked = 0;

  for (const order of toCheck ?? []) {
    try {
      const res = await fetch(order.original_url, {
        method: "HEAD",
        headers: { "User-Agent": "Mozilla/5.0 (compatible; freelance-mini-app/1.0)" },
        redirect: "follow",
      });

      if (res.status === 404 || res.status === 410) {
        await supabase.from("orders").delete().eq("id", order.id);
        deadLinks++;
      } else {
        await supabase.from("orders").update({ link_checked_at: new Date().toISOString() }).eq("id", order.id);
      }
      checked++;
    } catch {
      // сетевая ошибка / таймаут — не считаем ссылку мёртвой, просто пробуем в следующий раз
      await supabase.from("orders").update({ link_checked_at: new Date().toISOString() }).eq("id", order.id);
    }
  }

  results.linkCheck = { checked, deadLinksRemoved: deadLinks };

  return new Response(JSON.stringify(results, null, 2), {
    headers: { "Content-Type": "application/json" },
  });
});