/**
 * ============================================================================
 * ARQUIVO: src/ValidacaoArquivo.gs (ARQUIVO COMPLETO)
 * MÓDULO: Dicionário de Dados Regulatórios — aba "🧪 Validar arquivo"
 * OBJETIVO: Backend da validação de arquivos regulatórios (ex.: CADOC 3040).
 *
 *   - O XML é lido e validado SÓ NO NAVEGADOR (em partes): o arquivo nunca
 *     sobe para o servidor. Aqui chegam apenas as regras e o resumo do resultado.
 *   - Regras executáveis: coluna regraExec de DD_Quality_Checks (JSON). Versão 2: expressões
 *     (escopo, filtro, teste/unico/grupo) avaliadas no navegador por um interpretador próprio, sem eval.
 *     A versão 1 (tipo/elemento/atributo) continua aceita.
 *   - Só os data quality checks de campos CDE entram na validação.
 *   - Cada validação registrada gera um PDF no Drive, na pasta
 *     "DD - Validações de Arquivos Regulatórios", e uma linha na aba DD_Validacoes
 *     da planilha do Dicionário.
 *
 * Mesmo padrão de gravação do restante do Dicionário:
 *   1º Cache de Memória do Servidor (CacheService)  2º Planilha Google (Sheets)
 * e mesma chave de versão de cache (DD_CONFIG.VERSION_KEY).
 * ============================================================================
 */
const VAL_CONFIG = Object.freeze({
  SHEET: 'DD_Validacoes',
  PASTA_NOME: 'DD - Validações de Arquivos Regulatórios',
  PROP_PASTA: 'DD_VAL_PASTA_ID',
  HEADERS: ['id', 'dataHora', 'usuario', 'codReporte', 'arquivo', 'tamanhoBytes', 'dtBase', 'totalRegistros',
    'regrasExecutadas', 'regrasComErro', 'regrasNaoExecutadas', 'totalOcorrencias', 'status', 'pdfUrl', 'pdfId',
    // resultadoId: arquivo no Drive com o resultado completo (JSON compactado) para reabrir a validação na tela
    'resultadoId'],
  // Resultado completo na RAM do servidor (CacheService, em partes de 90 KB) por 6 horas
  RAM_PREFIXO: 'DD_VALRES_',
  RAM_PARTE: 90000,
  RAM_MAX_PARTES: 30,
  // Tipos de regra executável da versão 1 (o motor fica em Dicionario.html)
  TIPOS: Object.freeze(['obrigatorio', 'dominio', 'regex', 'data', 'numero', 'tamanho', 'digitos', 'unico', 'manual']),
  STATUS: Object.freeze(['OK', 'FALHA', 'ALERTA', 'N/A', 'ERRO', 'NÃO EXECUTADA']),
  MAX_VERIFICACOES: 600,
  MAX_CATALOGO: 1500,
  MAX_EXEMPLOS: 10,
  // Issues de data quality: um por verificação com falha em cada validação registrada
  ISSUES: 'DD_Issues',
  ISSUES_HEADERS: ['id', 'idValidacao', 'dataAnalise', 'analisadoPor', 'codReporte', 'arquivo', 'dtBase', 'dqs', 'criterio', 'entidade',
    'campo', 'atributo', 'dimensao', 'prioridade', 'statusDq', 'avaliados', 'falhas', 'exemplos', 'status',
    'justificativa', 'acao', 'tratadoPor', 'tratadoEm', 'atualizadoPor', 'atualizadoEm', 'pdfUrl'],
  STATUS_COM_ISSUE: Object.freeze(['FALHA', 'ALERTA', 'ERRO'])
});

/* ============================ REGRAS EXECUTÁVEIS ============================ */

/**
 * Valida e normaliza uma regra executável: objeto ou lista (até 10 partes), versão 1 (tipo/elemento/atributo)
 * ou versão 2 (expressões). As expressões só são interpretadas no navegador; aqui valida forma e tamanho.
 * Retorna o JSON normalizado (texto) ou '' para limpar a regra.
 */
function valNormalizarRegra_(regra) {
  if (regra === '' || regra === null || regra === undefined) return '';
  if (typeof regra === 'string') {
    try { regra = JSON.parse(regra); } catch (e) { throw new Error('Regra executável não é um JSON válido.'); }
  }
  const lista = Array.isArray(regra) ? regra : [regra];
  if (!lista.length || lista.length > 10) throw new Error('A regra deve ter de 1 a 10 partes.');
  const nomeOk = v => /^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(String(v || ''));
  const expr = (v, campo) => {
    const s = String(v);
    if (s.length > 1000) throw new Error('Expressão muito longa em ' + campo + ' (máx. 1000 caracteres).');
    return s;
  };
  const limpa = lista.map(r => {
    if (!r || typeof r !== 'object') throw new Error('Regra executável inválida.');
    if (r.manual === true || r.tipo === 'manual') {
      return Number(r.v) === 2 ? { v: 2, manual: true, categoria: texto_(r.categoria || 'Sem regra definida', 60), motivo: texto_(r.motivo, 300) }
        : { tipo: 'manual', motivo: texto_(r.motivo, 300) };
    }
    if (Number(r.v) === 2) {
      const o = { v: 2 };
      // "esperado" que começa com = é uma expressão (até 1000 caracteres, como teste/filtro): truncar quebrava a regra gravada
      ['nome', 'entidade', 'esperado', 'nota'].forEach(k => {
        if (r[k] === undefined || r[k] === '') return;
        o[k] = k === 'esperado' && String(r[k]).charAt(0) === '=' ? expr(r[k], k) : texto_(r[k], k === 'nota' ? 400 : 300);
      });
      o.escopo = r.escopo === undefined || r.escopo === '' ? '*' : String(r.escopo);
      if (o.escopo !== '*' && !nomeOk(o.escopo)) throw new Error('Escopo inválido na regra: ' + o.escopo);
      if (r.atributo !== undefined && r.atributo !== '') {
        if (!nomeOk(r.atributo)) throw new Error('Atributo do XML inválido na regra.');
        o.atributo = String(r.atributo);
      }
      if (o.escopo === '*' && !o.atributo) throw new Error('Com escopo "*" informe o atributo.');
      ['filtro', 'teste', 'unico', 'chave', 'encontrado'].forEach(k => { if (r[k] !== undefined && r[k] !== '') o[k] = expr(r[k], k); });
      if (r.grupo) {
        if (!r.grupo.por || !r.grupo.conta) throw new Error('O grupo precisa de "por" e "conta".');
        o.grupo = { por: expr(r.grupo.por, 'grupo.por'), conta: expr(r.grupo.conta, 'grupo.conta') };
      }
      if (!o.teste && !o.unico) throw new Error('Informe "teste" ou "unico" na regra.');
      if (o.unico && valEhCondicao_(o.unico)) throw new Error('"unico" deve ser o valor que não pode repetir (ex.: IPOC), não uma condição. Para condições use "teste".');
      return o;
    }
    const tipo = String(r.tipo || '');
    if (VAL_CONFIG.TIPOS.indexOf(tipo) === -1) throw new Error('Tipo de regra desconhecido: ' + tipo);
    if (r.elemento !== undefined && r.elemento !== '' && !nomeOk(r.elemento)) throw new Error('Elemento do XML inválido na regra.');
    if (!nomeOk(r.atributo)) throw new Error('Atributo do XML inválido na regra.');
    const o = { tipo, elemento: String(r.elemento || ''), atributo: String(r.atributo) };
    if (r.obrigatorio === true) o.obrigatorio = true;
    if (r.lista === true) o.lista = true;
    if (tipo === 'dominio' || tipo === 'digitos') {
      if (!Array.isArray(r.valores) || !r.valores.length || r.valores.length > 300) throw new Error('Informe os valores da regra ' + tipo + '.');
      o.valores = r.valores.map(v => texto_(v, 40));
      if (tipo === 'digitos' && o.valores.some(v => !/^\d{1,3}$/.test(v))) throw new Error('Quantidade de dígitos inválida.');
    }
    if (tipo === 'regex') {
      o.padrao = texto_(r.padrao, 300);
      try { new RegExp(o.padrao); } catch (e) { throw new Error('Expressão regular inválida: ' + o.padrao); }
    }
    if (tipo === 'data') o.formato = enum_(r.formato, ['AAAA-MM-DD', 'AAAA-MM'], 'AAAA-MM-DD');
    ['min', 'max', 'decimaisMin', 'decimaisMax'].forEach(k => {
      if (r[k] === undefined || r[k] === null || r[k] === '') return;
      const n = Number(r[k]);
      if (!isFinite(n)) throw new Error('Valor numérico inválido em ' + k + '.');
      o[k] = n;
    });
    if (r.quando) {
      if (!nomeOk(String(r.quando.atributo || '').replace(/^[A-Za-z0-9_]+\./, ''))) throw new Error('Condição "quando" inválida.');
      o.quando = { atributo: texto_(r.quando.atributo, 80) };
      if (Array.isArray(r.quando.valores)) o.quando.valores = r.quando.valores.map(v => texto_(v, 40));
    }
    return o;
  });
  const json = JSON.stringify(limpa.length === 1 ? limpa[0] : limpa);
  if (json.length > 6000) throw new Error('Regra executável muito longa (máx. 6000 caracteres).');
  return json;
}

