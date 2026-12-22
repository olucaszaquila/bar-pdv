import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { EVENTOS, type JwtPayload } from '@bar/shared';
import { ComandasService } from './comandas.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { EventosGateway } from '../eventos/eventos.gateway';

const garcom: JwtPayload = { sub: 'u1', nome: 'Ana', estabelecimentoId: 'e1', papel: 'GARCOM' };

function criarService(prisma: Record<string, unknown>, emitir = () => {}) {
  return new ComandasService(
    prisma as unknown as PrismaService,
    { emitir } as unknown as EventosGateway,
  );
}

test('abrir rejeita mesa inexistente ou pertencente a outro estabelecimento', async () => {
  const service = criarService({ mesa: { findFirst: async () => null } });
  await assert.rejects(service.abrir(garcom, { mesaId: 'm-alheia' }), NotFoundException);
});

test('abrir rejeita mesa com comanda já aberta', async () => {
  const service = criarService({
    mesa: { findFirst: async () => ({ id: 'm1', numero: 1 }) },
    comanda: { findFirst: async () => ({ id: 'c-existente' }) },
  });
  await assert.rejects(service.abrir(garcom, { mesaId: 'm1' }), ConflictException);
});

test('abrir converte violação do índice único em conflito', async () => {
  const erroUnico = new Prisma.PrismaClientKnownRequestError('unique constraint', {
    code: 'P2002',
    clientVersion: 'test',
  });
  const service = criarService({
    mesa: { findFirst: async () => ({ id: 'm1', numero: 1 }) },
    comanda: { findFirst: async () => null },
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback({
      comanda: { create: async () => { throw erroUnico; } },
    }),
  });

  await assert.rejects(service.abrir(garcom, { mesaId: 'm1' }), ConflictException);
});

type Item = { quantidade: number; precoCentavos: number; status: string };

/** Transação falsa de uma comanda; registra o que o fechamento gravou. */
function criarFechamento(itens: Item[], taxaServicoPct = 0, status = 'ABERTA') {
  const gravado: { pagamentos?: unknown; fechamento?: unknown; evento?: unknown } = {};
  const tx = {
    $queryRaw: async () => [{ status }],
    comanda: {
      findUniqueOrThrow: async () => ({ id: 'c1', taxaServicoPct, itens }),
      updateMany: async (args: unknown) => { gravado.fechamento = args; return { count: 1 }; },
    },
    pagamento: { createMany: async (args: unknown) => { gravado.pagamentos = args; } },
    eventoComanda: { create: async (args: unknown) => { gravado.evento = args; } },
  };
  const service = criarService({ $transaction: async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx) });
  return { service, gravado };
}
const item = (status = 'PENDENTE'): Item => ({ quantidade: 1, precoCentavos: 1000, status });

test('fechar rejeita conta vazia, valor diferente do total e comanda já encerrada', async (t) => {
  const casos: [string, Item[], number, string, typeof BadRequestException | typeof ConflictException][] = [
    ['sem itens cobráveis', [item('CANCELADO')], 1000, 'ABERTA', BadRequestException],
    ['pagamento menor', [item()], 999, 'ABERTA', BadRequestException],
    ['Pix maior que o total', [item()], 1200, 'ABERTA', BadRequestException],
    ['comanda já fechada', [item()], 1000, 'FECHADA', ConflictException],
  ];
  for (const [nome, itens, valorCentavos, status, erro] of casos) {
    await t.test(nome, async () => {
      const { service, gravado } = criarFechamento(itens, 0, status);
      await assert.rejects(service.fechar(garcom, 'c1', { pagamentos: [{ forma: 'PIX', valorCentavos }] }), erro);
      assert.deepEqual(gravado, {});
    });
  }
});

test('fechar persiste pagamento, fecha comanda e registra evento', async () => {
  const { service, gravado } = criarFechamento([item()], 10);
  const resultado = await service.fechar(garcom, 'c1', { pagamentos: [{ forma: 'PIX', valorCentavos: 1100 }] });

  assert.deepEqual(resultado, { total: 1100, pago: 1100, troco: 0 });
  assert.ok(gravado.pagamentos);
  assert.ok(gravado.fechamento);
  assert.ok(gravado.evento);
});

test('fechar calcula troco em pagamento dividido com dinheiro', async () => {
  const { service } = criarFechamento([item()]);
  const resultado = await service.fechar(garcom, 'c1', {
    pagamentos: [
      { forma: 'DINHEIRO', valorCentavos: 600 },
      { forma: 'PIX', valorCentavos: 400 },
    ],
    dinheiroRecebidoCentavos: 1000,
  });

  assert.deepEqual(resultado, { total: 1000, pago: 1000, troco: 400 });
});

test('cancelar só aceita comanda sem itens ativos', async () => {
  let statusGravado: string | undefined;
  const criar = (ativos: number) => {
    const tx = {
      $queryRaw: async () => [{ status: 'ABERTA' }],
      itemComanda: { count: async () => ativos },
      comanda: { update: async (args: { data: { status: string } }) => { statusGravado = args.data.status; } },
      eventoComanda: { create: async () => {} },
    };
    return criarService({ $transaction: async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx) });
  };

  await assert.rejects(criar(1).cancelar(garcom, 'c1'), BadRequestException);
  assert.equal(statusGravado, undefined);
  await criar(0).cancelar(garcom, 'c1');
  assert.equal(statusGravado, 'CANCELADA');
});

test('atualizarStatus respeita o papel do usuário e a ordem das etapas', async (t) => {
  async function executar(papel: JwtPayload['papel'], de: string, para: 'EM_PREPARO' | 'PRONTO' | 'ENTREGUE') {
    let gravado: string | undefined;
    const tx = {
      $queryRaw: async () => [{ status: 'ABERTA' }],
      itemComanda: {
        findUniqueOrThrow: async () => ({ id: 'i1', nomeProduto: 'Suco', status: de }),
        update: async (args: { data: { status: string } }) => { gravado = args.data.status; },
      },
      eventoComanda: { create: async () => {} },
    };
    const service = criarService({
      itemComanda: { findFirst: async () => ({ comandaId: 'c1' }) },
      $transaction: async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx),
    });
    await service.atualizarStatus({ ...garcom, papel }, 'i1', para);
    return gravado;
  }

  await t.test('garçom não inicia preparo', () =>
    assert.rejects(executar('GARCOM', 'PENDENTE', 'EM_PREPARO'), ForbiddenException));
  await t.test('cozinha não marca item como entregue', () =>
    assert.rejects(executar('COZINHA', 'PRONTO', 'ENTREGUE'), ForbiddenException));
  await t.test('cozinha pode iniciar preparo', async () =>
    assert.equal(await executar('COZINHA', 'PENDENTE', 'EM_PREPARO'), 'EM_PREPARO'));
  await t.test('item entregue não volta para o preparo', () =>
    assert.rejects(executar('COZINHA', 'ENTREGUE', 'EM_PREPARO'), ConflictException));
  await t.test('item cancelado não volta para a conta', () =>
    assert.rejects(executar('COZINHA', 'CANCELADO', 'EM_PREPARO'), BadRequestException));
});
