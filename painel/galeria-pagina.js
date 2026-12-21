// Tela "Galeria": busca as peças e mostra fotos/vídeos; gestor e gerente cadastram e importam em lote.
// Sem config.js (ou com ?demo na URL) usa dados fictícios.
import { criarAtendimentoDemo } from './atendimento-demo.js?v=20261221d';
import { montarGaleria, montarImportacao } from './galeria.js?v=20261221b';

const $ = (s) => document.querySelector(s);

async function iniciar() {
  const demo = new URLSearchParams(location.search).has('demo');
  let config = null;
  if (!demo) {
    try { config = (await import('./config.js')).default; } catch { config = null; }
  }
  let fonte;
  if (config) {
    const { criarAtendimentoSupabase } = await import('./atendimento-supabase.js?v=20261221d');
    fonte = criarAtendimentoSupabase(config);
  } else {
    fonte = criarAtendimentoDemo();
    $('#selo-demo').hidden = false;
  }

  const sessao = await fonte.sessao();
  if (!sessao) {
    $('#tela-login').hidden = false;
    $('#form-login').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        await fonte.entrar($('#email').value.trim());
        $('#login-msg').textContent = 'Se o e-mail estiver cadastrado, o link chega em instantes. Abra pelo mesmo navegador.';
      } catch (e) { $('#login-msg').textContent = `Não foi possível enviar: ${e.message}`; }
    });
    return;
  }
  $('#quem').textContent = sessao.email;
  if (fonte.modo === 'real') {
    $('#btn-sair').hidden = false;
    $('#btn-sair').addEventListener('click', async () => { await fonte.sair(); location.reload(); });
  }
  const papel = await fonte.papel().catch(() => null);
  if (!papel || papel === 'integracao') { $('#tela-negada').hidden = false; return; }

  $('#galeria-pagina').hidden = false;
  const g = montarGaleria($('#galeria'), { fonte, papel });
  g.focar();
  if (papel === 'gestor' || papel === 'gerente') {
    $('#sec-importar').hidden = false;
    montarImportacao($('#importar'), { fonte });
  }
}

iniciar();
