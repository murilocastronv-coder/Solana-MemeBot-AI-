'use strict';
const http = require('node:http'), crypto = require('node:crypto'), fs = require('node:fs'), path = require('node:path');
const S = require('./solana'), Bot = require('./bot');
const SENHA = process.env.PAINEL_SENHA || '';
const h = x => crypto.createHash('sha256').update(String(x)).digest();
const confere = x => crypto.timingSafeEqual(h(x), h(SENHA));
const marca = exp => crypto.createHmac('sha256', SENHA).update('sessao:' + exp).digest('base64url');
const html = f => fs.readFileSync(path.join(__dirname, f));
function criar(bot) {
  const PAINEL = html('painel.html'), LOGIN = html('login.html'); let erros = [];
  const logado = q => { const m = /(?:^|; )s=(\d+)\.([\w-]+)/.exec(q.headers.cookie || ''); return !!m && Number(m[1]) > Date.now() && crypto.timingSafeEqual(h(m[2]), h(marca(m[1]))); };
  const senha = x => { erros = erros.filter(t => Date.now() - t < 6e5); if (erros.length >= 10) throw Object.assign(new Error('muitas tentativas, espere 10 minutos'), { s: 429 }); if (typeof x === 'string' && confere(x.trim())) return true; erros.push(Date.now()); throw Object.assign(new Error('senha errada'), { s: 401 }); };
  const corpo = q => new Promise((ok, no) => { let b = ''; q.on('data', d => { b += d; if (b.length > 4096) { no(new Error('grande demais')); q.destroy(); } }); q.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch { no(new Error('pedido inválido')); } }); q.on('error', no); });
  return http.createServer(async (q, r) => {
    const sai = (s, b, t = 'application/json') => { r.writeHead(s, { 'content-type': t + '; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'" }); r.end(t === 'application/json' ? JSON.stringify(b) : b); };
    try {
      const u = q.url.split('?')[0];
      if (u === '/saude') return sai(200, { ok: true });
      if (q.method === 'GET' && u === '/') return sai(200, logado(q) ? PAINEL : LOGIN, 'text/html');
      if (q.method === 'POST') {
        if (!/^application\/json/.test(q.headers['content-type'] || '')) return sai(415, { erro: 'formato inválido' });
        const b = await corpo(q);
        if (u === '/api/entrar') { senha(b.senha); const e = Date.now() + 7 * 864e5; r.setHeader('set-cookie', `s=${e}.${marca(e)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${process.env.RENDER ? '; Secure' : ''}`); return sai(200, { ok: true }); }
        if (!logado(q)) return sai(401, { erro: 'entre de novo' });
        if (u === '/api/pausar') { bot.pausado = true; bot.log('Pausado: não compra, mas continua cuidando das posições'); return sai(200, { ok: true }); }
        if (u === '/api/retomar') { bot.pausado = false; bot.log('Retomado'); return sai(200, { ok: true }); }
        if (u === '/api/vender') return sai(200, { ok: true, falhas: await bot.venderTudo() });
        if (u === '/api/sacar') { senha(b.senha); return sai(200, { ok: true, sig: await bot.sacar(String(b.destino || '').trim(), b.valor) }); }
        if (u === '/api/chave') { senha(b.senha); return sai(200, { chave: bot.w.exportar() }); }
      }
      if (u === '/api/estado') return logado(q) ? sai(200, bot.estado()) : sai(401, { erro: 'entre de novo' });
      sai(404, { erro: 'não existe' });
    } catch (e) { if (!r.headersSent) sai(e.s || 400, { erro: e.message }); }
  });
}
// Confere uma vez, com dados reais, se cada fonte do antigolpe responde no formato esperado (não compra nada)
async function autoteste(bot) {
  const G = require('./antigolpe'), M = require('./mercado'), USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const mint = m => S.rpc('getAccountInfo', [m, { encoding: 'jsonParsed' }]);
  const t = async (nome, f) => { try { bot.log(`Teste ${nome}: ${await f()}`); } catch (e) { bot.log(`Teste ${nome}: FALHOU, ${e.message.slice(0, 120)}`); } };
  let BONK; await t('busca da BONK', async () => (BONK = (await M.info(['BONK'])).filter(x => x.isVerified && x.symbol.toUpperCase() === 'BONK').sort((a, b) => b.liquidity - a.liquidity)[0].id));
  if (!BONK) return;
  await t('contrato limpo (BONK)', async () => G.contrato(await mint(BONK)) || 'aprovado');
  await t('contrato congelável (USDC)', async () => G.contrato(await mint(USDC)) || 'ERRO: deveria barrar');
  await t('RugCheck', async () => { const x = await M.rug(BONK); return `risco ${x.score_normalised}, golpe ${x.rugged}, ${(x.risks || []).length} alertas`; });
  await t('ida e volta', async () => { const a = await M.ordem(S.SOL, BONK, 1e8), b = await M.ordem(BONK, S.SOL, a.outAmount); return `custo ${((1 - b.outAmount / 1e8) * 100).toFixed(2)}%, impacto ${a.priceImpact}`; });
  await t('dados da Jupiter', async () => { const x = (await M.info([BONK]))[0]; return `${x.holderCount} donos, top ${x.audit?.topHoldersPercentage}%, vendas 24h ${x.stats24h?.numSells}, criada ${x.firstPool?.createdAt}`; });
}
async function main() {
  if (SENHA.length < 12) throw new Error('Falta PAINEL_SENHA (mínimo 12 caracteres)');
  const bot = new Bot(S.carteira()); bot.log('Carteira do bot: ' + bot.w.endereco);
  criar(bot).listen(process.env.PORT || 3000, '0.0.0.0');
  process.on('SIGTERM', () => { bot.fim = true; bot.trava(async () => {}).then(() => process.exit(0)); setTimeout(() => process.exit(0), 25000); });
  // Num deploy, a versão antiga ainda roda por instantes: espera para não operar em dobro
  if (process.env.RENDER) await S.dorme(75000);
  if (process.env.RENDER_EXTERNAL_URL) setInterval(() => fetch(process.env.RENDER_EXTERNAL_URL + '/saude', { signal: AbortSignal.timeout(20000) }).catch(() => {}), 5 * 6e4);
  await autoteste(bot);
  let ultimo = 0;
  while (!bot.fim) {
    try { await bot.trava(() => bot.ciclo()); } catch (e) { bot.log('Erro no ciclo: ' + e.message.slice(0, 160)); }
    if (bot.varredura && Date.now() - ultimo > 3e5) { ultimo = Date.now(); console.log('varredura', JSON.stringify(bot.varredura)); }
    await S.dorme(10000);
  }
}
module.exports = { criar };
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
