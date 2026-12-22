import { useQuery } from '@tanstack/react-query';
import type { CancelamentoResumo } from '@bar/shared';
import { api } from '../api';
import { STATUS_LABEL } from './Comanda';

export default function Cancelamentos() {
  const { data, error } = useQuery({
    queryKey: ['cancelamentos'],
    queryFn: () => api<CancelamentoResumo[]>('/itens/cancelamentos'),
  });

  if (error) return <p className="erro">{error.message}</p>;
  if (!data) return <p>Carregando…</p>;

  return (
    <>
      <h1>Cancelamentos <small>· últimos 100 itens</small></h1>
      {!data.length && <p className="muted">Nenhum item cancelado até agora.</p>}
      {data.length > 0 && (
        <div className="tabela">
          <table>
            <thead>
              <tr><th>Quando</th><th>Mesa</th><th>Item</th><th>Estava</th><th>Quem cancelou</th><th>Motivo</th></tr>
            </thead>
            <tbody>
              {data.map((c) => (
                <tr key={c.id}>
                  <td>{new Date(c.criadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</td>
                  <td>{c.mesaNumero}</td>
                  <td>{c.quantidade}× {c.item}</td>
                  <td className={c.statusAnterior === 'ENTREGUE' ? 'erro' : ''}>{STATUS_LABEL[c.statusAnterior]}</td>
                  <td>{c.usuario}</td>
                  <td>{c.motivo}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
