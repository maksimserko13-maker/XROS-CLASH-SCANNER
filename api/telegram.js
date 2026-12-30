import sharp from "sharp";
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

function normalize(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

async function recognizeScreenshot(imageBytes) {
  const apiKey = process.env.OCR_SPACE_API_KEY;
  if (!apiKey) throw new Error("Потрібен OCR_SPACE_API_KEY у Vercel Environment Variables");
  const form = new FormData();
  form.append("base64Image", `data:image/jpeg;base64,${imageBytes.toString("base64")}`);
  form.append("language", "eng");
  form.append("isOverlayRequired", "false");
  form.append("OCREngine", "2");
  const response = await fetch("https://api.ocr.space/parse/image", {
    method: "POST",
    headers: { apikey: apiKey },
    body: form,
    signal: AbortSignal.timeout(25000)
  });
  if (!response.ok) throw new Error("OCR service request failed");
  const result = await response.json();
  if (result.IsErroredOnProcessing) throw new Error(String(result.ErrorMessage?.[0] || "OCR не зміг прочитати зображення"));
  return (result.ParsedResults || []).map(item => item.ParsedText || "").join("\\n").trim();
}

async function getPlayerBattleLog(playerTag) {
  const key = process.env.CLASH_ROYALE_API_KEY;
  if (!key) throw new Error("Clash Royale API key missing");
  const cleanTag = String(playerTag || "").replace(/^#/, "");
  const tag = "%23" + encodeURIComponent(cleanTag);
  const response = await fetch(`${ROYALE_API}/players/${tag}/battlelog`, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error("Battle log API failed");
  return response.json();
}

async function getBattleLog() {
  return getPlayerBattleLog(PLAYER_TAG);
}

function findMostFrequentDeck(playerTag, battles) {
  const wantedTag = normalize(String(playerTag || "").replace(/^#/, ""));
  const counts = new Map();
  for (const battle of battles || []) {
    const players = [...(battle.team || []), ...(battle.opponent || [])];
    const player = players.find(item =>
      normalize(String(item.tag || "").replace(/^#/, "")) === wantedTag
    );
    const cards = (player?.cards || []).slice(0, 8);
    if (cards.length !== 8) continue;
    const signature = cards.map(card => String(card.id || card.name || "")).sort().join("|");
    if (!signature) continue;
    const existing = counts.get(signature);
    if (existing) existing.count += 1;
    else counts.set(signature, { count: 1, cards });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count)[0] || null;
}

async function findOpponent(recognized, battles) {
  const lines = String(recognized || "")
    .split(/\r?\n/)
    .map(line => normalize(line))
    .filter(line => line.length >= 4);

  if (!lines.length) return null;

  const candidates = [];
  for (const battle of battles || []) {
    for (let i = 0; i < (battle.opponent || []).length; i++) {
      const opponent = battle.opponent[i];
      const name = normalize(opponent.name);
      if (name.length < 4) continue;

      const matchedLine = lines.find(line =>
        line === name ||
        line.includes(name) ||
        (line.length >= 4 && name.startsWith(line)) ||
        (name.length >= 5 && line.startsWith(name))
      );

      if (matchedLine) {
        candidates.push({ battle, opponent, opponentIndex: i, tag: opponent.tag || name });
      }
    }
  }

  // Repeated entries for the same player are one candidate; keep the newest battle.
  const unique = new Map();
  for (const candidate of candidates) {
    const key = String(candidate.tag);
    if (!unique.has(key)) unique.set(key, candidate);
  }

  // Never guess if a short OCR fragment matches multiple different players.
  return unique.size === 1 ? unique.values().next().value : null;
}

async function sendDeckImage(chatId, opponent, token, captionText) {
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
  form.append("caption", captionText || `Колода суперника: ${opponent.name || "невідомий гравець"}`);
  form.append("photo", new Blob([png], { type: "image/png" }), "opponent-deck.png");
  const response = await fetch(`${API}/bot${token}/sendPhoto`, { method: "POST", body: form, signal: AbortSignal.timeout(15000) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) throw new Error(result.description || "Could not send deck image");
}

async function scanScreenshot(chatId, fileId, token) {
  await sendMessage(chatId, "Фото отримано. Розпізнаю текст на скриншоті…", token);
  const imageBytes = await getPhotoBytes(fileId, token);
  const recognizedText = await recognizeScreenshot(imageBytes);
  if (!recognizedText) {
    await sendMessage(chatId, "Не вдалося прочитати текст. Надішли чіткіший скриншот, де видно нік суперника.", token);
    return;
  }

  const battles = await getBattleLog(token);
  const match = await findOpponent(recognizedText, battles);
  if (!match) {
    await sendMessage(chatId, `Текст зі скриншота розпізнано, але точного збігу з історією боїв не знайдено. Під час активного бою API може ще не містити цього суперника.\\n\\nРозпізнаний текст:\\n${recognizedText.slice(0, 700)}`, token);
    return;
  }

  const { battle, opponent, opponentIndex } = match;
  const battleTime = String(battle.battleTime);
  await sendMessage(
    chatId,
    `Знайшов можливий збіг у твоїй історії!\\nСуперник: ${opponent.name || "невідомий гравець"}\\nЦе не гарантує, що запис відповідає поточному бою.`,
    token,
    { inline_keyboard: [[{ text: "🃏 Показати колоду", callback_data: `deck:${battleTime}:${opponentIndex}` }]] }
  );
}

async function processCallback(query, token) {
  const chatId = query.message?.chat?.id;
  if (!chatId) return;

  const data = String(query.data || "");
  const match = data.match(/^deck:([0-9TZ.]+):(\d+)$/);
  try {
    if (!match) {
      await sendMessage(chatId, "Не вдалося прочитати запит кнопки. Надішли скриншот ще раз.", token);
      return;
    }
    const battleTime = match[1];
    const opponentIndex = Number(match[2]);
    const battles = await getBattleLog(token);
    const battle = (battles || []).find(item => String(item.battleTime || "") === battleTime);
    const opponent = battle?.opponent?.[opponentIndex];

    if (!opponent) {
      await sendMessage(chatId, "Цей запис уже недоступний в історії боїв. Надішли скриншот ще раз.", token);
      return;
    }

    let frequent = null;
    if (opponent.tag) {
      try {
        const opponentBattles = await getPlayerBattleLog(opponent.tag);
        frequent = findMostFrequentDeck(opponent.tag, opponentBattles);
      } catch (historyError) {
        console.error("XROS opponent history error:", historyError);
      }
    }

    if (frequent) {
      await sendDeckImage(
        chatId,
        { ...opponent, cards: frequent.cards },
        token,
        `Найчастіша колода гравця ${opponent.name || "суперника"}: ${frequent.count} доступних боїв. Це оцінка за історією, не підтвердження поточної колоди.`
      );
    } else {
      await sendDeckImage(
        chatId,
        opponent,
        token,
        `Колода з одного знайденого запису для ${opponent.name || "суперника"}. Не вдалося визначити найчастішу колоду за історією.`
      );
    }
  } catch (error) {
    console.error("XROS deck callback error:", error);
    const reason = String(error?.message || "невідома помилка").slice(0, 140);
    await sendMessage(chatId, `Не вдалося показати колоду: ${reason}. Спробуй ще раз.`, token);
  }
}

async function processMessage(message, token) {
  const chatId = message.chat.id;
  const text = String(message.text || "").trim();
  if (text === "/start" || text === "/help") {
    await sendMessage(chatId, "Вітаю! Надішли скриншот бою. Я розпізнаю текст і перевірю можливий збіг з історією твого профілю. Якщо знайду можливий збіг, з'явиться кнопка «Показати колоду».", token);
  } else if (Array.isArray(message.photo) && message.photo.length) {
    await scanScreenshot(chatId, message.photo[message.photo.length - 1].file_id, token);
  } else if (message.document && String(message.document.mime_type || "").startsWith("image/")) {
    await scanScreenshot(chatId, message.document.file_id, token);
  } else {
    await sendMessage(chatId, "Надішли скриншот бою або введи /help.", token);
  }
}

export default async function handler(req, res) {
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
    const callback = update.callback_query;
    waitUntil((async () => {
      try {
        await telegram("answerCallbackQuery", token, {
          callback_query_id: callback.id
        });
      } catch (error) {
        console.error("XROS answerCallbackQuery error:", error);
      }

      const chatId = callback.message?.chat?.id;
      if (chatId) {
        await sendMessage(chatId, "Натискання отримано. Завантажую колоду…", token).catch(error => {
          console.error("XROS callback acknowledgement message error:", error);
        });
      }

      await processCallback(callback, token);
    })().catch(async error => {
      console.error("XROS callback processing error:", error);
      const chatId = callback.message?.chat?.id;
      if (chatId) {
        await sendMessage(chatId, `Помилка кнопки: ${String(error?.message || "невідома помилка").slice(0, 140)}`, token).catch(() => {});
      }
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
