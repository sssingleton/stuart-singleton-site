# Sunbalance MCP (quiet free beta, Decision 325)

Endpoint: `https://stuartsingleton.com/mcp/sunbalance` (rewrite to `api/heliograph-mcp.js`, edge, stateless Streamable HTTP).

Tools (both free, read-only):
- `sun_white_balance` — time + place (lat/lon or a place name) → sun height, modelled light K, Lightroom temp, .xmp, nearest Sun Pack preset.
- `sun_pack` — the 11 Sunbalance presets; one or all as .xmp.
- `night_white_balance` — after dark: moon (time + place → moon height, phase, moonlight K), a lamp (candle, tungsten, warm/cool LED, fluorescent, sodium, LED street) or mixed sky + lamp → Lightroom temp/tint + .xmp.
- `night_pack` — the 10 Sunbalance Night presets (group "Sunbalance Night"); one or all as .xmp.

No Triad pack, prices or upsell copy until the paid pack launches.

Rebuild the generated modules after changing `labs/heliograph/core.js`, `tz.js` or the Sun Pack:

    node tools/heliograph-mcp/build.js   # core.js and tz.js only
    node tools/heliograph-mcp/build.js "<AI Projects>/Photography/Editing/heliograph-sun-pack" (renamed copies: claude-scratch/sunbalance-presets)
    node tools/heliograph-mcp/night-pack.js [folder to also write the .xmp files]   # Sunbalance Night, built from core.js
    cd tools/heliograph-mcp && node test.mjs

Network: place names use Photon (OpenStreetMap); missing altitude uses Open-Meteo elevation (free, non-commercial only — swap or have callers pass altitude_m before any paid tier). Only the tool name is counted, never the inputs; the .xmp carries no coordinates.
