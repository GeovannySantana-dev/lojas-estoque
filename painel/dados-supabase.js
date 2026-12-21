// Dados reais: Supabase, esquema "lojas". Tudo passa pelas políticas do banco
// (RLS): este arquivo não decide quem vê custo, o banco decide.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

function checar({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}

export function criarSupabase({ url, chavePublica }) {
  const sb = createClient(url, chavePublica, { db: { schema: 'lojas' } });

  // Lê tudo de uma visão em páginas de 1000 (limite padrão da API).
  async function tudo(visao, colunas = '*', filtro = (q) => q) {
    const linhas = [];
    for (let de = 0; ; de += 1000) {
      const parte = checar(await filtro(sb.from(visao).select(colunas)).range(de, de + 999));
      linhas.push(...parte);
      if (parte.length < 1000) return linhas;
    }
  }

  return {
    modo: 'real',
    async sessao() {
      const { data } = await sb.auth.getSession();
      return data.session ? { email: data.session.user.email } : null;
    },
    // Link de acesso por e-mail. Só entra quem já foi cadastrado (shouldCreateUser: false).
    async entrar(email) {
      checar(await sb.auth.signInWithOtp({
        email, options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname },
      }));
    },
    async sair() { await sb.auth.signOut(); },
    async papel() { return checar(await sb.rpc('papel_atual')); },
    async lojas() { return tudo('loja', 'id, nome, nome_cliente', (q) => q.eq('ativa', true).order('id')); },
    async parametros() {
      const linhas = await tudo('parametro', 'chave, valor');
      return Object.fromEntries(linhas.map((p) => [p.chave, Number(p.valor)]));
    },
    async lucroDia(desde) { return tudo('lucro_realizado_dia', '*', (q) => q.gte('dia', desde)); },
    async despesas() { return tudo('loja_despesa'); },
    // Ordem fixa: sem ela, a paginação de uma visão agrupada pode repetir ou pular linhas.
    async lucroProduto(desde) {
      return tudo('lucro_produto_dia', '*', (q) => q.gte('dia', desde).order('dia').order('loja_id').order('produto_id'));
    },
    async margemSku() { return tudo('margem_sku', '*', (q) => q.order('sku_id')); },
    async giro() { return tudo('giro_sku', '*', (q) => q.order('loja_id').order('sku_id')); },
    async compras() { return tudo('compra_resumo', '*', (q) => q.order('data_entrada', { ascending: false })); },
    async salvarCustos(id, campos) {
      const feito = checar(await sb.from('compra').update(campos).eq('id', id).select('id'));
      if (!feito.length) throw new Error('O banco não aceitou a alteração (sem permissão?).');
    },
    async conferenciaDia() { return tudo('conferencia_dia', 'loja_id, data, anterior, pecas_com_diferenca, entraram_sem_compra_lida, sairam_sem_venda, skus_negativos, pecas_negativas'); },
    async conferencia() { return tudo('conferencia_saldo'); },
    async saldoNegativo() { return tudo('saldo_negativo'); },
    // Clientes: as visões já filtram pela loja de quem está logado e escondem CPF e valores de quem não é gestor.
    async clientes() { return tudo('cliente_painel', '*', (q) => q.order('cliente_id')); },
    async itensCliente(ids) {
      const linhas = [];
      for (let i = 0; i < ids.length; i += 100) {
        const parte = ids.slice(i, i + 100);
        linhas.push(...await tudo('cliente_compra_item', 'cliente_id, dia, descricao, cor, tamanho, quantidade',
          (q) => q.in('cliente_id', parte).order('cliente_id').order('dia', { ascending: false })));
      }
      return linhas;
    },
    async registrarContato(id, tipo) { checar(await sb.rpc('registrar_contato', { p_cliente: id, p_tipo: tipo })); },
    async naoContatar(id, valor) { checar(await sb.rpc('marcar_nao_contatar', { p_cliente: id, p_valor: valor })); },
    async importacoes() {
      return tudo('importacao', 'id, tipo, origem, periodo_de, periodo_ate, linhas_lidas, linhas_novas, status, criado_em',
        (q) => q.order('criado_em', { ascending: false }).limit(50));
    },
  };
}
