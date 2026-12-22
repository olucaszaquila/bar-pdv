import { z } from 'zod';

/* ---------- Enums (espelham o schema do Prisma) ---------- */
export const PAPEIS = ['ADMIN', 'GARCOM', 'COZINHA', 'CAIXA'] as const;
export type Papel = (typeof PAPEIS)[number];

export const DESTINOS = ['COZINHA', 'BAR'] as const;
export type Destino = (typeof DESTINOS)[number];

export const STATUS_ITEM = ['PENDENTE', 'EM_PREPARO', 'PRONTO', 'ENTREGUE', 'CANCELADO'] as const;
export type StatusItem = (typeof STATUS_ITEM)[number];

export const FORMAS_PAGAMENTO = ['DINHEIRO', 'PIX', 'CARTAO_CREDITO', 'CARTAO_DEBITO'] as const;
export type FormaPagamento = (typeof FORMAS_PAGAMENTO)[number];

/* ---------- Eventos de tempo real (Socket.IO) ---------- */
export const EVENTOS = { FILA: 'fila:atualizada', MESAS: 'mesas:atualizada' } as const;

/* ---------- Autenticação ---------- */
export interface JwtPayload {
  sub: string;
  nome: string;
  estabelecimentoId: string;
  papel: Papel;
}
export interface Usuario {
  id: string;
  nome: string;
  papel: Papel;
}

/* ---------- Schemas de entrada (validados no back, reutilizáveis nos forms) ---------- */
/** Tetos de entrada: bem acima do uso real e dentro do inteiro de 32 bits do banco. */
export const LIMITES = {
  PRECO_CENTAVOS: 10_000_000, // R$ 100 mil por produto
  PAGAMENTO_CENTAVOS: 100_000_000, // R$ 1 milhão por linha de pagamento
  ITENS_POR_PEDIDO: 100,
  PAGAMENTOS_POR_CONTA: 50,
} as const;

const idSchema = z.string().min(1).max(64);
const nomeSchema = z.string().trim().min(1).max(100);

export const loginSchema = z.object({ email: z.string().max(254).email(), senha: z.string().min(1).max(200) });

export const categoriaSchema = z.object({ nome: nomeSchema, ordem: z.number().int().min(0).max(10_000).optional() });

export const produtoSchema = z.object({
  nome: nomeSchema,
  categoriaId: idSchema,
  precoCentavos: z.number().int().positive().max(LIMITES.PRECO_CENTAVOS),
  destino: z.enum(DESTINOS),
  ativo: z.boolean().optional(),
});
export const produtoUpdateSchema = produtoSchema.partial();

export const abrirComandaSchema = z.object({
  mesaId: idSchema,
  nomeCliente: z.string().max(60).optional(),
});

export const mesaAnotacaoSchema = z.object({ anotacao: z.string().max(60) });

export const lancarItensSchema = z.object({
  itens: z
    .array(
      z.object({
        produtoId: idSchema,
        quantidade: z.number().int().min(1).max(99),
        observacao: z.string().max(200).optional(),
      }),
    )
    .min(1)
    .max(LIMITES.ITENS_POR_PEDIDO),
});

export const statusItemSchema = z.object({ status: z.enum(['EM_PREPARO', 'PRONTO', 'ENTREGUE']) });
export const cancelarItemSchema = z.object({ motivo: z.string().trim().min(3, 'Informe o motivo').max(200) });
export const transferirMesaSchema = z.object({ mesaId: idSchema });

export const fecharComandaSchema = z.object({
  taxaServicoPct: z.number().int().min(0).max(30).optional(),
  pagamentos: z
    .array(z.object({ forma: z.enum(FORMAS_PAGAMENTO), valorCentavos: z.number().int().positive().max(LIMITES.PAGAMENTO_CENTAVOS) }))
    .min(1)
    .max(LIMITES.PAGAMENTOS_POR_CONTA),
  dinheiroRecebidoCentavos: z.number().int().min(0).max(LIMITES.PAGAMENTO_CENTAVOS).optional(),
});

export type LoginDto = z.infer<typeof loginSchema>;
export type CategoriaDto = z.infer<typeof categoriaSchema>;
export type ProdutoDto = z.infer<typeof produtoSchema>;
export type ProdutoUpdateDto = z.infer<typeof produtoUpdateSchema>;
export type AbrirComandaDto = z.infer<typeof abrirComandaSchema>;
export type MesaAnotacaoDto = z.infer<typeof mesaAnotacaoSchema>;
export type LancarItensDto = z.infer<typeof lancarItensSchema>;
export type StatusItemDto = z.infer<typeof statusItemSchema>;
export type CancelarItemDto = z.infer<typeof cancelarItemSchema>;
export type TransferirMesaDto = z.infer<typeof transferirMesaSchema>;
export type FecharComandaDto = z.infer<typeof fecharComandaSchema>;

/* ---------- Formatos de resposta da API ---------- */
export interface ProdutoResumo {
  id: string;
  nome: string;
  precoCentavos: number;
  destino: Destino;
  categoriaId: string;
  ativo: boolean;
}
export interface CategoriaComProdutos {
  id: string;
  nome: string;
  ordem: number;
  produtos: ProdutoResumo[];
}
export interface MesaResumo {
  id: string;
  numero: number;
  anotacao: string | null;
  comanda: null | { id: string; nomeCliente: string | null; abertaEm: string; total: number };
}
export interface ItemResumo {
  id: string;
  nomeProduto: string;
  precoCentavos: number;
  quantidade: number;
  observacao: string | null;
  destino: Destino;
  status: StatusItem;
  criadoEm: string;
}
export interface ItemFila extends ItemResumo {
  comandaId: string;
  mesaNumero: number;
}
export interface CancelamentoResumo {
  id: string;
  comandaId: string;
  mesaNumero: number;
  usuario: string;
  criadoEm: string;
  item: string;
  quantidade: number;
  statusAnterior: StatusItem;
  motivo: string;
}
export interface Totais {
  subtotal: number;
  taxa: number;
  total: number;
}
export interface PagamentoResumo {
  id: string;
  forma: FormaPagamento;
  valorCentavos: number;
  criadoEm: string;
}
export interface ItemComandaDetalhe extends ItemResumo {
  /** Quem cancelou e por quê; null se o item não foi cancelado. */
  cancelamento: null | Pick<CancelamentoResumo, 'usuario' | 'criadoEm' | 'statusAnterior' | 'motivo'>;
}
export interface ComandaDetalhe {
  id: string;
  status: 'ABERTA' | 'FECHADA' | 'CANCELADA';
  nomeCliente: string | null;
  taxaServicoPct: number;
  mesa: { id: string; numero: number };
  garcom: { nome: string };
  itens: ItemComandaDetalhe[];
  pagamentos: PagamentoResumo[];
  totais: Totais;
}

/* ---------- Regras de negócio compartilhadas ---------- */
export function calcularTotais(
  itens: { quantidade: number; precoCentavos: number; status: string }[],
  taxaServicoPct: number,
): Totais {
  const subtotal = itens
    .filter((i) => i.status !== 'CANCELADO')
    .reduce((soma, i) => soma + i.quantidade * i.precoCentavos, 0);
  const taxa = Math.round((subtotal * taxaServicoPct) / 100);
  return { subtotal, taxa, total: subtotal + taxa };
}

export const formatarBRL = (centavos: number) =>
  (centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
