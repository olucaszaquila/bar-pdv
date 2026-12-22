import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ConflictException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { calcularTotais, type JwtPayload } from '@bar/shared';
import { ComandasService } from './comandas.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { EventosGateway } from '../eventos/eventos.gateway';

// Travas só podem ser provadas num PostgreSQL real. Use um banco de teste já migrado.
const url = process.env.TEST_DATABASE_URL;
const opcoes = { skip: url ? false : 'defina TEST_DATABASE_URL para rodar' };
const RODADAS = 25;

let prisma: PrismaClient;
let service: ComandasService;
let user: JwtPayload;
let produtoId: string;
let numeroMesa = 0;

before(async () => {
  if (!url) return;
  prisma = new PrismaClient({ datasourceUrl: url });
  service = new ComandasService(prisma as unknown as PrismaService, { emitir: () => {} } as unknown as EventosGateway);
  const est = await prisma.estabelecimento.create({ data: { nome: 'Teste de concorrência' } });
  const estabelecimentoId = est.id;
  const u = await prisma.usuario.create({
    data: { estabelecimentoId, nome: 'Teste', email: `${est.id}@teste.local`, senhaHash: '-', papel: 'ADMIN' },
  });
  const cat = await prisma.categoria.create({ data: { estabelecimentoId, nome: 'Teste' } });
  const produto = await prisma.produto.create({
    data: { estabelecimentoId, categoriaId: cat.id, nome: 'Suco', precoCentavos: 1000, destino: 'BAR' },
  });
  user = { sub: u.id, nome: u.nome, estabelecimentoId, papel: 'ADMIN' };
  produtoId = produto.id;
});

after(async () => {
  if (!url) return;
  if (user) {
    const where = { estabelecimentoId: user.estabelecimentoId };
    await prisma.eventoComanda.deleteMany({ where });
    await prisma.pagamento.deleteMany({ where });
    await prisma.itemComanda.deleteMany({ where });
    await prisma.comanda.deleteMany({ where });
    await prisma.mesa.deleteMany({ where });
    await prisma.produto.deleteMany({ where });
    await prisma.categoria.deleteMany({ where });
    await prisma.usuario.deleteMany({ where });
    await prisma.estabelecimento.delete({ where: { id: user.estabelecimentoId } });
  }
  await prisma.$disconnect();
});

const criarMesa = () =>
  prisma.mesa.create({ data: { estabelecimentoId: user.estabelecimentoId, numero: ++numeroMesa } });

async function comandaComItem() {
  const comanda = await service.abrir(user, { mesaId: (await criarMesa()).id });
  const { itens } = await service.lancarItens(user, comanda.id, { itens: [{ produtoId, quantidade: 1 }] });
  return { id: comanda.id, itemId: itens[0].id };
}
const fechar = (id: string) =>
  service.fechar(user, id, { taxaServicoPct: 0, pagamentos: [{ forma: 'PIX', valorCentavos: 1000 }] });

/** Conta fechada tem que ter pagamento igual ao total dos itens; conta aberta, nenhum. */
async function conferirConta(id: string) {
  const c = await prisma.comanda.findUniqueOrThrow({ where: { id }, include: { itens: true, pagamentos: true } });
  const pago = c.pagamentos.reduce((s, p) => s + p.valorCentavos, 0);
  assert.equal(pago, c.status === 'FECHADA' ? calcularTotais(c.itens, c.taxaServicoPct).total : 0);
}

test('abrir a mesma mesa ao mesmo tempo cria uma só comanda', opcoes, async () => {
  const mesa = await criarMesa();
  const r = await Promise.allSettled(Array.from({ length: 5 }, () => service.abrir(user, { mesaId: mesa.id })));
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  for (const x of r) if (x.status === 'rejected') assert.ok(x.reason instanceof ConflictException);
});

test('fechar duas vezes ao mesmo tempo cobra uma vez', opcoes, async () => {
  for (let i = 0; i < RODADAS; i++) {
    const { id } = await comandaComItem();
    const r = await Promise.allSettled([fechar(id), fechar(id)]);
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
    await conferirConta(id);
  }
});

test('lançar ou cancelar item durante o fechamento não deixa a conta divergente', opcoes, async () => {
  for (let i = 0; i < RODADAS; i++) {
    const a = await comandaComItem();
    await Promise.allSettled([fechar(a.id), service.lancarItens(user, a.id, { itens: [{ produtoId, quantidade: 1 }] })]);
    await conferirConta(a.id);

    const b = await comandaComItem();
    await Promise.allSettled([fechar(b.id), service.cancelarItem(user, b.itemId, 'teste')]);
    await conferirConta(b.id);
  }
});

test('cancelar item ao mesmo tempo que a cozinha avança o status mantém o cancelamento', opcoes, async () => {
  for (let i = 0; i < RODADAS; i++) {
    const { itemId } = await comandaComItem();
    const [cancelamento] = await Promise.allSettled([
      service.cancelarItem(user, itemId, 'teste'),
      service.atualizarStatus(user, itemId, 'EM_PREPARO'),
    ]);
    assert.equal(cancelamento.status, 'fulfilled');
    assert.equal((await prisma.itemComanda.findUniqueOrThrow({ where: { id: itemId } })).status, 'CANCELADO');
  }
});

test('cancelar comanda vazia libera a mesa e não perde item lançado junto', opcoes, async () => {
  for (let i = 0; i < RODADAS; i++) {
    const mesa = await criarMesa();
    const { id } = await service.abrir(user, { mesaId: mesa.id });
    await Promise.allSettled([
      service.cancelar(user, id),
      service.lancarItens(user, id, { itens: [{ produtoId, quantidade: 1 }] }),
    ]);
    const c = await prisma.comanda.findUniqueOrThrow({ where: { id }, include: { itens: true } });
    assert.equal(c.itens.length, c.status === 'CANCELADA' ? 0 : 1);
    if (c.status === 'CANCELADA') await service.abrir(user, { mesaId: mesa.id });
  }
});
