// Tela "Galeria": busca as peças e mostra fotos/vídeos; gestor e gerente cadastram e importam em lote.
// Sem config.js (ou com ?demo na URL) usa dados fictícios.
import { mostrarEntrada } from './acesso.js?v=20261223a';
import { criarAtendimentoDemo } from './atendimento-demo.js?v=20261223a';
import { montarGaleria, montarImportacao } from './galeria.js?v=20261223a';

const $ = (s) => document.querySelector(s);

async function iniciar() {
  const demo = new URLSearchParams(location.search).has('demo');
  let config = null;
  if (!demo) {
    try { config = (await import('./config.js')).default; } catch { config = null; }
  }
  let fonte;
  if (config) {
    const { criarAtendimentoSupabase } = await import('./atendimento-supabase.js?v=20261223a');
    fonte = criarAtendimentoSupabase(config);
  } else {
    fonte = criarAtendimentoDemo();
    $('#selo-demo').hidden = false;
  }

  const sessao = await fonte.sessao();
  if (!sessao || sessao.trocarSenha) return mostrarEntrada(fonte, sessao);
  $('#quem').textContent = sessao.nome;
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
