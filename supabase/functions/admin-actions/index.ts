import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const adminTelegramId = Deno.env.get("ADMIN_TELEGRAM_ID")!;
const supabase = createClient(supabaseUrl, serviceKey);

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const part = token.split(".")[1];
    const normalized = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "");
  const payload = token ? decodeJwtPayload(token) : null;
  const telegramId = payload?.telegram_id != null ? String(payload.telegram_id) : null;

  if (!telegramId || telegramId !== adminTelegramId) {
    return json({ error: "forbidden" }, 403);
  }

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    // no body
  }
  const action = body.action;

  try {
    if (action === "whoami") {
      return json({ isAdmin: true });
    }

    if (action === "hide_order") {
      if (!body.orderId) return json({ error: "orderId required" }, 400);
      const { error } = await supabase.from("orders").update({ admin_hidden: true }).eq("id", body.orderId);
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "restore_order") {
      if (!body.orderId) return json({ error: "orderId required" }, 400);
      const { error } = await supabase.from("orders").update({ admin_hidden: false }).eq("id", body.orderId);
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "hide_client") {
      if (!body.contactKey) return json({ error: "contactKey required" }, 400);
      const { error } = await supabase
        .from("admin_hidden_clients")
        .upsert({ contact_key: body.contactKey, label: body.label ?? null });
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "restore_client") {
      if (!body.contactKey) return json({ error: "contactKey required" }, 400);
      const { error } = await supabase.from("admin_hidden_clients").delete().eq("contact_key", body.contactKey);
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "list_hidden") {
      const { data: orders, error: ordersError } = await supabase
        .from("orders")
        .select("id, title, created_at")
        .eq("admin_hidden", true)
        .order("created_at", { ascending: false })
        .limit(200);
      if (ordersError) throw ordersError;

      const { data: clients, error: clientsError } = await supabase
        .from("admin_hidden_clients")
        .select("contact_key, label, hidden_at")
        .order("hidden_at", { ascending: false })
        .limit(200);
      if (clientsError) throw clientsError;

      return json({ orders: orders ?? [], clients: clients ?? [] });
    }

    return json({ error: "unknown action" }, 400);
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});
