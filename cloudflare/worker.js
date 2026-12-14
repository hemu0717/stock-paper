// Stock Paper price helper (Cloudflare Worker, free plan).
// Fetches Yahoo Finance chart data for the iPhone web app, which browsers cannot read directly.
// It only forwards Yahoo chart requests; nothing else is allowed and nothing is stored.
export default {
  async fetch(request) {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    const target = new URL(request.url).searchParams.get('url') || '';
    let u;
    try { u = new URL(target); } catch (e) { return new Response('Bad url', { status: 400, headers: cors }); }
    const okHost = u.hostname === 'query1.finance.yahoo.com' || u.hostname === 'query2.finance.yahoo.com';
    if (u.protocol !== 'https:' || !okHost || !u.pathname.startsWith('/v8/finance/chart/')) {
      return new Response('Not allowed', { status: 403, headers: cors });
    }
    const r = await fetch(u.toString(), { headers: { 'User-Agent': 'Mozilla/5.0 StockPaper', 'Accept': 'application/json' } });
    return new Response(r.body, { status: r.status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'max-age=10' } });
  },
};
