'use strict';
const crypto = require('node:crypto');
const C = require('./config');
const SOL = 'So11111111111111111111111111111111111111112';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', TOKEN22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58e(buf) {
  let x = BigInt('0x' + (Buffer.from(buf).toString('hex') || '0')), s = '';
  while (x > 0n) { s = A[Number(x % 58n)] + s; x /= 58n; }
  for (const b of buf) { if (b) break; s = '1' + s; }
  return s;
}
function b58d(s) {
  let x = 0n;
  for (const c of s) { const i = A.indexOf(c); if (i < 0) throw new Error('base58 inválido'); x = x * 58n + BigInt(i); }
  let h = x ? x.toString(16) : ''; if (h.length % 2) h = '0' + h;
  let z = 0; while (s[z] === '1') z++;
  return Buffer.concat([Buffer.alloc(z), Buffer.from(h, 'hex')]);
}
function carteira() {
  let seed;
  if (process.env.WALLET_PRIVATE_KEY) {
    const k = b58d(process.env.WALLET_PRIVATE_KEY.trim());
    if (k.length !== 64) throw new Error('WALLET_PRIVATE_KEY deve ter 64 bytes em base58');
    seed = k.subarray(0, 32);
  } else {
    const s = process.env.WALLET_SECRET || '';
    // Sem segredo o bot não inicia: uma carteira aleatória se perderia no próximo reinício.
    if (s.length < 32) throw new Error('Falta WALLET_SECRET (mínimo 32 caracteres)');
    seed = Buffer.from(crypto.hkdfSync('sha256', s, 'bot-auto-memecoin', 'solana-ed25519-v1', 32));
  }
  const priv = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
  const pub = crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32);
  if (process.env.WALLET_PRIVATE_KEY && !b58d(process.env.WALLET_PRIVATE_KEY.trim()).subarray(32).equals(pub)) throw new Error('WALLET_PRIVATE_KEY inconsistente');
  return { endereco: b58e(pub), pub, assinar: m => crypto.sign(null, m, priv), exportar: () => b58e(Buffer.concat([seed, pub])) };
}
function lerVar(b, o) { let v = 0, s = 0, x; do { x = b[o++]; v |= (x & 127) << s; s += 7; } while (x & 128); return [v, o]; }
function escVar(v) { const r = []; do { let x = v & 127; v >>= 7; if (v) x |= 128; r.push(x); } while (v); return Buffer.from(r); }
// Assina só o lugar da nossa carteira (o market maker pode assinar depois)
function assinarTx(b64, w) {
  const tx = Buffer.from(b64, 'base64'); let [ns, o] = lerVar(tx, 0);
  const sigs = o, msg = tx.subarray(o + ns * 64); let p = 0;
  if (msg[0] & 128) { if ((msg[0] & 127) !== 0) throw new Error('versão de transação não suportada'); p = 1; }
  const req = msg[p]; let nk; [nk, p] = lerVar(msg, p + 3);
  let i = -1; for (let k = 0; k < Math.min(req, nk); k++) if (msg.subarray(p + k * 32, p + k * 32 + 32).equals(w.pub)) i = k;
  if (i < 0 || req !== ns) throw new Error('nossa carteira não é signatária desta transação');
  w.assinar(msg).copy(tx, sigs + i * 64);
  return tx.toString('base64');
}
// Transação simples assinada só por nós
function montarTx(w, blockhash, ixs) {
  const m = new Map([[w.endereco, { s: 1, w: 1 }]]);
  for (const x of ixs) { for (const k of x.contas) { const a = m.get(k.k) || { s: 0, w: 0 }; a.s |= k.s ? 1 : 0; a.w |= k.w ? 1 : 0; m.set(k.k, a); } if (!m.has(x.prog)) m.set(x.prog, { s: 0, w: 0 }); }
  const ks = [...m.entries()].sort((a, b) => (b[1].s - a[1].s) || (b[1].w - a[1].w)).map(e => e[0]);
  const ro = [...m.values()].filter(a => !a.s && !a.w).length;
  const msg = Buffer.concat([Buffer.from([1, 0, ro]), escVar(ks.length), ...ks.map(b58d), b58d(blockhash), escVar(ixs.length),
    ...ixs.flatMap(x => [Buffer.from([ks.indexOf(x.prog)]), escVar(x.contas.length), Buffer.from(x.contas.map(k => ks.indexOf(k.k))), escVar(x.dados.length), x.dados])]);
  return Buffer.concat([Buffer.from([1]), w.assinar(msg), msg]).toString('base64');
}
const SYS = '1'.repeat(32);
function ixTransferir(de, para, lam) { const d = Buffer.alloc(12); d.writeUInt32LE(2, 0); d.writeBigUInt64LE(BigInt(lam), 4); return { prog: SYS, contas: [{ k: de, s: 1, w: 1 }, { k: para, w: 1 }], dados: d }; }
function ixFechar(conta, dono, prog) { return { prog, contas: [{ k: conta, w: 1 }, { k: dono, s: 1, w: 1 }, { k: dono, s: 1, w: 1 }], dados: Buffer.from([9]) }; }
const dorme = ms => new Promise(r => setTimeout(r, ms));
async function json(url, opt = {}, ms = 15000) {
  const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(ms) }); const t = await r.text(); let j;
  try { j = JSON.parse(t); } catch { j = null; }
  if (!r.ok || j === null) { const e = new Error(`HTTP ${r.status} em ${new URL(url).hostname}: ${String(j?.error?.message || j?.error || t).slice(0, 120)}`); e.status = r.status; e.corpo = j; throw e; }
  return j;
}
async function rpc(method, params = []) {
  for (let i = 0; ; i++) {
    try {
      const j = await json(C.RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      if (j.error) throw new Error(`RPC ${method}: ${j.error.message}`);
      return j.result;
    } catch (e) { if (i >= 3 || (e.status && e.status !== 429 && e.status < 500)) throw e; await dorme((module.exports.BASE_ESPERA) * 2 ** i); }
  }
}
async function enviar(b64) {
  const sig = await rpc('sendTransaction', [b64, { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 5 }]);
  for (let i = 0; i < 30; i++) {
    await dorme(module.exports.BASE_ESPERA);
    const s = (await rpc('getSignatureStatuses', [[sig]])).value[0];
    if (s?.err) throw new Error('transação falhou na rede: ' + sig);
    if (s && s.confirmationStatus !== 'processed') return sig;
  }
  throw new Error('transação enviada mas sem confirmação ainda: ' + sig);
}
module.exports = { SOL, TOKEN, TOKEN22, b58e, b58d, carteira, assinarTx, montarTx, ixTransferir, ixFechar, json, rpc, enviar, dorme, BASE_ESPERA: 2000 };
