/**
 * ============================================================================
 * ARQUIVO: src/EnviosRegulatorios.gs (ARQUIVO COMPLETO)
 * MÓDULO: Dicionário de Dados Regulatórios — aba "Envios"
 * OBJETIVO: Formalização do arquivo enviado ao regulador pelo Report Owner:
 *   - pastas no Drive compartilhado (área/subárea/CADOC/número/data-base), criadas se faltarem;
 *   - upload do arquivo e das evidências em partes (arquivos grandes, ex.: XML do 3040),
 *     ou cópia de um arquivo que já está no Drive;
 *   - registro do envio (DD_Envios) com a data-limite e se foi no prazo.
 * Prazos e ciclos: bloco DD_COMUM de Dicionario.html (copiado para o backend pelo build.js).
 * Gravação no padrão do Hub: 1º RAM do servidor, 2º planilha.
 * ============================================================================
 */
const DD_ENVIOS = Object.freeze({
  SHEET: 'DD_Envios',
  HEADERS: ['id', 'codReporte', 'dataBase', 'enviadoEm', 'registradoEm', 'registradoPor', 'prazoLimite', 'noPrazo', 'diasAtraso',
    'retificacao', 'observacao', 'pastaId', 'pastaUrl', 'arquivos'],
  PASTA_EVIDENCIAS: 'Evidências',
  TAM_PARTE: 5 * 1024 * 1024, // múltiplo de 256 KB, exigido pelo upload resumível do Drive
  MAX_ARQUIVOS: 20,
  CACHE_UPLOAD: 'DD_UPL_'
});

/* ============================== TABELA ============================== */

function envLer_() {
  let dados = CacheManager.lerEntidadePaginada(DD_ENVIOS.SHEET);
  if (!dados) {
    const ss = ddObterPlanilha_();
    dados = ss.getSheetByName(DD_ENVIOS.SHEET) ? ddLerAba_(ss, DD_ENVIOS.SHEET) : [];
    CacheManager.salvarEntidadePaginada(DD_ENVIOS.SHEET, dados, DD_CONFIG.VERSION_KEY);
  }
  return dados;
}

