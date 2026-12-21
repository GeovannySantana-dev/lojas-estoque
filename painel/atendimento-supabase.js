// Atendimento com dados reais (Supabase, esquema "lojas").
// Cada vendedora só enxerga as conversas da própria loja: quem decide é o banco (RLS).
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

function checar({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}

export function criarAtendimentoSupabase({ url, chavePublica }) {
  const sb = createClient(url, chavePublica, { db: { schema: 'lojas' } });

  // Chama uma função do servidor e traz a mensagem de erro dela (campo "erro").
  async function chamar(nome, body) {
    const { data, error } = await sb.functions.invoke(nome, { body });
    if (error) {
      let msg = error.message;
      try { msg = (await error.context.json()).erro ?? msg; } catch { /* resposta sem JSON */ }
      throw new Error(msg);
    }
    return data;
  }

  return {
    modo: 'real',
    async sessao() {
      const { data } = await sb.auth.getSession();
      return data.session ? { email: data.session.user.email } : null;
    },
    async entrar(email) {
      checar(await sb.auth.signInWithOtp({
        email, options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname },
      }));
    },
    async sair() { await sb.auth.signOut(); },
    async papel() { return checar(await sb.rpc('papel_atual')); },
    async lojas() { return checar(await sb.from('loja').select('id, nome').eq('ativa', true).order('id')); },
    async conversas() {
      const linhas = checar(await sb.from('conversa')
        .select('id, loja_id, status, nao_lidas, ultima_msg_em, ultima_msg_cliente_em, contato(id, nome_perfil, wa_id, opt_out)')
        .order('ultima_msg_em', { ascending: false }).limit(200));
      if (!linhas.length) return [];
      // Prévia: última mensagem de cada conversa (uma consulta só).
      const ultimas = checar(await sb.from('mensagem').select('conversa_id, texto, enviada_em')
        .in('conversa_id', linhas.map((c) => c.id)).order('enviada_em', { ascending: false }).limit(1000));
      const previa = new Map();
      for (const m of ultimas) if (!previa.has(m.conversa_id)) previa.set(m.conversa_id, m.texto ?? '');
      return linhas.map((c) => ({ ...c, previa: previa.get(c.id) ?? '' }));
    },
    async mensagens(conversaId) {
      return checar(await sb.from('mensagem').select('id, direcao, origem, tipo, texto, enviada_em, status_envio, erro_envio')
        .eq('conversa_id', conversaId).order('enviada_em').limit(500));
    },
    async infoLoja(lojaId) { return checar(await sb.from('loja_info').select('*').eq('loja_id', lojaId).maybeSingle()); },
    async marcarLida(conversaId) { checar(await sb.from('conversa').update({ nao_lidas: 0 }).eq('id', conversaId)); },
    async mudarStatus(conversaId, status) {
      const feito = checar(await sb.from('conversa').update({ status }).eq('id', conversaId).select('id'));
      if (!feito.length) throw new Error('O banco não aceitou a mudança (conversa de outra loja?).');
    },
    async sugerir(conversaId) { return chamar('sugerir', { conversa_id: conversaId }); },
    // Envio pela API oficial. O servidor confere loja, opt-out e janela de 24 h.
    async enviar(conversaId, texto, sugestaoId, indice) {
      return chamar('enviar', { conversa_id: conversaId, texto, sugestao_id: sugestaoId, sugestao_indice: indice });
    },
    // Avisos de utilidade ligados pelo gestor (aprovados na Meta).
    async modelos() {
      return checar(await sb.from('modelo_mensagem')
        .select('nome, titulo, quando_usar, corpo, variaveis, observacao').eq('ativo', true).order('titulo'));
    },
    // Tela do gestor: todos os avisos, ligados ou não.
    async todosModelos() {
      return checar(await sb.from('modelo_mensagem')
        .select('nome, titulo, quando_usar, corpo, variaveis, observacao, ativo').order('titulo'));
    },
    // O banco só deixa o gestor mudar "ativo" (as outras pessoas não mudam nenhuma linha).
    async ligarModelo(nome, ativo) {
      const linhas = checar(await sb.from('modelo_mensagem').update({ ativo }).eq('nome', nome).select('nome'));
      if (!linhas.length) throw new Error('Sem permissão: só gestor liga ou desliga avisos.');
    },
    async enviarModelo(conversaId, modelo, variaveis) {
      return chamar('enviar', { conversa_id: conversaId, modelo, variaveis });
    },
    // ---------- Galeria das peças (fotos e vídeos por modelo e cor) ----------
    // Campo único: bipe da etiqueta, código, referência, nome, marca ou cor.
    async buscarPeca(texto) { return checar(await sb.rpc('buscar_peca', { p_texto: texto })); },
    // Fotos e vídeos de um modelo e cor (os da cor e os que valem para todas), com link que vale 1 hora.
    async midias(produtoId, cor) {
      let q = sb.from('peca_midia_lista').select('id, produto_id, cor, tipo, caminho, mime, bytes, ordem, nome_original, referencia, descricao')
        .eq('produto_id', produtoId);
      q = cor == null ? q.is('cor', null) : q.or(`cor.is.null,cor.eq."${String(cor).replace(/"/g, '\\"')}"`);
      const linhas = checar(await q.order('tipo').order('ordem').order('id'));
      if (!linhas.length) return [];
      const links = checar(await sb.storage.from('pecas').createSignedUrls(linhas.map((m) => m.caminho), 3600));
      const porCaminho = new Map(links.map((l) => [l.path, l.signedUrl]));
      return linhas.map((m) => ({ ...m, url: porCaminho.get(m.caminho) ?? null }));
    },
    // Para a importação: peças pelas referências, com as cores que existem na PDV.
    async pecasPorReferencia(refs) {
      const unicas = [...new Set(refs)];
      const saida = [];
      for (let i = 0; i < unicas.length; i += 200) {
        const parte = checar(await sb.from('produto').select('id, referencia_use, descricao, sku(cor)')
          .in('referencia_use', unicas.slice(i, i + 200)));
        saida.push(...parte.map((p) => ({ id: p.id, referencia: p.referencia_use, descricao: p.descricao,
          cores: [...new Set((p.sku ?? []).map((s) => s.cor).filter(Boolean))] })));
      }
      return saida;
    },
    // Sobe o arquivo e registra de qual peça é. Se o registro falhar, o arquivo é apagado.
    async subirMidia({ produtoId, cor, tipo, arquivo, mime, nomeOriginal, ordem }) {
      const ext = mime === 'video/mp4' ? 'mp4' : mime === 'image/png' ? 'png' : 'jpg';
      const caminho = `${produtoId}/${crypto.randomUUID()}.${ext}`;
      checar(await sb.storage.from('pecas').upload(caminho, arquivo, { contentType: mime, upsert: false }));
      const { error } = await sb.from('peca_midia').insert({
        produto_id: produtoId, cor: cor ?? null, tipo, caminho, mime, bytes: arquivo.size, ordem: ordem ?? 0,
        nome_original: nomeOriginal ?? null });
      if (error) {
        await sb.storage.from('pecas').remove([caminho]);
        throw new Error(error.message);
      }
    },
    async apagarMidia(m) {
      const feito = checar(await sb.from('peca_midia').delete().eq('id', m.id).select('id'));
      if (!feito.length) throw new Error('Sem permissão: só gestor ou gerente apaga.');
      await sb.storage.from('pecas').remove([m.caminho]);
    },
    // Código de etiqueta que a busca não achou: liga uma vez à peça e cor.
    async ligarCodigo(codigo, produtoId, cor) {
      checar(await sb.from('peca_codigo').insert({ codigo, produto_id: produtoId, cor: cor ?? null }));
    },
    // Manda a foto/vídeo na conversa (API oficial). O servidor confere loja, opt-out e janela de 24 h.
    async enviarMidia(conversaId, midiaId, legenda) {
      return chamar('enviar', { conversa_id: conversaId, midia_id: midiaId, legenda: legenda || undefined });
    },
    async marcarUsada(sugestaoId, indice) {
      if (sugestaoId) checar(await sb.from('sugestao').update({ usada_indice: indice }).eq('id', sugestaoId));
    },
  };
}
