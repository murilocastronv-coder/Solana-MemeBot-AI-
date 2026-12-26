'use strict';
process.env.WALLET_SECRET = 'x'.repeat(44); process.env.PAINEL_SENHA = 'senha-de-teste-123';
const test = require('node:test'), assert = require('node:assert'), crypto = require('node:crypto');
const S = require('./solana'), M = require('./mercado'), G = require('./antigolpe'), Bot = require('./bot'), { criar } = require('./server');
S.BASE_ESPERA = 1; M.INTERVALO = 0; const w = S.carteira(), MINT = S.b58e(crypto.randomBytes(32));
const pubKey = p => crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), p]), format: 'der', type: 'spki' });
const moeda = o => ({ id: MINT, symbol: 'BOM', firstPool: { createdAt: new Date(Date.now() - 9 * 864e5).toISOString() }, liquidity: 150000, holderCount: 3000, organicScore: 80, audit: { topHoldersPercentage: 15 }, tags: [],
  stats5m: { priceChange: 2 }, stats1h: { priceChange: 12, buyVolume: 60000, sellVolume: 40000, numSells: 200, numTraders: 150 }, stats24h: { priceChange: 40, numBuys: 3000, numSells: 2500 }, ...o });
const mint = (info = {}, owner = S.TOKEN) => ({ value: { owner, data: { parsed: { type: 'mint', info: { mintAuthority: null, freezeAuthority: null, ...info } } } } });
const bomRug = { score_normalised: 5, risks: [], rugged: false };
function txV0(chaves, req) { const msg = Buffer.concat([Buffer.from([0x80, req, 0, 0, chaves.length]), ...chaves, Buffer.alloc(32), Buffer.from([0, 0])]); return Buffer.concat([Buffer.from([req]), Buffer.alloc(64 * req), msg]).toString('base64'); }
// Mundo falso: troca 1 SOL = 1e6 unidades, com preço ajustável
function mundo({ saldo = 0, preco = 1, info, rug = bomRug, falhaExec } = {}) {
  const m = { saldo, preco, tok: 0n, feitas: [], env: [], ult: null, congelada: false, sigs: [], txs: {} };
  m.info = info || {}; global.fetch = async (u, o = {}) => {
    u = String(u); const R = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
    if (u.includes('rugcheck')) return rug ? R(rug) : R({ error: 'fora' }, 500);
    if (u.includes('/tokens/v2/search')) return R([{ id: S.SOL, usdPrice: 100 }, moeda()]);
    if (u.includes('/tokens/v2/')) return R([moeda()]);
    if (u.includes('/order')) { const q = new URL(u).searchParams, a = Number(q.get('amount')), compra = q.get('inputMint') === S.SOL, out = Math.floor(compra ? a / 1000 / m.preco : a * 1000 * m.preco * 0.99);
      m.ult = { compra, a, out }; return R({ inputMint: q.get('inputMint'), outputMint: q.get('outputMint'), inAmount: String(a), outAmount: String(out), priceImpact: -0.2, requestId: 'r', transaction: q.get('taker') ? txV0([w.pub, crypto.randomBytes(32)], 1) : null }); }
    if (u.includes('/execute')) { if (falhaExec) return R({ error: 'x' }, 500); const b = JSON.parse(o.body), t = Buffer.from(b.signedTransaction, 'base64'); assert(crypto.verify(null, t.subarray(65), pubKey(w.pub), t.subarray(1, 65)));
      const x = m.ult; if (x.compra) { m.saldo -= x.a; m.tok += BigInt(x.out); } else { m.tok -= BigInt(x.a); m.saldo += x.out; } m.feitas.push(x); return R({ status: 'Success', code: 0, signature: 's', totalInputAmount: String(x.a), totalOutputAmount: String(x.out) }); }
    const q = JSON.parse(o.body), r = v => R({ jsonrpc: '2.0', id: 1, result: v });
    switch (q.method) {
      case 'getBalance': return r({ value: m.saldo }); case 'getAccountInfo': return r(mint(m.info)); case 'getLatestBlockhash': return r({ value: { blockhash: S.b58e(Buffer.alloc(32, 7)) } });
      case 'getTokenAccountsByOwner': return r({ value: q.params[1].programId === S.TOKEN && m.tok > 0n ? [{ pubkey: MINT, account: { data: { parsed: { info: { mint: MINT, state: m.congelada ? 'frozen' : 'initialized', tokenAmount: { amount: String(m.tok) } } } } } }] : [] });
      case 'getSignaturesForAddress': return r(m.sigs); case 'getTransaction': return r(m.txs[q.params[0]]);
      case 'sendTransaction': m.env.push(q.params[0]); return r('sig'); case 'getSignatureStatuses': return r({ value: [{ err: null, confirmationStatus: 'confirmed' }] });
    } throw new Error('rede não simulada ' + u);
  }; return m;
}
test('carteira: estável, exporta 64 bytes que assinam', () => { const k = S.b58d(w.exportar()); assert.equal(k.length, 64); assert.equal(S.b58e(k.subarray(32)), w.endereco); assert.equal(S.carteira().endereco, w.endereco); });
test('assinatura parcial preenche só o nosso lugar', () => { const mm = crypto.randomBytes(32), t = Buffer.from(S.assinarTx(txV0([mm, w.pub], 2), w), 'base64'); assert(t.subarray(1, 65).every(b => !b)); assert(crypto.verify(null, t.subarray(129), pubKey(w.pub), t.subarray(65, 129))); assert.throws(() => S.assinarTx(txV0([mm, w.pub], 1), w)); });
test('filtros de liquidez e idade', () => { const D = d => ({ createdAt: new Date(Date.now() - d * 864e5).toISOString() }); assert.equal(G.mercado(moeda()), null);
  for (const o of [{ liquidity: 69999 }, { liquidity: 500001 }, { firstPool: D(3.9) }, { firstPool: undefined }, { liquidity: undefined }]) assert(G.mercado(moeda(o))); });
