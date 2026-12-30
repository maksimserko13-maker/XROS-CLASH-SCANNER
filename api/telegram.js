const API = "https://api.telegram.org";

async function sendMessage(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  await fetch(`${API}/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text })
  });
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const receivedSecret = req.headers["x-telegram-bot-api-secret-token"];
  if (!expectedSecret || receivedSecret !== expectedSecret) {
    return res.status(401).json({ error: "Unauthorized webhook" });
  }

  const update = req.body || {};
  const message = update.message;
  if (!message || !message.chat || !message.chat.id) {
    return res.status(200).json({ ok: true });
  }

  const chatId = message.chat.id;
  const text = String(message.text || "").trim();

  try {
    if (text === "/start" || text === "/help") {
      await sendMessage(
        chatId,
        "Вітаю! Це XROS CLASH SCANNER. Надішли скриншот бою Clash Royale як фото або файлом. Я підтверджу отримання. Автоматичне визначення суперника та його колоди ще розробляється; бот не може отримати поточну колоду з офіційного API під час активного бою."
      );
    } else if (Array.isArray(message.photo) && message.photo.length) {
      await sendMessage(
        chatId,
        "Скриншот отримано! Наступний етап — розпізнавання гравця та зіставлення з доступною історією боїв. Поки що колоду суперника підтвердити не можу."
      );
    } else if (message.document && String(message.document.mime_type || "").startsWith("image/")) {
      await sendMessage(
        chatId,
        "Зображення отримано! Наступний етап — розпізнавання та перевірка доступних даних. Поки що колоду суперника підтвердити не можу."
      );
    } else {
      await sendMessage(chatId, "Надішли скриншот Clash Royale або введи /help.");
    }
  } catch (error) {
    return res.status(200).json({ ok: true, warning: "Could not send reply" });
  }

  return res.status(200).json({ ok: true });
}
