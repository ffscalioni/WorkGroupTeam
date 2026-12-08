/**
 * ============================================================================
 * ARQUIVO: src/Main.gs (ARQUIVO COMPLETO)
 * OBJETIVO: Ponto de entrada do Web App (doGet), helper include() e menu
 *           administrativo na Planilha Google.
 * ============================================================================
 */

function doGet(e) {
  // Acesso aos dois módulos: página de escolha. A um só: entra direto nele.
  // A nenhum (ou ao módulo pedido em ?modulo=): formulário de solicitação de acesso.
  const modulo = e && e.parameter ? String(e.parameter.modulo || '') : '';
  const destino = acRotear_(modulo);
  if (destino === 'solicitar') return acPaginaSolicitacao_(modulo);
  if (destino === 'portal') return ddPaginaPortal_();
  if (destino === 'dicionario') {
    return HtmlService.createHtmlOutputFromFile('Dicionario')
      .setTitle('Dicionário de Dados Regulatórios')
      .setFaviconUrl(APP_CONFIG.FAVICON_URL)
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }

  SheetRepo.inicializarBancoSeNecessario();
  const pagina = HtmlService.createTemplateFromFile('AppShell');
  pagina.urlPortal = ScriptApp.getService().getUrl(); // botão de voltar ao menu de módulos
  return pagina
    .evaluate()
    .setTitle(APP_CONFIG.APP_NAME)
    .setFaviconUrl(APP_CONFIG.FAVICON_URL)
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

function onOpen() {
  try {
    const ui = SpreadsheetApp.getUi();
    ui.createMenu('🚀 Hub Multi-Times')
      .addItem('⏰ Ativar Agendamento de Cache (A cada 5 min)', 'agendarCacheServidor5Minutos')
      .addItem('🔄 Sincronizar Planilha ➔ Cache RAM Agora', 'rotinaAgendadaAquecerCache')
      .addItem('✨ Gerar Resumo =AI() Gemini na Planilha', 'apiInserirFormulaGeminiPlanilha')
      .addToUi();
  } catch (e) {}
}