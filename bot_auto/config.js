'use strict';
const n = (k, d) => { const v = Number(process.env[k]); return process.env[k] !== undefined && process.env[k] !== '' && Number.isFinite(v) ? v : d; };
module.exports = {
  // Filtros pedidos
  LIQ_MIN: n('LIQ_MIN', 70000), LIQ_MAX: n('LIQ_MAX', 500000), IDADE_MIN_DIAS: n('IDADE_MIN_DIAS', 4),
  // Saídas (frações: 0.25 = 25%)
  TAKE_PROFIT: n('TAKE_PROFIT', 0.25), STOP_LOSS: n('STOP_LOSS', 0.12),
  TRAIL_ATIVA: n('TRAIL_ATIVA', 0.15), TRAIL_QUEDA: n('TRAIL_QUEDA', 0.10), HORAS_MAX: n('HORAS_MAX', 6),
  // Risco
  MAX_POSICOES: n('MAX_POSICOES', 2), FRACAO: n('FRACAO', 0.45), PERDA_DIA: n('PERDA_DIA', 0.20),
  RESERVA_SOL: n('RESERVA_SOL', 0.012), MIN_SOL: n('MIN_SOL', 0.04), MIN_COMPRA_SOL: n('MIN_COMPRA_SOL', 0.012),
  // Antigolpe
  HOLDERS_MIN: n('HOLDERS_MIN', 500), TOP_HOLDERS_MAX: n('TOP_HOLDERS_MAX', 30), RUG_SCORE_MAX: n('RUG_SCORE_MAX', 40),
  CUSTO_IDA_VOLTA_MAX: n('CUSTO_IDA_VOLTA_MAX', 0.04), IMPACTO_MAX: n('IMPACTO_MAX', 2),
  MODO: process.env.MODO || 'auto', // auto = real quando houver saldo; treino = nunca usa dinheiro
  RPC: process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com',
  JUP_KEY: process.env.JUP_API_KEY || '',
  OPENAI_KEY: process.env.OPENAI_API_KEY || '', OPENAI_MODEL: process.env.OPENAI_MODEL || 'gpt-5.4-mini',
};
