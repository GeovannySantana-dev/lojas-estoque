// Aba "Equipe" (só gestor): cadastra vendedoras e gerentes, dá senha provisória e desliga acessos.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PAPEL = { vendedora: 'Vendedora', gerente: 'Gerente' };

export async function desenharEquipe(alvo, { fonte, lojas, aoDesenhar = () => {}, aviso = null }) {
  const equipe = await fonte.equipe();
  const nomeLoja = new Map(lojas.map((l) => [Number(l.id), l.nome]));
  const comNumero = lojas.filter((l) => l.prefixo_usuario);
  const situacao = (p) => {
    if (!p.ativo) return 'Desligado';
    if (p.bloqueado_ate && new Date(p.bloqueado_ate) > new Date()) return 'Travado por tentativas';
    return p.trocar_senha ? 'Senha provisória' : 'Ativo';
  };
  alvo.innerHTML = `<div class="painel-caixa">
    <h2>Quem usa o sistema nas lojas</h2>
    <p class="sub">Cada pessoa entra com o próprio número e uma senha de 6 números. O número sai sozinho, na ordem da loja.</p>
    <form id="form-equipe" class="equipe-form">
      <label>Nome <input name="nome" required minlength="2" maxlength="60" autocomplete="off"></label>
      <label>Loja <select name="loja_id">${comNumero.map((l) => `<option value="${l.id}">${esc(l.nome)} (${l.prefixo_usuario}01, ${l.prefixo_usuario}02…)</option>`).join('')}</select></label>
      <label>Função <select name="papel"><option value="vendedora">Vendedora</option><option value="gerente">Gerente</option></select></label>
      <button class="btn" type="submit">Cadastrar</button>
    </form>
    <div id="equipe-aviso" role="status"></div>
    ${equipe.length ? `<div class="tabela-wrap"><table>
      <thead><tr><th>Usuário</th><th>Nome</th><th>Loja</th><th>Função</th><th>Situação</th><th>Último acesso</th><th>Ações</th></tr></thead>
      <tbody>${equipe.map((p) => `<tr><td><strong>${p.usuario}</strong></td><td>${esc(p.nome)}</td><td>${esc(nomeLoja.get(Number(p.loja_id)) ?? '')}</td>
        <td>${PAPEL[p.papel]}</td><td>${situacao(p)}</td><td>${p.ultimo_acesso ? new Date(p.ultimo_acesso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : 'Nunca entrou'}</td>
        <td><span class="equipe-acoes">${p.ativo ? `<button class="btn-link" data-acao="nova_senha" data-u="${p.usuario}">Nova senha</button>` : ''}
          <button class="btn-link" data-acao="${p.ativo ? 'desligar' : 'ligar'}" data-u="${p.usuario}">${p.ativo ? 'Desligar' : 'Religar'}</button></span></td></tr>`).join('')}</tbody></table></div>`
    : '<div class="vazio">Ninguém cadastrado ainda. Comece pela loja de teste.</div>'}
  </div>`;

  aoDesenhar(alvo);
  const caixa = alvo.querySelector('#equipe-aviso');
  if (aviso) caixa.append(aviso);
  const refazer = (a) => desenharEquipe(alvo, { fonte, lojas, aoDesenhar, aviso: a });
  const cartaoSenha = (r) => {
    const d = document.createElement('div');
    d.className = 'equipe-senha';
    d.innerHTML = `<p>Passe para <strong>${esc(r.nome)}</strong>. A senha aparece só agora; no primeiro acesso a pessoa cria a dela.</p>
      <p class="equipe-dados">Usuário <strong>${r.usuario}</strong> · Senha provisória <strong>${esc(r.senha)}</strong></p>`;
    return d;
  };
  const agir = async (botoes, body) => {
    botoes.forEach((b) => { b.disabled = true; });
    try {
      const r = await fonte.cuidarEquipe(body);
      await refazer(r.senha ? cartaoSenha(r) : null);
    } catch (e) {
      caixa.innerHTML = `<div class="erro">${esc(e.message)}</div>`;
      botoes.forEach((b) => { b.disabled = false; });
    }
  };

  alvo.querySelector('#form-equipe').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = new FormData(ev.target);
    agir([ev.target.querySelector('button')], { acao: 'criar', nome: f.get('nome'), loja_id: Number(f.get('loja_id')), papel: f.get('papel') });
  });
  alvo.querySelectorAll('[data-acao]').forEach((b) => b.addEventListener('click', () => {
    const { acao, u } = b.dataset;
    const p = equipe.find((x) => String(x.usuario) === u);
    const pergunta = { nova_senha: `Gerar uma senha nova para ${u} · ${p.nome}? A atual para de funcionar.`, desligar: `Desligar o acesso de ${u} · ${p.nome}?` }[acao];
    if (pergunta && !confirm(pergunta)) return;
    agir([...alvo.querySelectorAll('[data-acao]')], { acao, usuario: Number(u) });
  }));
}

// Equipe de mentira para a demonstração (?demo).
export function equipeDemo() {
  const lista = [
    { usuario: 101, nome: 'Ana Exemplo', papel: 'vendedora', loja_id: 1, ativo: true, trocar_senha: false, ultimo_acesso: new Date().toISOString() },
    { usuario: 102, nome: 'Bia Exemplo', papel: 'gerente', loja_id: 1, ativo: true, trocar_senha: true, ultimo_acesso: null },
    { usuario: 201, nome: 'Carla Exemplo', papel: 'vendedora', loja_id: 2, ativo: false, trocar_senha: false, ultimo_acesso: null },
  ];
  return {
    async equipe() { return [...lista].sort((a, b) => a.usuario - b.usuario); },
    async cuidarEquipe({ acao, usuario, ...b }) {
      if (acao === 'criar') {
        const n = Math.max(b.loja_id * 100, ...lista.filter((p) => p.loja_id === b.loja_id).map((p) => p.usuario)) + 1;
        lista.push({ usuario: n, nome: b.nome, papel: b.papel, loja_id: b.loja_id, ativo: true, trocar_senha: true, ultimo_acesso: null });
        return { usuario: n, nome: b.nome, senha: '000000' };
      }
      const p = lista.find((x) => x.usuario === usuario);
      if (acao === 'nova_senha') { p.trocar_senha = true; return { usuario, nome: p.nome, senha: '000000' }; }
      p.ativo = acao === 'ligar';
      return { ok: true };
    },
  };
}
