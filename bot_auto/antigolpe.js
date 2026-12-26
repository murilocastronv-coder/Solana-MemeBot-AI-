'use strict';
const C = require('./config'); const S = require('./solana'); const M = require('./mercado');
const LIVRES = new Set(['metadataPointer', 'tokenMetadata', 'groupPointer', 'groupMemberPointer', 'tokenGroup', 'tokenGroupMember', 'mintCloseAuthority']);
// Filtro de mercado: devolve null se serve, ou o motivo da recusa
function mercado(t, agora = Date.now()) {
  const dias = (agora - Date.parse(t.firstPool?.createdAt)) / 864e5, h = t.stats1h || {}, m = t.stats5m || {}, d = t.stats24h || {};
  const tags = t.tags || [];
  if (tags.some(x => /lst|stock|stable|rwa/i.test(x)) || /USD|EUR/i.test(t.symbol || '') || t.id === S.SOL) return 'não é memecoin';
  if (!(dias >= C.IDADE_MIN_DIAS)) return 'idade abaixo do mínimo';
  if (!(t.liquidity >= C.LIQ_MIN && t.liquidity <= C.LIQ_MAX)) return 'liquidez fora da faixa';
  const vol = (h.buyVolume || 0) + (h.sellVolume || 0);
  if (!(vol >= 10000)) return 'pouco volume na última hora';
  if (!(h.priceChange >= 3 && h.priceChange <= 40)) return 'sem alta saudável em 1h';
  if (!(m.priceChange >= 0 && m.priceChange <= 8)) return 'momento ruim em 5 min';
  if (!(d.priceChange <= 200)) return 'já subiu demais em 24h';
  if (!(h.buyVolume > h.sellVolume * 1.05)) return 'compradores fracos';
  return null;
}
function dadosJup(t) {
  const a = t.audit || {}, h = t.stats1h || {}, d = t.stats24h || {};
  if (a.isSus) return 'marcada como suspeita pela Jupiter';
  if (!(t.holderCount >= C.HOLDERS_MIN)) return 'poucos donos';
  if (!(a.topHoldersPercentage <= C.TOP_HOLDERS_MAX)) return 'moeda concentrada em poucas carteiras';
  if (!(h.numSells >= 20 && d.numSells >= 200 && d.numSells / (d.numBuys || 1) >= 0.3)) return 'quase ninguém consegue vender (possível honeypot)';
  if (!(h.numTraders >= 30)) return 'poucos traders de verdade';
  return null;
}
// Lê o próprio contrato na blockchain
function contrato(conta) {
  const v = conta?.value, p = v?.data?.parsed;
  if (!p || p.type !== 'mint' || ![S.TOKEN, S.TOKEN22].includes(v.owner)) return 'contrato ilegível';
  const i = p.info;
  if (i.freezeAuthority !== null && i.freezeAuthority !== undefined) return 'o dono pode CONGELAR seus tokens';
  if (i.mintAuthority !== null && i.mintAuthority !== undefined) return 'o dono pode criar tokens infinitos';
  for (const e of i.extensions || []) {
    const s = e.state || {};
    if (LIVRES.has(e.extension)) continue;
    if (e.extension === 'transferFeeConfig' && s.olderTransferFee?.transferFeeBasisPoints === 0 && s.newerTransferFee?.transferFeeBasisPoints === 0 && !s.transferFeeConfigAuthority) continue;
    if (e.extension === 'permanentDelegate' && s.delegate === null) continue;
    if (e.extension === 'transferHook' && s.programId === null && s.authority === null) continue;
    return 'função perigosa no contrato: ' + e.extension;
  }
  return null;
}
function rug(r) {
  if (!r || typeof r.score_normalised !== 'number') return 'RugCheck sem resposta';
  if (r.rugged) return 'RugCheck: já foi golpe';
  const p = (r.risks || []).find(x => x.level === 'danger'); if (p) return 'RugCheck: ' + p.name;
  if (r.score_normalised > C.RUG_SCORE_MAX) return `RugCheck: risco ${r.score_normalised}/100`;
  return null;
}
// Só libera se TODAS as checagens passarem; serviço fora do ar também recusa
async function completo(t, lam) {
  let m = dadosJup(t); if (m) return m;
  try {
    if ((m = contrato(await S.rpc('getAccountInfo', [t.id, { encoding: 'jsonParsed', commitment: 'confirmed' }])))) return m;
    if ((m = rug(await M.rug(t.id)))) return m;
    const c = await M.ordem(S.SOL, t.id, lam);
    if (!(Number(c.outAmount) > 0)) return 'sem rota de compra';
    if (Math.abs(c.priceImpact ?? 99) > C.IMPACTO_MAX) return 'impacto de preço alto';
    const v = await M.ordem(t.id, S.SOL, c.outAmount);
    if (!(Number(v.outAmount) > 0)) return 'não dá para vender';
    const custo = 1 - Number(v.outAmount) / lam;
    if (custo > C.CUSTO_IDA_VOLTA_MAX) return `comprar e vender custa ${(custo * 100).toFixed(1)}%`;
  } catch (e) { return 'checagem indisponível: ' + e.message.slice(0, 90); }
  return null;
}
module.exports = { mercado, dadosJup, contrato, rug, completo };