/** Expressão de verdadeiro/falso (comparação, &&, ||, ! ou função de teste): não serve como "unico" (mesma regra da tela). */
function valEhCondicao_(x) {
  const t = String(x || '').replace(/'(?:[^'\\]|\\.)*'/g, "''").trim();
  return /==|!=|<=|>=|&&|\|\||[<>]|^!|^(preenchido|vazio|regex|contem|data|cpf|cnpj|inicia|termina|todosEm|algum|existeApoio)\s*\(/.test(t);
}

/**
 * Grava a coluna regraExec de vários checks de uma vez, em ordem estrita:
 * 1º RAM do servidor, 2º planilha (só a coluna regraExec das linhas alteradas).
 */
function valGravarRegras_(itens) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const s = DD_CONFIG.SHEETS;
    const ss = ddInicializar_();
    const novos = {};
    itens.forEach(it => { novos[String(it.id)] = it.regraExec; });

    // PASSO 1: Cache de Memória do Servidor (RAM)
    const lista = ddLerComCache_(s.CHECKS);
    const achados = {};
    lista.forEach(k => {
      if (novos[String(k.id)] === undefined) return;
      k.regraExec = novos[String(k.id)];
      achados[String(k.id)] = true;
    });
    const faltando = Object.keys(novos).filter(id => !achados[id]);
    if (faltando.length) throw new Error('Data quality check não encontrado: ' + faltando.slice(0, 5).join(', '));
    const versao = CacheManager.salvarEntidadePaginada(s.CHECKS, lista, DD_CONFIG.VERSION_KEY);

    // PASSO 2: Planilha Google (Persistência Física)
    const sheet = ss.getSheetByName(s.CHECKS);
    const valores = sheet.getDataRange().getValues();
    const cab = valores[0].map(String);
    const iId = cab.indexOf('id'), iRegra = cab.indexOf('regraExec');
    if (iRegra === -1) throw new Error('A aba ' + s.CHECKS + ' está sem a coluna regraExec.');
    const coluna = valores.slice(1).map(l => [novos[String(l[iId])] !== undefined ? novos[String(l[iId])] : l[iRegra]]);
    if (coluna.length) ddFormatoTexto_(sheet.getRange(2, iRegra + 1, coluna.length, 1)).setValues(coluna);
    SpreadsheetApp.flush();
    return { ok: true, versaoCache: versao, gravadas: itens.length };
  } finally {
    lock.releaseLock();
  }
}

/** Salva (ou limpa, com regraExec vazio) a regra executável de um data quality check. Somente Gestor ou Admin. */
function apiDDSalvarRegraCheck(idCheck, regraExec) {
  const ctx = ddExigirPerfil_(['ADMIN', 'GESTOR']);
  const id = String(idCheck || '');
  if (!/^DQ-[A-Za-z0-9-]{1,20}$/.test(id)) throw new Error('Identificador do check inválido.');
  ddExigirRegDoItem_(ctx, DD_CONFIG.SHEETS.CHECKS, id);
  return valGravarRegras_([{ id, regraExec: valNormalizarRegra_(regraExec) }]);
}

/**
 * Salva de uma vez as regras geradas (Gemini Nano ou automáticas) para vários checks.
 * @param {Array<{id: string, regraExec: (string|Object)}>} lista
 */
function apiDDSalvarRegrasEmLote(lista) {
  const ctx = ddExigirPerfil_(['ADMIN', 'GESTOR']);
  if (!Array.isArray(lista) || !lista.length) throw new Error('Nenhuma regra para salvar.');
  if (lista.length > 1000) throw new Error('Máximo de 1000 regras por envio.');
  const itens = lista.map(it => {
    const id = String((it || {}).id || '');
    if (!/^DQ-[A-Za-z0-9-]{1,20}$/.test(id)) throw new Error('Identificador do check inválido: ' + id);
    ddExigirRegDoItem_(ctx, DD_CONFIG.SHEETS.CHECKS, id);
    return { id, regraExec: valNormalizarRegra_(it.regraExec) };
  });
  return valGravarRegras_(itens);
}

/* ========================== HISTÓRICO DE VALIDAÇÕES ========================== */

