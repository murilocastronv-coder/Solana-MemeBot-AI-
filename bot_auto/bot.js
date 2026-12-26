'use strict';
const C = require('./config'); const S = require('./solana'); const M = require('./mercado'); const G = require('./antigolpe');
const L = 1e9, H = 36e5;
class Bot {
  constructor(w) {
    this.w = w; this.saldo = null; this.solUsd = 0; this.pos = new Map(); this.trades = []; this.logs = []; this.recusas = [];
    this.pausado = false; this.reconciliar = true; this.espera = new Map(); this.parada = 0; this.seguidas = 0;
    this.papel = null; this.real = false; this.fila = Promise.resolve(); this.tScan = 0; this.tInfo = 0; this.tSaldo = 0; this.inicio = Date.now(); this.varredura = null; this.fim = false; this.syncEm = 0; this.tSync = 0;
  }
  log(x) { console.log(x); this.logs.unshift({ t: Date.now(), x }); this.logs.length = Math.min(this.logs.length, 80); }
  // Uma ação de cada vez: evita vender e sacar ao mesmo tempo
  trava(f) { const p = this.fila.then(f); this.fila = p.catch(() => {}); return p; }
  caixa() { return this.real ? (this.saldo || 0) : (this.papel || 0); }
  patrimonio() { let v = this.caixa(); for (const p of this.pos.values()) v += p.valor; return v; }
  async lerSaldo() { this.saldo = (await S.rpc('getBalance', [this.w.endereco, { commitment: 'confirmed' }])).value; this.tSaldo = Date.now(); }
  async contas() {
    const r = [];
    for (const prog of [S.TOKEN, S.TOKEN22]) for (const a of (await S.rpc('getTokenAccountsByOwner', [this.w.endereco, { programId: prog }, { encoding: 'jsonParsed', commitment: 'confirmed' }])).value) {
      const i = a.account.data.parsed.info; r.push({ conta: a.pubkey, prog, mint: i.mint, qtd: BigInt(i.tokenAmount.amount), congelada: i.state === 'frozen' });
    }
    return r;
  }
  // Reconstrói as posições lendo a blockchain: sobrevive a reinícios sem banco de dados
  async sincronizar() {
    await this.lerSaldo(); const novas = new Map();
    for (const c of await this.contas()) {
      if (c.qtd === 0n || c.mint === S.SOL) continue;
      const velha = this.real && this.pos.get(c.mint);
      if (velha && velha.qtd === c.qtd) { novas.set(c.mint, velha); continue; }
      const p = await this.historico(c); if (p) novas.set(c.mint, p); // tokens recebidos de estranhos são ignorados
    }
    if (novas.size && !this.real) { this.real = true; this.papel = null; }
    // Compra recém-feita pode ainda não aparecer no RPC: não esquecer dela
    if (this.real) { for (const [k, p] of this.pos) if (!novas.has(k) && Date.now() - p.t0 < 120000) novas.set(k, p); this.pos = novas; }
    this.reconciliar = false; this.tSync = Date.now();
  }
  async historico(c) {
    const sigs = (await S.rpc('getSignaturesForAddress', [c.conta, { limit: 25, commitment: 'confirmed' }])).filter(s => !s.err).reverse();
    let q = 0, custo = 0, t0 = 0, meia = false;
    for (const s of sigs) {
      const tx = await S.rpc('getTransaction', [s.signature, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]);
      if (!tx) throw new Error('histórico incompleto');
      const ks = tx.transaction.message.accountKeys, i = ks.findIndex(k => k.pubkey === this.w.endereco);
      if (i < 0 || !ks[i].signer) continue;
      const am = l => Number((l || []).find(b => b.mint === c.mint && b.owner === this.w.endereco)?.uiTokenAmount.amount || 0);
      const dq = am(tx.meta.postTokenBalances) - am(tx.meta.preTokenBalances), dl = tx.meta.postBalances[i] - tx.meta.preBalances[i];
      if (dq > 0 && dl < 0) {
        const k = ks.findIndex(x => x.pubkey === c.conta), rent = k >= 0 && tx.meta.preBalances[k] === 0 ? tx.meta.postBalances[k] : 0;
        if (q === 0) { custo = 0; t0 = (tx.blockTime || 0) * 1000; meia = false; }
        q += dq; custo += Math.max(0, -dl - rent);
      } else if (dq < 0 && q > 0) { custo *= Math.max(0, (q + dq) / q); q += dq; meia = true; }
    }
    if (!(q > 0) || !(custo > 0)) return null;
    let i = {}; try { i = (await M.info([c.mint])).find(x => x.id === c.mint) || {}; } catch {}
    return { mint: c.mint, sim: i.symbol || c.mint.slice(0, 6), qtd: c.qtd, custo, valor: custo, pico: 1, meia, t0: t0 || Date.now(), liq0: i.liquidity || 0, liq: i.liquidity || 0, falhas: 0 };
  }
  tamanho() {
    const res = this.real ? C.RESERVA_SOL * L : 0;
    const q = Math.floor(Math.min((this.patrimonio() - res) * C.FRACAO, this.caixa() - res - (this.real ? 0.003 * L : 0)));
    return q >= C.MIN_COMPRA_SOL * L ? q : 0;
  }
  perdaHoje() { const d = new Date().toISOString().slice(0, 10); return this.trades.filter(t => t.real === this.real && new Date(t.t).toISOString().slice(0, 10) === d).reduce((a, t) => a + t.lucro, 0); }
  bloqueio() {
    if (this.fim) return 'desligando'; if (this.pausado) return 'pausado por você';
    if (this.reconciliar) return 'conferindo a carteira';
    if (Date.now() < this.parada) return 'descanso depois de 3 perdas seguidas';
    if (this.perdaHoje() < -C.PERDA_DIA * (this.patrimonio() - this.perdaHoje())) return 'limite de perda do dia';
    if (this.pos.size >= C.MAX_POSICOES) return 'posições cheias';
    if (!this.tamanho()) return 'saldo insuficiente'; return null;
  }
  // Troca de verdade; em dúvida, confere na blockchain antes de qualquer nova compra
  async trocar(de, para, qtd, ok) {
    const o = await M.ordem(de, para, qtd, this.w.endereco);
    if (!o.transaction) throw new Error('ordem recusada: ' + (o.errorMessage || o.error || 'sem transação'));
    if (o.inputMint !== de || o.outputMint !== para || String(o.inAmount) !== String(qtd)) throw new Error('ordem diferente do pedido');
    if (!ok(Number(o.outAmount), o)) return null;
    const tx = S.assinarTx(o.transaction, this.w); let r;
    this.reconciliar = true; this.syncEm = Date.now() + 90000; // se o resultado for incerto, espera a transação expirar
    try { r = await M.executar(tx, o); } catch (e) { throw new Error('execução incerta, conferindo na rede: ' + e.message); }
    if (r.status !== 'Success') throw new Error(`troca não concluída (${r.code}): ${r.error || ''}`);
    this.syncEm = Date.now() + 5000;
    return { sai: Number(r.totalInputAmount || o.inAmount), entra: r.totalOutputAmount || o.outAmount, sig: r.signature };
  }
  async comprar(t, lam) {
    let qtd, custo = lam, sig;
    if (this.real) {
      const r = await this.trocar(S.SOL, t.id, lam, (_, o) => Math.abs(o.priceImpact ?? 99) <= C.IMPACTO_MAX);
      if (!r) return this.log(`${t.symbol}: preço piorou, compra cancelada`);
      qtd = BigInt(r.entra); custo = r.sai; sig = r.sig;
    } else { const o = await M.ordem(S.SOL, t.id, lam); qtd = BigInt(o.outAmount); if (qtd <= 0n) return; this.papel -= lam + 3e4; }
    this.pos.set(t.id, { mint: t.id, sim: t.symbol, qtd, custo, valor: custo, pico: 1, meia: false, t0: Date.now(), liq0: t.liquidity, liq: t.liquidity, falhas: 0 });
    this.log(`${this.real ? 'COMPRA' : 'Treino: compra'} ${t.symbol} por ${(custo / L).toFixed(4)} SOL${sig ? ' ' + sig : ''}`);
  }
  async vender(p, frac, motivo, ok = () => true) {
    let qtd = p.qtd, conta;
    if (this.real) {
      conta = (await this.contas()).find(c => c.mint === p.mint);
      if (!conta || conta.qtd === 0n) { this.pos.delete(p.mint); return false; }
      if (conta.congelada) throw new Error('token congelado na carteira');
      qtd = conta.qtd;
    }
    const v = frac < 1 ? qtd * BigInt(Math.round(frac * 1000)) / 1000n : qtd, parte = Number(v) / Number(qtd), custo = p.custo * parte;
    let entra, sig;
    if (this.real) { const r = await this.trocar(p.mint, S.SOL, v, x => ok(x / custo)); if (!r) return false; entra = Number(r.entra); sig = r.sig; }
    else { const o = await M.ordem(p.mint, S.SOL, v); entra = Number(o.outAmount); if (!(entra > 0) || !ok(entra / custo)) return false; this.papel += entra - 3e4; }
    const lucro = entra - custo;
    this.trades.unshift({ t: Date.now(), sim: p.sim, mint: p.mint, lucro, pct: lucro / custo, motivo, sig, real: this.real }); this.trades.length = Math.min(this.trades.length, 300);
    this.log(`${this.real ? 'VENDA' : 'Treino: venda'} ${p.sim} (${motivo}) ${lucro >= 0 ? '+' : ''}${(lucro / custo * 100).toFixed(1)}%${sig ? ' ' + sig : ''}`);
    if (frac < 1) { p.qtd = qtd - v; p.custo -= custo; p.valor = p.custo * (entra / custo); p.meia = true; }
    else {
      this.pos.delete(p.mint); this.espera.set(p.mint, Date.now() + (lucro < 0 ? 24 : 3) * H);
      this.seguidas = lucro < 0 ? this.seguidas + 1 : 0; if (this.seguidas >= 3) { this.parada = Date.now() + 2 * H; this.seguidas = 0; }
      if (conta) try { await S.dorme(S.BASE_ESPERA); await S.enviar(S.montarTx(this.w, (await S.rpc('getLatestBlockhash', [{ commitment: 'confirmed' }])).value.blockhash, [S.ixFechar(conta.conta, this.w.endereco, conta.prog)])); } catch (e) { this.log('Conta do token não fechada (não afeta a venda): ' + e.message.slice(0, 80)); }
    }
    return true;
  }
  // Decide a saída. r = valor de venda agora / custo
  static saida(p, r, agora = Date.now()) {
    if (p.liq0 && p.liq < p.liq0 * 0.6) return [1, 'liquidez fugindo', () => true];
    if (r <= 1 - C.STOP_LOSS) return [1, 'stop loss', x => x <= 1 - C.STOP_LOSS * 0.7];
    if (p.pico >= 1 + C.TRAIL_ATIVA && r <= p.pico * (1 - C.TRAIL_QUEDA)) return [1, 'stop móvel', x => x <= p.pico * (1 - C.TRAIL_QUEDA * 0.7)];
    if (p.meia && r <= 1.02) return [1, 'protegendo o lucro', x => x <= 1.04];
    if (!p.meia && r >= 1 + C.TAKE_PROFIT) return [0.5, 'take profit', x => x >= 1 + C.TAKE_PROFIT * 0.8];
    if (agora - p.t0 > C.HORAS_MAX * H && r < 1.05) return [1, 'parada há muito tempo', () => true];
    return null;
  }
  async cuidar() {
    for (const p of [...this.pos.values()]) try {
      let r = null;
      try { const o = await M.ordem(p.mint, S.SOL, p.qtd); if (!(Number(o.outAmount) > 0)) throw new Error('sem rota'); p.valor = Number(o.outAmount); r = p.valor / p.custo; p.falhas = 0; }
      catch (e) { if (++p.falhas % 6 === 0) this.log(`${p.sim}: sem preço de venda (${e.message.slice(0, 60)})`); if (p.falhas < 30) continue; }
      if (r !== null) p.pico = Math.max(p.pico, r);
      const s = r === null ? [1, 'sem cotação, saída de emergência', () => true] : Bot.saida(p, r);
      if (s) await this.vender(p, ...s);
    } catch (e) { this.log(`${p.sim}: venda falhou, tento de novo. ${e.message.slice(0, 120)}`); }
  }
  async procurar() {
    this.tScan = Date.now(); const ts = await M.lista(); const cont = {}; let bons = [];
    for (const t of ts) { const m = G.mercado(t); if (m) cont[m] = (cont[m] || 0) + 1; else bons.push(t); }
    this.varredura = { t: Date.now(), total: ts.length, passaram: bons.length, cont };
    const b = this.bloqueio(); this.varredura.bloqueio = b; if (b) return;
    bons = bons.filter(t => !this.pos.has(t.id) && !((this.espera.get(t.id) || 0) > Date.now())).sort((a, z) => (z.organicScore || 0) - (a.organicScore || 0));
    for (const t of bons.slice(0, 4)) {
      const lam = this.tamanho(); if (!lam) return; const m = await G.completo(t, lam);
      if (m) { console.log('antigolpe barrou', t.symbol, m); this.recusas.unshift({ t: Date.now(), sim: t.symbol, m }); this.recusas.length = Math.min(this.recusas.length, 25); this.espera.set(t.id, Date.now() + (m.startsWith('checagem') ? 0.05 : 0.5) * H); continue; }
      if (C.OPENAI_KEY) try {
        const a = await M.ia({ simbolo: String(t.symbol).replace(/[^\w $.-]/g, '').slice(0, 16), liquidez: t.liquidity, mcap: t.mcap, donos: t.holderCount, organico: t.organicScore, m5: t.stats5m, h1: t.stats1h, h6: t.stats6h, h24: t.stats24h });
        this.log(`IA ${a.comprar ? 'aprovou' : 'vetou'} ${t.symbol}: ${a.motivo}`); if (!a.comprar) { this.espera.set(t.id, Date.now() + H); continue; }
      } catch (e) { this.log('IA indisponível, seguindo pelas regras: ' + e.message.slice(0, 80)); }
      await this.comprar(t, lam); return;
    }
  }
  async ciclo() {
    if (this.fim) return;
    if ((this.reconciliar && Date.now() >= this.syncEm) || (this.real && Date.now() - this.tSync > 3e5)) await this.sincronizar(); else if (Date.now() - this.tSaldo > 30000) await this.lerSaldo();
    const quer = C.MODO !== 'treino' && this.saldo >= C.MIN_SOL * L;
    if (quer && !this.real) { this.real = true; this.papel = null; this.pos.clear(); this.seguidas = 0; this.parada = 0; this.espera.clear(); this.log('Saldo recebido: operando com dinheiro real'); }
    if (!quer && this.real && !this.pos.size) { this.real = false; this.log('Sem saldo: voltando ao treino'); }
    if (Date.now() - this.tInfo > 60000) {
      this.tInfo = Date.now();
      try { for (const i of await M.info([S.SOL, ...this.pos.keys()])) { if (i.id === S.SOL) this.solUsd = i.usdPrice; else { const p = this.pos.get(i.id); if (p && i.liquidity > 0) { p.liq = i.liquidity; p.liq0 ||= i.liquidity; } } } } catch (e) { this.log('Preço do SOL indisponível: ' + e.message.slice(0, 80)); }
    }
    if (!this.real && this.papel === null && this.solUsd) this.papel = Math.round(22 / this.solUsd * L);
    await this.cuidar();
    if (Date.now() - this.tScan > 60000) await this.procurar();
  }
  async venderTudo() {
    this.pausado = true;
    return this.trava(async () => { if (this.reconciliar) await this.sincronizar(); const f = []; for (const p of [...this.pos.values()]) try { await this.vender(p, 1, 'ordem sua'); } catch (e) { f.push(`${p.sim}: ${e.message}`); } return f; });
  }
  async sacar(dest, sol) {
    let k; try { k = S.b58d(dest); } catch { throw new Error('endereço inválido'); }
    if (k.length !== 32 || dest === this.w.endereco || /^1+$/.test(dest)) throw new Error('endereço inválido');
    this.pausado = true;
    return this.trava(async () => {
      await this.lerSaldo(); const lam = sol === 'tudo' ? this.saldo - 5000 : Math.round(Number(sol) * L);
      if (!(lam > 0) || lam + 5000 > this.saldo) throw new Error('saldo insuficiente');
      const resto = this.saldo - lam - 5000; if (resto > 0 && resto < 890880) throw new Error('deixe pelo menos 0,0009 SOL ou saque tudo');
      const sig = await S.enviar(S.montarTx(this.w, (await S.rpc('getLatestBlockhash', [{ commitment: 'confirmed' }])).value.blockhash, [S.ixTransferir(this.w.endereco, dest, lam)]));
      this.log(`SAQUE de ${(lam / L).toFixed(4)} SOL ${sig}`); this.tSaldo = 0; return sig;
    });
  }
  estado() {
    const f = x => x / L;
    return { endereco: this.w.endereco, real: this.real, pausado: this.pausado, saldo: this.saldo === null ? null : f(this.saldo), solUsd: this.solUsd, caixa: f(this.caixa()), patrimonio: f(this.patrimonio()), bloqueio: this.bloqueio(), ia: !!C.OPENAI_KEY, varredura: this.varredura, inicio: this.inicio,
      pos: [...this.pos.values()].map(p => ({ sim: p.sim, mint: p.mint, custo: f(p.custo), valor: f(p.valor), pct: p.valor / p.custo - 1, t0: p.t0, meia: p.meia })), trades: this.trades.slice(0, 40).map(t => ({ ...t, lucro: f(t.lucro) })), recusas: this.recusas.slice(0, 12), logs: this.logs.slice(0, 25) };
  }
}
module.exports = Bot;
