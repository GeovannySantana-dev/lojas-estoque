// Liga o número que a loja já usa no celular (app WhatsApp Business) à API oficial, pela janela da própria Meta
// (Embedded Signup v5, com o modo "app + API" que já vem ligado). A conclusão é feita no servidor (função "conectar").
import { mostrarEntrada } from './acesso.js?v=20261223a';

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const VERSAO = 'v27.0';

function carregarMeta(appId) {
  return new Promise((ok, falha) => {
    window.fbAsyncInit = () => { window.FB.init({ appId, autoLogAppEvents: false, xfbml: false, version: VERSAO }); ok(); };
    const s = document.createElement('script');
    s.src = 'https://connect.facebook.net/en_US/sdk.js'; s.async = true; s.crossOrigin = 'anonymous';
    s.onerror = () => falha(new Error('Não carregou a janela da Meta. Desligue o bloqueador de anúncios (no Brave, o escudo) nesta página.'));
    document.head.append(s);
  });
}

async function iniciar() {
  const config = (await import('./config.js')).default;
  const { criarSupabase } = await import('./dados-supabase.js?v=20261223a');
  const fonte = criarSupabase(config);
  const sessao = await fonte.sessao();
  if (!sessao || sessao.trocarSenha) return mostrarEntrada(fonte, sessao);
  $('#quem').textContent = sessao.nome;
  if (await fonte.papel() !== 'gestor') { $('#tela-negada').hidden = false; return; }
  $('#tela-conectar').hidden = false;
  $('#loja').innerHTML = (await fonte.lojas()).map((l) => `<option value="${l.id}">${esc(l.nome)}</option>`).join('');

  const btn = $('#btn-conectar');
  const msg = $('#msg');
  if (!config.metaAppId || !config.metaConfigId) { msg.textContent = 'A conexão ainda não foi configurada.'; return; }
  try { await carregarMeta(config.metaAppId); } catch (e) { msg.innerHTML = `<div class="erro">${esc(e.message)}</div>`; return; }
  $('#ciente').addEventListener('change', (ev) => { btn.disabled = !ev.target.checked; });

  // A Meta devolve duas coisas por caminhos separados: os números (mensagem da janela) e o código (retorno do login).
  let dados = null;
  let codigo = null;
  let enviando = false;
  let lojaId = null;
  async function concluir() {
    if (!dados || !codigo || enviando) return;
    enviando = true;
    msg.textContent = 'Terminando a ligação… não feche esta página.';
    try {
      const r = await fonte.chamar('conectar', { ...dados, code: codigo, loja_id: lojaId });
      msg.innerHTML = `<p><strong>Conectado:</strong> ${esc(r.exibicao)}.</p>${r.avisos.map((a) => `<div class="erro">${esc(a)}</div>`).join('')}`;
    } catch (e) { msg.innerHTML = `<div class="erro">${esc(e.message)}</div>`; }
  }
  window.addEventListener('message', (ev) => {
    let host = '';
    try { host = new URL(ev.origin).hostname; } catch { return; }
    if (host !== 'facebook.com' && !host.endsWith('.facebook.com')) return;
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (m.type !== 'WA_EMBEDDED_SIGNUP') return;
    const d = m.data ?? {};
    if (m.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
      dados = { waba_id: d.waba_id ?? d.messaging_account_ids?.[0], phone_number_id: d.phone_number_id ?? null };
      concluir();
    } else if (m.event === 'FINISH') {
      msg.innerHTML = '<div class="erro">A janela terminou sem usar o número do aplicativo. Nada foi ligado ao sistema. Fale com o gestor do sistema antes de tentar de novo.</div>';
    } else if (m.event === 'CANCEL' || m.event === 'ERROR') {
      msg.innerHTML = `<div class="erro">A conexão não terminou${d.error_message ? `: ${esc(d.error_message)}` : ''}${d.current_step ? ` (parou em ${esc(d.current_step)})` : ''}.</div>`;
    }
  });
  btn.addEventListener('click', () => {
    dados = null; codigo = null; enviando = false; msg.textContent = '';
    lojaId = Number($('#loja').value);   // vale a loja escolhida no clique, mesmo que mudem a lista depois
    window.FB.login((r) => {
      codigo = r.authResponse?.code ?? null;
      if (codigo) { if (!dados) msg.textContent = 'Aguardando a Meta…'; concluir(); }
      else if (!msg.textContent) msg.textContent = 'A janela foi fechada antes do fim. Nada mudou.';
    }, { config_id: config.metaConfigId, response_type: 'code', override_default_response_type: true, extras: { version: 'v5' } });
  });
}
iniciar().catch((e) => { document.body.insertAdjacentHTML('beforeend', `<div class="cartao"><div class="erro">${esc(e.message)}</div></div>`); });
