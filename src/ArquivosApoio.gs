/**
 * ============================================================================
 * ARQUIVO: src/ArquivosApoio.gs (ARQUIVO COMPLETO)
 * MÓDULO: Dicionário de Dados Regulatórios — arquivos de apoio da validação
 * OBJETIVO: Arquivos de referência (ex.: balancete COSIF, cadastro, PTAX) que as regras de
 *   data quality consultam por ETIQUETA: apoio('COSIF', 'conta', Conta, 'saldo').
 *
 *   - O navegador lê o arquivo original (txt, csv, json, xml, Excel...), normaliza em
 *     { colunas, colunaPeriodo, linhas } e envia compactado (gzip) para o Drive compartilhado,
 *     pasta "_Dicionário - Arquivos de apoio" (dentro da pasta raiz das Configurações).
 *   - Catálogo na aba DD_Apoio (1º RAM do servidor, 2º planilha). Arquivos pequenos também
 *     ficam na RAM do servidor; o navegador guarda cada versão no IndexedDB.
 *   - Cada etiqueta tem uma versão vigente. Subir de novo: substituir tudo ou sobrepor só os
 *     períodos do arquivo novo (a junção é feita no navegador). A versão anterior vai para a lixeira.
 *   - Na validação, só entram as linhas cuja coluna de período casa com a data-base do XML.
 * Upload e download em partes de 5 MB (mesma sessão resumível de EnviosRegulatorios.gs).
 * ============================================================================
 */
const DD_APOIO = Object.freeze({
  SHEET: 'DD_Apoio',
  HEADERS: ['etiqueta', 'nome', 'descricao', 'formato', 'origemNome', 'colunas', 'colunaPeriodo', 'periodos', 'linhas',
    'versao', 'arquivoId', 'tamanho', 'enviadoPor', 'enviadoEm'],
  PASTA: '_Dicionário - Arquivos de apoio',
  RAM_MAX: 2 * 1024 * 1024, // até 2 MB compactados a versão também fica na RAM do servidor
  RAM_PARTE: 90000,
  PREFIXO_RAM: 'DD_APOIO_'
});

function apoioEtiquetaOk_(v) {
  const e = String(v || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,30}$/.test(e)) throw new Error('Etiqueta inválida: use letras, números e _ (ex.: COSIF, CADASTRO_PJ).');
  return e;
}

function apoioLer_() {
  let dados = CacheManager.lerEntidadePaginada(DD_APOIO.SHEET);
  if (!dados) {
    const ss = ddObterPlanilha_();
    dados = ss.getSheetByName(DD_APOIO.SHEET) ? ddLerAba_(ss, DD_APOIO.SHEET) : [];
    CacheManager.salvarEntidadePaginada(DD_APOIO.SHEET, dados, DD_CONFIG.VERSION_KEY);
  }
  return dados;
}

/** Regrava o catálogo (pequeno) pelo nome das colunas: 1º RAM, 2º planilha. Chamar com o lock. */
function apoioGravar_(lista) {
  const versao = CacheManager.salvarEntidadePaginada(DD_APOIO.SHEET, lista, DD_CONFIG.VERSION_KEY);
  const ss = ddObterPlanilha_();
  let sheet = ss.getSheetByName(DD_APOIO.SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(DD_APOIO.SHEET);
    sheet.getRange(1, 1, 1, DD_APOIO.HEADERS.length).setValues([DD_APOIO.HEADERS])
      .setFontWeight('bold').setBackground('#0f172a').setFontColor('#ffffff');
    sheet.setFrozenRows(1);
  }
  const cab = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(c => String(c).trim());
  const faltam = DD_APOIO.HEADERS.filter(c => cab.indexOf(c) === -1);
  if (faltam.length) { sheet.getRange(1, cab.length + 1, 1, faltam.length).setValues([faltam]); faltam.forEach(c => cab.push(c)); }
  const ultima = sheet.getLastRow();
  if (ultima > 1) sheet.getRange(2, 1, ultima - 1, cab.length).clearContent();
  if (lista.length) ddFormatoTexto_(sheet.getRange(2, 1, lista.length, cab.length)).setValues(lista.map(o => cab.map(c => o[c] === undefined ? '' : String(o[c]))));
  SpreadsheetApp.flush();
  return versao;
}

function apoioPasta_() {
  return envSubpasta_(envRaiz_(), DD_APOIO.PASTA);
}

/** Catálogo dos arquivos de apoio (sem os dados). Qualquer usuário do Dicionário: as regras precisam conhecer etiquetas e colunas. */
function apiDDApoioListar() {
  ddExigirAcesso_();
  return { apoios: apoioLer_(), versaoCache: CacheManager.obterVersaoAtual(DD_CONFIG.VERSION_KEY) };
}

