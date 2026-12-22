import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITES, cancelarItemSchema, fecharComandaSchema, lancarItensSchema, produtoSchema } from '@bar/shared';
import { origensPermitidas } from './cors';

test('CORS usa a lista configurada e, sem ela, só libera o painel local em desenvolvimento', () => {
  assert.deepEqual(origensPermitidas({ CORS_ORIGINS: 'https://a.com/, https://b.com' }), ['https://a.com', 'https://b.com']);
  assert.deepEqual(origensPermitidas({}), ['http://localhost:5173', 'http://127.0.0.1:5173']);
  assert.throws(() => origensPermitidas({ NODE_ENV: 'production' }));
  assert.throws(() => origensPermitidas({ CORS_ORIGINS: '*' }));
});

test('schemas aceitam o valor no teto e recusam acima dele', () => {
  const produto = (precoCentavos: number, nome = 'Suco') =>
    produtoSchema.safeParse({ nome, categoriaId: 'c1', precoCentavos, destino: 'BAR' }).success;
  assert.equal(produto(LIMITES.PRECO_CENTAVOS), true);
  assert.equal(produto(LIMITES.PRECO_CENTAVOS + 1), false);
  assert.equal(produto(100, 'x'.repeat(101)), false);
  assert.equal(produto(100, '   '), false);

  const pagamento = (valorCentavos: number) =>
    fecharComandaSchema.safeParse({ pagamentos: [{ forma: 'PIX', valorCentavos }] }).success;
  assert.equal(pagamento(LIMITES.PAGAMENTO_CENTAVOS), true);
  assert.equal(pagamento(LIMITES.PAGAMENTO_CENTAVOS + 1), false);

  const pedido = (n: number) =>
    lancarItensSchema.safeParse({ itens: Array.from({ length: n }, () => ({ produtoId: 'p1', quantidade: 1 })) }).success;
  assert.equal(pedido(LIMITES.ITENS_POR_PEDIDO), true);
  assert.equal(pedido(LIMITES.ITENS_POR_PEDIDO + 1), false);

  assert.equal(cancelarItemSchema.safeParse({ motivo: '     ' }).success, false);
  assert.equal(cancelarItemSchema.safeParse({ motivo: 'x'.repeat(201) }).success, false);
});