test('antigolpe: contrato', () => { assert.equal(G.contrato(mint()), null); assert.match(G.contrato(mint({ freezeAuthority: 'x' })), /CONGELAR/); assert.match(G.contrato(mint({ mintAuthority: 'x' })), /infinitos/);
  for (const e of [{ extension: 'permanentDelegate', state: { delegate: 'x' } }, { extension: 'defaultAccountState', state: { accountState: 'frozen' } }, { extension: 'pausableConfig' }, { extension: 'novidade' }, { extension: 'transferFeeConfig', state: { olderTransferFee: { transferFeeBasisPoints: 0 }, newerTransferFee: { transferFeeBasisPoints: 9000 } } }]) assert.match(G.contrato(mint({ extensions: [e] }, S.TOKEN22)), /perigosa/);
  assert.equal(G.contrato(mint({ extensions: [{ extension: 'metadataPointer' }] }, S.TOKEN22)), null); assert(G.contrato({ value: null })); });
test('antigolpe: RugCheck, honeypot e serviço fora do ar recusam', async () => { assert(G.rug({ ...bomRug, rugged: true })); assert(G.rug({ ...bomRug, risks: [{ level: 'danger', name: 'x' }] })); assert(G.rug({})); assert(G.dadosJup(moeda({ stats24h: { numBuys: 5000, numSells: 210 } })));
  mundo(); assert.equal(await G.completo(moeda(), 1e8), null); mundo({ rug: null }); assert.match(await G.completo(moeda(), 1e8), /indisponível/); mundo({ info: { freezeAuthority: 'x' } }); assert.match(await G.completo(moeda(), 1e8), /CONGELAR/); });
