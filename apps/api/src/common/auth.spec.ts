import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { JwtAuthGuard } from './auth';
import type { PrismaService } from '../prisma/prisma.service';

const payload = { sub: 'u1', nome: 'Ana', estabelecimentoId: 'e1', papel: 'ADMIN' };

function executar(usuario: Record<string, unknown> | null) {
  const req: { headers: Record<string, string>; user?: { papel: string } } = { headers: { authorization: 'Bearer t' } };
  const guard = new JwtAuthGuard(
    { verify: () => payload } as never,
    { usuario: { findUnique: async () => usuario } } as unknown as PrismaService,
  );
  const ctx = { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
  return { req, resultado: guard.canActivate(ctx) };
}

test('guard recusa token válido de usuário desativado ou removido', async () => {
  await assert.rejects(executar({ id: 'u1', ativo: false }).resultado, UnauthorizedException);
  await assert.rejects(executar(null).resultado, UnauthorizedException);
});

test('guard usa o papel atual do banco, não o do token', async () => {
  const { req, resultado } = executar({ id: 'u1', nome: 'Ana', papel: 'GARCOM', estabelecimentoId: 'e1', ativo: true });
  assert.equal(await resultado, true);
  assert.equal(req.user?.papel, 'GARCOM');
});
