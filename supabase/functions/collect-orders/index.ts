import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const supabase = createClient(supabaseUrl, serviceKey);

const DEDUP_WINDOW_DAYS = 3;
const CATEGORY_THRESHOLD = 4;

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&hellip;/g, "…")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s+/g, "\n")
    .trim();
}

function detectFlags(text: string) {
  const lower = text.toLowerCase();
  return {
    requires_portfolio: /портфолио|portfolio/.test(lower),
    has_test_task: /тестовое|test task|test project/.test(lower),
    is_urgent: /срочно|urgent|asap/.test(lower),
  };
}

function detectPrice(text: string): { price: number | null; currency: string | null } {
  let m = text.match(/(\d[\d\s]{1,9})\s*(руб|₽)/i);
  if (m) return { price: Number(m[1].replace(/\s/g, "")), currency: "RUB" };
  m = text.match(/\$\s?(\d[\d,]{1,9})/);
  if (m) return { price: Number(m[1].replace(/,/g, "")), currency: "USD" };
  m = text.match(/(\d[\d\s]{1,9})\s*(грн|uah)/i);
  if (m) return { price: Number(m[1].replace(/\s/g, "")), currency: "UAH" };
  return { price: null, currency: null };
}

function normalizeText(text: string): string {
  return (text || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/\s+/g, " ")
    .trim();
}

function hasWord(normalizedText: string, term: string): boolean {
  const normalizedTerm = normalizeText(term);
  const escaped = normalizedTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u");
  return pattern.test(normalizedText);
}