test('ciclo real: compra, realiza metade, protege, fecha conta', async () => { const m = mundo({ saldo: 2e8 }), b = new Bot(w); await b.ciclo(); assert(b.real); assert.equal(b.pos.size, 1); assert(m.feitas[0].a <= 0.45 * 2e8); assert.equal(b.bloqueio(), 'conferindo a carteira');
  b.syncEm = 0; await b.ciclo(); assert.equal(b.pos.size, 1); m.preco = 1.4; await b.ciclo(); assert.equal(m.feitas.length, 2); assert([...b.pos.values()][0].meia); m.preco = 1.0; b.syncEm = 0; await b.ciclo(); assert.equal(b.pos.size, 0); assert.equal(m.tok, 0n); assert.equal(m.env.length, 1); assert(b.trades.length === 2); });
test('stop loss em treino não assina nada', async () => { const m = mundo(), b = new Bot(w); await b.ciclo(); assert(!b.real); assert.equal(b.pos.size, 1); m.preco = 0.8; await b.ciclo(); assert.equal(b.trades[0].motivo, 'stop loss'); assert.equal(m.feitas.length + m.env.length, 0); });
test('execução incerta bloqueia novas compras até conferir', async () => { mundo({ saldo: 2e8, falhaExec: true }); const b = new Bot(w); await assert.rejects(b.ciclo(), /incerta/); assert.equal(b.bloqueio(), 'conferindo a carteira'); await b.ciclo(); assert.equal(b.bloqueio(), 'conferindo a carteira'); });
test('reinício reconstrói posição e ignora token recebido de estranho', async () => {
  const tx = signer => ({ blockTime: 1, transaction: { message: { accountKeys: [{ pubkey: w.endereco, signer }, { pubkey: MINT }] } }, meta: { preBalances: [2e8, 0], postBalances: [2e8 - 5e7 - 2039280, 2039280], preTokenBalances: [], postTokenBalances: [{ mint: MINT, owner: w.endereco, uiTokenAmount: { amount: '50000' } }] } });
  const m = mundo({ saldo: 1e7 }); m.tok = 50000n; m.sigs = [{ signature: 'a' }]; m.txs.a = tx(true); let b = new Bot(w); await b.sincronizar(); assert(b.real); assert.equal(b.pos.get(MINT).custo, 5e7); m.txs.a = tx(false); b = new Bot(w); await b.sincronizar(); assert.equal(b.pos.size, 0); });
test('saque: valida destino e saldo, assinatura confere', async () => { const m = mundo({ saldo: 1e8 }), b = new Bot(w), d = S.b58e(crypto.randomBytes(32)); await assert.rejects(b.sacar('abc', 'tudo')); await assert.rejects(b.sacar(d, '5')); await assert.rejects(b.sacar(d, 'xx')); await b.sacar(d, 'tudo'); const t = Buffer.from(m.env[0], 'base64'); assert(crypto.verify(null, t.subarray(65), pubKey(w.pub), t.subarray(1, 65))); assert.equal(t.readBigUInt64LE(t.length - 8), 99995000n); assert(b.pausado); });
test('painel exige senha; chave só com senha de novo', async () => { const f = require('node:http'), s = criar(new Bot(w)); await new Promise(r => s.listen(0, r)); const pede = (p, b, c) => new Promise(r => { const q = f.request({ port: s.address().port, path: p, method: b ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(c && { cookie: c }) } }, x => { let t = ''; x.on('data', d => t += d).on('end', () => r({ s: x.statusCode, t, c: x.headers['set-cookie']?.[0].split(';')[0] })); }); q.end(b && JSON.stringify(b)); });
  assert.equal((await pede('/api/estado')).s, 401); assert.equal((await pede('/api/chave', { senha: 'senha-de-teste-123' })).s, 401); assert.equal((await pede('/api/entrar', { senha: 'x' })).s, 401); const { c } = await pede('/api/entrar', { senha: 'senha-de-teste-123' }); const e = await pede('/api/estado', null, c); assert.equal(e.s, 200); assert(!e.t.includes(w.exportar())); assert.equal((await pede('/api/chave', { senha: 'x' }, c)).s, 401); assert((await pede('/api/chave', { senha: 'senha-de-teste-123' }, c)).t.includes(w.exportar())); assert.equal((await pede('/api/estado', null, 's=9999999999999.abc')).s, 401); s.close(); });
