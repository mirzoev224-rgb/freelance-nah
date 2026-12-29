# Freelance Nah

Telegram Mini App: агрегатор фриланс-заказов (Supabase + Cloudflare Pages).

- `supabase/functions/` — код Edge Functions, снят с задеплоенных версий 2026-12-29. Секреты задаются в Supabase, в репозитории их нет.
- `index.html` — фронтенд, деплоится в Cloudflare Pages через «Upload assets».
- `test/xss_test.py` — проверка, что текст из постов не превращается в код (нужны Python Playwright и Chrome).
