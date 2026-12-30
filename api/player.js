export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const token = process.env.CLASH_ROYALE_API_KEY;
  if (!token) {
    return res.status(500).json({ error: "API key is not configured on the server." });
  }

  let tag = String(req.query.tag || "").trim().toUpperCase().replace(/^#/, "");
  if (!/^[0289PYLQGRJCUV]{3,15}$/.test(tag)) {
    return res.status(400).json({ error: "Enter a valid Clash Royale player tag." });
  }

  const encodedTag = "%23" + encodeURIComponent(tag);
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json"
  };
  const base = "https://proxy.royaleapi.dev/v1";

  try {
    const [playerResponse, battleResponse] = await Promise.all([
      fetch(`${base}/players/${encodedTag}`, { headers }),
      fetch(`${base}/players/${encodedTag}/battlelog`, { headers })
    ]);

    const playerData = await playerResponse.json().catch(() => ({}));
    const battleData = await battleResponse.json().catch(() => ({}));

    if (!playerResponse.ok) {
      const status = playerResponse.status === 404 ? 404 : playerResponse.status === 403 ? 403 : 502;
      return res.status(status).json({
        error: playerResponse.status === 404
          ? "Player not found. Check the tag."
          : playerResponse.status === 403
            ? "API access denied. Check the API key and its allowed IP."
            : "Could not retrieve player data from Clash Royale API."
      });
    }

    return res.status(200).json({
      player: {
        tag: playerData.tag,
        name: playerData.name,
        trophies: playerData.trophies,
        arena: playerData.arena?.name || null,
        clan: playerData.clan?.name || null
      },
      battles: battleResponse.ok && Array.isArray(battleData)
        ? battleData.slice(0, 10).map((battle) => ({
            type: battle.type,
            battleTime: battle.battleTime,
            team: (battle.team || []).map((p) => ({
              tag: p.tag,
              name: p.name,
              crowns: p.crowns,
              cards: (p.cards || []).map((c) => ({
                name: c.name,
                iconUrls: c.iconUrls
              }))
            })),
            opponent: (battle.opponent || []).map((p) => ({
              tag: p.tag,
              name: p.name,
              crowns: p.crowns,
              cards: (p.cards || []).map((c) => ({
                name: c.name,
                iconUrls: c.iconUrls
              }))
            }))
          }))
        : [],
      battleLogAvailable: battleResponse.ok
    });
  } catch (error) {
    return res.status(502).json({ error: "Network error while contacting Clash Royale API." });
  }
}