function hasRoot(normalizedText: string, term: string): boolean {
  const normalizedTerm = normalizeText(term);
  const escaped = normalizedTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}\\p{L}*`, "u");
  return pattern.test(normalizedText);
}

// ВАЖНО: раньше здесь были голые "портфолио"/"резюме"/"cv"/"кейс" — они должны
// были отсекать самопиар фрилансеров ("ищу работу, вот моё портфолио"), но по
// факту отсекали ЛЮБОЙ пост с этими словами, включая обычные вакансии, где
// работодатель просит прислать портфолио/резюме (что нормально для дизайна и
// т.п.) — то есть массово роняли настоящие вакансии. Теперь ловим только
// явно самореферентные формулировки ("моё портфолио", "мой cv" и т.п.).
const GLOBAL_BLACKLIST = [
  "моё резюме", "мое резюме", "моего резюме", "своё резюме", "свое резюме", "своего резюме",
  "my resume", "resume attached",
  "моё cv", "мое cv", "my cv", "мой cv", "своё cv", "свое cv",
  "моё портфолио", "мое портфолио", "своё портфолио", "свое портфолио",
  "my portfolio", "portfolio attached",
  "ищу работу", "looking for work", "open to work", "available for work",
  "предлагаю услуги", "мои услуги", "свои услуги", "мой опыт", "мой кейс",
  "обучение", "курс", "вебинар", "мастер-класс",
];

function shouldSkipPost(rawText: string): boolean {
  const normalized = normalizeText(rawText);
  if (/#резюме/.test(normalized)) return true;
  return GLOBAL_BLACKLIST.some((t) => hasWord(normalized, t));
}

interface WeightedTerm { term: string; weight: number; root?: boolean; }

const CATEGORY_RULES: Record<string, { whitelist: WeightedTerm[]; blacklist: WeightedTerm[] }> = {
  video_editing: {
    whitelist: [
      { term: "video editor", weight: 5 }, { term: "video editing", weight: 5 },
      { term: "youtube editor", weight: 4 }, { term: "shorts editor", weight: 3 },
      { term: "reels editor", weight: 3 }, { term: "монтаж", weight: 2, root: true },
      { term: "монтаж видео", weight: 5 }, { term: "видео монтаж", weight: 5 },
      { term: "монтажер", weight: 5 }, { term: "видеомонтаж", weight: 5 },
      { term: "видеомонтажер", weight: 5 }, { term: "premiere", weight: 4 },
      { term: "premiere pro", weight: 5 }, { term: "davinci", weight: 4 },
      { term: "resolve", weight: 3 }, { term: "final cut", weight: 4 },
      { term: "capcut", weight: 3 }, { term: "post-production", weight: 3 },
      { term: "постобработка", weight: 3 }, { term: "color grading", weight: 2 },
      { term: "цветокоррекция", weight: 3 }, { term: "subtitles", weight: 2 },
      { term: "субтитры", weight: 2 }, { term: "podcast editor", weight: 3 },
    ],
    blacklist: [
      { term: "ai", weight: -6 }, { term: "kling", weight: -8 }, { term: "veo", weight: -8 },
      { term: "runway", weight: -8 }, { term: "comfyui", weight: -8 }, { term: "midjourney", weight: -8 },
      { term: "flux", weight: -8 }, { term: "prompt engineer", weight: -8 }, { term: "smm", weight: -8 },
      { term: "marketing", weight: -6 }, { term: "manager", weight: -8 }, { term: "assistant", weight: -8 },
      { term: "recruiter", weight: -8 }, { term: "sales", weight: -8 }, { term: "devops", weight: -10 },
      { term: "backend", weight: -10 }, { term: "frontend", weight: -8 }, { term: "qa", weight: -8 },
      { term: "tester", weight: -8 }, { term: "unity", weight: -8 }, { term: "unreal", weight: -8 },
      { term: "animator", weight: -10 }, { term: "animation", weight: -8 }, { term: "rig", weight: -8 },
      { term: "rigger", weight: -10 }, { term: "3d", weight: -6 },
      { term: "інженер", weight: -8 }, { term: "инженер", weight: -8 }, { term: "engineer", weight: -6 },
      { term: "кабель", weight: -8 }, { term: "кабелю", weight: -8 }, { term: "кабелю", weight: -8 },
      { term: "зв'язку", weight: -8 }, { term: "зв'язок", weight: -8 },
      { term: "обладнання", weight: -6 }, { term: "оборудование", weight: -4 },
      { term: "електрозв'язку", weight: -8 }, { term: "монтажник", weight: -8 },
    ],
  },
  ai: {
    whitelist: [
      { term: "ai", weight: 2 }, { term: "ai creator", weight: 5 }, { term: "ai artist", weight: 5 },
      { term: "ai video", weight: 5 }, { term: "ai content", weight: 4 }, { term: "kling", weight: 5 },
      { term: "runway", weight: 5 }, { term: "veo", weight: 5 }, { term: "sora", weight: 5 },
      { term: "luma", weight: 4 }, { term: "comfyui", weight: 5 }, { term: "midjourney", weight: 5 },
      { term: "flux", weight: 5 }, { term: "stable diffusion", weight: 5 }, { term: "prompt engineer", weight: 5 },
      { term: "prompt creator", weight: 5 }, { term: "generative ai", weight: 5 },
      { term: "ai-видео", weight: 4 }, { term: "ai видео", weight: 4 },
    ],
    blacklist: [
      { term: "монтажер", weight: -6 }, { term: "видеомонтажер", weight: -6 },
      { term: "premiere", weight: -6 }, { term: "davinci", weight: -6 },
      { term: "final cut", weight: -6 }, { term: "capcut", weight: -6 },
    ],
  },
  design: {
    whitelist: [
      { term: "graphic designer", weight: 5 }, { term: "designer", weight: 2 }, { term: "дизайнер", weight: 2 },
      { term: "ui", weight: 2 }, { term: "ux", weight: 2 }, { term: "product designer", weight: 5 },
      { term: "web designer", weight: 5 }, { term: "motion designer", weight: 5 }, { term: "illustrator", weight: 4 },
      { term: "photoshop", weight: 4 }, { term: "figma", weight: 4 }, { term: "logo", weight: 3 },
      { term: "branding", weight: 3 }, { term: "banner", weight: 3 }, { term: "visual designer", weight: 4 },
      { term: "3d designer", weight: 4 },
      { term: "визуализация", weight: 3, root: true }, { term: "визуализатор", weight: 3, root: true },
      { term: "3d-художник", weight: 4, root: true }, { term: "3d художник", weight: 4, root: true },
      { term: "рендеринг", weight: 2, root: true },
    ],
    blacklist: [
      { term: "devops", weight: -8 }, { term: "backend", weight: -8 }, { term: "frontend", weight: -6 },
      { term: "qa", weight: -8 }, { term: "tester", weight: -8 }, { term: "manager", weight: -8 },
      { term: "assistant", weight: -8 }, { term: "recruiter", weight: -8 }, { term: "sales", weight: -8 },
      { term: "accountant", weight: -8 }, { term: "smm", weight: -6 }, { term: "монтажер", weight: -6 },
      { term: "ai creator", weight: -6 },
    ],
  },
  development: {
    whitelist: [
      { term: "frontend", weight: 3 }, { term: "backend", weight: 3 }, { term: "fullstack", weight: 4 },
      { term: "full-stack", weight: 4 }, { term: "developer", weight: 4 }, { term: "javascript", weight: 4 },
      { term: "typescript", weight: 4 }, { term: "react", weight: 4 }, { term: "vue", weight: 4 },
      { term: "angular", weight: 4 }, { term: "node.js", weight: 4 }, { term: "python", weight: 4 },
      { term: "java", weight: 3 }, { term: "kotlin", weight: 4 }, { term: "swift", weight: 4 },
      { term: "php", weight: 4 }, { term: "go", weight: 3 }, { term: "rust", weight: 4 },
      { term: "c#", weight: 4 }, { term: "c++", weight: 4 }, { term: "sql", weight: 3 },
      { term: "api", weight: 2 }, { term: "devops", weight: 4 }, { term: "docker", weight: 4 },
      { term: "kubernetes", weight: 4 },
    ],
    blacklist: [
      { term: "монтаж", weight: -8 }, { term: "video editor", weight: -8 }, { term: "designer", weight: -6 },
      { term: "motion designer", weight: -8 }, { term: "photoshop", weight: -8 }, { term: "figma", weight: -8 },
      { term: "smm", weight: -8 }, { term: "marketer", weight: -8 }, { term: "copywriter", weight: -8 },
    ],
  },
  marketing: {
    whitelist: [
      { term: "marketing", weight: 3 }, { term: "marketer", weight: 4 }, { term: "digital marketing", weight: 5 },
      { term: "performance marketing", weight: 5 }, { term: "ppc", weight: 4 }, { term: "google ads", weight: 5 },
      { term: "facebook ads", weight: 5 }, { term: "meta ads", weight: 5 }, { term: "seo", weight: 4 },
      { term: "smm", weight: 3 }, { term: "targetologist", weight: 5 }, { term: "email marketing", weight: 5 },
      { term: "crm", weight: 3 }, { term: "analytics", weight: 2 },
    ],
    blacklist: [
      { term: "backend", weight: -8 }, { term: "frontend", weight: -8 }, { term: "devops", weight: -8 },
      { term: "монтажер", weight: -8 }, { term: "video editor", weight: -8 }, { term: "designer", weight: -6 },
      { term: "ui", weight: -6 }, { term: "ux", weight: -6 }, { term: "ai creator", weight: -6 },
    ],
  },
};

function detectCategories(rawText: string, sourceName: string): string[] {
  const normalized = normalizeText(rawText);
  const result: string[] = [];
  for (const [cat, rules] of Object.entries(CATEGORY_RULES)) {
    let score = 0;
    const hits: string[] = [];
    for (const { term, weight, root } of rules.whitelist) {
      const matched = root ? hasRoot(normalized, term) : hasWord(normalized, term);
      if (matched) { score += weight; hits.push(`+${term}${root ? "*" : ""}(${weight})`); }
    }
    for (const { term, weight, root } of rules.blacklist) {
      const matched = root ? hasRoot(normalized, term) : hasWord(normalized, term);
      if (matched) { score += weight; hits.push(`${term}${root ? "*" : ""}(${weight})`); }
    }
    console.log(`[${sourceName}] category=${cat} score=${score} hits=[${hits.join(", ")}]`);
    if (score >= CATEGORY_THRESHOLD) result.push(cat);
  }
  return result;
}

function detectLanguage(text: string, fallback: string | null): string {
  const hasUkrainian = /[іїєґ]/i.test(text);
  const hasCyrillic = /[а-яё]/i.test(text);
  if (hasUkrainian) return "uk";
  if (hasCyrillic) return "ru";
  if (/[a-z]/i.test(text)) return "en";
  return fallback ?? "en";
}

function detectScamReasons(text: string): string[] {
  const lower = text.toLowerCase();
  const reasons: string[] = [];
  if (/предоплат|депозит|вступительн.{0,5}взнос|оплат[аеиь].{0,20}(обучени|доступ|регистрац|актива|курс|материал)|starter kit|training fee|registration fee|processing fee|refundable deposit|deposit.{0,10}(required|before)/.test(lower)) {
    reasons.push("upfront_payment");
  }
  if (/номер карты|cvv|пин.?код|паспортн.{0,10}(данные|скан)|снилс|bank.{0,10}(details|account number)|routing number|social security number/.test(lower)) {
    reasons.push("sensitive_data_request");
  }
  if (/без опыта.{0,30}(\$|₽|руб)|легкие деньги|лёгкие деньги|быстрый заработок|easy money|guaranteed income|пассивный доход без|заработок без вложений/.test(lower)) {
    reasons.push("unrealistic_promise");
  }
  return reasons;
}

function extractContact(text: string, ownUsername?: string): string | null {
  const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  const email = emailMatch ? emailMatch[0] : null;

  const tgMatches = [...text.matchAll(/@([A-Za-z0-9_]{4,32})/g)].map((m) => m[1]);
  const own = (ownUsername ?? "").toLowerCase();
  const filtered = tgMatches.filter((u) => u.toLowerCase() !== own);
  const telegram = filtered.length ? `@${filtered[filtered.length - 1]}` : null;

  const linkMatch = text.match(/https?:\/\/(?!t\.me\/joinchat)[^\s)]+/);
  const link = linkMatch ? linkMatch[0] : null;

  if (!email && !telegram && !link) return null;
  return JSON.stringify({ telegram, email, link });
}

function extractDeadline(text: string): string | null {
  const m = text.match(/(дедлайн|deadline|срок(?:\s+сдачи)?|due date)[:\s]+([^\n,.;]{3,40})/i);
  return m ? m[2].trim() : null;
}

function normalizeForDedup(text: string): string {
  return (text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function getContactKey(clientContactJson: string | null): string | null {
  if (!clientContactJson) return null;
  try {
    const c = JSON.parse(clientContactJson);
    if (c.telegram) return `tg:${c.telegram.replace("@", "").toLowerCase()}`;
    if (c.email) return `email:${c.email.toLowerCase()}`;
    if (c.link) return `link:${c.link.toLowerCase()}`;
  } catch {}
  return null;
}

function parseTelegramPreview(html: string) {
  const chunks = html.split("tgme_widget_message_wrap").slice(1);
  const posts: { externalId: string; text: string; datetime: string | null; link: string }[] = [];

  for (const chunk of chunks) {
    const postMatch = chunk.match(/data-post="([^"]+)"/);
    if (!postMatch) continue;
    const dataPost = postMatch[1];
    const externalId = dataPost.split("/").pop()!;

    const textMatch = chunk.match(
      /tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/
    );
    if (!textMatch) continue;

    const dtMatch = chunk.match(/datetime="([^"]+)"/);

    posts.push({
      externalId,
      text: stripHtml(textMatch[1]),
      datetime: dtMatch ? dtMatch[1] : null,
      link: `https://t.me/${dataPost}`,
    });
  }
  return posts;
}

