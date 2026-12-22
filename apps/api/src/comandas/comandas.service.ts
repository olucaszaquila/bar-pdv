import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type ComandaStatus, type ItemStatus } from '@prisma/client';
import {
  EVENTOS,
  calcularTotais,
  type AbrirComandaDto,
  type CancelamentoResumo,
  type FecharComandaDto,
  type JwtPayload,
  type LancarItensDto,
} from '@bar/shared';
import { PrismaService } from '../prisma/prisma.service';
import { EventosGateway } from '../eventos/eventos.gateway';

/** Único próximo status permitido para cada etapa do item. */
const PROXIMO_STATUS: Partial<Record<ItemStatus, ItemStatus>> = {
  PENDENTE: 'EM_PREPARO',
  EM_PREPARO: 'PRONTO',
  PRONTO: 'ENTREGUE',
};

@Injectable()
export class ComandasService {
  constructor(private prisma: PrismaService, private eventos: EventosGateway) {}

  /* ---------- helpers ---------- */

  private registrar(
    tx: Prisma.TransactionClient,
    user: JwtPayload,
    comandaId: string,
    tipo: string,
    dados?: Prisma.InputJsonValue,
  ) {
    return tx.eventoComanda.create({
      data: { estabelecimentoId: user.estabelecimentoId, comandaId, usuarioId: user.sub, tipo, dados },
    });
  }

  private notificar(estabelecimentoId: string) {
    this.eventos.emitir(estabelecimentoId, EVENTOS.FILA);
    this.eventos.emitir(estabelecimentoId, EVENTOS.MESAS);
  }

