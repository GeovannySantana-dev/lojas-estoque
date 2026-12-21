// Galeria das peças: fotos e vídeos por modelo e cor, para a vendedora mandar à cliente.
// Usada em dois lugares: na tela Galeria (busca, câmera no celular, cadastro e importação)
// e dentro do Atendimento (botão "Fotos da peça", que manda direto na conversa aberta).
// Busca num campo só: o leitor de código de barras "digita" o número e aperta Enter sozinho.

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const FOTO_MAX_LADO = 1600;              // px: boa no celular da cliente e leve para guardar
const FOTO_MAX_BYTES = 5 * 1024 * 1024;  // limite de foto da API do WhatsApp
const VIDEO_MAX_BYTES = 16 * 1024 * 1024; // limite de vídeo da API do WhatsApp (só MP4)
const podeCopiarImagem = () => !!(navigator.clipboard?.write && window.ClipboardItem);
const podeCompartilhar = () => !!(navigator.canShare && navigator.canShare({ files: [new File([''], 'a.jpg', { type: 'image/jpeg' })] }));

// Tamanhos na ordem da arara: PP, P, M, G, GG... depois números (34, 36...).
const ORDEM_TAM = ['PP', 'P', 'M', 'G', 'GG', 'XG', 'XGG', 'G1', 'G2', 'G3', 'G4', 'EG', 'EGG', 'U', 'UN', 'UNICO', 'ÚNICO'];
const pesoTam = (t) => {
  const v = String(t ?? '').toUpperCase().trim();
  const i = ORDEM_TAM.indexOf(v);
  if (i >= 0) return i;
  const n = parseFloat(v.replace(',', '.'));
  return Number.isFinite(n) ? 100 + n : 1000;
};
const ordenarTams = (lista) => [...lista].sort((a, b) => pesoTam(a.tamanho) - pesoTam(b.tamanho) || String(a.tamanho).localeCompare(String(b.tamanho)));

const semAcento = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

// ---------- Arquivos ----------
// Foto: vira JPEG de até 1600 px. Vídeo: só MP4 até 16 MB (o navegador não converte vídeo).
export async function prepararArquivo(file) {
  if (file.type.startsWith('image/')) {
    let bmp;
    try { bmp = await createImageBitmap(file); } catch { throw new Error('não deu para abrir a foto'); }
    const esc1 = Math.min(1, FOTO_MAX_LADO / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * esc1); c.height = Math.round(bmp.height * esc1);
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);   // PNG com fundo transparente fica branco
    g.drawImage(bmp, 0, 0, c.width, c.height);
    let blob;
    for (const q of [0.85, 0.75, 0.6]) {
      blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q));
      if (blob.size <= FOTO_MAX_BYTES) break;
    }
    if (blob.size > FOTO_MAX_BYTES) throw new Error('foto grande demais mesmo reduzida');
    return { tipo: 'foto', arquivo: blob, mime: 'image/jpeg' };
  }
  if (file.type === 'video/mp4' || /\.mp4$/i.test(file.name)) {
    if (file.size > VIDEO_MAX_BYTES) throw new Error(`vídeo com ${(file.size / 1048576).toFixed(0)} MB (máximo 16 MB)`);
    return { tipo: 'video', arquivo: file, mime: 'video/mp4' };
  }
  throw new Error('formato não aceito (use foto ou vídeo MP4)');
}

async function baixarBlob(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('não deu para baixar o arquivo');
  return r.blob();
}

async function paraPng(blob) {
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0);
  return new Promise((r) => c.toBlob(r, 'image/png'));
}

const nomeArquivo = (m) => `${m.referencia}${m.cor ? `-${m.cor}` : ''}-${m.id}.${m.tipo === 'video' ? 'mp4' : 'jpg'}`
  .replace(/[^\w.-]+/g, '_');