function valObterAba_(ss, nome, cabecalho) {
  nome = nome || VAL_CONFIG.SHEET;
  cabecalho = cabecalho || VAL_CONFIG.HEADERS;
  let sheet = ss.getSheetByName(nome);
  if (!sheet) {
    sheet = ss.insertSheet(nome);
    sheet.getRange(1, 1, 1, cabecalho.length).setValues([cabecalho])
      .setFontWeight('bold').setBackground('#0f172a').setFontColor('#ffffff');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/**
 * Recarrega na RAM o histórico de validações e os issues de data quality.
 * Chamado por ddAquecerCache_ (agendamento) e pelo onEdit do Dicionário.
 */
function valAquecerCache_(ss) {
  let versao = 0;
  [VAL_CONFIG.SHEET, VAL_CONFIG.ISSUES].forEach(nome => {
    if (ss.getSheetByName(nome)) versao = CacheManager.salvarEntidadePaginada(nome, ddLerAba_(ss, nome), DD_CONFIG.VERSION_KEY);
  });
  return versao;
}

function valLerComCache_(nome) {
  nome = nome || VAL_CONFIG.SHEET;
  let dados = CacheManager.lerEntidadePaginada(nome);
  if (!dados) {
    dados = ddLerAba_(ddObterPlanilha_(), nome);
    CacheManager.salvarEntidadePaginada(nome, dados, DD_CONFIG.VERSION_KEY);
  }
  return dados;
}

/** Histórico das validações registradas (mais recentes primeiro). Qualquer membro cadastrado. */
function apiDDListarValidacoes() {
  const ctx = ddExigirAcesso_(), papeis = ddCodsVisiveis_(ctx);
  ddExigirAba_(ctx, 'validar');
  const lista = valLerComCache_().filter(x => !!papeis[String(x.codReporte)]).slice().sort((a, b) => String(b.dataHora).localeCompare(String(a.dataHora)));
  return { validacoes: lista, versaoCache: CacheManager.obterVersaoAtual(DD_CONFIG.VERSION_KEY) };
}

/* ============================ REGISTRO + PDF ============================ */

/**
 * Mascara CPF (11), CNPJ (14), radical de CNPJ (8) e sequências longas de dígitos (ex.: dentro do IPOC)
 * antes de gravar ou imprimir. Mesma regra de mascarar() em Dicionario.html.
 */
function valMascarar_(v) {
  return String(v === undefined || v === null ? '' : v)
    .replace(/\d{2,3}\.\d{3}\.\d{3}[\/-]\d{2,4}(-\d{2})?/g, m => m.slice(0, 3) + m.slice(3, -2).replace(/\d/g, '*') + m.slice(-2))
    .replace(/\d+/g, m => (m.length === 8 || m.length === 11 || m.length === 14 || m.length >= 15) ? m.slice(0, 3) + '*'.repeat(m.length - 5) + m.slice(-2) : m);
}

function valEscHtml_(v) {
  return String(v === undefined || v === null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function valObterPasta_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty(VAL_CONFIG.PROP_PASTA);
  if (id) {
    try {
      const pasta = DriveApp.getFolderById(id);
      if (!pasta.isTrashed()) return pasta;
    } catch (e) { console.warn('Recriando a pasta de validações...'); }
  }
  const existentes = DriveApp.getFoldersByName(VAL_CONFIG.PASTA_NOME);
  const pasta = existentes.hasNext() ? existentes.next() : DriveApp.createFolder(VAL_CONFIG.PASTA_NOME);
  props.setProperty(VAL_CONFIG.PROP_PASTA, pasta.getId());
  return pasta;
}

/** Normaliza o resumo vindo do navegador: limita tamanhos e volta a mascarar os exemplos. */
function valNormalizarResumo_(r) {
  r = r || {};
  const num = v => Math.max(0, Math.floor(Number(v) || 0));
  const st = v => VAL_CONFIG.STATUS.indexOf(String(v)) > -1 ? String(v) : 'ERRO';
  const verificacoes = (Array.isArray(r.verificacoes) ? r.verificacoes : []).slice(0, VAL_CONFIG.MAX_VERIFICACOES).map(x => ({
    ids: (Array.isArray(x.ids) ? x.ids : []).slice(0, 20).map(i => texto_(i, 30)), nome: texto_(x.nome, 300), entidade: texto_(x.entidade, 60),
    fonte: texto_(x.fonte, 30), campo: texto_(x.campo, 200), atributo: texto_(x.atributo, 80), tipo: texto_(x.tipo, 60),
    prioridade: texto_(x.prioridade, 20), descricao: texto_(x.descricao, 600), nota: texto_(x.nota, 600), origem: texto_(x.origem, 30),
    regra: texto_(x.regra, 1500), status: st(x.status), avaliados: num(x.avaliados), falhas: num(x.falhas),
    exemplos: (Array.isArray(x.exemplos) ? x.exemplos : []).slice(0, VAL_CONFIG.MAX_EXEMPLOS).map(e => ({
      chave: valMascarar_(texto_((e || {}).chave, 200)), encontrado: valMascarar_(texto_((e || {}).encontrado, 200)), esperado: valMascarar_(texto_((e || {}).esperado, 200))
    }))
  }));
  const catalogo = (Array.isArray(r.catalogo) ? r.catalogo : []).slice(0, VAL_CONFIG.MAX_CATALOGO).map(x => ({
    dq: texto_(x.dq, 30), idCampo: texto_(x.idCampo, 30), status: st(x.status), categoria: texto_(x.categoria, 60), motivo: texto_(x.motivo, 300),
    tipo: texto_(x.tipo, 60), descricao: texto_(x.descricao, 600), prioridade: texto_(x.prioridade, 20), origem: texto_(x.origem, 30)
  }));
  const cdes = (Array.isArray(r.cdes) ? r.cdes : []).slice(0, 500).map(c => ({ id: texto_(c.id, 30), dado: texto_(c.dado, 200), atributo: texto_(c.atributo, 80), bloco: texto_(c.bloco, 80), temDq: c.temDq === true }));
  const estrutura = (Array.isArray(r.estrutura) ? r.estrutura : []).slice(0, 50).map(e => ({
    item: texto_((e || {}).item, 200), ok: (e || {}).ok === true, detalhe: valMascarar_(texto_((e || {}).detalhe, 300))
  }));
  const perimetro = (Array.isArray(r.perimetro) ? r.perimetro : []).slice(0, 40).map(p => ({ rotulo: texto_(p.rotulo, 80), valor: texto_(p.valor, 60) }));
  const k = r.kpis || {};
  const kpis = {};
  ['totOk', 'totAv', 'nDqCde', 'nExec', 'nCampos', 'ok', 'na', 'falha', 'alerta', 'ne'].forEach(c => { kpis[c] = num(k[c]); });
  kpis.conformidade = kpis.totAv ? Math.round(kpis.totOk / kpis.totAv * 1000) / 10 : 0;
  const contagem = {};
  Object.keys(r.contagem || {}).slice(0, 50).forEach(c => { if (/^[A-Za-z0-9_]{1,40}$/.test(c)) contagem[c] = num(r.contagem[c]); });
  return {
    codReporte: texto_(r.codReporte, 20), nomeReporte: texto_(r.nomeReporte, 200), arquivo: texto_(r.arquivo, 200), remessa: texto_(r.remessa, 20),
    tamanhoBytes: num(r.tamanhoBytes), dtBase: texto_(r.dtBase, 20), totalRegistros: num(r.totalRegistros), duracaoSeg: num(r.duracaoSeg), geradoEm: texto_(r.geradoEm, 30),
    contagem, estrutura, perimetro, kpis, cdes, catalogo, verificacoes
  };
}

/**
 * Imagens 1×1 (PNG) de cada cor, esticadas com width/height: o conversor HTML→PDF do Drive imprime como o Chrome
 * sem "gráficos de fundo" (background some), mas imagens sempre aparecem. Barras e marcadores usam estas imagens.
 */
const VAL_PDF_PX = {
  verde: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOQ74oGAAHQAQW3OXksAAAAAElFTkSuQmCC',
  amarelo: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGO4skAcAAPXAYyxMbsyAAAAAElFTkSuQmCC',
  vermelho: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGM4ZG0NAAL7ATlDFtJmAAAAAElFTkSuQmCC',
  cinza: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPomrwMAANuAcT7cN2sAAAAAElFTkSuQmCC',
  trilha: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN49vI9AAV3Ar+31cweAAAAAElFTkSuQmCC',
  azul: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgcGkEAAENAMY2yAVCAAAAAElFTkSuQmCC',
  neutro: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGM4ffUhAATwAoLSC4yKAAAAAElFTkSuQmCC'
};

/** PDF no mesmo formato do relatório da tela (e do relatório do script Python do 3040). */
function valHtmlRelatorio_(v, meta) {
  const e = valEscHtml_;
  const k = v.kpis;
  const n = x => Number(x || 0).toLocaleString('pt-BR');
  // Texto e imagem de cada situação (texto mais escuro que a barra para ler bem)
  const TXT = { verde: '#1f8a5b', amarelo: '#a86b00', vermelho: '#c23b3b', cinza: '#6b7385', neutro: '#5b6b8c', azul: '#004481' };
  const ST = { 'OK': 'verde', 'FALHA': 'vermelho', 'ALERTA': 'amarelo', 'N/A': 'cinza', 'ERRO': 'vermelho', 'NÃO EXECUTADA': 'neutro' };
  const tom = s => ST[s] || 'neutro';
  const img = (c, w, h) => '<img src="data:image/png;base64,' + VAL_PDF_PX[c] + '" style="width:' + w + ';height:' + h + 'px">';
  const pontoImg = c => '<img class="pt" src="data:image/png;base64,' + VAL_PDF_PX[c] + '">';
  const selo = s => '<span class="selo" style="color:' + TXT[tom(s)] + '">' + pontoImg(tom(s)) + e(s) + '</span>';
  const tomPct = p => p >= 95 ? 'verde' : p >= 80 ? 'amarelo' : 'vermelho';
  const pctTxt = x => x.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  // Barra de percentual: trilha cinza + preenchimento verde (≥ 95%), amarelo (≥ 80%) ou vermelho
  const barra = (pct, h) => {
    const w = Math.max(0, Math.min(100, pct));
    return '<div class="bar">' + (w > 0 ? img(tomPct(pct), w.toFixed(2) + '%', h) : '') + (w < 100 ? img('trilha', (100 - w).toFixed(2) + '%', h) : '') + '</div>';
  };

  // Cartões de indicadores: sem borda, com faixa colorida no topo
  const cartao = (rotulo, valor, sub, c) => '<td class="card">' + img(c, '100%', 3) + '<div class="cl">' + rotulo + '</div><div class="cv" style="color:' + TXT[c] + '">' + valor +
    '</div><div class="cs">' + sub + '</div></td>';
  const cartoes = '<table class="cards"><tr>' +
    cartao('Conformidade das verificações', pctTxt(k.conformidade) + '%', n(k.totOk) + ' de ' + n(k.totAv) + ' registros avaliados', tomPct(k.conformidade)) +
    cartao('Cobertura dos DQs de CDE', k.nExec + '/' + k.nDqCde, 'executados (' + (k.nDqCde ? Math.round(k.nExec / k.nDqCde * 100) : 0) + '%) · ' + k.nCampos + ' campos CDE', 'azul') +
    cartao('DQs CDE OK', k.ok, '+ ' + k.na + ' N/A (sem registros aplicáveis)', 'verde') +
    cartao('DQs CDE com falha', k.falha, 'prioridade alta', 'vermelho') +
    cartao('DQs CDE em alerta', k.alerta, 'prioridade média/baixa', 'amarelo') +
    cartao('DQs CDE não executados', k.ne, 'fonte externa ou regra indefinida', 'neutro') + '</tr></table>';

  // Barra empilhada com a situação dos DQs
  const totDq = k.ok + k.na + k.falha + k.alerta + k.ne;
  const partes = [['verde', 'OK', k.ok], ['cinza', 'N/A', k.na], ['vermelho', 'Falha', k.falha], ['amarelo', 'Alerta', k.alerta], ['neutro', 'Não executado', k.ne]];
  const barraDqs = totDq ? '<div class="bar stack">' + partes.filter(x => x[2]).map(x => img(x[0], (x[2] / totDq * 100).toFixed(2) + '%', 10)).join('') + '</div>' +
    '<div class="leg">' + partes.map(x => pontoImg(x[0]) + x[1] + ' <b>' + x[2] + '</b>').join('&nbsp;&nbsp;&nbsp;&nbsp;') + '</div>' : '';

  // Conformidade por dimensão: só as 12 do RC18
  const linhaDim = d => {
    const semDado = d.pct === null;
    return '<tr><td class="dn"' + (semDado ? ' style="color:#9aa3b5"' : '') + '>' + e(d.dimensao) + '</td>' +
      '<td class="db">' + (semDado ? '<div class="bar">' + img('trilha', '100%', 8) + '</div>' : barra(d.pct, 8)) + '</td>' +
      '<td class="dv">' + (semDado ? '<small>' + (d.situacao === 'sem-dq' ? 'sem DQ' : 'não executada') + '</small>'
        : '<b style="color:' + TXT[tomPct(d.pct)] + '">' + pctTxt(d.pct) + '%</b>') + '</td></tr>';
  };
  const graficoDim = '<table class="dim">' + ddcConformidadeDimensoes(v.verificacoes, v.catalogo).map(linhaDim).join('') + '</table>';

  const linhasCde = v.cdes.map(c => {
    const q = v.catalogo.filter(x => x.idCampo === c.id);
    const ex = q.filter(x => ['OK', 'FALHA', 'ALERTA', 'N/A'].indexOf(x.status) > -1).length;
    const pior = q.some(x => x.status === 'FALHA') ? 'FALHA' : q.some(x => x.status === 'ALERTA') ? 'ALERTA' : ex ? 'OK' : 'NÃO EXECUTADA';
    return '<tr><td class="st">' + selo(pior) + '</td><td class="nw mut">' + e(c.id) + '</td><td><b>' + e(c.dado) + '</b><br><small>' + e(c.atributo) + '</small></td><td>' + e(c.bloco) +
      '</td><td class="num">' + q.length + '</td><td class="num">' + ex + '</td><td>' +
      q.map(x => '<b class="nw" style="color:' + TXT[tom(x.status)] + '">' + e(x.dq) + '</b>').join(' &nbsp;') + '</td></tr>';
  }).join('');
  const ordem = { 'ERRO': 0, 'FALHA': 1, 'ALERTA': 2, 'OK': 3, 'N/A': 4, 'NÃO EXECUTADA': 5 };
  const linhas = v.verificacoes.slice().sort((a, b) => ordem[a.status] - ordem[b.status] || b.falhas - a.falhas).map(x => {
    const pct = x.avaliados ? (x.avaliados - x.falhas) / x.avaliados * 100 : null;
    const ocorr = x.exemplos.length ? '<div class="oc"><small><b>Ocorrências</b> (chave · encontrado · esperado)</small>' +
      x.exemplos.map(o => '<br><small>' + e(o.chave) + ' · ' + e(o.encontrado || '(vazio)') + ' · ' + e(o.esperado) + '</small>').join('') +
      (x.falhas > x.exemplos.length ? '<br><small>… e mais ' + n(x.falhas - x.exemplos.length) + ' registro(s).</small>' : '') + '</div>' : '';
    return '<tr><td class="st">' + selo(x.status) + '</td><td class="nw mut">' + x.ids.map(e).join('<br>') + '</td><td><b>' + e(x.nome) + '</b>' +
      (x.descricao ? '<br><small>Dicionário: ' + e(x.descricao) + '</small>' : '') +
      (x.origem ? '<br><small>Regra: ' + e(x.origem) + (x.regra ? ' — ' + e(x.regra) : '') + '</small>' : '') +
      (x.nota ? '<br><small class="nota">' + e(x.nota) + '</small>' : '') + ocorr +
      '</td><td>' + e(x.campo || '—') + '<br><small>' + e(x.atributo) + '</small></td><td>' + e(x.tipo) + '</td><td>' + e(x.prioridade) +
      '</td><td class="num">' + n(x.avaliados) + '</td><td class="num">' + n(x.falhas) + '</td><td class="pc">' +
      (pct === null ? '<small>—</small>' : '<b style="color:' + TXT[tomPct(pct)] + '">' + pctTxt(pct) + '%</b>' + barra(pct, 5)) + '</td></tr>';
  }).join('');
  const ne = v.catalogo.filter(x => x.status === 'NÃO EXECUTADA').sort((a, b) => a.categoria.localeCompare(b.categoria) || a.dq.localeCompare(b.dq));
  const linhasNe = ne.map(x => '<tr><td>' + e(x.categoria) + '</td><td class="nw mut">' + e(x.dq) + '</td><td class="nw mut">' + e(x.idCampo) + '</td><td>' + e(x.descricao || '(sem descrição)') + '</td><td>' + e(x.motivo) + '</td></tr>').join('');
  const estr = v.estrutura.map(x => '<span class="nw" style="color:' + (x.ok ? TXT.verde : TXT.vermelho) + '">' + (x.ok ? '✓ ' : '✗ ') + e(x.item) + (x.ok ? '' : ': ' + e(x.detalhe)) + '</span>').join('&nbsp;&nbsp;&nbsp; ');
  const titulo = t => '<h2>' + t + '</h2>';
  const tabela = (cab, corpo) => '<table class="t"><tr>' + cab.map(c => '<th' + (/^(DQs|Exec\.|Avaliados|Falhas|% OK)$/.test(c) ? ' class="num"' : '') + '>' + c + '</th>').join('') + '</tr>' + corpo + '</table>';
  return '<!DOCTYPE html><html><head><meta charset="UTF-8"><style>' +
    '*{-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
    'body{font-family:Arial,Helvetica,sans-serif;font-size:9px;color:#1d2433;margin:22px 24px}' +
    'h1{font-size:17px;color:#004481;margin:0 0 3px} .sub{font-size:9px;color:#6b7385}' +
    'h2{font-size:11.5px;margin:18px 0 6px;color:#004481}' +
    'table{border-collapse:collapse;width:100%} td,th{padding:5px 6px;vertical-align:top;text-align:left;border:0}' +
    'table.t tr td{border-bottom:0.5px solid #e6e9ef} table.t th{font-size:7.5px;color:#6b7385;text-transform:uppercase;letter-spacing:.3px;font-weight:bold;border-bottom:0.75px solid #b8c2d1;padding-top:2px}' +
    '.num{text-align:right} .nw{white-space:nowrap} .mut{color:#5b6b8c} small{color:#6b7385;font-size:8px} .nota{color:#8a5a00} .oc{margin-top:3px}' +
    'td.st{width:78px;white-space:nowrap} .selo{font-size:7.5px;font-weight:bold;letter-spacing:.3px} img.pt{width:7px;height:7px;border-radius:4px;margin-right:4px;vertical-align:0}' +
    'td.pc{width:64px;text-align:right;white-space:nowrap} td.pc .bar{margin-top:3px}' +
    '.bar{font-size:0;line-height:0;white-space:nowrap;border-radius:4px;overflow:hidden} .bar img{display:inline-block;vertical-align:top}' +
    'table.cards{border-collapse:separate;border-spacing:8px 0;margin:12px -8px 10px;width:auto} td.card{width:16.6%;padding:0 0 4px}' +
    'td.card img{display:block;border-radius:2px;margin-bottom:6px} .cl{font-size:7px;color:#6b7385;text-transform:uppercase;letter-spacing:.3px;min-height:18px}' +
    '.cv{font-size:20px;font-weight:bold;margin:2px 0} .cs{font-size:7.5px;color:#6b7385}' +
    '.stack{margin-top:4px} .leg{font-size:8px;color:#6b7385;margin:6px 0 4px}' +
    'table.dim td{padding:3.5px 0;vertical-align:middle} td.dn{width:26%;padding-right:10px} td.db{width:62%} td.dv{width:12%;text-align:right}' +
    'td.dn small{color:#9aa3b5;font-size:7.5px}' +
    '.rodape{margin-top:16px;border-top:0.5px solid #e6e9ef;padding-top:6px}' +
    '</style></head><body>' +
    '<h1>Data Quality · ' + e(v.codReporte) + (v.nomeReporte ? ' — ' + e(v.nomeReporte) : '') + '</h1>' +
    '<div class="sub">Data-base <b>' + e(v.dtBase || '-') + '</b> · XML: ' + e(v.arquivo) + (v.remessa ? ' (remessa ' + e(v.remessa) + ')' : '') +
    ' · Registro ' + e(meta.id) + ' · ' + e(meta.dataHora) + ' · por ' + e(meta.usuario) + ' · Resultado: <b style="color:' + (meta.status === 'Aprovado' ? TXT.verde : TXT.vermelho) + '">' + e(meta.status) + '</b></div>' +
    '<div style="margin-top:8px">' + img('azul', '100%', 2) + '</div>' +
    cartoes + barraDqs + '<div class="leg">' + estr + '</div>' +
    titulo('Conformidade por dimensão de qualidade <small>(12 dimensões da Resolução Conjunta nº 18)</small>') + graficoDim +
    titulo('Perímetro avaliado') + '<table class="t">' +
    v.perimetro.map(p => '<tr><td>' + e(p.rotulo) + '</td><td class="num"><b>' + e(p.valor) + '</b></td></tr>').join('') + '</table>' +
    titulo('Estrutura do arquivo') + tabela(['Situação', 'Verificação', 'Detalhe'],
      v.estrutura.map(x => '<tr><td class="st">' + selo(x.ok ? 'OK' : 'FALHA') + '</td><td>' + e(x.item) + '</td><td class="mut">' + e(x.detalhe) + '</td></tr>').join('')) +
    titulo('Cobertura por campo CDE') + tabela(['Status', 'Campo', 'Dado', 'Bloco', 'DQs', 'Exec.', 'Regras do Dicionário'], linhasCde) +
    titulo('Resultado por verificação') + tabela(['Status', 'DQs', 'Critério', 'Campo', 'Dimensão', 'Prioridade', 'Avaliados', 'Falhas', '% OK'], linhas) +
    titulo('DQs não executados e motivo') + (linhasNe ? tabela(['Categoria', 'DQ', 'Campo', 'Regra no Dicionário', 'Motivo'], linhasNe) : '<small>Todos os DQs de CDE foram executados.</small>') +
    '<p class="rodape"><small>O arquivo foi lido apenas no navegador de quem validou; este relatório contém só o resumo e até ' + VAL_CONFIG.MAX_EXEMPLOS +
    ' ocorrências por verificação, com CPF/CNPJ mascarados. Status: FALHA = prioridade Alta com ocorrências; ALERTA = prioridade Média/Baixa com ocorrências; N/A = nenhum registro aplicável. ' +
    'Barras: verde ≥ 95%, amarelo ≥ 80%, vermelho abaixo de 80%, cinza sem avaliação.</small></p>' +
    '</body></html>';
}

/**
 * Registra uma validação: gera o PDF no Drive e grava uma linha em DD_Validacoes.
 * Qualquer membro cadastrado. Ordem: PDF no Drive → 1º RAM → 2º planilha.
 * @param {Object} resumo resultado montado pelo navegador (sem o conteúdo do arquivo)
 */
function apiDDRegistrarValidacao(resumo) {
  const ctx = ddExigirAcesso_();
  ddExigirAba_(ctx, 'validar');
  // Tela antiga (Dicionario.html anterior) manda o resumo em "regras", sem "verificacoes": o PDF sairia zerado.
  if (!resumo || !Array.isArray(resumo.verificacoes) || !resumo.kpis) {
    throw new Error('A tela do Dicionário está desatualizada em relação ao servidor. Cole o dist/3_Dicionario.html no arquivo ' +
      'Dicionario.html do Apps Script, crie uma nova versão da implantação, recarregue a página (Ctrl+F5) e valide o arquivo de novo.');
  }
  const v = valNormalizarResumo_(resumo);
  if (!/^[A-Za-z0-9_.-]{1,20}$/.test(v.codReporte)) throw new Error('Código do regulatório inválido.');
  ddExigirReg_(ctx, v.codReporte);
  if (!v.arquivo) throw new Error('Informe o nome do arquivo validado.');

  const agora = new Date();
  const comErro = v.verificacoes.filter(x => x.status === 'FALHA' || x.status === 'ALERTA' || x.status === 'ERRO');
  const meta = {
    id: 'VAL-' + Utilities.formatDate(agora, APP_CONFIG.TIMEZONE, 'yyyyMMdd-HHmmss') + '-' + Math.floor(100 + Math.random() * 900),
    dataHora: Utilities.formatDate(agora, APP_CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss'),
    usuario: ctx.email,
    totalOcorrencias: v.verificacoes.reduce((s, x) => s + x.falhas, 0)
  };
  const estruturaOk = v.estrutura.every(x => x.ok);
  meta.status = estruturaOk && !comErro.length ? 'Aprovado' : 'Com erros';

  // PDF no Drive (pasta própria do módulo, criada no 1º uso e guardada nas Script Properties)
  const nomeBase = `${v.codReporte} - ${v.arquivo.replace(/\.[^.]+$/, '')} - ${meta.id}`.replace(/[\\/:*?"<>|]/g, '_');
  const pdf = Utilities.newBlob(valHtmlRelatorio_(v, meta), MimeType.HTML, nomeBase + '.html').getAs(MimeType.PDF).setName(nomeBase + '.pdf');
  const pasta = valObterPasta_();
  const arquivoPdf = pasta.createFile(pdf);
  // Resultado completo (o mesmo que a tela mostra) para reabrir a validação pelo histórico
  const jsonResultado = JSON.stringify(Object.assign({}, v, { geradoEm: v.geradoEm || meta.dataHora }));
  const gz = Utilities.gzip(Utilities.newBlob(jsonResultado, 'application/json', nomeBase + '.json'), nomeBase + '.json.gz');
  const arquivoResultado = pasta.createFile(gz);
  valGuardarResultadoNaRam_(meta.id, gz);

  const registro = {
    id: meta.id, dataHora: meta.dataHora, usuario: meta.usuario, codReporte: v.codReporte, arquivo: v.arquivo,
    tamanhoBytes: String(v.tamanhoBytes), dtBase: v.dtBase, totalRegistros: String(v.totalRegistros),
    regrasExecutadas: String(v.kpis.nExec), regrasComErro: String(comErro.length),
    regrasNaoExecutadas: String(v.kpis.ne), totalOcorrencias: String(meta.totalOcorrencias),
    status: meta.status, pdfUrl: arquivoPdf.getUrl(), pdfId: arquivoPdf.getId(), resultadoId: arquivoResultado.getId()
  };

  // Um issue de data quality por verificação com falha (FALHA, ALERTA ou ERRO), pendente de tratamento
  const issues = valMontarIssues_(v, meta, registro);

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = ddObterPlanilha_();
    const sheet = valObterAba_(ss);
    const sheetIssues = issues.length ? valObterAba_(ss, VAL_CONFIG.ISSUES, VAL_CONFIG.ISSUES_HEADERS) : null;
    // PASSO 1: Cache de Memória do Servidor (RAM)
    const lista = valLerComCache_();
    lista.push(registro);
    let versao = CacheManager.salvarEntidadePaginada(VAL_CONFIG.SHEET, lista, DD_CONFIG.VERSION_KEY);
    if (issues.length) {
      const listaIssues = valLerComCache_(VAL_CONFIG.ISSUES).concat(issues);
      versao = CacheManager.salvarEntidadePaginada(VAL_CONFIG.ISSUES, listaIssues, DD_CONFIG.VERSION_KEY);
    }
    // PASSO 2: Planilha Google (Persistência Física) — colunas pelo nome; cria no fim as que faltam (ex.: resultadoId)
    let cab = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(c => String(c).trim());
    const faltam = VAL_CONFIG.HEADERS.filter(c => cab.indexOf(c) === -1);
    if (faltam.length) {
      sheet.getRange(1, cab.length + 1, 1, faltam.length).setValues([faltam]).setFontWeight('bold').setBackground('#0f172a').setFontColor('#ffffff');
      cab = cab.concat(faltam);
    }
    ddFormatoTexto_(sheet.getRange(sheet.getLastRow() + 1, 1, 1, cab.length))
      .setValues([cab.map(c => registro[c] === undefined ? '' : String(registro[c]))]);
    if (issues.length) {
      const cabI = sheetIssues.getRange(1, 1, 1, sheetIssues.getLastColumn()).getValues()[0].map(String);
      ddFormatoTexto_(sheetIssues.getRange(sheetIssues.getLastRow() + 1, 1, issues.length, cabI.length))
        .setValues(issues.map(it => cabI.map(c => it[c] === undefined ? '' : String(it[c]))));
    }
    SpreadsheetApp.flush();
    return { ok: true, registro, issues, versaoCache: versao };
  } finally {
    lock.releaseLock();
  }
}

/* =============================== PTAX (BCB) =============================== */

/**
 * PTAX de fechamento do BCB (compra e venda) no último dia útil da data-base, para as regras com ptax(moeda, 'compra').
 * Consulta o serviço público Olinda do Banco Central; guarda na RAM do servidor por 6 horas.
 * @param {string} dtBase AAAA-MM
 * @return {{data: string, moedas: Object<string, {compra: number, venda: number}>}}
 */
function apiDDPtax(dtBase) {
  ddExigirAcesso_();
  const db = String(dtBase || '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(db)) throw new Error('Data-base inválida para a PTAX: ' + db);
  const cache = CacheService.getScriptCache(), chave = 'DD_PTAX_' + db;
  const salvo = cache.get(chave);
  if (salvo) return JSON.parse(salvo);
  const ano = Number(db.slice(0, 4)), mes = Number(db.slice(5, 7));
  const fim = new Date(Date.UTC(ano, mes, 0));
  const fmt = d => ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2) + '-' + d.getUTCFullYear();
  const ini = new Date(Date.UTC(ano, mes - 1, 1));
  const MOEDAS = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'CNY', 'DKK', 'NOK', 'SEK'];
  const base = 'https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/CotacaoMoedaPeriodo(moeda=@moeda,dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)';
  const pedidos = MOEDAS.map(m => ({
    url: base + '?@moeda=' + encodeURIComponent("'" + m + "'") + '&@dataInicial=' + encodeURIComponent("'" + fmt(ini) + "'") +
      '&@dataFinalCotacao=' + encodeURIComponent("'" + fmt(fim) + "'") + '&$format=json&$select=cotacaoCompra,cotacaoVenda,dataHoraCotacao,tipoBoletim',
    muteHttpExceptions: true
  }));
  const respostas = UrlFetchApp.fetchAll(pedidos);
  const res = { data: '', moedas: {}, fonte: 'BCB PTAX (Olinda) — boletim de fechamento' };
  respostas.forEach((r, i) => {
    if (r.getResponseCode() !== 200) return;
    const lista = (JSON.parse(r.getContentText()).value || []).filter(x => x.tipoBoletim === 'Fechamento');
    if (!lista.length) return;
    lista.sort((a, b) => String(a.dataHoraCotacao).localeCompare(String(b.dataHoraCotacao)));
    const ult = lista[lista.length - 1];
    res.moedas[MOEDAS[i]] = { compra: Number(ult.cotacaoCompra), venda: Number(ult.cotacaoVenda), data: String(ult.dataHoraCotacao).slice(0, 10) };
    if (MOEDAS[i] === 'USD' || !res.data) res.data = String(ult.dataHoraCotacao).slice(0, 10);
  });
  if (!res.moedas.USD) throw new Error('O BCB não devolveu a PTAX de ' + db + ' (data-base futura ou serviço indisponível).');
  cache.put(chave, JSON.stringify(res), 21600);
  return res;
}

/* ===================== REABRIR UMA VALIDAÇÃO REGISTRADA ===================== */

function valGuardarResultadoNaRam_(id, gz) {
  try {
    const b64 = Utilities.base64Encode(gz.getBytes());
    const n = Math.ceil(b64.length / VAL_CONFIG.RAM_PARTE);
    if (n > VAL_CONFIG.RAM_MAX_PARTES) return;
    const partes = {};
    for (let i = 0; i < n; i++) partes[VAL_CONFIG.RAM_PREFIXO + id + '_' + i] = b64.slice(i * VAL_CONFIG.RAM_PARTE, (i + 1) * VAL_CONFIG.RAM_PARTE);
    partes[VAL_CONFIG.RAM_PREFIXO + id + '_n'] = String(n);
    CacheService.getScriptCache().putAll(partes, 21600);
  } catch (e) { console.warn('Resultado da validação fora da RAM: ' + e.message); }
}

function valLerResultadoDaRam_(id) {
  const cache = CacheService.getScriptCache();
  const n = Number(cache.get(VAL_CONFIG.RAM_PREFIXO + id + '_n') || 0);
  if (!n) return null;
  const chaves = [];
  for (let i = 0; i < n; i++) chaves.push(VAL_CONFIG.RAM_PREFIXO + id + '_' + i);
  const tudo = cache.getAll(chaves);
  if (chaves.some(c => tudo[c] === undefined || tudo[c] === null)) return null;
  return Utilities.newBlob(Utilities.base64Decode(chaves.map(c => tudo[c]).join('')), 'application/x-gzip');
}

/**
 * Resultado completo de uma validação registrada, para a tela mostrar de novo os indicadores, gráficos e tabelas.
 * Qualquer membro com acesso ao regulatório. Ordem de leitura: 1º RAM do servidor, 2º arquivo no Drive.
 * @return {{registro: Object, resultado: string}} resultado em JSON (texto)
 */
function apiDDObterValidacao(idValidacao) {
  const ctx = ddExigirAcesso_();
  ddExigirAba_(ctx, 'validar');
  const id = String(idValidacao || '');
  const registro = valLerComCache_().find(x => String(x.id) === id);
  if (!registro) throw new Error('Validação ' + id + ' não encontrada.');
  ddExigirReg_(ctx, registro.codReporte);
  if (!registro.resultadoId) {
    throw new Error('A validação ' + id + ' foi registrada antes de o resultado completo ser guardado: abra o PDF dela ou valide o arquivo de novo.');
  }
  let gz = valLerResultadoDaRam_(id);
  if (!gz) {
    try { gz = DriveApp.getFileById(registro.resultadoId).getBlob(); } catch (e) { throw new Error('O arquivo com o resultado da validação ' + id + ' não foi encontrado no Drive.'); }
    gz.setContentType('application/x-gzip');
    valGuardarResultadoNaRam_(id, gz);
  }
  return { registro, resultado: Utilities.ungzip(gz).getDataAsString('UTF-8') };
}

/* ============================ ISSUES DE DATA QUALITY ============================ */

/** Monta os issues (pendentes) das verificações com falha de uma validação registrada. */
function valMontarIssues_(v, meta, registro) {
  const base = meta.id.replace(/^VAL-/, '');
  return v.verificacoes.filter(x => VAL_CONFIG.STATUS_COM_ISSUE.indexOf(x.status) > -1).map((x, i) => ({
    id: 'ISS-' + base + '-' + String(i + 1).padStart(3, '0'),
    idValidacao: meta.id, dataAnalise: meta.dataHora, analisadoPor: meta.usuario,
    codReporte: v.codReporte, arquivo: v.arquivo, dtBase: v.dtBase,
    dqs: x.ids.join(', '), criterio: x.nome, entidade: x.entidade, campo: x.campo, atributo: x.atributo,
    dimensao: x.tipo, prioridade: x.prioridade, statusDq: x.status,
    avaliados: String(x.avaliados), falhas: String(x.falhas),
    exemplos: JSON.stringify(x.exemplos), // já mascarados em valNormalizarResumo_
    status: 'Pendente', justificativa: '', acao: '', tratadoPor: '', tratadoEm: '', atualizadoPor: '', atualizadoEm: '',
    pdfUrl: registro.pdfUrl
  }));
}

/** Issues de data quality (mais recentes primeiro). Qualquer membro cadastrado. */
function apiDDListarIssues() {
  const ctx = ddExigirAcesso_(), papeis = ddCodsVisiveis_(ctx);
  ddExigirAba_(ctx, 'issues');
  const lista = valLerComCache_(VAL_CONFIG.ISSUES).filter(x => !!papeis[String(x.codReporte)]).slice()
    .sort((a, b) => String(b.dataAnalise).localeCompare(String(a.dataAnalise)) || String(a.id).localeCompare(String(b.id)));
  return { issues: lista, versaoCache: CacheManager.obterVersaoAtual(DD_CONFIG.VERSION_KEY) };
}

/**
 * Grava a justificativa e a ação de um issue e, se pedido, marca como tratado (ou reabre).
 * Tratar: qualquer membro, com justificativa e ação preenchidas. Reabrir: Gestor ou Admin.
 * Ordem: 1º RAM, 2º planilha (só a linha do issue).
 * @param {string} idIssue
 * @param {{justificativa: string, acao: string, tratar: boolean, reabrir: boolean}} dados
 */
function apiDDTratarIssue(idIssue, dados) {
  const ctx = ddExigirAcesso_();
  ddExigirAba_(ctx, 'issues');
  const id = String(idIssue || '');
  if (!/^ISS-[A-Za-z0-9-]{1,40}$/.test(id)) throw new Error('Identificador do issue inválido.');
  dados = dados || {};
  if (dados.reabrir === true && !ddEhGestao_(ctx)) throw new Error('ACESSO NEGADO: reabrir um issue exige perfil Gestor ou Admin.');
  const justificativa = texto_(dados.justificativa, 2000), acao = texto_(dados.acao, 2000);
  if (dados.tratar === true && (justificativa.length < 3 || acao.length < 3)) {
    throw new Error('Para marcar como tratado, preencha a justificativa e a ação.');
  }
  const agora = Utilities.formatDate(new Date(), APP_CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = ddObterPlanilha_();
    const sheet = ss.getSheetByName(VAL_CONFIG.ISSUES);
    if (!sheet) throw new Error('Nenhum issue registrado.');
    // PASSO 1: Cache de Memória do Servidor (RAM)
    const lista = valLerComCache_(VAL_CONFIG.ISSUES);
    const issue = lista.find(x => String(x.id) === id);
    if (!issue) throw new Error('Issue não encontrado: ' + id);
    ddExigirReg_(ctx, issue.codReporte);
    if (issue.status === 'Tratado' && dados.reabrir !== true) throw new Error('Este issue já foi tratado. Um Gestor ou Admin pode reabri-lo.');
    issue.justificativa = justificativa;
    issue.acao = acao;
    issue.atualizadoPor = ctx.email;
    issue.atualizadoEm = agora;
    if (dados.tratar === true) { issue.status = 'Tratado'; issue.tratadoPor = ctx.email; issue.tratadoEm = agora; }
    if (dados.reabrir === true) { issue.status = 'Pendente'; issue.tratadoPor = ''; issue.tratadoEm = ''; }
    const versao = CacheManager.salvarEntidadePaginada(VAL_CONFIG.ISSUES, lista, DD_CONFIG.VERSION_KEY);
    // PASSO 2: Planilha Google (Persistência Física)
    const valores = sheet.getDataRange().getValues();
    const cab = valores[0].map(String);
    const linha = valores.findIndex((l, i) => i > 0 && String(l[0]) === id);
    if (linha === -1) throw new Error('Issue não encontrado na planilha: ' + id);
    ddFormatoTexto_(sheet.getRange(linha + 1, 1, 1, cab.length))
      .setValues([cab.map((c, i) => issue[c] === undefined ? String(valores[linha][i]) : String(issue[c]))]);
    SpreadsheetApp.flush();
    return { ok: true, issue, versaoCache: versao };
  } finally {
    lock.releaseLock();
  }
}

/* ============================== ZERAR (ADMIN) ============================== */

/**
 * Apaga o histórico de validações e os issues de data quality (ex.: os de teste antes de rodar com a área).
 * Somente Admin, com a palavra ZERAR digitada na tela. Mantém o cabeçalho das abas.
 * Os PDFs e os resultados completos no Drive vão para a lixeira (recuperáveis por 30 dias).
 * Ordem do Hub: 1º RAM (listas vazias), 2º planilha.
 * @param {string} confirmacao precisa ser "ZERAR"
 */
function apiDDAdminZerarValidacoesIssues(confirmacao) {
  const ctx = ddExigirPerfil_(['ADMIN']);
  if (String(confirmacao || '').trim().toUpperCase() !== 'ZERAR') throw new Error('Digite ZERAR para confirmar.');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = ddObterPlanilha_();
    const validacoes = valLerComCache_(), issues = valLerComCache_(VAL_CONFIG.ISSUES);
    // PASSO 1: Cache de Memória do Servidor (RAM)
    CacheManager.salvarEntidadePaginada(VAL_CONFIG.SHEET, [], DD_CONFIG.VERSION_KEY);
    const versao = CacheManager.salvarEntidadePaginada(VAL_CONFIG.ISSUES, [], DD_CONFIG.VERSION_KEY);
    const cache = CacheService.getScriptCache();
    validacoes.forEach(v => { try { cache.remove(VAL_CONFIG.RAM_PREFIXO + v.id + '_n'); } catch (e) {} }); // sem o _n, as partes ficam órfãs e expiram
    // PASSO 2: Planilha Google (mantém o cabeçalho)
    [VAL_CONFIG.SHEET, VAL_CONFIG.ISSUES].forEach(nome => {
      const sheet = ss.getSheetByName(nome);
      if (sheet && sheet.getLastRow() > 1) sheet.deleteRows(2, sheet.getLastRow() - 1);
    });
    SpreadsheetApp.flush();
    // Arquivos no Drive: lixeira (não apaga de vez)
    let arquivos = 0;
    const erros = [];
    validacoes.forEach(v => [v.pdfId, v.resultadoId].filter(Boolean).forEach(id => {
      try { DriveApp.getFileById(String(id)).setTrashed(true); arquivos++; } catch (e) { erros.push(id); }
    }));
    console.log(`Validações e issues zerados por ${ctx.email}: ${validacoes.length} validações, ${issues.length} issues, ${arquivos} arquivos na lixeira.`);
    return { ok: true, validacoes: validacoes.length, issues: issues.length, arquivos, erros: erros.length, versaoCache: versao };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Gera de novo o PDF de uma validação registrada, com o layout atual (ex.: gráfico só com as 12 dimensões do RC18).
 * Mantém id, data/hora, quem executou e o resultado guardado; troca só o PDF. Apenas ADMIN.
 * O PDF antigo vai para a lixeira do Drive. Ordem: PDF no Drive → 1º RAM → 2º planilha (colunas pelo nome).
 * @param {string} idValidacao
 * @return {{ok: boolean, registro: Object, issues: number, versaoCache: *}}
 */
function apiDDAdminRegerarPdfValidacao(idValidacao) {
  const ctx = ddExigirPerfil_(['ADMIN']);
  const id = String(idValidacao || '');
  const atual = valLerComCache_().find(x => String(x.id) === id);
  if (!atual) throw new Error('Validação ' + id + ' não encontrada.');
  if (!atual.resultadoId) throw new Error('A validação ' + id + ' foi registrada antes de o resultado completo ser guardado: não dá para regerar o PDF.');
  let gz = valLerResultadoDaRam_(id);
  if (!gz) {
    try { gz = DriveApp.getFileById(atual.resultadoId).getBlob(); } catch (e) { throw new Error('O arquivo com o resultado da validação ' + id + ' não foi encontrado no Drive.'); }
    gz.setContentType('application/x-gzip');
  }
  const v = valNormalizarResumo_(JSON.parse(Utilities.ungzip(gz).getDataAsString('UTF-8')));
  // Mesmos dados do registro original: quem executou e quando não mudam
  const meta = { id: atual.id, dataHora: atual.dataHora, usuario: atual.usuario, status: atual.status, totalOcorrencias: Number(atual.totalOcorrencias) || 0 };
  const nomeBase = `${v.codReporte || atual.codReporte} - ${String(v.arquivo || atual.arquivo).replace(/\.[^.]+$/, '')} - ${meta.id}`.replace(/[\\/:*?"<>|]/g, '_');
  const pdf = Utilities.newBlob(valHtmlRelatorio_(v, meta), MimeType.HTML, nomeBase + '.html').getAs(MimeType.PDF).setName(nomeBase + '.pdf');
  const arquivoPdf = valObterPasta_().createFile(pdf);
  const novo = Object.assign({}, atual, { pdfUrl: arquivoPdf.getUrl(), pdfId: arquivoPdf.getId() });

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  let versao, nIssues = 0;
  try {
    const ss = ddObterPlanilha_();
    // PASSO 1: Cache de Memória do Servidor (RAM)
    const lista = valLerComCache_().map(x => String(x.id) === id ? novo : x);
    versao = CacheManager.salvarEntidadePaginada(VAL_CONFIG.SHEET, lista, DD_CONFIG.VERSION_KEY);
    const issues = valLerComCache_(VAL_CONFIG.ISSUES);
    nIssues = issues.filter(x => String(x.idValidacao) === id).length;
    if (nIssues) {
      versao = CacheManager.salvarEntidadePaginada(VAL_CONFIG.ISSUES,
        issues.map(x => String(x.idValidacao) === id ? Object.assign({}, x, { pdfUrl: novo.pdfUrl }) : x), DD_CONFIG.VERSION_KEY);
    }
    // PASSO 2: Planilha Google (Persistência Física) — linha achada pelo id, colunas pelo nome
    const trocar = (nomeAba, colChave, valores) => {
      const sheet = ss.getSheetByName(nomeAba);
      if (!sheet || sheet.getLastRow() < 2) return;
      const dados = sheet.getDataRange().getValues();
      const cab = dados[0].map(c => String(c).trim());
      const iChave = cab.indexOf(colChave);
      if (iChave === -1) return;
      for (let r = 1; r < dados.length; r++) {
        if (String(dados[r][iChave]) !== id) continue;
        Object.keys(valores).forEach(c => {
          const iCol = cab.indexOf(c);
          if (iCol > -1) sheet.getRange(r + 1, iCol + 1).setValue(valores[c]);
        });
      }
    };
    trocar(VAL_CONFIG.SHEET, 'id', { pdfUrl: novo.pdfUrl, pdfId: novo.pdfId });
    if (nIssues) trocar(VAL_CONFIG.ISSUES, 'idValidacao', { pdfUrl: novo.pdfUrl });
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  // PDF antigo para a lixeira (dá para recuperar pelo Drive)
  if (atual.pdfId && atual.pdfId !== novo.pdfId) { try { DriveApp.getFileById(String(atual.pdfId)).setTrashed(true); } catch (e) {} }
  console.log(`PDF da validação ${id} regerado por ${ctx.email} (executor original mantido: ${atual.usuario}).`);
  return { ok: true, registro: novo, issues: nIssues, versaoCache: versao };
}