async function upsertOrderWithDedup(
  source: any,
  externalId: string,
  originalUrl: string,
  fields: Record<string, unknown>
): Promise<"already_seen" | "merged" | "new"> {
  const { data: existingLink } = await supabase
    .from("order_sources")
    .select("id")
    .eq("source_id", source.id)
    .eq("external_id", externalId)
    .maybeSingle();
  if (existingLink) return "already_seen";

  const title = String(fields.title ?? "");
  const description = String(fields.description ?? "");
  const dedupTitleKey = normalizeForDedup(title);
  const dedupDescKey = normalizeForDedup(description.slice(0, 120));
  const dedupContactKey = getContactKey(fields.client_contact as string | null);

  const cutoff = new Date(Date.now() - DEDUP_WINDOW_DAYS * 86400000).toISOString();
  let matchedOrderId: string | null = null;

  if (dedupContactKey) {
    const { data } = await supabase
      .from("orders")
      .select("id")
      .eq("dedup_contact_key", dedupContactKey)
      .gte("created_at", cutoff)
      .limit(1)
      .maybeSingle();
    if (data) matchedOrderId = data.id;
  }

  if (!matchedOrderId && dedupTitleKey.length > 5) {
    const { data } = await supabase
      .from("orders")
      .select("id")
      .eq("dedup_title_key", dedupTitleKey)
      .gte("created_at", cutoff)
      .limit(1)
      .maybeSingle();
    if (data) matchedOrderId = data.id;
  }

  if (!matchedOrderId && dedupDescKey.length > 20) {
    const { data } = await supabase
      .from("orders")
      .select("id")
      .eq("dedup_desc_key", dedupDescKey)
      .gte("created_at", cutoff)
      .limit(1)
      .maybeSingle();
    if (data) matchedOrderId = data.id;
  }

  if (matchedOrderId) {
    await supabase.from("order_sources").insert({
      order_id: matchedOrderId,
      source_id: source.id,
      external_id: externalId,
      original_url: originalUrl,
    });
    return "merged";
  }

  const { data: created, error } = await supabase
    .from("orders")
    .upsert(
      {
        ...fields,
        source_id: source.id,
        external_id: externalId,
        original_url: originalUrl,
        dedup_title_key: dedupTitleKey,
        dedup_desc_key: dedupDescKey,
        dedup_contact_key: dedupContactKey,
      },
      { onConflict: "source_id,external_id" }
    )
    .select("id")
    .single();

  if (error) throw error;

  await supabase.from("order_sources").insert({
    order_id: created.id,
    source_id: source.id,
    external_id: externalId,
    original_url: originalUrl,
  });

  return "new";
}