/** Abre o upload (resumível, em partes) da versão normalizada e compactada. Somente Admin. */
function apiDDApoioIniciarUpload(info) {
  const ctx = ddExigirPerfil_(['ADMIN']);
  info = info || {};
  const etiqueta = apoioEtiquetaOk_(info.etiqueta);
  const tamanho = Math.floor(Number(info.tamanho) || 0);
  if (tamanho <= 0) throw new Error('Arquivo vazio.');
  const pasta = apoioPasta_();
  const nome = etiqueta + '_' + Utilities.formatDate(new Date(), APP_CONFIG.TIMEZONE, 'yyyyMMdd-HHmmss') + '.json.gz';
  const resp = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id', {
    method: 'post', contentType: 'application/json; charset=UTF-8', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Upload-Content-Type': 'application/gzip', 'X-Upload-Content-Length': String(tamanho) },
    payload: JSON.stringify({ name: nome, parents: [pasta.getId()] })
  });
  const sessao = resp.getHeaders().Location || resp.getHeaders().location;
  if (resp.getResponseCode() >= 300 || !sessao) throw new Error('O Drive recusou o upload (' + resp.getResponseCode() + '): ' + resp.getContentText().slice(0, 200));
  const id = Utilities.getUuid();
  CacheService.getScriptCache().put(DD_ENVIOS.CACHE_UPLOAD + id, JSON.stringify({ sessao, email: ctx.email, tamanho, tipo: 'apoio' }), 21600);
  return { idUpload: id, tamParte: DD_ENVIOS.TAM_PARTE };
}

/**
 * Registra a nova versão de uma etiqueta (o arquivo já subiu por apiDDEnviarParte). Somente Admin.
 * A versão anterior vai para a lixeira do Drive.
 */
function apiDDApoioRegistrar(dados) {
  const ctx = ddExigirPerfil_(['ADMIN']);
  dados = dados || {};
  const etiqueta = apoioEtiquetaOk_(dados.etiqueta);
  let arq;
  try { arq = DriveApp.getFileById(String(dados.arquivoId)); arq.getName(); } catch (e) { throw new Error('Arquivo enviado não encontrado no Drive.'); }
  const colunas = (Array.isArray(dados.colunas) ? dados.colunas : []).slice(0, 2000).map(c => texto_(c, 120));
  if (!colunas.length) throw new Error('O arquivo não tem colunas.');
  const colunaPeriodo = texto_(dados.colunaPeriodo, 120);
  if (colunaPeriodo && colunas.indexOf(colunaPeriodo) === -1) throw new Error('A coluna de período não existe no arquivo.');
  const periodos = (Array.isArray(dados.periodos) ? dados.periodos : []).slice(0, 5000).map(p => texto_(p, 10)).filter(p => /^\d{4}-\d{2}(-\d{2})?$/.test(p));
  return acComLock_(() => {
    const lista = apoioLer_();
    const atual = lista.find(a => a.etiqueta === etiqueta);
    const novo = {
      etiqueta, nome: texto_(dados.nome, 200) || etiqueta, descricao: texto_(dados.descricao, 1000), formato: texto_(dados.formato, 20),
      origemNome: texto_(dados.origemNome, 300), colunas: JSON.stringify(colunas), colunaPeriodo, periodos: JSON.stringify(periodos),
      linhas: String(Math.max(0, Math.floor(Number(dados.linhas) || 0))), versao: String(atual ? (Number(atual.versao) || 0) + 1 : 1),
      arquivoId: arq.getId(), tamanho: String(arq.getSize()), enviadoPor: ctx.email, enviadoEm: acAgora_()
    };
    if (atual) Object.assign(atual, novo); else lista.push(novo);
    const versaoCache = apoioGravar_(lista);
    if (atual && dados.arquivoAnteriorId && dados.arquivoAnteriorId !== novo.arquivoId) {
      try { DriveApp.getFileById(String(dados.arquivoAnteriorId)).setTrashed(true); } catch (e) { console.warn('Versão anterior não foi para a lixeira: ' + e.message); }
    }
    apoioGuardarNaRam_(novo);
    return { ok: true, apoio: novo, apoios: lista, versaoCache };
  });
}

/**
 * Troca a coluna de período de um arquivo de apoio já publicado, sem subir o arquivo de novo.
 * Os períodos são recalculados no navegador (que tem os dados) e só o catálogo muda. Somente Admin.
 */
