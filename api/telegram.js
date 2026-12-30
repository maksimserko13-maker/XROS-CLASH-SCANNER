import { createWorker } from "tesseract.js";
import sharp from "sharp";
import { waitUntil } from "@vercel/functions";

export const config = { maxDuration: 60 };

const API = "https://api.telegram.org";
const PLAYER_TAG = "VUU2PJQQ9";
const ROYALE_API = "https://proxy.royaleapi.dev/v1";
const recentUpdates = new Set();
let workerPromise;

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

async function sendMessage(chatId, text, token, replyMarkup) {
  const body = { chat_id: chatId, text };
  if (replyMarkup) body.reply_markup = replyMarkup;
  return telegram("sendMessage", token, body);
}

async function getPhotoBytes(fileId, token) {
  const file = await telegram("getFile", token, { file_id: fileId });
  if (!file.file_path) throw new Error("Telegram did not return a file path");
  const response = await fetch(`${API}/file/bot${token}/${file.file_path}`, { signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error("Could not download screenshot");
  return Buffer.from(await response.arrayBuffer());
}

async function getWorker() {
  if (!workerPromise) {
    const workerPath = new URL("../node_modules/tesseract.js/src/worker-script/node/index.js", import.meta.url);
    const creation = createWorker("eng", 1, {
      workerPath,
      langPath: "https://tessdata.projectnaptha.com/4.0.0",
      logger: message => console.log("Tesseract:", message),
      errorHandler: error => console.error("Tesseract worker error:", error)
    }).then(async worker => {
      await worker.setParameters({ tessedit_pageseg_mode: "6" });
      return worker;
    });
    let timeoutId;
    const timeout = new Promise((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error("OCR worker не запустився за 40 секунд. Перевіряється завантаження локального worker-файлу та мовної моделі.")), 40000);
    });
    workerPromise = Promise.race([creation, timeout]).then(worker => {
      clearTimeout(timeoutId);
      return worker;
    }).catch(error => {
      clearTimeout(timeoutId);
      workerPromise = null;
      throw error;
    });
  }
  return workerPromise;
}

async function recognizeScreenshot(bytes) {
  const optimized = await sharp(bytes)
    .rotate()
    .resize({ width: 1500, withoutEnlargement: true })
    .grayscale()
    .normalize()
    .jpeg({ quality: 82 })
    .toBuffer();
  const worker = await getWorker();
  try {
    const result = await worker.recognize(optimized);
    return String(result.data.text || "").trim();
  } catch (error) {
    workerPromise = null;
    throw error;
  }
}

