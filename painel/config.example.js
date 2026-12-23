// Copie para config.js e preencha. A chave "publishable" (ou anon) é pública por
// natureza: quem protege os dados são as políticas do banco. NUNCA use aqui a
// chave service_role / secret.
// Sem config.js o painel abre no modo demonstração, com dados fictícios.
export default {
  url: 'https://SEU-PROJETO.supabase.co',
  chavePublica: 'sb_publishable_...',
  // Opcional, só para a tela Conectar (públicos): app e configuração de login na Meta.
  metaAppId: '',
  metaConfigId: '',
};