function apiDDApoioAlterarPeriodo(etiqueta, colunaPeriodo, periodos) {
  ddExigirPerfil_(['ADMIN']);
  etiqueta = apoioEtiquetaOk_(etiqueta);
  const col = texto_(colunaPeriodo, 120);
  const pers = (Array.isArray(periodos) ? periodos : []).slice(0, 5000).map(p => texto_(p, 10)).filter(p => /^\d{4}-\d{2}(-\d{2})?$/.test(p));
  return acComLock_(() => {
    const lista = apoioLer_();
    const atual = lista.find(a => a.etiqueta === etiqueta);
    if (!atual) throw new Error('Etiqueta não encontrada: ' + etiqueta);
    let colunas = [];
    try { colunas = JSON.parse(atual.colunas || '[]'); } catch (e) { colunas = []; }
    if (col && colunas.indexOf(col) === -1) throw new Error('A coluna ' + col + ' não existe em ' + etiqueta + '.');
    atual.colunaPeriodo = col;
    atual.periodos = JSON.stringify(pers);
    return { ok: true, apoio: atual, apoios: lista, versaoCache: apoioGravar_(lista) };
  });
}

/** Exclui uma etiqueta (o arquivo vai para a lixeira do Drive). Somente Admin. */
function apiDDApoioExcluir(etiqueta) {
  ddExigirPerfil_(['ADMIN']);
  etiqueta = apoioEtiquetaOk_(etiqueta);
  return acComLock_(() => {
    const lista = apoioLer_();
    const atual = lista.find(a => a.etiqueta === etiqueta);
    if (!atual) throw new Error('Etiqueta não encontrada: ' + etiqueta);
    try { DriveApp.getFileById(atual.arquivoId).setTrashed(true); } catch (e) { console.warn(e.message); }
    const resto = lista.filter(a => a.etiqueta !== etiqueta);
    return { ok: true, apoios: resto, versaoCache: apoioGravar_(resto) };
  });
}

/* ---------- RAM do servidor: versões pequenas ficam inteiras no CacheService ---------- */

function apoioChaveRam_(a) { return DD_APOIO.PREFIXO_RAM + a.etiqueta + '_' + a.versao; }

function apoioGuardarNaRam_(a) {
  try {
    if (Number(a.tamanho) > DD_APOIO.RAM_MAX) return;
    const b64 = Utilities.base64Encode(DriveApp.getFileById(a.arquivoId).getBlob().getBytes());
    const partes = {};
    let n = 0;
    for (let i = 0; i < b64.length; i += DD_APOIO.RAM_PARTE) partes[apoioChaveRam_(a) + '_' + (n++)] = b64.slice(i, i + DD_APOIO.RAM_PARTE);
    partes[apoioChaveRam_(a) + '_n'] = String(n);
    CacheService.getScriptCache().putAll(partes, 21600);
  } catch (e) { console.warn('Arquivo de apoio fora da RAM: ' + e.message); }
}

function apoioLerDaRam_(a) {
  const cache = CacheService.getScriptCache();
  const n = Number(cache.get(apoioChaveRam_(a) + '_n') || 0);
  if (!n) return null;
  const chaves = [];
  for (let i = 0; i < n; i++) chaves.push(apoioChaveRam_(a) + '_' + i);
  const tudo = cache.getAll(chaves);
  if (chaves.some(k => tudo[k] === undefined)) return null;
  return chaves.map(k => tudo[k]).join('');
}

/**
 * Parte (até 5 MB, em base64) da versão vigente de uma etiqueta, para o navegador montar o IndexedDB.
 * Lê da RAM do servidor quando a versão está lá; se não, do Drive por faixa de bytes.
 * @return {{versao: string, total: number, base64: string, fim: number}}
 */
function apiDDApoioBaixarParte(etiqueta, inicio) {
  ddExigirAcesso_();
  etiqueta = apoioEtiquetaOk_(etiqueta);
  const a = apoioLer_().find(x => x.etiqueta === etiqueta);
  if (!a) throw new Error('Arquivo de apoio não encontrado: ' + etiqueta);
  inicio = Math.max(0, Math.floor(Number(inicio) || 0));
  const total = Number(a.tamanho) || 0;
  if (total <= DD_APOIO.RAM_MAX) {
    let b64 = apoioLerDaRam_(a);
    if (!b64) { apoioGuardarNaRam_(a); b64 = apoioLerDaRam_(a); }
    if (b64) return { versao: a.versao, total, base64: b64, fim: total };
  }
  const fim = Math.min(total, inicio + DD_ENVIOS.TAM_PARTE) - 1;
  const resp = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(a.arquivoId) + '?alt=media&supportsAllDrives=true', {
    muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), Range: 'bytes=' + inicio + '-' + fim }
  });
  if (resp.getResponseCode() >= 300) throw new Error('Não consegui ler o arquivo de apoio no Drive (' + resp.getResponseCode() + ').');
  return { versao: a.versao, total, base64: Utilities.base64Encode(resp.getContent()), fim: fim + 1 };
}