function envObterAba_(ss) {
  let sheet = ss.getSheetByName(DD_ENVIOS.SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(DD_ENVIOS.SHEET);
    sheet.getRange(1, 1, 1, DD_ENVIOS.HEADERS.length).setValues([DD_ENVIOS.HEADERS])
      .setFontWeight('bold').setBackground('#0f172a').setFontColor('#ffffff');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/** Envios dos regulatórios que o usuário vê. */
function envListarVisiveis_(ctx, visiveis) {
  return envLer_().filter(e => ctx.perfil === 'ADMIN' || visiveis[String(e.codReporte)]);
}

/* ============================== PASTAS NO DRIVE ============================== */

function envNormNome_(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
}

/** Subpasta com o nome indicado (sem diferenciar acento e maiúsculas); cria se não existir. */
function envSubpasta_(pai, nome) {
  const alvo = envNormNome_(nome);
  const it = pai.getFolders();
  while (it.hasNext()) {
    const f = it.next();
    if (envNormNome_(f.getName()) === alvo) return f;
  }
  return pai.createFolder(nome);
}

function envRaiz_() {
  const id = acConfig_().driveRaizId;
  try { return DriveApp.getFolderById(id); } catch (e) { throw new Error('Pasta raiz do Drive inacessível (' + id + '). Confira em Configurações › Geral: ' + e.message); }
}

/** Pasta do regulatório (ex.: Riscos/CADOC/3040), criando o que faltar. */
function envPastaReg_(reg) {
  let pasta = envRaiz_();
  ddcPastaReg(reg).split('/').forEach(seg => { pasta = envSubpasta_(pasta, seg); });
  return pasta;
}

/** Pasta de um envio: <pasta do report>/<data-base>, e dentro dela a subpasta de evidências. */
function envPastaEnvio_(reg, dataBase, tipo) {
  const pasta = envSubpasta_(envPastaReg_(reg), dataBase);
  return tipo === 'evidencia' ? envSubpasta_(pasta, DD_ENVIOS.PASTA_EVIDENCIAS) : pasta;
}

/**
 * Verifica e cria a pasta de todos os regulatórios no Drive. Somente Admin.
 * @return {{ok: boolean, total: number, criadas: number, erros: Array<string>}}
 */
function apiDDAdminGarantirPastas() {
  ddExigirPerfil_(['ADMIN']);
  const raiz = envRaiz_();
  const cache = {};
  let criadas = 0;
  const erros = [];
  const regs = ddLerComCache_(DD_CONFIG.SHEETS.REGS);
  regs.forEach(r => {
    try {
      let pasta = raiz, caminho = '';
      ddcPastaReg(r).split('/').forEach(seg => {
        caminho += '/' + seg;
        if (!cache[caminho]) {
          const alvo = envNormNome_(seg);
          let achou = null;
          const it = pasta.getFolders();
          while (it.hasNext() && !achou) { const f = it.next(); if (envNormNome_(f.getName()) === alvo) achou = f; }
          if (!achou) { achou = pasta.createFolder(seg); criadas++; }
          cache[caminho] = achou;
        }
        pasta = cache[caminho];
      });
    } catch (e) { erros.push(r.cod + ': ' + e.message); }
  });
  return { ok: !erros.length, total: regs.length, criadas, erros: erros.slice(0, 20) };
}

/* ============================== ARQUIVOS ============================== */

function envRegComEnvio_(ctx, cod) {
  const reg = ddLerComCache_(DD_CONFIG.SHEETS.REGS).find(r => String(r.cod) === String(cod));
  if (!reg) throw new Error('Regulatório não encontrado: ' + cod);
  if (ddPapelNoReg_(ctx, reg) !== 'ENVIO') throw new Error('ACESSO NEGADO: registrar envio do ' + cod + ' exige o papel Envio (Report Owner).');
  return reg;
}

function envDataBaseOk_(db) {
  const s = String(db || '');
  if (!/^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/.test(s)) throw new Error('Data-base inválida: ' + s);
  return s;
}

function envInfoArquivo_(f, tipo) {
  return { id: f.getId(), nome: f.getName(), url: f.getUrl(), tamanho: f.getSize(), tipo };
}

/**
 * Abre um upload resumível no Drive, direto na pasta do envio. O endereço da sessão fica só no
 * servidor (CacheService), ligado a quem abriu; o navegador recebe apenas um identificador.
 * @param {{cod, dataBase, tipo: 'arquivo'|'evidencia', nome, tamanho, mime}} info
 */
function apiDDIniciarUpload(info) {
  const ctx = ddExigirAcesso_();
  ddExigirAba_(ctx, 'envios');
  info = info || {};
  const reg = envRegComEnvio_(ctx, info.cod);
  const dataBase = envDataBaseOk_(info.dataBase);
  const tipo = info.tipo === 'evidencia' ? 'evidencia' : 'arquivo';
  const nome = texto_(info.nome, 200).replace(/[\\/:*?"<>|]/g, '_');
  const tamanho = Math.floor(Number(info.tamanho) || 0);
  if (!nome || tamanho <= 0) throw new Error('Arquivo vazio ou sem nome.');
  if (tamanho > 5 * 1024 * 1024 * 1024) throw new Error('Arquivo acima de 5 GB.');
  const mime = texto_(info.mime, 100) || 'application/octet-stream';
  const pasta = envPastaEnvio_(reg, dataBase, tipo);
  const resp = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id', {
    method: 'post', contentType: 'application/json; charset=UTF-8', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(tamanho) },
    payload: JSON.stringify({ name: nome, parents: [pasta.getId()] })
  });
  const sessao = resp.getHeaders().Location || resp.getHeaders().location;
  if (resp.getResponseCode() >= 300 || !sessao) throw new Error('O Drive recusou o upload (' + resp.getResponseCode() + '): ' + resp.getContentText().slice(0, 200));
  const id = Utilities.getUuid();
  CacheService.getScriptCache().put(DD_ENVIOS.CACHE_UPLOAD + id, JSON.stringify({ sessao, email: ctx.email, tamanho, tipo, cod: reg.cod, dataBase }), 21600);
  return { idUpload: id, tamParte: DD_ENVIOS.TAM_PARTE, pastaUrl: pasta.getUrl() };
}

/**
 * Envia uma parte do arquivo (base64). As partes vão em ordem, com tamanho múltiplo de 256 KB (menos a última).
 * @return {{recebido: number, concluido: boolean, arquivo?: Object}}
 */
function apiDDEnviarParte(idUpload, inicio, base64) {
  const ctx = ddExigirAcesso_();
  const cache = CacheService.getScriptCache();
  const bruto = cache.get(DD_ENVIOS.CACHE_UPLOAD + String(idUpload));
  if (!bruto) throw new Error('Upload expirado. Selecione o arquivo de novo.');
  const up = JSON.parse(bruto);
  if (up.email !== ctx.email) throw new Error('Este upload pertence a outro usuário.');
  const bytes = Utilities.base64Decode(String(base64 || ''));
  inicio = Math.floor(Number(inicio) || 0);
  if (!bytes.length) throw new Error('Parte vazia.');
  const fim = inicio + bytes.length - 1;
  if (fim >= up.tamanho) throw new Error('Parte além do tamanho do arquivo.');
  const resp = UrlFetchApp.fetch(up.sessao, {
    method: 'put', contentType: 'application/octet-stream', payload: bytes, muteHttpExceptions: true,
    headers: { 'Content-Range': 'bytes ' + inicio + '-' + fim + '/' + up.tamanho }
  });
  const cod = resp.getResponseCode();
  if (cod === 308) return { recebido: fim + 1, concluido: false };
  if (cod === 200 || cod === 201) {
    cache.remove(DD_ENVIOS.CACHE_UPLOAD + String(idUpload));
    const idArq = JSON.parse(resp.getContentText()).id;
    return { recebido: up.tamanho, concluido: true, arquivo: envInfoArquivo_(DriveApp.getFileById(idArq), up.tipo) };
  }
  throw new Error('Falha ao enviar a parte (' + cod + '): ' + resp.getContentText().slice(0, 200));
}

/** Copia para a pasta do envio um arquivo que já está no Drive (link ou ID). */
function apiDDCopiarArquivoDrive(info) {
  const ctx = ddExigirAcesso_();
  ddExigirAba_(ctx, 'envios');
  info = info || {};
  const reg = envRegComEnvio_(ctx, info.cod);
  const dataBase = envDataBaseOk_(info.dataBase);
  const tipo = info.tipo === 'evidencia' ? 'evidencia' : 'arquivo';
  const link = String(info.link || '').trim();
  const m = /\/d\/([-\w]{15,})/.exec(link) || /[?&]id=([-\w]{15,})/.exec(link) || /^([-\w]{15,})$/.exec(link);
  if (!m) throw new Error('Link do Drive inválido.');
  let orig;
  try { orig = DriveApp.getFileById(m[1]); orig.getName(); } catch (e) { throw new Error('Não consegui abrir o arquivo com a conta do app. Compartilhe-o com o app ou faça o upload do computador.'); }
  const copia = orig.makeCopy(orig.getName(), envPastaEnvio_(reg, dataBase, tipo));
  return { arquivo: envInfoArquivo_(copia, tipo) };
}

/* ============================== REGISTRO ============================== */

/**
 * Registra o envio de uma data-base com o arquivo enviado e as evidências já salvos na pasta.
 * Calcula a data-limite e se foi no prazo. Data-base já enviada: só como retificação.
 * @param {{cod, dataBase, enviadoEm: 'AAAA-MM-DD HH:mm', observacao, retificacao: boolean, arquivos: Array<{id, tipo}>}} dados
 */
function apiDDRegistrarEnvio(dados) {
  const ctx = ddExigirAcesso_();
  ddExigirAba_(ctx, 'envios');
  dados = dados || {};
  const reg = envRegComEnvio_(ctx, dados.cod);
  const dataBase = envDataBaseOk_(dados.dataBase);
  const agora = acAgora_();
  const enviadoEm = String(dados.enviadoEm || '').replace('T', ' ').slice(0, 16);
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(enviadoEm)) throw new Error('Informe a data e a hora do envio ao regulador.');
  if (enviadoEm > agora.slice(0, 16)) throw new Error('A data do envio não pode estar no futuro.');
  if (enviadoEm.slice(0, 10) < ddcFimPeriodo(dataBase)) throw new Error('A data do envio é anterior ao fim do período da data-base.');
  const ids = (Array.isArray(dados.arquivos) ? dados.arquivos : []).slice(0, DD_ENVIOS.MAX_ARQUIVOS);
  const arquivos = ids.map(a => {
    let f;
    try { f = DriveApp.getFileById(String(a.id)); } catch (e) { throw new Error('Arquivo não encontrado no Drive: ' + a.id); }
    return envInfoArquivo_(f, a.tipo === 'evidencia' ? 'evidencia' : 'arquivo');
  });
  if (!arquivos.some(a => a.tipo === 'arquivo')) throw new Error('Anexe o arquivo enviado ao regulador.');
  if (!arquivos.some(a => a.tipo === 'evidencia')) throw new Error('Anexe pelo menos uma evidência do envio.');
  const prazo = ddcPrazoDataBase(reg, dataBase);
  const dia = enviadoEm.slice(0, 10);
  const noPrazo = !prazo || dia <= prazo;
  const pasta = envPastaEnvio_(reg, dataBase, 'arquivo');

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const lista = envLer_();
    const anteriores = lista.filter(e => String(e.codReporte) === String(reg.cod) && e.dataBase === dataBase);
    if (anteriores.length && dados.retificacao !== true) throw new Error('Já existe envio para a data-base ' + dataBase + '. Registre como retificação.');
    const envio = {
      id: 'ENV-' + Utilities.formatDate(new Date(), APP_CONFIG.TIMEZONE, 'yyyyMMdd-HHmmss') + '-' + Math.floor(100 + Math.random() * 900),
      codReporte: String(reg.cod), dataBase, enviadoEm, registradoEm: agora, registradoPor: ctx.email,
      prazoLimite: prazo, noPrazo: noPrazo ? 'Sim' : 'Não', diasAtraso: String(noPrazo || !prazo ? 0 : ddcDiasUteisEntre(prazo, dia)),
      retificacao: anteriores.length ? 'Sim' : 'Não', observacao: texto_(dados.observacao, 1000),
      pastaId: pasta.getId(), pastaUrl: pasta.getUrl(), arquivos: JSON.stringify(arquivos)
    };
    // PASSO 1: Cache de Memória do Servidor (RAM)
    lista.push(envio);
    const versao = CacheManager.salvarEntidadePaginada(DD_ENVIOS.SHEET, lista, DD_CONFIG.VERSION_KEY);
    // PASSO 2: Planilha Google (Persistência Física)
    const sheet = envObterAba_(ddObterPlanilha_());
    const cab = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
    ddFormatoTexto_(sheet.getRange(sheet.getLastRow() + 1, 1, 1, cab.length)).setValues([cab.map(c => envio[c] === undefined ? '' : String(envio[c]))]);
    SpreadsheetApp.flush();
    return { ok: true, envio, versaoCache: versao };
  } finally {
    lock.releaseLock();
  }
}