  private tratarConflitoMesa(error: unknown, mensagem: string): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictException(mensagem);
    }
    throw error;
  }

  private async buscar(estabelecimentoId: string, id: string) {
    const c = await this.prisma.comanda.findFirst({
      where: { id, estabelecimentoId },
      include: {
        mesa: { select: { id: true, numero: true } },
        garcom: { select: { nome: true } },
        itens: { orderBy: { criadoEm: 'asc' } },
        pagamentos: true,
      },
    });
    if (!c) throw new NotFoundException('Comanda não encontrada');
    return c;
  }

  /**
   * Trava a linha da comanda até o fim da transação. Lançar, cancelar, transferir e fechar passam por aqui,
   * então rodam um de cada vez na mesma comanda. Leia itens e status somente depois de travar.
   */
  private async travar(tx: Prisma.TransactionClient, estabelecimentoId: string, id: string) {
    const [c] = await tx.$queryRaw<{ status: ComandaStatus }[]>`
      SELECT "status"::text AS "status" FROM "Comanda"
      WHERE "id" = ${id} AND "estabelecimentoId" = ${estabelecimentoId}
      FOR UPDATE`;
    if (!c) throw new NotFoundException('Comanda não encontrada');
    return c.status;
  }

  private async travarAberta(tx: Prisma.TransactionClient, estabelecimentoId: string, id: string) {
    const status = await this.travar(tx, estabelecimentoId, id);
    if (status !== 'ABERTA') throw new ConflictException('Esta comanda não está mais aberta');
  }

  /* ---------- comandas ---------- */

  async detalhe(user: JwtPayload, id: string) {
    const c = await this.buscar(user.estabelecimentoId, id);
    const cancelados = await this.prisma.eventoComanda.findMany({
      where: { comandaId: id, estabelecimentoId: user.estabelecimentoId, tipo: 'ITEM_CANCELADO' },
      include: { usuario: { select: { nome: true } } },
    });
    // Eventos antigos não têm itemId: o item aparece cancelado, só que sem os detalhes.
    const porItem = new Map(cancelados.map((e) => {
      const { itemId, statusAnterior, motivo } = e.dados as { itemId?: string } & Pick<CancelamentoResumo, 'statusAnterior' | 'motivo'>;
      return [itemId, { usuario: e.usuario.nome, criadoEm: e.criadoEm, statusAnterior, motivo }];
    }));
    return {
      ...c,
      itens: c.itens.map((i) => ({ ...i, cancelamento: porItem.get(i.id) ?? null })),
      totais: calcularTotais(c.itens, c.taxaServicoPct),
    };
  }

  async abrir(user: JwtPayload, dto: AbrirComandaDto) {
    const mesa = await this.prisma.mesa.findFirst({
      where: { id: dto.mesaId, estabelecimentoId: user.estabelecimentoId },
    });
    if (!mesa) throw new NotFoundException('Mesa não encontrada');

    const jaAberta = await this.prisma.comanda.findFirst({ where: { mesaId: mesa.id, status: 'ABERTA' } });
    if (jaAberta) throw new ConflictException('Esta mesa já tem uma comanda aberta');

    let comanda;
    try {
      comanda = await this.prisma.$transaction(async (tx) => {
        const c = await tx.comanda.create({
          data: {
            estabelecimentoId: user.estabelecimentoId,
            mesaId: mesa.id,
            garcomId: user.sub,
            nomeCliente: dto.nomeCliente,
          },
        });
        await this.registrar(tx, user, c.id, 'COMANDA_ABERTA', { mesa: mesa.numero });
        return c;
      });
    } catch (error) {
      this.tratarConflitoMesa(error, 'Esta mesa já tem uma comanda aberta');
    }
    this.notificar(user.estabelecimentoId);
    return comanda;
  }

  async lancarItens(user: JwtPayload, comandaId: string, dto: LancarItensDto) {
    const ids = [...new Set(dto.itens.map((i) => i.produtoId))];
    const produtos = await this.prisma.produto.findMany({
      where: { id: { in: ids }, estabelecimentoId: user.estabelecimentoId, ativo: true },
    });
    if (produtos.length !== ids.length) throw new BadRequestException('Produto inválido ou inativo');
    const mapa = new Map(produtos.map((p) => [p.id, p]));

    await this.prisma.$transaction(async (tx) => {
      await this.travarAberta(tx, user.estabelecimentoId, comandaId);
      await tx.itemComanda.createMany({
        data: dto.itens.map((i) => {
          const p = mapa.get(i.produtoId)!;
          return {
            estabelecimentoId: user.estabelecimentoId,
            comandaId,
            produtoId: p.id,
            nomeProduto: p.nome, // snapshot
            precoCentavos: p.precoCentavos, // snapshot
            destino: p.destino,
            quantidade: i.quantidade,
            observacao: i.observacao,
          };
        }),
      });
      await this.registrar(tx, user, comandaId, 'ITENS_LANCADOS', {
        itens: dto.itens.map((i) => ({ produto: mapa.get(i.produtoId)!.nome, quantidade: i.quantidade })),
      });
    });
    this.notificar(user.estabelecimentoId);
    return this.detalhe(user, comandaId);
  }

  async transferirMesa(user: JwtPayload, comandaId: string, mesaId: string) {
    const destino = await this.prisma.mesa.findFirst({ where: { id: mesaId, estabelecimentoId: user.estabelecimentoId } });
    if (!destino) throw new NotFoundException('Mesa de destino não encontrada');
    const ocupada = await this.prisma.comanda.findFirst({ where: { mesaId, status: 'ABERTA' } });
    if (ocupada) throw new ConflictException('Mesa de destino está ocupada');

    try {
      await this.prisma.$transaction(async (tx) => {
        await this.travarAberta(tx, user.estabelecimentoId, comandaId);
        const c = await tx.comanda.findUniqueOrThrow({ where: { id: comandaId }, select: { mesa: { select: { numero: true } } } });
        await tx.comanda.update({ where: { id: comandaId }, data: { mesaId } });
        await this.registrar(tx, user, comandaId, 'MESA_TRANSFERIDA', { de: c.mesa.numero, para: destino.numero });
      });
    } catch (error) {
      this.tratarConflitoMesa(error, 'Mesa de destino está ocupada');
    }
    this.notificar(user.estabelecimentoId);
    return this.detalhe(user, comandaId);
  }

  async fechar(user: JwtPayload, comandaId: string, dto: FecharComandaDto) {
    const pago = dto.pagamentos.reduce((s, p) => s + p.valorCentavos, 0);
    const dinheiroAlocado = dto.pagamentos
      .filter((p) => p.forma === 'DINHEIRO')
      .reduce((s, p) => s + p.valorCentavos, 0);
    // Só dinheiro gera troco; Pix e cartão entram sempre pelo valor exato.
    const dinheiroRecebido = dto.dinheiroRecebidoCentavos ?? dinheiroAlocado;
    if (dinheiroRecebido < dinheiroAlocado) {
      throw new BadRequestException('Dinheiro recebido menor que o valor pago em espécie');
    }
    if (dinheiroAlocado === 0 && dinheiroRecebido > 0) {
      throw new BadRequestException('Informe dinheiro recebido somente quando houver pagamento em espécie');
    }
    const troco = dinheiroRecebido - dinheiroAlocado;

    const total = await this.prisma.$transaction(async (tx) => {
      await this.travarAberta(tx, user.estabelecimentoId, comandaId);
      const c = await tx.comanda.findUniqueOrThrow({ where: { id: comandaId }, include: { itens: true } });
      const taxa = dto.taxaServicoPct ?? c.taxaServicoPct;
      const { total } = calcularTotais(c.itens, taxa);
      if (total === 0) throw new BadRequestException('Comanda sem itens para cobrar. Cancele a comanda para liberar a mesa');
      if (pago !== total) throw new BadRequestException('A soma dos pagamentos deve ser igual ao total da conta');

      const fechamento = await tx.comanda.updateMany({
        where: { id: comandaId, estabelecimentoId: user.estabelecimentoId, status: 'ABERTA' },
        data: { status: 'FECHADA', fechadaEm: new Date(), taxaServicoPct: taxa },
      });
      if (fechamento.count === 0) throw new ConflictException('Comanda já fechada');

      await tx.pagamento.createMany({
        data: dto.pagamentos.map((p) => ({ ...p, estabelecimentoId: user.estabelecimentoId, comandaId })),
      });
      await this.registrar(tx, user, comandaId, 'COMANDA_FECHADA', {
        total,
        pago,
        troco,
        dinheiroRecebidoCentavos: dinheiroRecebido,
        taxaServicoPct: taxa,
        formas: dto.pagamentos.map((p) => p.forma),
      });
      return total;
    });
    this.notificar(user.estabelecimentoId);
    return { total, pago, troco };
  }

  /** Libera a mesa de uma comanda aberta por engano: só vale se não houver nada a cobrar. */
  async cancelar(user: JwtPayload, comandaId: string) {
    await this.prisma.$transaction(async (tx) => {
      await this.travarAberta(tx, user.estabelecimentoId, comandaId);
      const ativos = await tx.itemComanda.count({ where: { comandaId, status: { not: 'CANCELADO' } } });
      if (ativos > 0) throw new BadRequestException('Cancele todos os itens antes de cancelar a comanda');
      await tx.comanda.update({ where: { id: comandaId }, data: { status: 'CANCELADA', fechadaEm: new Date() } });
      await this.registrar(tx, user, comandaId, 'COMANDA_CANCELADA');
    });
    this.notificar(user.estabelecimentoId);
    return { ok: true };
  }

  eventosDaComanda(user: JwtPayload, comandaId: string) {
    return this.prisma.eventoComanda.findMany({
      where: { comandaId, estabelecimentoId: user.estabelecimentoId },
      orderBy: { criadoEm: 'asc' },
      include: { usuario: { select: { nome: true } } },
    });
  }

  /* ---------- itens ---------- */

  async fila(user: JwtPayload, destino?: 'COZINHA' | 'BAR') {
    const itens = await this.prisma.itemComanda.findMany({
      where: {
        estabelecimentoId: user.estabelecimentoId,
        status: { in: ['PENDENTE', 'EM_PREPARO', 'PRONTO'] },
        ...(destino ? { destino } : {}),
      },
      orderBy: { criadoEm: 'asc' },
      include: { comanda: { select: { mesa: { select: { numero: true } } } } },
    });
    return itens.map(({ comanda, ...i }) => ({ ...i, comandaId: i.comandaId, mesaNumero: comanda.mesa.numero }));
  }

  async atualizarStatus(user: JwtPayload, itemId: string, status: 'EM_PREPARO' | 'PRONTO' | 'ENTREGUE') {
    const preparo = status !== 'ENTREGUE';
    const papelOk = preparo
      ? ['COZINHA', 'ADMIN'].includes(user.papel)
      : ['GARCOM', 'CAIXA', 'ADMIN'].includes(user.papel);
    if (!papelOk) throw new ForbiddenException('Seu perfil não pode fazer esta mudança de status');

    const { comandaId } = await this.buscarItem(user.estabelecimentoId, itemId);
    await this.prisma.$transaction(async (tx) => {
      // Não exige comanda aberta: a conta pode ser paga antes de o último item sair.
      await this.travar(tx, user.estabelecimentoId, comandaId);
      const item = await tx.itemComanda.findUniqueOrThrow({ where: { id: itemId } });
      if (item.status === 'CANCELADO') throw new BadRequestException('Item cancelado');
      if (PROXIMO_STATUS[item.status] !== status) {
        throw new ConflictException('O item já mudou de etapa. Atualize a tela e tente de novo');
      }
      await tx.itemComanda.update({ where: { id: itemId }, data: { status } });
      await this.registrar(tx, user, comandaId, 'ITEM_STATUS', {
        item: item.nomeProduto,
        de: item.status,
        para: status,
      });
    });
    this.notificar(user.estabelecimentoId);
    return { ok: true };
  }

  async cancelarItem(user: JwtPayload, itemId: string, motivo: string) {
    const { comandaId } = await this.buscarItem(user.estabelecimentoId, itemId);
    await this.prisma.$transaction(async (tx) => {
      await this.travarAberta(tx, user.estabelecimentoId, comandaId);
      const item = await tx.itemComanda.findUniqueOrThrow({ where: { id: itemId } });
      if (item.status === 'CANCELADO') throw new BadRequestException('Item já cancelado');
      await tx.itemComanda.update({ where: { id: itemId }, data: { status: 'CANCELADO' } });
      await this.registrar(tx, user, comandaId, 'ITEM_CANCELADO', {
        itemId,
        item: item.nomeProduto,
        quantidade: item.quantidade,
        statusAnterior: item.status,
        motivo,
      });
    });
    this.notificar(user.estabelecimentoId);
    return { ok: true };
  }

  /** Últimos cancelamentos de item do bar, inclusive de comandas já encerradas. */
  async cancelamentos(user: JwtPayload): Promise<CancelamentoResumo[]> {
    const eventos = await this.prisma.eventoComanda.findMany({
      where: { estabelecimentoId: user.estabelecimentoId, tipo: 'ITEM_CANCELADO' },
      orderBy: { criadoEm: 'desc' },
      take: 100,
      include: {
        usuario: { select: { nome: true } },
        comanda: { select: { mesa: { select: { numero: true } } } },
      },
    });
    return eventos.map((e) => {
      const dados = e.dados as Pick<CancelamentoResumo, 'item' | 'quantidade' | 'statusAnterior' | 'motivo'>;
      return {
        id: e.id,
        comandaId: e.comandaId,
        mesaNumero: e.comanda.mesa.numero,
        usuario: e.usuario.nome,
        criadoEm: e.criadoEm.toISOString(),
        item: dados.item,
        quantidade: dados.quantidade,
        statusAnterior: dados.statusAnterior,
        motivo: dados.motivo,
      };
    });
  }

  private async buscarItem(estabelecimentoId: string, id: string) {
    const item = await this.prisma.itemComanda.findFirst({ where: { id, estabelecimentoId }, select: { comandaId: true } });
    if (!item) throw new NotFoundException('Item não encontrado');
    return item;
  }
}
