"""Monta o pacote do painel para a Cloudflare Pages (publicar/painel.zip).

Leva só as páginas e o config.js, que tem apenas o endereço do Supabase e a chave PÚBLICA.
Recusa se achar algo com cara de chave secreta. Uso: python publicar/empacotar.py
"""
import re
import sys
import zipfile
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
PAINEL = RAIZ / 'painel'
SAIDA = RAIZ / 'publicar' / 'painel.zip'
FORA = {'config.example.js'}
SECRETO = re.compile(r'sb_secret_|sk-ant-|eyJ[\w-]{20,}\.|EAA[A-Za-z0-9]{30,}')
# Sem indexação, sem abrir dentro de outro site, câmera só no próprio painel, sem cache velho.
CABECALHOS = """/*
  X-Robots-Tag: noindex, nofollow
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(self), microphone=(), geolocation=()
  Cache-Control: no-cache
# A janela da Meta confere de qual site veio o pedido: aqui vai só o domínio, sem o caminho.
/conectar
  ! Referrer-Policy
  Referrer-Policy: strict-origin-when-cross-origin
"""

arquivos = sorted(p for p in PAINEL.iterdir()
                  if p.suffix in {'.html', '.js', '.css'} and p.name not in FORA)
if not (PAINEL / 'config.js').exists():
    sys.exit('Falta painel/config.js: sem ele o painel abriria com dados fictícios.')
for p in arquivos:
    if SECRETO.search(p.read_text(encoding='utf-8', errors='replace')):
        sys.exit(f'{p.name} parece ter uma chave secreta. Nada foi empacotado.')
with zipfile.ZipFile(SAIDA, 'w', zipfile.ZIP_DEFLATED) as z:
    for p in arquivos:
        z.write(p, p.name)
    z.writestr('_headers', CABECALHOS)
print(f'{SAIDA}: {len(arquivos) + 1} arquivos, {SAIDA.stat().st_size // 1024} KB')