async function collectChannel(source: any) {
  const res = await fetch(source.fetch_url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
    },
  });
  if (!res.ok) throw new Error(`fetch failed: ${res.status}`);
  const html = await res.text();
  const posts = parseTelegramPreview(html);

  let newCount = 0;
  let mergedCount = 0;
  let skippedCount = 0;

  for (const post of posts) {
    if (!post.text) continue;

    if (shouldSkipPost(post.text)) {
      skippedCount++;
      continue;
    }

    const title = post.text.split("\n")[0].slice(0, 80) || `Пост из ${source.name}`;
    const flags = detectFlags(post.text);
    const { price, currency } = detectPrice(post.text);
    const clientContact = extractContact(post.text, source.name);
    const deadlineText = extractDeadline(post.text);
    const categories = detectCategories(`${title} ${post.text}`, source.name);
    const language = detectLanguage(post.text, source.language);
    const scamReasons = detectScamReasons(post.text);

    const status = await upsertOrderWithDedup(source, post.externalId, post.link, {
      title,
      description: post.text,
      price,
      currency,
      categories,
      language,
      published_at: post.datetime ? new Date(post.datetime).toISOString() : null,
      client_contact: clientContact,
      deadline_text: deadlineText,
      scam_reasons: scamReasons,
      ...flags,
    });

    if (status === "new") newCount++;
    if (status === "merged") mergedCount++;
  }
  return { new: newCount, merged: mergedCount, skipped: skippedCount };
}

