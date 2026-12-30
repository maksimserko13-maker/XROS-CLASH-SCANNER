import { createWorker } from "tesseract.js";
import { waitUntil } from "@vercel/functions";

export const config = { maxDuration: 60 };

const API = "https://api.telegram.org";
const PLAYER_TAG = "VUU2PJQQ9";
const ROYALE_API = "https://proxy.royaleapi.dev/v1";
const recentUpdates = new Set();

async function telegram(method, token, body) {
  const response = await fetch(`${API}/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) throw new Error(data.description || "Telegram request failed");
  return data.result;
}

async function sendMessage(chatId, text, token) {
  return telegram("sendMessage", token, { chat_id: chatId, text });
}

async function getPhotoBytes(fileId, token) {
  const file = await telegram("getFile", token, { file_id: fileId });
  if (!file.file_path) throw new Error("Telegram did not return a file path");
  const response = await fetch(`${API}/file/bot${token}/${file.file_path}`);
  if (!response.ok) throw new Error("Could not download the screenshot");
  return Buffer.from(await response.arrayBuffer());
}

function normalize(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

async function scanScreenshot(chatId, fileId, token) {
  await sendMessage(chatId, "Фото отримано. Розпізнаю текст на скриншоті…", token);
  const image = await getPhotoBytes(fileId, token);
  const worker = await createWorker("eng");
  let recognized = "";
  try {
    const result = await worker.recognize(image);
    recognized = String(result.data.text || "").trim();
  } finally {
    await worker.terminate();
  }

  if (!recognized) {
    await sendMessage(chatId, "Не вдалося прочитати текст. Надішли чіткіший скриншот екрана результату бою.", token);
    return;
  }

  const royaleKey = process.env.CLASH_ROYALE_API_KEY;
  if (!royaleKey) {
    await sendMessage(chatId, "Текст зі скриншота розпізнано, але Clash Royale API не налаштований на сервері.", token);
    return;
  }

  const encodedTag = "%23" + encodeURIComponent(PLAYER_TAG);
  const response = await fetch(`${ROYALE_API}/players/${encodedTag}/battlelog`, {
    headers: { Authorization: `Bearer ${royaleKey}`, Accept: "application/json" }
  });
  if (!response.ok) {
    await sendMessage(chatId, "OCR завершився, але не вдалося отримати історію боїв. Перевіримо API окремо.", token);
    return;
  }

  const battles = await response.json();
  const textNorm = normalize(recognized);
  let match = null;
  let matchedOpponent = null;

  if (Array.isArray(battles)) {
    for (const battle of battles) {
      for (const opponent of battle.opponent || []) {
        const name = normalize(opponent.name);
        if (name.length >= 4 && textNorm.includes(name)) {
          match = battle;
          matchedOpponent = opponent;
          break;
        }
      }
      if (match) break;
    }
  }

  if (match && matchedOpponent) {
    const cards = (matchedOpponent.cards || []).map(card => card.name).filter(Boolean);
    const date = match.battleTime || "час невідомий";
    const resultText = cards.length
      ? cards.map((name, index) => `${index + 1}. ${name}`).join("\\n")
      : "API не повернув список карт для цього бою.";
    await sendMessage(
      chatId,
      `Знайшов можливий збіг у твоїй історії боїв.\\nСуперник: ${matchedOpponent.name}\\nЧас бою: ${date}\\n\\nКарти з історії API:\\n${resultText}\\n\\nЗбіг за ніком — попередній, а не гарантована ідентифікація.`,
      token
    );
  } else {
    await sendMessage(
      chatId,
      `OCR завершено, але суперника не вдалося надійно зіставити з останніми боями.\\n\\nРозпізнаний текст:\\n${recognized.slice(0, 900)}\\n\\nНадішли скриншот екрана результату вже завершеного бою: історія API оновлюється після матчу.`,
      token
    );
  }
}

async function processMessage(message, token) {
  const chatId = message.chat.id;
  const text = String(message.text || "").trim();

  if (text === "/start" || text === "/help") {
    await sendMessage(
      chatId,
      "Вітаю! Це XROS CLASH SCANNER. Надішли скриншот екрана результату завершеного бою як фото. Бот розпізнає текст і спробує зіставити нік суперника з останньою історією боїв твого профілю. Збіг за ніком не є гарантованим підтвердженням.",
      token
    );
  } else if (Array.isArray(message.photo) && message.photo.length) {
    const photo = message.photo[message.photo.length - 1];
    await scanScreenshot(chatId, photo.file_id, token);
  } else if (message.document && String(message.document.mime_type || "").startsWith("image/")) {
    await scanScreenshot(chatId, message.document.file_id, token);
  } else {
    await sendMessage(chatId, "Надішли скриншот екрана результату завершеного бою або введи /help.", token);
  }
}

export default function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const receivedSecret = req.headers["x-telegram-bot-api-secret-token"];
  if (!expectedSecret || receivedSecret !== expectedSecret) {
    return res.status(401).json({ error: "Unauthorized webhook" });
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return res.status(500).json({ error: "Telegram bot token is not configured" });

  const update = req.body || {};
  const message = update.message;
  if (!message?.chat?.id) return res.status(200).json({ ok: true });

  const updateId = update.update_id;
  if (updateId !== undefined && recentUpdates.has(updateId)) {
    return res.status(200).json({ ok: true, duplicate: true });
  }
  if (updateId !== undefined) {
    recentUpdates.add(updateId);
    if (recentUpdates.size > 500) {
      const oldest = recentUpdates.values().next().value;
      recentUpdates.delete(oldest);
    }
  }

  // Acknowledge Telegram immediately; OCR continues in the same Vercel invocation.
  waitUntil(
    processMessage(message, token).catch(async () => {
      await sendMessage(message.chat.id, "Не вдалося обробити скриншот. Спробуй надіслати його ще раз трохи пізніше.", token).catch(() => {});
    })
  );

  return res.status(200).json({ ok: true });
}