// ---------- Galeria (busca + peça) ----------
// opcoes: { fonte, papel, aoMandar?(midia, legenda) }  — aoMandar só existe no Atendimento.
export function montarGaleria(raiz, { fonte, papel, aoMandar }) {
  const cuida = papel === 'gestor' || papel === 'gerente';
  let resultados = [];
  let peca = null;                 // resultado aberto
  let midias = [];
  let codigoSemPeca = null;        // etiqueta bipada que a busca não achou
  let timer = null;
  let leitor = null;               // { stream, parar }

  raiz.innerHTML = `
    <div class="gal">
      <form class="gal-busca" autocomplete="off">
        <label class="sr" for="gal-q-${raiz.id}">Buscar peça</label>
        <input id="gal-q-${raiz.id}" class="gal-q" type="search" enterkeyhint="search"
          placeholder="Bipe a etiqueta ou digite referência, nome ou cor">
        <button type="submit" class="btn">Buscar</button>
        <button type="button" class="btn btn-sec gal-camera" hidden>Câmera</button>
      </form>
      <div class="gal-leitor" hidden>
        <video playsinline muted></video>
        <button type="button" class="btn btn-sec gal-parar">Fechar câmera</button>
      </div>
      <p class="nota gal-msg" role="status"></p>
      <ul class="gal-resultados"></ul>
      <section class="gal-peca" hidden></section>
    </div>`;
  const q = $('.gal-q', raiz);
  const msg = (t) => { $('.gal-msg', raiz).textContent = t ?? ''; };

  // ----- Busca -----
  async function buscar(texto, { abrirExato = true } = {}) {
    texto = texto.trim();
    if (texto.length < 2) { resultados = []; desenharResultados(); msg(''); return; }
    msg('Buscando…');
    try { resultados = await fonte.buscarPeca(texto); }
    catch (e) { msg(`Não deu para buscar: ${e.message}`); return; }
    const exatos = resultados.filter((r) => r.exato);
    const ehCodigo = /^\d{5,}$/.test(texto);
    codigoSemPeca = ehCodigo && !exatos.length ? texto : null;
    msg(resultados.length ? '' : (ehCodigo
      ? `Nenhuma peça com o código ${texto}.${cuida ? ' Busque a peça pelo nome ou referência para ligar este código a ela.' : ' Busque pelo nome ou referência.'}`
      : 'Nenhuma peça encontrada.'));
    // Bipe de etiqueta: um modelo e cor só, abre direto.
    if (abrirExato && exatos.length === 1 && ehCodigo) { abrirPeca(exatos[0]); return; }
    peca = null; $('.gal-peca', raiz).hidden = true;
    desenharResultados();
  }

  const tamanhosTexto = (r) => ordenarTams(r.tamanhos).map((t) => `${esc(t.tamanho ?? '-')} ${t.saldo}`).join(' · ');
  function desenharResultados() {
    $('.gal-resultados', raiz).innerHTML = resultados.map((r, i) => `
      <li><button type="button" data-i="${i}">
        <span class="gal-r-nome">${esc(r.descricao)}</span>
        <span class="gal-r-sub">Ref. ${esc(r.referencia)} · ${esc(r.cor ?? 'sem cor')}${r.marca ? ` · ${esc(r.marca)}` : ''}</span>
        <span class="gal-r-sub">${r.fotos || r.videos
          ? `<strong>${r.fotos} foto${r.fotos === 1 ? '' : 's'}${r.videos ? ` · ${r.videos} vídeo${r.videos === 1 ? '' : 's'}` : ''}</strong>`
          : '<span class="gal-sem">sem foto</span>'} · Estoque: ${tamanhosTexto(r) || '-'}</span>
      </button></li>`).join('');
  }

  // ----- Peça aberta -----
  async function abrirPeca(r) {
    peca = r;
    $('.gal-resultados', raiz).innerHTML = '';
    const sec = $('.gal-peca', raiz);
    sec.hidden = false;
    sec.innerHTML = '<p class="nota">Carregando fotos…</p>';
    try { midias = await fonte.midias(r.produto_id, r.cor); }
    catch (e) { sec.innerHTML = `<p class="erro">Não deu para ler as fotos: ${esc(e.message)}</p>`; return; }
    desenharPeca();
  }

  function desenharPeca() {
    const r = peca;
    const sec = $('.gal-peca', raiz);
    const outras = r.tamanhos.some((t) => t.outras > 0);
    sec.innerHTML = `
      <div class="gal-peca-topo">
        <button type="button" class="btn-link gal-voltar">← Resultados</button>
        <div>
          <h3>${esc(r.descricao)}</h3>
          <p class="nota">Ref. ${esc(r.referencia)} · ${esc(r.cor ?? 'sem cor')}${r.marca ? ` · ${esc(r.marca)}` : ''}</p>
        </div>
      </div>
      <div class="gal-tams" aria-label="Estoque por tamanho">
        ${ordenarTams(r.tamanhos).map((t) => `<span class="gal-tam${t.saldo > 0 ? '' : ' zero'}"><strong>${esc(t.tamanho ?? '-')}</strong> ${t.saldo}${t.outras ? `<small> +${t.outras} outra loja</small>` : ''}</span>`).join('')}
        <span class="nota">${papel === 'gestor' ? 'soma das lojas' : 'nesta loja'}${outras ? ' (e nas outras lojas)' : ''}</span>
      </div>
      ${codigoSemPeca && cuida ? `<div class="gal-ligar"><span>A etiqueta <strong>${esc(codigoSemPeca)}</strong> não foi achada.</span>
        <button type="button" class="btn btn-sec gal-ligar-btn">Ligar este código a esta peça</button></div>` : ''}
      ${aoMandar ? `<label class="gal-legenda">Texto junto (opcional)
        <input type="text" maxlength="1024" placeholder="Ex.: Temos no P e no M!"></label>` : ''}
      <ul class="gal-grade">
        ${midias.map((m, i) => `
          <li class="gal-item">
            ${m.tipo === 'video'
              ? `<video src="${esc(m.url)}" controls preload="metadata" playsinline></video>`
              : `<img src="${esc(m.url)}" alt="${esc(`${r.descricao}, foto ${i + 1}`)}" loading="lazy">`}
            ${m.cor == null && r.cor ? '<span class="gal-todas">todas as cores</span>' : ''}
            <div class="gal-acoes">
              ${aoMandar ? `<button type="button" class="btn" data-acao="mandar" data-i="${i}">Mandar</button>` : ''}
              ${m.tipo === 'foto' && podeCopiarImagem() ? `<button type="button" class="btn btn-sec" data-acao="copiar" data-i="${i}">Copiar</button>` : ''}
              ${podeCompartilhar() ? `<button type="button" class="btn btn-sec" data-acao="compartilhar" data-i="${i}">Compartilhar</button>` : ''}
              <button type="button" class="btn-link" data-acao="baixar" data-i="${i}">Baixar</button>
              ${cuida ? `<button type="button" class="btn-link perigo" data-acao="apagar" data-i="${i}">Apagar</button>` : ''}
            </div>
          </li>`).join('') || `<li class="vazio">Esta peça ainda não tem foto${cuida ? '. Adicione abaixo.' : '. Peça a um gestor ou gerente para cadastrar.'}</li>`}
      </ul>
      <p class="nota gal-acao-msg" role="status"></p>
      ${cuida ? `
        <div class="gal-subir">
          <label class="btn btn-sec">Adicionar fotos ou vídeos
            <input type="file" class="gal-arquivos" accept="image/*,video/mp4" multiple hidden></label>
          ${r.cor ? `<label class="nota"><input type="checkbox" class="gal-todas-cores"> vale para todas as cores deste modelo</label>` : ''}
          <span class="nota">Fotos são reduzidas para até 1600 px. Vídeo: MP4 até 16 MB.</span>
        </div>` : ''}`;
  }

  async function acao(nome, m, botao) {
    const aviso = (t) => { $('.gal-acao-msg', raiz).textContent = t; };
    botao.disabled = true;
    try {
      if (nome === 'mandar') {
        aviso('Enviando…');
        await aoMandar(m, $('.gal-legenda input', raiz)?.value.trim() ?? '');
        aviso(`${m.tipo === 'video' ? 'Vídeo enviado' : 'Foto enviada'}.`);
      } else if (nome === 'copiar') {
        const png = await paraPng(await baixarBlob(m.url));
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
        aviso('Foto copiada: cole (Ctrl+V) na conversa da cliente.');
      } else if (nome === 'compartilhar') {
        const blob = await baixarBlob(m.url);
        await navigator.share({ files: [new File([blob], nomeArquivo(m), { type: m.mime })] });
        aviso('');
      } else if (nome === 'baixar') {
        const url = URL.createObjectURL(await baixarBlob(m.url));
        const a = Object.assign(document.createElement('a'), { href: url, download: nomeArquivo(m) });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      } else if (nome === 'apagar') {
        if (!confirm('Apagar este arquivo da galeria? Ele some para todas as lojas.')) return;
        await fonte.apagarMidia(m);
        midias = midias.filter((x) => x.id !== m.id);
        desenharPeca();
        return;
      }
    } catch (e) {
      if (e.name !== 'AbortError') aviso(`Não deu: ${e.message}`);
    } finally { botao.disabled = false; }
  }

  async function subir(files) {
    const todas = $('.gal-todas-cores', raiz)?.checked;
    const aviso = (t) => { $('.gal-acao-msg', raiz).textContent = t; };
    let ok = 0; const erros = [];
    for (const [i, f] of [...files].entries()) {
      aviso(`Subindo ${i + 1} de ${files.length}…`);
      try {
        const p = await prepararArquivo(f);
        await fonte.subirMidia({ produtoId: peca.produto_id, cor: todas ? null : peca.cor, ...p,
          nomeOriginal: f.name, ordem: midias.length + i + 1 });
        ok++;
      } catch (e) { erros.push(`${f.name}: ${e.message}`); }
    }
    midias = await fonte.midias(peca.produto_id, peca.cor);
    desenharPeca();
    aviso(`${ok} arquivo${ok === 1 ? '' : 's'} adicionado${ok === 1 ? '' : 's'}.${erros.length ? ` Não foram: ${erros.join('; ')}` : ''}`);
  }

  // ----- Câmera (celular com leitor de código de barras no navegador) -----
  async function abrirCamera() {
    if (!('BarcodeDetector' in window)) return;
    const caixa = $('.gal-leitor', raiz);
    const video = $('video', caixa);
    try {
      const detector = new window.BarcodeDetector();
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = stream; await video.play();
      caixa.hidden = false;
      let vivo = true;
      leitor = { parar() { vivo = false; stream.getTracks().forEach((t) => t.stop()); caixa.hidden = true; leitor = null; } };
      const olhar = async () => {
        if (!vivo) return;
        try {
          const achados = await detector.detect(video);
          if (achados[0]?.rawValue) { leitor.parar(); q.value = achados[0].rawValue; buscar(q.value); return; }
        } catch { /* quadro ainda não pronto */ }
        setTimeout(olhar, 250);
      };
      olhar();
    } catch (e) { msg(`Não deu para abrir a câmera: ${e.message}`); }
  }

  // ----- Eventos -----
  $('.gal-busca', raiz).addEventListener('submit', (ev) => { ev.preventDefault(); clearTimeout(timer); buscar(q.value); });
  q.addEventListener('input', () => {
    clearTimeout(timer);
    // Número longo é bipe (vem com Enter); texto busca sozinho depois de uma pausa.
    if (/^\d+$/.test(q.value.trim())) return;
    timer = setTimeout(() => buscar(q.value, { abrirExato: false }), 400);
  });
  if ('BarcodeDetector' in window && navigator.mediaDevices?.getUserMedia) {
    $('.gal-camera', raiz).hidden = false;
    $('.gal-camera', raiz).addEventListener('click', abrirCamera);
  }
  $('.gal-parar', raiz).addEventListener('click', () => leitor?.parar());
  raiz.addEventListener('click', async (ev) => {
    const r = ev.target.closest('.gal-resultados button[data-i]');
    if (r) { abrirPeca(resultados[Number(r.dataset.i)]); return; }
    if (ev.target.closest('.gal-voltar')) { peca = null; $('.gal-peca', raiz).hidden = true; desenharResultados(); q.focus(); return; }
    const b = ev.target.closest('.gal-acoes button[data-acao]');
    if (b) { acao(b.dataset.acao, midias[Number(b.dataset.i)], b); return; }
    if (ev.target.closest('.gal-ligar-btn')) {
      try {
        await fonte.ligarCodigo(codigoSemPeca, peca.produto_id, peca.cor);
        $('.gal-ligar', raiz).innerHTML = `<span>Pronto: a etiqueta ${esc(codigoSemPeca)} agora abre esta peça.</span>`;
        codigoSemPeca = null;
      } catch (e) { $('.gal-acao-msg', raiz).textContent = `Não deu para ligar: ${e.message}`; }
    }
  });
  raiz.addEventListener('change', (ev) => {
    if (ev.target.classList.contains('gal-arquivos') && ev.target.files.length) subir(ev.target.files);
  });

  return {
    focar() { q.focus(); q.select(); },
    fechar() { leitor?.parar(); },
  };
}