async function collectJobicy(source: any) {
  const res = await fetch(source.fetch_url, {
    headers: { "User-Agent": "freelance-mini-app/1.0" },
  });
  if (!res.ok) throw new Error(`fetch failed: ${res.status}`);
  const data = await res.json();
  const jobs = data.jobs ?? [];

  let newCount = 0;
  let mergedCount = 0;
  let skippedCount = 0;

  for (const job of jobs) {
    const description = stripHtml(job.jobDescription ?? job.jobExcerpt ?? "");
    const title = job.jobTitle ?? "Jobicy job";
    const combined = `${title} ${description}`;

    if (shouldSkipPost(combined)) {
      skippedCount++;
      continue;
    }

    const flags = detectFlags(combined);
    const categories = detectCategories(combined, source.name);
    const clientContact = extractContact(description);
    const deadlineText = extractDeadline(combined);
    const scamReasons = detectScamReasons(combined);

    const status = await upsertOrderWithDedup(source, String(job.id), job.url, {
      title,
      description,
      price: job.annualSalaryMin ?? null,
      currency: job.salaryCurrency ?? (job.annualSalaryMin ? "USD" : null),
      categories,
      language: "en",
      published_at: job.pubDate ? new Date(job.pubDate).toISOString() : null,
      client_contact: clientContact,
      deadline_text: deadlineText,
      scam_reasons: scamReasons,
      ...flags,
    });

    if (status === "new") newCount++;
    if (status === "merged") mergedCount++;
  }
  return { new: newCount, merged: mergedCount, skipped: skippedCount };
}

