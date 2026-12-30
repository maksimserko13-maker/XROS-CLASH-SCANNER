export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const setupKey = process.env.TELEGRAM_SETUP_KEY;

  if (!token || !secret || !setupKey) {
    return res.status(500).json({
      error: "Add TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, and TELEGRAM_SETUP_KEY in Vercel Environment Variables."
    });
  }

  if (String(req.query.key || "") !== setupKey) {
    return res.status(401).json({ error: "Invalid setup key." });
  }

  const webhookUrl = "https://xros-clash-scanner.vercel.app/api/telegram";
  const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: webhookUrl,
      secret_token: secret,
      allowed_updates: ["message", "callback_query"]
    })
  });

  const data = await response.json().catch(() => ({}));
  return res.status(response.ok ? 200 : 502).json(data);
}