// ---------- Importação em lote (gestor e gerente) ----------
// Liga cada arquivo à peça pelo NOME: a referência no começo do nome do arquivo ou no nome da pasta;
// a cor, se vier no nome e existir na PDV para aquela referência; o número no fim dá a ordem.
// Exemplos: "54956_VERDE_1.jpg", "54956 verde 2.jpg", "54956/frente.jpg", "54956/VERDE/1.jpg".
export function montarImportacao(raiz, { fonte }) {
  let linhas = [];
  raiz.innerHTML = `
    <div class="imp">
      <p class="nota">Escolha os arquivos (ou uma pasta inteira). O sistema acha a peça pela <strong>referência</strong>
        no começo do nome do arquivo ou no nome da pasta, e a <strong>cor</strong> se ela vier no nome.
        Exemplos: <code>54956_VERDE_1.jpg</code>, <code>54956 verde 2.jpg</code>, <code>54956/frente.jpg</code>.
        Sem cor no nome, a foto vale para todas as cores do modelo.</p>
      <div class="imp-botoes">
        <label class="btn btn-sec">Escolher arquivos<input type="file" class="imp-arq" accept="image/*,video/mp4" multiple hidden></label>
        <label class="btn btn-sec">Escolher pasta<input type="file" class="imp-pasta" webkitdirectory multiple hidden></label>
        <button type="button" class="btn imp-subir" disabled>Subir</button>
      </div>
      <p class="nota imp-msg" role="status"></p>
      <div class="imp-tabela"></div>
    </div>`;
  const msg = (t) => { $('.imp-msg', raiz).textContent = t; };

  function candidatos(f) {
    const caminho = (f.webkitRelativePath || f.name).split('/');
    const base = caminho.pop().replace(/\.[^.]+$/, '');
    const pastas = caminho.reverse();          // mais perto do arquivo primeiro
    const tokens = base.split(/[_\s]+/).filter(Boolean);
    const lista = [tokens[0], base.split(/\s+-\s+/)[0], (base.match(/^\d+/) ?? [])[0], ...pastas,
      ...pastas.map((p) => p.split(/[_\s]+/)[0])].filter(Boolean);
    return { refs: [...new Set(lista.map((s) => s.trim()))], base, tokens, pastas };
  }

  async function analisar(files) {
    const midiaOk = [...files].filter((f) => f.type.startsWith('image/') || f.type === 'video/mp4' || /\.mp4$/i.test(f.name));
    if (!midiaOk.length) { msg('Nenhuma foto ou vídeo nos arquivos escolhidos.'); return; }
    msg(`Procurando as peças de ${midiaOk.length} arquivo(s)…`);
    const info = midiaOk.map((f) => ({ f, ...candidatos(f) }));
    let pecas;
    try { pecas = await fonte.pecasPorReferencia(info.flatMap((i) => i.refs)); }
    catch (e) { msg(`Não deu para procurar as peças: ${e.message}`); return; }
    const porRef = new Map(pecas.map((p) => [p.referencia, p]));
    linhas = info.map((i) => {
      const ref = i.refs.find((r) => porRef.has(r));
      const p = ref ? porRef.get(ref) : null;
      let cor = null;
      if (p) {
        const textos = [i.tokens.slice(1).join(' '), ...i.tokens.slice(1), ...i.pastas].map(semAcento).filter(Boolean);
        cor = p.cores.find((c) => textos.some((t) => t === semAcento(c) || t.startsWith(`${semAcento(c)} `))) ?? null;
      }
      const ordem = Number((i.base.match(/(\d+)\D*$/) ?? [])[1]) || 0;
      const grande = i.f.type === 'video/mp4' || /\.mp4$/i.test(i.f.name) ? i.f.size > VIDEO_MAX_BYTES : false;
      return { f: i.f, p, cor, ordem: ordem > 99 ? 0 : ordem,
        status: !p ? 'sem peça' : grande ? 'vídeo acima de 16 MB' : 'pronto' };
    });
    desenhar();
  }

  function desenhar() {
    const prontos = linhas.filter((l) => l.status === 'pronto').length;
    $('.imp-subir', raiz).disabled = !prontos;
    $('.imp-subir', raiz).textContent = `Subir ${prontos} arquivo${prontos === 1 ? '' : 's'}`;
    msg(`${prontos} de ${linhas.length} prontos para subir.${linhas.length - prontos ? ' Os outros ficam de fora (veja o motivo).' : ''}`);
    $('.imp-tabela', raiz).innerHTML = `<table class="tabela"><thead><tr><th>Arquivo</th><th>Peça</th><th>Cor</th><th>Situação</th></tr></thead><tbody>
      ${linhas.map((l) => `<tr class="${l.status === 'pronto' || l.status === 'enviado' ? '' : 'apagada'}">
        <td>${esc(l.f.webkitRelativePath || l.f.name)}</td>
        <td>${l.p ? `${esc(l.p.referencia)} · ${esc(l.p.descricao)}` : '-'}</td>
        <td>${l.p ? esc(l.cor ?? 'todas') : '-'}</td>
        <td>${esc(l.status)}</td></tr>`).join('')}</tbody></table>`;
  }

  async function subirTudo() {
    const fila = linhas.filter((l) => l.status === 'pronto');
    $('.imp-subir', raiz).disabled = true;
    let feitos = 0;
    const trabalhar = async () => {
      for (let l = fila.shift(); l; l = fila.shift()) {
        try {
          const p = await prepararArquivo(l.f);
          await fonte.subirMidia({ produtoId: l.p.id, cor: l.cor, ...p, nomeOriginal: l.f.name, ordem: l.ordem });
          l.status = 'enviado';
        } catch (e) { l.status = `erro: ${e.message}`; }
        feitos++;
        msg(`Subindo… ${feitos} de ${feitos + fila.length}`);
      }
    };
    await Promise.all([trabalhar(), trabalhar(), trabalhar()]);
    desenhar();
    const enviados = linhas.filter((l) => l.status === 'enviado').length;
    msg(`${enviados} arquivo${enviados === 1 ? '' : 's'} na galeria.`);
  }

  raiz.addEventListener('change', (ev) => {
    if (ev.target.matches('.imp-arq, .imp-pasta') && ev.target.files.length) analisar(ev.target.files);
    ev.target.value = '';
  });
  $('.imp-subir', raiz).addEventListener('click', subirTudo);
}
