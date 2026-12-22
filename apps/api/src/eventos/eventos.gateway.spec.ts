import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventosGateway } from './eventos.gateway';
import type { PrismaService } from '../prisma/prisma.service';

test('revalidar derruba conexões expiradas ou de usuários desativados', async () => {
  const agora = Date.now() / 1000;
  const derrubados: string[] = [];
  const cliente = (nome: string, usuarioId: string, exp: number) =>
    [nome, { data: { usuarioId, exp }, disconnect: () => derrubados.push(nome) }] as const;
  const gateway = new EventosGateway(
    {} as never,
    { usuario: { findMany: async () => [{ id: 'ativo' }] } } as unknown as PrismaService,
  );
  gateway.server = {
    sockets: {
      sockets: new Map([
        cliente('valido', 'ativo', agora + 60),
        cliente('expirado', 'ativo', agora - 1),
        cliente('desativado', 'inativo', agora + 60),
      ]),
    },
  } as never;

  await gateway.revalidar();
  assert.deepEqual(derrubados, ['expirado', 'desativado']);
});
