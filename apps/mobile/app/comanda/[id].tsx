import { useState } from 'react';
import { ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatarBRL, type ComandaDetalhe, type ItemComandaDetalhe } from '@bar/shared';
import { api } from '../../lib/api';
import { cores, statusCor, statusLabel } from '../../lib/theme';

export default function Comanda() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const [itemACancelar, setItemACancelar] = useState<ItemComandaDetalhe | null>(null);
  const [motivo, setMotivo] = useState('');
  const { data: c, isLoading } = useQuery({ queryKey: ['comanda', id], queryFn: () => api<ComandaDetalhe>(`/comandas/${id}`) });

  const entregar = useMutation({
    mutationFn: (itemId: string) => api(`/itens/${itemId}/status`, { method: 'PATCH', body: { status: 'ENTREGUE' } }),
    onSuccess: () => qc.invalidateQueries(),
    onError: (e: Error) => Alert.alert('Erro', e.message),
  });

  const cancelarItem = useMutation({
    mutationFn: (v: { itemId: string; motivo: string }) => api(`/itens/${v.itemId}/cancelar`, { method: 'POST', body: { motivo: v.motivo } }),
    onSuccess: () => { setItemACancelar(null); qc.invalidateQueries(); },
    onError: (e: Error) => Alert.alert('Erro', e.message),
  });

  const cancelar = useMutation({
    mutationFn: () => api(`/comandas/${id}/cancelar`, { method: 'POST' }),
    onSuccess: () => { qc.invalidateQueries(); router.back(); },
    onError: (e: Error) => Alert.alert('Erro', e.message),
  });

  if (isLoading || !c) return <ActivityIndicator style={{ flex: 1 }} color={cores.ocupada} />;
  const aberta = c.status === 'ABERTA';
  const semItens = c.itens.every((i) => i.status === 'CANCELADO');
  const confirmarCancelamento = () =>
    Alert.alert('Cancelar comanda?', 'A mesa será liberada.', [
      { text: 'Voltar', style: 'cancel' },
      { text: 'Cancelar comanda', style: 'destructive', onPress: () => cancelar.mutate() },
    ]);

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen options={{ title: `Mesa ${c.mesa.numero}` }} />
      <FlatList
        data={c.itens}
        keyExtractor={(i) => i.id}
        contentContainerStyle={{ padding: 16 }}
        ListEmptyComponent={<Text style={{ color: cores.muted }}>Nenhum item ainda. Toque em "Lançar itens".</Text>}
        renderItem={({ item: i }) => (
          <View style={s.item}>
            <View style={{ flex: 1 }}>
              <Text style={[s.nome, i.status === 'CANCELADO' && { textDecorationLine: 'line-through', color: cores.muted }]}>
                {i.quantidade}× {i.nomeProduto}
              </Text>
              <Text style={{ color: statusCor[i.status], fontSize: 13 }}>{statusLabel[i.status]}</Text>
              {i.cancelamento && (
                <Text style={{ color: cores.muted, fontSize: 13 }}>
                  Por {i.cancelamento.usuario} · estava: {statusLabel[i.cancelamento.statusAnterior]} · {i.cancelamento.motivo}
                </Text>
              )}
              {aberta && i.status !== 'CANCELADO' && (
                <Pressable style={s.cancelarItem} hitSlop={8} onPress={() => { setMotivo(''); setItemACancelar(i); }}>
                  <Text style={{ color: cores.perigo, fontSize: 13 }}>Cancelar item</Text>
                </Pressable>
              )}
            </View>
            {aberta && i.status === 'PRONTO' && (
              <Pressable style={s.entregar} onPress={() => entregar.mutate(i.id)}>
                <Text style={{ color: '#0b2410', fontWeight: '700' }}>Entregue</Text>
              </Pressable>
            )}
            <Text style={s.preco}>{formatarBRL(i.quantidade * i.precoCentavos)}</Text>
          </View>
        )}
      />
      <View style={s.rodape}>
        <Text style={s.total}>Total {formatarBRL(c.totais.total)}</Text>
        <Text style={{ color: cores.muted, marginBottom: 10 }}>Inclui {c.taxaServicoPct}% de serviço</Text>
        {aberta && (
          <Pressable style={s.botao} onPress={() => router.push(`/lancar/${c.id}`)}>
            <Text style={s.botaoTxt}>Lançar itens</Text>
          </Pressable>
        )}
        {aberta && semItens && (
          <Pressable style={s.cancelar} onPress={confirmarCancelamento} disabled={cancelar.isPending}>
            <Text style={{ color: cores.perigo, fontWeight: '600' }}>Cancelar comanda</Text>
          </Pressable>
        )}
      </View>
      <Modal visible={!!itemACancelar} transparent animationType="fade" onRequestClose={() => setItemACancelar(null)}>
        <KeyboardAvoidingView behavior="padding" style={s.fundoModal}>
          <View style={s.modal}>
            <Text style={s.nome}>Cancelar {itemACancelar?.quantidade}× {itemACancelar?.nomeProduto}?</Text>
            <TextInput
              style={s.motivo}
              placeholder="Motivo do cancelamento"
              placeholderTextColor={cores.muted}
              value={motivo}
              onChangeText={setMotivo}
              maxLength={200}
              autoFocus
            />
            <View style={s.acoesModal}>
              <Pressable style={s.cancelar} onPress={() => setItemACancelar(null)}>
                <Text style={{ color: cores.text }}>Voltar</Text>
              </Pressable>
              <Pressable
                style={[s.cancelar, (motivo.trim().length < 3 || cancelarItem.isPending) && { opacity: 0.4 }]}
                disabled={motivo.trim().length < 3 || cancelarItem.isPending}
                onPress={() => itemACancelar && cancelarItem.mutate({ itemId: itemACancelar.id, motivo })}
              >
                <Text style={{ color: cores.perigo, fontWeight: '700' }}>Cancelar item</Text>
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  item: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, borderBottomWidth: 1, borderColor: cores.line },
  nome: { color: cores.text, fontSize: 16 },
  preco: { color: cores.text, minWidth: 80, textAlign: 'right' },
  entregar: { backgroundColor: cores.pronto, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 },
  rodape: { padding: 16, borderTopWidth: 1, borderColor: cores.line, backgroundColor: cores.panel },
  total: { color: cores.text, fontSize: 22, fontWeight: '700' },
  botao: { backgroundColor: cores.ocupada, borderRadius: 10, padding: 16, alignItems: 'center' },
  cancelar: { padding: 14, alignItems: 'center' },
  cancelarItem: { alignSelf: 'flex-start', paddingTop: 8 },
  fundoModal: { flex: 1, justifyContent: 'center', padding: 24, backgroundColor: 'rgba(0,0,0,0.6)' },
  modal: { backgroundColor: cores.panel, borderRadius: 12, padding: 20, gap: 14 },
  motivo: { color: cores.text, borderWidth: 1, borderColor: cores.line, borderRadius: 8, padding: 12, fontSize: 16 },
  acoesModal: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  botaoTxt: { color: '#201808', fontWeight: '700', fontSize: 16 },
});
