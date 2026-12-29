import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const botToken = Deno.env.get("BOT_TOKEN")!;
const supabase = createClient(supabaseUrl, serviceKey);

const MINI_APP_URL = "https://freelance-nah.pages.dev/"; // https://freelance-mini-app.pages.dev

function priceLabel(order: any): string {
  if (order.price) return `💰 ${order.price} ${order.currency ?? ""}`.trim();
  const text = `${order.title} ${order.description}`.toLowerCase();
  if (/договорн|обсужда|negotiable/.test(text)) return "💰 Оплата: договорная";
  return "💰 Оплата не указана";
}

function sourceLabel(order: any): string {
  return order.source?.platform === "telegram" ? "🟦 Telegram" : `🌐 ${order.source?.name ?? "—"}`;
}

function langLabel(lang: string | null): string {
  if (lang === "en") return "🇬🇧 EN";
  if (lang === "uk") return "🇺🇦 UA";
  if (lang === "ru") return "🏳️ RU";
  return "";
}

async function sendTelegramMessage(chatId: number, text: string) {
  const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[{ text: "Открыть Mini App", web_app: { url: MINI_APP_URL } }]],
      },
    }),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(`telegram error: ${JSON.stringify(data)}`);
}

// Разворачивает псевдо-id "telegram-group" (используется во фронтенде для группировки всех Telegram-источников)
// в реальные UUID источников, чтобы запрос к базе не падал с ошибкой типа.
async function expandSourceIds(sourceValues: string[]): Promise<string[]> {
  if (!sourceValues.includes("telegram-group")) return sourceValues;
  const { data: tgSources } = await supabase
    .from("sources")
    .select("id")
    .eq("platform", "telegram");
  const tgIds = (tgSources ?? []).map((s: any) => s.id);
  return [...sourceValues.filter((v) => v !== "telegram-group"), ...tgIds];
}

async function buildOrdersQuery(filters: any, cursor: string) {
  let query = supabase
    .from("orders")
    .select("*, source:sources(name, platform)")
    .gt("created_at", cursor)
    .order("created_at", { ascending: true });

  if (filters?.category) query = query.contains("categories", [filters.category]);
  if (filters?.languages?.length) query = query.in("language", filters.languages);
  if (filters?.priceFrom != null) query = query.gte("price", filters.priceFrom);
  if (filters?.priceTo != null) query = query.lte("price", filters.priceTo);
  if (filters?.noPortfolio) query = query.eq("requires_portfolio", false);
  if (filters?.noTest) query = query.eq("has_test_task", false);
  if (filters?.urgent) query = query.eq("is_urgent", true);
  if (filters?.sources?.length) {
    const ids = await expandSourceIds(filters.sources);
    if (ids.length) query = query.in("source_id", ids);
  }
  if (filters?.search) {
    const q = filters.search.replace(/[,()%]/g, "");
    query = query.or(`title.ilike.%${q}%,description.ilike.%${q}%`);
  }
  return query;
}

Deno.serve(async () => {
  const { data: savedFilters, error } = await supabase
    .from("saved_filters")
    .select("*, user:users(telegram_id)");

  if (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }

  const results: Record<string, unknown> = {};

  for (const sf of savedFilters ?? []) {
    const cursor = sf.last_notified_at ?? new Date(Date.now() - 15 * 60000).toISOString();
    const now = new Date().toISOString();

    try {
      const query = await buildOrdersQuery(sf.filter_json, cursor);
      const { data: orders, error: qError } = await query;
      if (qError) throw qError;

      if (orders && orders.length > 0 && sf.user?.telegram_id) {
        let text: string;
        if (orders.length === 1) {
          const o = orders[0];
          text = `🔥 <b>Новый заказ по вашим фильтрам!</b>\n\n🎬 ${escapeHtml(o.title)}\n${priceLabel(o)}\n${sourceLabel(o)} ${langLabel(o.language)}`;
        } else {
          text = `🔥 <b>Найдено ${orders.length} новых заказов по вашим фильтрам "${escapeHtml(sf.name ?? "без названия")}".</b>`;
        }
        await sendTelegramMessage(sf.user.telegram_id, text);
        results[sf.id] = { notified: orders.length };
      } else {
        results[sf.id] = { notified: 0 };
      }

      await supabase.from("saved_filters").update({ last_notified_at: now }).eq("id", sf.id);
    } catch (e) {
      results[sf.id] = { error: (e as Error).message };
    }
  }

  return new Response(JSON.stringify(results, null, 2), {
    headers: { "Content-Type": "application/json" },
  });
});

function escapeHtml(str: string): string {
  return (str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}