async function collectRemotive(source: any) {
  const res = await fetch(source.fetch_url, {
    headers: { "User-Agent": "freelance-mini-app/1.0" },
  });
  if (!res.ok) throw new Error(`fetch failed: ${res.status}`);
  const data = await res.json();
  const jobs = data.jobs ?? [];

  let newCount = 0;
  let mergedCount = 0;
  let skippedCount = 0;

  for (const job of jobs) {
    const description = stripHtml(job.description ?? "");
    const title = job.title ?? "Remotive job";
    const combined = `${title} ${description}`;

    if (shouldSkipPost(combined)) {
      skippedCount++;
      continue;
    }

    const flags = detectFlags(combined);
    const categories = detectCategories(combined, source.name);
    const clientContact = extractContact(description);
    const deadlineText = extractDeadline(combined);
    const scamReasons = detectScamReasons(combined);
    const { price, currency } = detectPrice(job.salary || description);

    const status = await upsertOrderWithDedup(source, String(job.id), job.url, {
      title,
      description,
      price,
      currency,
      categories,
      language: "en",
      published_at: job.publication_date ? new Date(job.publication_date).toISOString() : null,
      client_contact: clientContact,
      deadline_text: deadlineText,
      scam_reasons: scamReasons,
      ...flags,
    });

    if (status === "new") newCount++;
    if (status === "merged") mergedCount++;
  }
  return { new: newCount, merged: mergedCount, skipped: skippedCount };
}

Deno.serve(async () => {
  const { data: sources, error } = await supabase
    .from("sources")
    .select("*")
    .eq("active", true);

  if (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }

  const results: Record<string, unknown> = {};

  for (const source of sources ?? []) {
    if (source.last_fetched_at) {
      const minutesSince = (Date.now() - new Date(source.last_fetched_at).getTime()) / 60000;
      if (minutesSince < source.poll_interval_minutes) {
        results[source.name] = { skipped: true, nextInMinutes: Math.ceil(source.poll_interval_minutes - minutesSince) };
        continue;
      }
    }

    try {
      let count;
      if (source.type === "api") {
        count = source.fetch_url.includes("remotive.com")
          ? await collectRemotive(source)
          : await collectJobicy(source);
      } else {
        count = await collectChannel(source);
      }
      results[source.name] = count;
      await supabase
        .from("sources")
        .update({ last_fetched_at: new Date().toISOString() })
        .eq("id", source.id);
    } catch (e) {
      results[source.name] = { error: (e as Error).message };
    }
  }

  return new Response(JSON.stringify(results, null, 2), {
    headers: { "Content-Type": "application/json" },
  });
});