function normalize(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

async function getBattleLog(token) {
  const key = process.env.CLASH_ROYALE_API_KEY;
  if (!key) throw new Error("Clash Royale API key missing");
  const tag = "%23" + encodeURIComponent(PLAYER_TAG);
  const response = await fetch(`${ROYALE_API}/players/${tag}/battlelog`, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error("Battle log API failed");
  return response.json();
}

async function findOpponent(recognized, battles) {
  const text = normalize(recognized);
  for (const battle of battles || []) {
    for (let i = 0; i < (battle.opponent || []).length; i++) {
      const opponent = battle.opponent[i];
      const name = normalize(opponent.name);
      if (name.length >= 4 && text.includes(name)) {
        return { battle, opponent, opponentIndex: i };
      }
    }
  }
  return null;
}

async function sendDeckImage(chatId, opponent, token) {
  const cards = (opponent.cards || []).slice(0, 8);
  if (!cards.length) {
    await sendMessage(chatId, "У цій битві API не повернув список карт.", token);
    return;
  }

  const width = 1000;
  const height = 620;
  const tileW = 230;
  const tileH = 285;
  const composites = [];
  const background = Buffer.from(
    '<svg width="1000" height="620" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#202b4a"/><stop offset="1" stop-color="#090d18"/></linearGradient></defs><rect width="100%" height="100%" rx="28" fill="url(#g)"/><text x="500" y="42" text-anchor="middle" font-family="Arial" font-size="28" font-weight="bold" fill="#ffffff">OPPONENT DECK</text></svg>'
  );
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    const x = 20 + (i % 4) * 245;
    const y = 65 + Math.floor(i / 4) * 275;
    const label = String(card.name || "Card").replace(/[&<>"]/g, "");
    const labelSvg = Buffer.from(`<svg width="${tileW}" height="42" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" rx="8" fill="#111827"/><text x="115" y="27" text-anchor="middle" font-family="Arial" font-size="17" font-weight="bold" fill="white">${label.slice(0, 20)}</text></svg>`);
    composites.push({ input: Buffer.from(`<svg width="${tileW}" height="${tileH}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" rx="16" fill="#33415f" stroke="#91a7d8" stroke-width="3"/></svg>`), left: x, top: y });
    const iconUrl = card.iconUrls?.medium || card.iconUrls?.evolutionMedium;
    if (iconUrl) {
      try {
        const imageResponse = await fetch(iconUrl, { signal: AbortSignal.timeout(5000) });
        if (imageResponse.ok) {
          const imageBuffer = Buffer.from(await imageResponse.arrayBuffer());
          const resized = await sharp(imageBuffer).resize(210, 230, { fit: "contain" }).png().toBuffer();
          composites.push({ input: resized, left: x + 10, top: y + 8 });
        }
      } catch {}
    }
    composites.push({ input: labelSvg, left: x, top: y + 237 });
  }
  const png = await sharp({ create: { width, height, channels: 4, background: "#0b1020" } })
    .composite([{ input: background, left: 0, top: 0 }, ...composites])
    .png()
    .toBuffer();

  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("caption", `Колода суперника: ${opponent.name || "невідомий гравець"}`);
  form.append("photo", new Blob([png], { type: "image/png" }), "opponent-deck.png");
  const response = await fetch(`${API}/bot${token}/sendPhoto`, { method: "POST", body: form, signal: AbortSignal.timeout(15000) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) throw new Error(result.description || "Could not send deck image");
}

async function scanScreenshot(chatId, fileId, token) {
  await sendMessage(chatId, "Фото отримано. Аналізую скриншот…", token);
  const image = await getPhotoBytes(fileId, token);
  await sendMessage(chatId, "Фото завантажено. Розпізнаю текст…", token);
  const recognized = await recognizeScreenshot(image);
  await sendMessage(chatId, "Текст розпізнано. Перевіряю історію боїв…", token);
  if (!recognized) {
    await sendMessage(chatId, "Не вдалося прочитати текст. Надішли чіткіший скриншот результату бою.", token);
    return;
  }

  const battles = await getBattleLog(token);
  const found = await findOpponent(recognized, battles);
  if (!found) {
    await sendMessage(chatId, `Не знайшов надійного збігу в останніх боях.

Розпізнаний текст:
${recognized.slice(0, 700)}

Надішли скриншот результату вже завершеного бою.`, token);
    return;
  }

  const battleTime = String(found.battle.battleTime || "");
  const callbackData = `deck:${battleTime}:${found.opponentIndex}`;
  await sendMessage(
    chatId,
    `Можливий збіг знайдено!
Суперник: ${found.opponent.name}
Натисни кнопку нижче, щоб отримати зображення його колоди. Збіг за ніком попередній.`,
    token,
    { inline_keyboard: [[{ text: "🃏 Показати колоду", callback_data: callbackData }]] }
  );
}

async function processCallback(query, token) {
  await telegram("answerCallbackQuery", token, { callback_query_id: query.id, text: "Завантажую колоду…" });
  const data = String(query.data || "");
  const match = data.match(/^deck:([0-9TZ.]+):(\d+)$/);
  if (!match) return;
  const battleTime = match[1];
  const opponentIndex = Number(match[2]);
  const battles = await getBattleLog(token);
  const battle = (battles || []).find(item => String(item.battleTime || "") === battleTime);
  const opponent = battle?.opponent?.[opponentIndex];
  if (!opponent) {
    await sendMessage(query.message.chat.id, "Не вдалося знайти цей бій в актуальній історії. Надішли скриншот ще раз.", token);
    return;
  }
  await sendDeckImage(query.message.chat.id, opponent, token);
}

async function processMessage(message, token) {
  const chatId = message.chat.id;
  const text = String(message.text || "").trim();
  if (text === "/start" || text === "/help") {
    await sendMessage(chatId, "Вітаю! Надішли фото екрана результату завершеного бою. Я спробую зіставити нік з історією твого профілю. Якщо знайду можливий збіг, з'явиться кнопка «Показати колоду».", token);
  } else if (Array.isArray(message.photo) && message.photo.length) {
    await scanScreenshot(chatId, message.photo[message.photo.length - 1].file_id, token);
  } else if (message.document && String(message.document.mime_type || "").startsWith("image/")) {
    await scanScreenshot(chatId, message.document.file_id, token);
  } else {
    await sendMessage(chatId, "Надішли скриншот завершеного бою або введи /help.", token);
  }
}

export default function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!expectedSecret || req.headers["x-telegram-bot-api-secret-token"] !== expectedSecret) {
    return res.status(401).json({ error: "Unauthorized webhook" });
  }
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return res.status(500).json({ error: "Telegram bot token is not configured" });

  const update = req.body || {};
  const updateId = update.update_id;
  if (updateId !== undefined && recentUpdates.has(updateId)) {
    return res.status(200).json({ ok: true, duplicate: true });
  }
  if (updateId !== undefined) {
    recentUpdates.add(updateId);
    if (recentUpdates.size > 500) recentUpdates.delete(recentUpdates.values().next().value);
  }

  if (update.callback_query) {
    waitUntil(processCallback(update.callback_query, token).catch(async () => {
      const chatId = update.callback_query.message?.chat?.id;
      if (chatId) await sendMessage(chatId, "Не вдалося сформувати зображення колоди. Спробуй натиснути кнопку ще раз.", token).catch(() => {});
    }));
    return res.status(200).json({ ok: true });
  }

  const message = update.message;
  if (!message?.chat?.id) return res.status(200).json({ ok: true });
  waitUntil(processMessage(message, token).catch(async error => {
    console.error("XROS scanner processing error:", error);
    await sendMessage(message.chat.id, `Помилка обробки: ${String(error?.message || "невідома помилка").slice(0, 180)}. Спробуй ще раз пізніше.`, token).catch(() => {});
  }));
  return res.status(200).json({ ok: true });
}
