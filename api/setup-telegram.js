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
  const setResponse = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: webhookUrl,
      secret_token: secret,
      allowed_updates: ["message", "callback_query"],
      drop_pending_updates: false
    })
  });

  const setResult = await setResponse.json().catch(() => ({}));
  if (!setResponse.ok || !setResult.ok) {
    return res.status(502).json({ step: "setWebhook", result: setResult });
  }

  const infoResponse = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`);
  const infoResult = await infoResponse.json().catch(() => ({}));
  if (!infoResponse.ok || !infoResult.ok) {
    return res.status(502).json({ step: "getWebhookInfo", result: infoResult });
  }

  const info = infoResult.result || {};
  return res.status(200).json({
    ok: true,
    description: setResult.description || "Webhook configured",
    webhook: {
      url: info.url,
      pending_update_count: info.pending_update_count,
      allowed_updates: info.allowed_updates,
      last_error_date: info.last_error_date,
      last_error_message: info.last_error_message
    }
  });
}
