import { Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { JwtService } from '@nestjs/jwt';
import { Server, Socket } from 'socket.io';
import type { JwtPayload } from '@bar/shared';
import { origensPermitidas } from '../common/cors';
import { PrismaService } from '../prisma/prisma.service';

const INTERVALO_REVALIDACAO_MS = 60_000;

/** Cada estabelecimento tem sua "sala": só recebe eventos do próprio bar. */
@WebSocketGateway({ cors: { origin: origensPermitidas() } })
export class EventosGateway implements OnGatewayConnection, OnModuleInit, OnModuleDestroy {
  @WebSocketServer() server: Server;
  private readonly logger = new Logger(EventosGateway.name);
  private timer?: NodeJS.Timeout;

  constructor(private jwt: JwtService, private prisma: PrismaService) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      this.revalidar().catch((e) => this.logger.error('Falha ao revalidar conexões', e));
    }, INTERVALO_REVALIDACAO_MS);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async handleConnection(client: Socket) {
    try {
      const token = client.handshake.auth?.token as string;
      const payload = this.jwt.verify<JwtPayload & { exp: number }>(token);
      const u = await this.prisma.usuario.findUnique({
        where: { id: payload.sub },
        select: { ativo: true, estabelecimentoId: true },
      });
      if (!u?.ativo) throw new Error('Usuário inativo');
      client.data = { usuarioId: payload.sub, exp: payload.exp };
      client.join(`est:${u.estabelecimentoId}`);
    } catch {
      client.disconnect(true);
    }
  }

  /** Derruba conexões já abertas cujo token expirou ou cujo usuário foi desativado. */
  async revalidar() {
    const clientes = [...this.server.sockets.sockets.values()].filter((c) => c.data.usuarioId);
    if (!clientes.length) return;
    const ativos = await this.prisma.usuario.findMany({
      where: { id: { in: [...new Set(clientes.map((c) => c.data.usuarioId as string))] }, ativo: true },
      select: { id: true },
    });
    const idsAtivos = new Set(ativos.map((u) => u.id));
    const agora = Date.now() / 1000;
    for (const c of clientes) {
      if (c.data.exp <= agora || !idsAtivos.has(c.data.usuarioId)) c.disconnect(true);
    }
  }

  emitir(estabelecimentoId: string, evento: string, payload: unknown = {}) {
    this.server.to(`est:${estabelecimentoId}`).emit(evento, payload);
  }
}
