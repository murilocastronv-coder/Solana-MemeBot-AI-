# Bot automático de memecoins (Solana)

Compra e vende sozinho moedas com 4 dias ou mais e liquidez de US$ 70 mil a 500 mil. Não há garantia de lucro.

- **Carteira:** nasce de `WALLET_SECRET` (gerado no Render). Exporte a chave no painel e guarde antes de depositar.
- **Painel:** senha em `PAINEL_SENHA` (Render, Environment).
- **Treino e real:** abaixo de 0,04 SOL opera com dinheiro fictício; a partir disso, real. `MODO=treino` trava no fictício.
- **Saídas:** metade em +25%, stop em -12%, stop móvel, 6 h no máximo se parada, queda de 40% da liquidez.
- **Freios:** 2 posições, 45% do saldo cada, para de comprar em -20% no dia, descansa 2 h após 3 perdas seguidas. Um reinício zera pausa, freios e a lista de vendas; as posições são relidas da blockchain.
- **Opcional (Environment):** `OPENAI_API_KEY` (IA pode vetar compras), `OPENAI_MODEL`, `JUP_API_KEY`, `SOLANA_RPC_URL`. Limites em `config.js`.

Testes: `npm test`
