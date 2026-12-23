// Entrada no sistema, igual nas três telas: número de usuário + senha de 6 números (equipe) ou link no e-mail (gestores).
const LEMBRAR = 'vitrine-usuario';   // só o número, para a pessoa não digitar de novo; nunca a senha

// Camada de dados do acesso, a partir do cliente do Supabase.
export function criarAcesso(sb) {
  async function chamarFuncao(nome, body) {
    const { data, error } = await sb.functions.invoke(nome, { body });
    if (error) {
      let msg = 'Sem conexão com o servidor. Tente de novo.';
      try { msg = (await error.context.json()).erro ?? msg; } catch { /* resposta sem JSON */ }
      throw new Error(msg);
    }
    return data;
  }
  const chamar = (body) => chamarFuncao('acesso', body);
  async function guardar(sessao) {
    if (!sessao) throw new Error('Não deu para abrir a sessão. Entre de novo.');
    const { error } = await sb.auth.setSession(sessao);
    if (error) throw new Error(error.message);
  }
  return {
    async sessao() {
      const { data } = await sb.auth.getSession();
      if (!data.session) return null;
      const { data: eu, error } = await sb.rpc('meu_acesso');
      if (error) throw new Error(error.message);
      const p = eu?.[0];
      return {
        nome: p?.usuario ? `${p.usuario} · ${p.nome}` : data.session.user.email,
        usuario: p?.usuario ?? null, trocarSenha: Boolean(p?.ativo && p.trocar_senha),
      };
    },
    async entrarNumero(usuario, senha) { await guardar((await chamar({ acao: 'entrar', usuario, senha })).sessao); },
    async trocarSenha(senha) { await guardar((await chamar({ acao: 'trocar', senha })).sessao); },
    // Link por e-mail (gestores). Só entra quem já foi cadastrado (shouldCreateUser: false).
    async entrar(email) {
      const { error } = await sb.auth.signInWithOtp({
        email, options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname },
      });
      if (error) throw new Error(error.message);
    },
    async sair() { await sb.auth.signOut({ scope: 'local' }); },   // sai só deste aparelho
    async equipe() {
      const { data, error } = await sb.rpc('equipe');
      if (error) throw new Error(error.message);
      return data;
    },
    chamar: chamarFuncao,
    async cuidarEquipe(body) { return chamar(body); },
  };
}

const campoSenha = (id, rotulo, auto) => `<label for="${id}">${rotulo}</label>
  <input id="${id}" class="campo-pin" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="${auto}">`;

// Desenha a entrada (ou a troca da senha provisória) e recarrega a página quando a pessoa entra.
export function mostrarEntrada(fonte, sessao) {
  document.querySelector('#tela-login').hidden = false;
  const raiz = document.querySelector('#entrada');
  const $ = (s) => raiz.querySelector(s);

  function ligar(aoEnviar) {
    raiz.querySelectorAll('.campo-num, .campo-pin').forEach((c) => c.addEventListener('input', () => { c.value = c.value.replace(/\D/g, ''); }));
    $('form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = $('form .btn');
      const msg = $('.msg');
      btn.disabled = true; msg.textContent = '';
      try { await aoEnviar(msg); } catch (e) {
        msg.textContent = e.message;
        raiz.querySelectorAll('.campo-pin').forEach((c) => { c.value = ''; });
        $('.campo-pin')?.focus();
      } finally { btn.disabled = false; }
    });
  }

  function porNumero() {
    let ultimo = '';
    try { ultimo = localStorage.getItem(LEMBRAR) ?? ''; } catch { /* navegador sem armazenamento */ }
    raiz.innerHTML = `<p>Digite seu número de usuário e sua senha de 6 números.</p>
      <form>
        <label for="usuario">Usuário</label>
        <input id="usuario" class="campo-num" inputmode="numeric" pattern="[0-9]{3}" maxlength="3" required autocomplete="username" placeholder="Ex.: 101">
        ${campoSenha('senha', 'Senha', 'current-password')}
        <button type="submit" class="btn">Entrar</button>
      </form>
      <p class="msg" role="status"></p>
      <p class="nota">Esqueceu a senha? Peça uma nova ao gestor.</p>
      <button type="button" class="btn-link" id="ir-email">Sou gestor: entrar pelo e-mail</button>`;
    $('#usuario').value = ultimo;
    $(ultimo ? '#senha' : '#usuario').focus();
    $('#ir-email').addEventListener('click', porEmail);
    ligar(async () => {
      const usuario = Number($('#usuario').value);
      await fonte.entrarNumero(usuario, $('#senha').value);
      try { localStorage.setItem(LEMBRAR, String(usuario)); } catch { /* idem */ }
      location.reload();
    });
  }

  function porEmail() {
    raiz.innerHTML = `<p>Digite seu e-mail e enviamos um link de acesso.</p>
      <form>
        <label for="email">E-mail</label>
        <input id="email" type="email" required autocomplete="email">
        <button type="submit" class="btn">Enviar link de acesso</button>
      </form>
      <p class="msg" role="status"></p>
      <button type="button" class="btn-link" id="ir-numero">Entrar com número e senha</button>`;
    $('#email').focus();
    $('#ir-numero').addEventListener('click', porNumero);
    ligar(async (msg) => {
      await fonte.entrar($('#email').value.trim());
      msg.textContent = 'Se o e-mail estiver cadastrado, o link chega em instantes. Abra-o neste mesmo navegador.';
    });
  }

  function trocar() {
    raiz.innerHTML = `<p>Olá, <strong></strong>! Crie a sua senha de 6 números. Ela é só sua: não passe para ninguém.</p>
      <form>
        ${campoSenha('nova', 'Nova senha', 'new-password')}
        ${campoSenha('repete', 'Repita a senha', 'new-password')}
        <button type="submit" class="btn">Salvar e entrar</button>
      </form>
      <p class="msg" role="status"></p>
      <button type="button" class="btn-link" id="nao-eu">Não sou eu</button>`;
    $('strong').textContent = sessao.nome;
    $('#nova').focus();
    $('#nao-eu').addEventListener('click', async () => { await fonte.sair(); location.reload(); });
    ligar(async () => {
      if ($('#nova').value !== $('#repete').value) throw new Error('As duas senhas não são iguais.');
      await fonte.trocarSenha($('#nova').value);
      location.reload();
    });
  }

  if (sessao?.trocarSenha) trocar(); else porNumero();
}
