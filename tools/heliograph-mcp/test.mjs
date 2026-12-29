import handler from '../../api/heliograph-mcp.js';
import S from '../../api/_lib/heliograph-core.js';
const call = async (body, method='POST') => { const r = await handler(new Request('https://x/mcp/sunbalance', { method, headers:{'x-137-test':'1', 'content-type':'application/json', accept:'application/json, text/event-stream'}, body: method==='POST'?JSON.stringify(body):undefined })); const t = await r.text(); return [r.status, t ? JSON.parse(t) : null]; };
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };
let [s, r] = await call({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18', capabilities:{}, clientInfo:{name:'t',version:'1'}}});
ok(s===200 && r.result.protocolVersion==='2025-06-18' && r.result.serverInfo.name==='sunbalance', 'initialize');
[s] = await call({jsonrpc:'2.0', method:'notifications/initialized'}); ok(s===202, 'notification → 202');
[s, r] = await call({jsonrpc:'2.0', id:2, method:'tools/list'}); ok(r.result.tools.map(t=>t.name).join()==='sun_white_balance,sun_pack,night_white_balance,night_pack', 'tools/list: '+r.result.tools.map(t=>t.name));
const all = JSON.stringify(r);
ok(!/triad|upsell|license|price|\$/i.test(all), 'no Triad / paid / price wording in tools');
// Golden hour Nashville, offset given, altitude given (no network)
[s, r] = await call({jsonrpc:'2.0', id:3, method:'tools/call', params:{name:'sun_white_balance', arguments:{time:'2026-11-24T16:20:00-06:00', latitude:36.1627, longitude:-86.7816, altitude_m:150}}});
let sc = r.result.structuredContent; console.log(r.result.content[0].text);
// cross-check against lab maths directly
const p = S.sunPosition(new Date('2026-11-24T22:20:00Z'), 36.1627, -86.7816), k = S.sceneKelvin(p.elevation, 150, 0.3, 'sun').kelvin;
ok(sc.modelled_light_k === Math.round(k) && sc.lightroom.temperature === Math.round((5500+0.7*(k-5500))/50)*50, `matches lab core.js (${Math.round(k)}K)`);
ok(/crs:Temperature="\d+"/.test(sc.xmp) && !/36\.16|-86\.78/.test(sc.xmp), 'xmp has temp, no coordinates');
ok(r.result.content[1].type==='resource', 'xmp as embedded resource');
// local time, no offset → tz lookup (DST summer)
[s, r] = await call({jsonrpc:'2.0', id:4, method:'tools/call', params:{name:'sun_white_balance', arguments:{time:'2026-07-04T12:00', latitude:36.1627, longitude:-86.7816, altitude_m:150, include_xmp:false}}});
sc = r.result.structuredContent; ok(sc.utc_offset_min===-300 && sc.utc_offset_source==='place', 'July local time → CDT -05:00'); ok(sc.nearest_sun_pack_preset.id==='08', 'midday → 08 High Sun'); ok(!sc.xmp, 'include_xmp false');
// Sun pack band sanity: model at each band centre at Nashville defaults should land near the pack temp
const bandElev = {'04':1,'05':4.5,'06':11,'07':25,'08':50};
// shade + overcast + blue hour
for (const [light, time, want] of [['shade','2026-06-01T12:00','09'],['overcast','2026-06-01T12:00','11'],['sun','2026-11-24T16:55','01'],['sun','2026-11-24T16:45','02']]) {
  [s, r] = await call({jsonrpc:'2.0', id:5, method:'tools/call', params:{name:'sun_white_balance', arguments:{time, light, latitude:36.1627, longitude:-86.7816, altitude_m:150, include_xmp:false}}});
  ok(r.result.structuredContent.nearest_sun_pack_preset.id===want, `${light} ${time} → ${r.result.structuredContent.nearest_sun_pack_preset.id} (${r.result.structuredContent.sun.elevation_deg}°)`);
}
// night
[s, r] = await call({jsonrpc:'2.0', id:6, method:'tools/call', params:{name:'sun_white_balance', arguments:{time:'2026-11-24T22:00', latitude:36.16, longitude:-86.78, altitude_m:150}}});
ok(r.result.structuredContent.phase==='night' && r.result.structuredContent.next==='night_white_balance', 'night → points to night_white_balance');
// bad input
[s, r] = await call({jsonrpc:'2.0', id:7, method:'tools/call', params:{name:'sun_white_balance', arguments:{time:'yesterday', latitude:36, longitude:-86}}});
ok(r.result.isError && /ISO 8601/.test(r.result.content[0].text), 'bad time → isError');
[s, r] = await call({jsonrpc:'2.0', id:8, method:'tools/call', params:{name:'sun_white_balance', arguments:{time:'2026-01-01T12:00', latitude:36}}});
ok(r.result.isError, 'lat without lon → isError');
// sun_pack
[s, r] = await call({jsonrpc:'2.0', id:9, method:'tools/call', params:{name:'sun_pack', arguments:{}}});
ok(r.result.structuredContent.count===11 && r.result.content.length===1, 'sun_pack list (11, no xmp)'); console.log(r.result.content[0].text.split('\n').slice(0,3).join('\n'));
[s, r] = await call({jsonrpc:'2.0', id:10, method:'tools/call', params:{name:'sun_pack', arguments:{preset:'5'}}});
ok(r.result.structuredContent.presets[0].name==='Golden Hour' && r.result.content[1].resource.text.includes('crs:Temperature="3950"'), 'sun_pack preset 5 → Golden Hour xmp verbatim');
[s, r] = await call({jsonrpc:'2.0', id:11, method:'tools/call', params:{name:'sun_pack', arguments:{preset:'open shade'}}}); ok(r.result.structuredContent.presets[0].id==='09', 'by name');
[s, r] = await call({jsonrpc:'2.0', id:12, method:'tools/call', params:{name:'sun_pack', arguments:{include_xmp:true}}}); ok(r.result.content.length===12, 'all 11 xmp'); console.log('  all-pack response bytes:', JSON.stringify(r).length);

// ---- Sunbalance Night ----
const nwb = async args => (await call({jsonrpc:'2.0', id:20, method:'tools/call', params:{name:'night_white_balance', arguments:args}}))[1].result;
let n = await nwb({source:'tungsten', include_xmp:false}); ok(n.structuredContent.lightroom.temperature===2850 && n.structuredContent.lightroom.tint===10 && n.structuredContent.nearest_night_preset.id==='02', 'tungsten → 2850, preset 02');
n = await nwb({source:'fluorescent'}); ok(n.structuredContent.lightroom.tint===18 && /Sunbalance Night/.test(n.structuredContent.xmp) && /crs:Tint="\+18"/.test(n.structuredContent.xmp), 'fluorescent tint +18, xmp group Sunbalance Night');
n = await nwb({source:'candle', include_xmp:false}); ok(n.structuredContent.lightroom.temperature===2850 && n.structuredContent.nearest_night_preset.id==='01', 'candle → 2850, preset 01 (flames stay amber)');
n = await nwb({source:'candle', neutral:1, include_xmp:false}); ok(n.structuredContent.lightroom.temperature===2000, 'candle fully neutral clamps to 2000');
n = await nwb({source:'sodium', include_xmp:false}); ok(/one colour/.test(n.content[0].text), 'sodium warns it cannot go neutral');
n = await nwb({source:'mixed', include_xmp:false}); ok(n.structuredContent.mix.sky_k===9000 && n.structuredContent.light_k===4329, 'mixed default = 9000K sky + tungsten');
n = await nwb({source:'mixed', lamp:'warm_led', time:'2026-11-24T16:50', latitude:36.16, longitude:-86.78, altitude_m:150, include_xmp:false}); ok(n.structuredContent.mix.sky_k>7000 && n.structuredContent.lightroom.tint===14, `mixed at blue hour w/ warm LED → sky ${n.structuredContent.mix.sky_k}K`);
// full moon 24 Dec 2026, Nashville midnight: moon high
n = await nwb({source:'moon', time:'2026-12-24T23:30', latitude:36.16, longitude:-86.78, altitude_m:150, include_xmp:false});
console.log(n.content[0].text);
ok(n.structuredContent.moon.illumination>0.95 && n.structuredContent.light_k>4000 && n.structuredContent.light_k<4700, `full moon high → ${n.structuredContent.light_k}K`);
// new moon 8 Dec → no moonlight
n = await nwb({source:'moon', time:'2026-12-08T23:00', latitude:36.16, longitude:-86.78, altitude_m:150}); ok(n.structuredContent.kelvin===null && /No moonlight/.test(n.content[0].text), 'new moon → no moonlight');
n = await nwb({source:'sodium', include_xmp:false}); ok(n.structuredContent.lightroom.temperature===3100, 'sodium stays 3100');
n = await nwb({source:'tungsten', neutral:0.7, include_xmp:false}); ok(n.structuredContent.lightroom.temperature===3650, 'neutral 0.7 still honoured');
n = await nwb({source:'moon'}); ok(n.isError && /time and a place/.test(n.content[0].text), 'moon without time → isError');
n = await nwb({source:'neon'}); ok(n.isError, 'bad source → isError');
[s, r] = await call({jsonrpc:'2.0', id:21, method:'tools/call', params:{name:'night_pack', arguments:{}}}); ok(r.result.structuredContent.count===10 && r.result.content.length===1, 'night_pack list (10)');
[s, r] = await call({jsonrpc:'2.0', id:22, method:'tools/call', params:{name:'night_pack', arguments:{preset:'moonlit'}}}); ok(r.result.structuredContent.presets[0].id==='09' && r.result.content[1].resource.text.includes('crs:Temperature="3100"'), 'night_pack by name → Moonlit Blue xmp');
[s, r] = await call({jsonrpc:'2.0', id:23, method:'tools/call', params:{name:'night_pack', arguments:{include_xmp:true}}}); ok(r.result.content.length===11, 'all 10 night xmp');
// protocol edges
[s, r] = await call({jsonrpc:'2.0', id:13, method:'nope'}); ok(r.error.code===-32601, 'unknown method');
[s, r] = await call([{jsonrpc:'2.0', id:14, method:'ping'},{jsonrpc:'2.0', method:'notifications/initialized'}]); ok(Array.isArray(r) && r.length===1, 'batch');
let g = await handler(new Request('https://x/mcp/sunbalance',{headers:{accept:'text/event-stream'}})); ok(g.status===405, 'GET SSE → 405');
g = await handler(new Request('https://x/mcp/sunbalance')); ok(g.status===200 && (await g.json()).tools.length===4, 'GET info');
const rr = await handler(new Request('https://x/mcp/sunbalance', {method:'POST', body:'{bad'})); ok(rr.status===400, 'parse error 400');
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
