/**
 * ============================================================================
 * ARQUIVO: src/AcessoDicionario.gs (ARQUIVO COMPLETO)
 * MÓDULO: Dicionário de Dados Regulatórios — controle de acesso
 * OBJETIVO: Usuários e concessões do Dicionário (separados do Workgroup), solicitações
 *           de acesso, configurações gerais e o roteamento da página inicial.
 *
 *   Perfis do Dicionário:
 *     ADMIN   -> vê tudo, registra envios e é o único com a área de Configurações
 *     GESTOR  -> vê todos os regulatórios e edita o conteúdo; registra envio só com o papel Envio
 *     USUARIO -> vê só os regulatórios concedidos (por área, herdada pelas subpastas, ou por report)
 *   Papel em cada concessão: CONSULTA (vê) ou ENVIO (Report Owner: vê e registra envios).
 *   O dono do Web App é sempre ADMIN (primeiro acesso antes de qualquer cadastro).
 *
 * Tabelas na planilha do Dicionário (mesmo padrão: 1º RAM do servidor, 2º planilha):
 *   DD_Usuarios, DD_Acessos, DD_Solicitacoes, DD_Config.
 * As regras de área/pasta e de papel ficam no bloco DD_COMUM de Dicionario.html
 * (copiado para o backend pelo build.js): ddcPastaReg, ddcPapel.
 * ============================================================================
 */
const DD_ACESSO = Object.freeze({
  USUARIOS: 'DD_Usuarios',
  ACESSOS: 'DD_Acessos',
  SOLICITACOES: 'DD_Solicitacoes',
  CONFIG: 'DD_Config',
  HEADERS: Object.freeze({
    // abas: chaves de DDC_ABAS separadas por vírgula (vazio = todas as abas)
    DD_Usuarios: ['email', 'nome', 'perfil', 'ativo', 'criadoEm', 'criadoPor', 'atualizadoEm', 'atualizadoPor', 'abas'],
    DD_Acessos: ['id', 'email', 'escopoTipo', 'escopo', 'papel'],
    DD_Solicitacoes: ['id', 'dataHora', 'email', 'nome', 'area', 'modulos', 'escopos', 'papel', 'justificativa', 'status', 'analisadoPor', 'analisadoEm', 'motivo'],
    DD_Config: ['chave', 'valor']
  }),
  PERFIS: Object.freeze(['ADMIN', 'GESTOR', 'USUARIO']),
  PAPEIS: Object.freeze(['CONSULTA', 'ENVIO']),
  CONFIG_PADRAO: Object.freeze({
    emailSolicitacoes: 'fabricio.scalionidesousa.contractor@bbva.com',
    driveRaizId: '0APXjr6xdAIuqUk9PVA'
  })
});

/* ============================== TABELAS ============================== */

function acObterAba_(ss, nome) {
  let sheet = ss.getSheetByName(nome);
  if (!sheet) {
    const cab = DD_ACESSO.HEADERS[nome];
    sheet = ss.insertSheet(nome);
    sheet.getRange(1, 1, 1, cab.length).setValues([cab])
      .setFontWeight('bold').setBackground('#0f172a').setFontColor('#ffffff');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/** Leitura com cache: RAM do servidor primeiro; se expirou, lê a planilha e recarrega a RAM. */
function acLer_(nome) {
  let dados = CacheManager.lerEntidadePaginada(nome);
  if (!dados) {
    const ss = ddObterPlanilha_();
    dados = ss.getSheetByName(nome) ? ddLerAba_(ss, nome) : [];
    CacheManager.salvarEntidadePaginada(nome, dados, DD_CONFIG.VERSION_KEY);
  }
  return dados;
}

/**
 * Regrava uma tabela inteira (são pequenas) em ordem estrita: 1º RAM, 2º planilha.
 * Deve ser chamada com o lock do script já obtido.
 */
function acGravarTudo_(nome, lista) {
  const versao = CacheManager.salvarEntidadePaginada(nome, lista, DD_CONFIG.VERSION_KEY);
  const ss = ddObterPlanilha_();
  const sheet = acObterAba_(ss, nome);
  const cab = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  DD_ACESSO.HEADERS[nome].forEach(c => { if (cab.indexOf(c) === -1) cab.push(c); });
  sheet.getRange(1, 1, 1, cab.length).setValues([cab]).setFontWeight('bold').setBackground('#0f172a').setFontColor('#ffffff');
  const ultima = sheet.getLastRow();
  if (ultima > 1) sheet.getRange(2, 1, ultima - 1, sheet.getLastColumn()).clearContent();
  if (lista.length) {
    ddFormatoTexto_(sheet.getRange(2, 1, lista.length, cab.length))
      .setValues(lista.map(o => cab.map(c => (o[c] === undefined || o[c] === null) ? '' : String(o[c]))));
  }
  SpreadsheetApp.flush();
  return versao;
}

function acComLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function acEmail_(v) {
  const e = String(v || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
}

function acAgora_() {
  return Utilities.formatDate(new Date(), APP_CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
}

/* ============================== CONFIGURAÇÃO ============================== */

function acConfig_() {
  const cfg = Object.assign({}, DD_ACESSO.CONFIG_PADRAO);
  acLer_(DD_ACESSO.CONFIG).forEach(l => { if (l.chave && l.valor !== '') cfg[l.chave] = String(l.valor); });
  return cfg;
}

/* ============================== CONTEXTO ============================== */

/**
 * Quem está chamando e com que perfil no Dicionário. Use em todo endpoint do módulo.
 * @return {{email: string, ehDono: boolean, usuario: Object, perfil: string, acessos: Array}}
 *         perfil: ADMIN | GESTOR | USUARIO | SEM_ACESSO
 */
function ddContexto_() {
  const email = AuthService.obterEmailUsuarioAtivo();
  const ehDono = !!email && email === AuthService.obterEmailDonoDoApp();
  const usuario = email ? acLer_(DD_ACESSO.USUARIOS).find(u => String(u.email).toLowerCase() === email && u.ativo !== 'Não') || null : null;
  let perfil = usuario ? enum_(String(usuario.perfil).toUpperCase(), DD_ACESSO.PERFIS, 'USUARIO') : 'SEM_ACESSO';
  if (ehDono) perfil = 'ADMIN';
  const acessos = email ? acLer_(DD_ACESSO.ACESSOS).filter(a => String(a.email).toLowerCase() === email) : [];
  const abas = ddcAbasDoUsuario(usuario ? usuario.abas : '', perfil);
  return { email, ehDono, usuario, perfil, acessos, abas };
}

/** Garante que a aba da tela está liberada para o usuário (cadastro de usuários > Abas). */
function ddExigirAba_(ctx, aba) {
  if (ctx.abas.indexOf(aba) === -1) {
    const rot = (DDC_ABAS.find(a => a[0] === aba) || [aba, aba])[1];
    throw new Error('ACESSO NEGADO: a aba ' + rot + ' não está liberada para você. Peça ao administrador do Dicionário.');
  }
}

/** Normaliza a lista de abas recebida da tela: texto "a,b" (vazio = todas). undefined = não mexer. */
function acNormalizarAbas_(abas) {
  if (abas === undefined || abas === null) return undefined;
  const todas = DDC_ABAS.map(a => a[0]);
  const lista = (Array.isArray(abas) ? abas : String(abas).split(/[\s,;]+/)).map(String).filter(a => todas.indexOf(a) > -1);
  if (!lista.length) throw new Error('Marque pelo menos uma aba para o usuário.');
  return lista.length === todas.length ? '' : todas.filter(a => lista.indexOf(a) > -1).join(',');
}

function ddEhGestao_(ctx) { return ctx.perfil === 'ADMIN' || ctx.perfil === 'GESTOR'; }

function ddExigirAcesso_() {
  const ctx = ddContexto_();
  if (ctx.perfil === 'SEM_ACESSO') throw new Error('ACESSO NEGADO: sua conta não tem acesso ao Dicionário de Dados. Solicite acesso pela página inicial.');
  return ctx;
}

function ddExigirPerfil_(perfis) {
  const ctx = ddExigirAcesso_();
  if (perfis.indexOf(ctx.perfil) === -1) throw new Error('ACESSO NEGADO: esta ação exige perfil ' + perfis.join(' ou ') + ' no Dicionário.');
  return ctx;
}

/** Papel no regulatório: ENVIO, CONSULTA ou ''. Admin tem Envio em tudo; Gestor vê tudo (Envio só se concedido). */
function ddPapelNoReg_(ctx, reg) {
  if (ctx.perfil === 'ADMIN') return 'ENVIO';
  const papel = ddcPapel(ctx.acessos, reg);
  if (ctx.perfil === 'GESTOR') return papel || 'CONSULTA';
  return papel;
}

/** Códigos dos regulatórios que o usuário pode ver: { '3040': 'ENVIO', ... }. */
function ddCodsVisiveis_(ctx) {
  const mapa = {};
  ddLerComCache_(DD_CONFIG.SHEETS.REGS).forEach(r => {
    const p = ddPapelNoReg_(ctx, r);
    if (p) mapa[String(r.cod)] = p;
  });
  return mapa;
}

/** Garante que o usuário vê o regulatório (para gravações ligadas a um reporte). */
function ddExigirReg_(ctx, cod) {
  if (ddEhGestao_(ctx)) return;
  const reg = ddLerComCache_(DD_CONFIG.SHEETS.REGS).find(r => String(r.cod) === String(cod));
  if (!reg || !ddPapelNoReg_(ctx, reg)) throw new Error('ACESSO NEGADO: você não tem acesso ao regulatório ' + cod + '.');
}

/* ============================== PÁGINA INICIAL ============================== */

/** Módulos a que o usuário logado tem acesso: Workgroup (DB_Membros) e Dicionário (DD_Usuarios). */
function acModulosDoUsuario_() {
  const email = AuthService.obterEmailUsuarioAtivo();
  let hub = false, dd = false;
  try { SheetRepo.inicializarBancoSeNecessario(); hub = AuthService.obterContexto().perfil !== 'VISITANTE'; } catch (e) { console.warn('Workgroup: ' + e.message); }
  try { dd = ddContexto_().perfil !== 'SEM_ACESSO'; } catch (e) { console.warn('Dicionário: ' + e.message); }
  return { email, hub, dd };
}

/**
 * Roteamento: acesso aos dois módulos mostra a escolha; a um só, entra direto nele;
 * a nenhum (ou ao módulo pedido na URL), mostra o formulário de solicitação de acesso.
 * @return {string} 'portal' | 'workgroup' | 'dicionario' | 'solicitar'
 */
function acRotear_(moduloPedido) {
  const m = acModulosDoUsuario_();
  if (moduloPedido === 'dicionario') return m.dd ? 'dicionario' : 'solicitar';
  if (moduloPedido === 'workgroup') return m.hub ? 'workgroup' : 'solicitar';
  if (m.hub && m.dd) return 'portal';
  if (m.dd) return 'dicionario';
  if (m.hub) return 'workgroup';
  return 'solicitar';
}

/** Página "Você ainda não tem acesso" com o formulário de solicitação (ou o status do pedido pendente). */
function acPaginaSolicitacao_(moduloPedido) {
  const m = acModulosDoUsuario_();
  const e = valEscHtml_;
  const pendente = m.email ? acLer_(DD_ACESSO.SOLICITACOES).filter(s => String(s.email).toLowerCase() === m.email && s.status === 'Pendente')
    .sort((a, b) => String(b.dataHora).localeCompare(String(a.dataHora)))[0] : null;
  const regs = ddLerComCache_(DD_CONFIG.SHEETS.REGS);
  const areas = {};
  regs.forEach(r => {
    const partes = ddcPastaReg(r).split('/');
    for (let i = 1; i < partes.length; i++) areas[partes.slice(0, i).join('/')] = true;
  });
  const opcoesEscopo = Object.keys(areas).sort().map(a => ({ v: 'AREA:' + a, t: '📁 ' + a.replace(/\//g, ' › ') }))
    .concat(regs.slice().sort((a, b) => String(a.cod).localeCompare(String(b.cod), 'pt-BR', { numeric: true }))
      .map(r => ({ v: 'REPORT:' + r.cod, t: r.cod + ' — ' + r.nome })));
  const topo = unicosLista_(Object.keys(areas).map(a => a.split('/')[0]));
  const url = ScriptApp.getService().getUrl();
  const outro = moduloPedido === 'dicionario' ? m.hub : moduloPedido === 'workgroup' ? m.dd : false;
  const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Solicitar acesso</title>
<style>
  *{box-sizing:border-box;font-family:'Inter','Segoe UI',Roboto,Helvetica,sans-serif}
  body{margin:0;min-height:100vh;background:#f1f5f9;color:#0f172a;display:flex;justify-content:center;padding:32px 16px}
  .card{background:#fff;border:1px solid #e2e8f0;border-radius:14px;max-width:620px;width:100%;padding:26px 28px;box-shadow:0 8px 30px rgba(15,23,42,.06)}
  h1{font-size:20px;margin:0 0 4px} .mut{color:#64748b;font-size:13px;margin:0 0 18px}
  label{display:block;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;margin:14px 0 4px}
  input,select,textarea{width:100%;border:1px solid #cbd5e1;border-radius:8px;padding:9px 10px;font-size:13.5px;background:#fff;color:#0f172a}
  textarea{min-height:80px;resize:vertical}
  .linha{display:flex;gap:16px;flex-wrap:wrap;font-size:13.5px} .linha label{display:flex;gap:6px;align-items:center;text-transform:none;font-size:13.5px;color:#0f172a;font-weight:500;margin:0}
  .linha input{width:auto}
  .chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px} .chip{background:#eff6ff;color:#1e40af;border-radius:999px;padding:3px 10px;font-size:12px;display:flex;gap:6px;align-items:center}
  .chip button{border:none;background:none;cursor:pointer;color:#1e40af;font-size:14px;padding:0}
  .add{display:flex;gap:8px} .add select{flex:1} .add button{white-space:nowrap}
  button.pri{background:#2563eb;color:#fff;border:none;border-radius:8px;padding:10px 16px;font-weight:600;cursor:pointer;font-size:14px;margin-top:18px}
  button.sec{background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:8px 12px;cursor:pointer}
  button:disabled{opacity:.55;cursor:not-allowed}
  .ok{background:#dcfce7;color:#166534;border-radius:10px;padding:14px 16px;font-size:14px}
  .aviso{background:#fef3c7;color:#92400e;border-radius:10px;padding:12px 14px;font-size:13px;margin-bottom:12px}
  .erro{color:#b91c1c;font-size:13px;margin-top:10px}
  a{color:#2563eb}
</style></head><body><div class="card">
  <h1>🔒 Você ainda não tem acesso</h1>
  <p class="mut">${m.email ? 'Logado como <b>' + e(m.email) + '</b>.' : ''} Preencha abaixo: o responsável recebe seu pedido por e-mail e você recebe a resposta também por e-mail.</p>
  ${outro ? `<div class="aviso">Você já tem acesso ao ${moduloPedido === 'dicionario' ? 'Workgroup' : 'Dicionário de Dados'}: <a target="_top" href="${e(url)}">abrir</a>.</div>` : ''}
  ${!m.email ? '<div class="aviso">Não foi possível identificar sua conta Google. Entre com a conta da instituição e abra o link de novo.</div>' : pendente ? `
    <div class="ok">⏳ Sua solicitação de ${e(pendente.dataHora)} está <b>pendente de análise</b>. Você receberá um e-mail quando ela for respondida.</div>` : `
  <form id="f" onsubmit="return false">
    <label>Nome completo *</label><input id="nome" maxlength="120" required>
    <label>Sua área *</label><select id="area"><option value="">Selecione…</option>${topo.map(a => `<option>${e(a)}</option>`).join('')}<option>Outra</option></select>
    <label>Módulo *</label>
    <div class="linha"><label><input type="checkbox" id="mDic" ${moduloPedido !== 'workgroup' ? 'checked' : ''}> Dicionário de Dados Regulatórios</label>
      <label><input type="checkbox" id="mHub" ${moduloPedido === 'workgroup' ? 'checked' : ''}> Workgroup</label></div>
    <div id="blocoDic">
      <label>Reports ou áreas que você precisa ver</label>
      <div class="add"><select id="selEscopo"><option value="">Escolha uma área ou um report…</option>${opcoesEscopo.map(o => `<option value="${e(o.v)}">${e(o.t)}</option>`).join('')}</select>
        <button type="button" class="sec" id="btnAdd">+ Adicionar</button></div>
      <div class="chips" id="chips"></div>
      <label>Preciso de</label>
      <div class="linha"><label><input type="radio" name="papel" value="CONSULTA" checked> Consulta</label>
        <label><input type="radio" name="papel" value="ENVIO"> Envio (sou Report Owner)</label></div>
    </div>
    <label>Justificativa *</label><textarea id="just" maxlength="1000" placeholder="Por que você precisa do acesso (função, reports que acompanha)"></textarea>
    <button class="pri" id="btnEnviar">Enviar solicitação</button>
    <div class="erro" id="erro"></div>
  </form>
  <div id="fim" class="ok" style="display:none"></div>`}
</div>
<script>
  var escopos = [];
  function el(id) { return document.getElementById(id); }
  function desenhar() {
    el('chips').innerHTML = escopos.map(function (s, i) {
      var o = el('selEscopo').querySelector('option[value="' + s.replace(/"/g, '') + '"]');
      return '<span class="chip">' + (o ? o.textContent : s).replace(/</g, '&lt;') + ' <button type="button" data-i="' + i + '">×</button></span>';
    }).join('');
  }
  if (el('f')) {
    el('btnAdd').onclick = function () { var v = el('selEscopo').value; if (v && escopos.indexOf(v) === -1) { escopos.push(v); desenhar(); } el('selEscopo').value = ''; };
    el('chips').onclick = function (ev) { var i = ev.target.getAttribute('data-i'); if (i !== null) { escopos.splice(Number(i), 1); desenhar(); } };
    el('mDic').onchange = function () { el('blocoDic').style.display = el('mDic').checked ? '' : 'none'; };
    el('mDic').onchange();
    el('btnEnviar').onclick = function () {
      var modulos = [];
      if (el('mDic').checked) modulos.push('Dicionário');
      if (el('mHub').checked) modulos.push('Workgroup');
      var papel = (document.querySelector('input[name=papel]:checked') || {}).value || 'CONSULTA';
      var dados = { nome: el('nome').value.trim(), area: el('area').value, modulos: modulos, escopos: escopos, papel: papel, justificativa: el('just').value.trim() };
      if (!dados.nome || !dados.area || !modulos.length || dados.justificativa.length < 10) { el('erro').innerText = 'Preencha nome, área, módulo e uma justificativa (mínimo de 10 caracteres).'; return; }
      el('btnEnviar').disabled = true; el('btnEnviar').innerText = 'Enviando…'; el('erro').innerText = '';
      google.script.run.withSuccessHandler(function (r) {
        el('f').style.display = 'none'; el('fim').style.display = 'block';
        el('fim').innerHTML = '✓ Solicitação enviada em ' + r.dataHora + '. Você receberá um e-mail quando ela for analisada.';
      }).withFailureHandler(function (err) {
        el('btnEnviar').disabled = false; el('btnEnviar').innerText = 'Enviar solicitação'; el('erro').innerText = err.message;
      }).apiSolicitarAcesso(dados);
    };
  }
</script></body></html>`;
  return HtmlService.createHtmlOutput(html).setTitle('Solicitar acesso').setFaviconUrl(APP_CONFIG.FAVICON_URL).addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function unicosLista_(l) { return Array.from(new Set(l.filter(Boolean))).sort(); }

/**
 * Pedido de acesso de quem ainda não tem (não exige cadastro). Grava em DD_Solicitacoes
 * e avisa por e-mail o responsável configurado. Uma solicitação pendente por pessoa.
 */
function apiSolicitarAcesso(dados) {
  const email = AuthService.obterEmailUsuarioAtivo();
  if (!email) throw new Error('Não foi possível identificar sua conta Google.');
  dados = dados || {};
  const nome = texto_(dados.nome, 120), area = texto_(dados.area, 80), justificativa = texto_(dados.justificativa, 1000);
  const modulos = (Array.isArray(dados.modulos) ? dados.modulos : []).filter(x => x === 'Dicionário' || x === 'Workgroup');
  const escopos = (Array.isArray(dados.escopos) ? dados.escopos : []).slice(0, 50).map(s => texto_(s, 200)).filter(s => /^(AREA|REPORT):/.test(s));
  if (!nome || !area || !modulos.length || justificativa.length < 10) throw new Error('Preencha nome, área, módulo e a justificativa.');
  const papel = enum_(dados.papel, DD_ACESSO.PAPEIS, 'CONSULTA');
  return acComLock_(() => {
    const lista = acLer_(DD_ACESSO.SOLICITACOES);
    if (lista.some(s => String(s.email).toLowerCase() === email && s.status === 'Pendente')) throw new Error('Você já tem uma solicitação pendente.');
    const sol = {
      id: 'SOL-' + Utilities.formatDate(new Date(), APP_CONFIG.TIMEZONE, 'yyyyMMdd-HHmmss') + '-' + Math.floor(100 + Math.random() * 900),
      dataHora: acAgora_(), email, nome, area, modulos: modulos.join(', '), escopos: escopos.join(' | '), papel, justificativa,
      status: 'Pendente', analisadoPor: '', analisadoEm: '', motivo: ''
    };
    lista.push(sol);
    acGravarTudo_(DD_ACESSO.SOLICITACOES, lista);
    acAvisarNovaSolicitacao_(sol);
    return { ok: true, dataHora: sol.dataHora };
  });
}

function acEnviarEmail_(para, assunto, html) {
  try {
    if (!para || MailApp.getRemainingDailyQuota() < 1) return false;
    MailApp.sendEmail({ to: para, subject: assunto, htmlBody: html, name: 'Dicionário de Dados Regulatórios' });
    return true;
  } catch (e) {
    console.warn('E-mail não enviado: ' + e.message);
    return false;
  }
}

function acAvisarNovaSolicitacao_(sol) {
  const e = valEscHtml_;
  const url = ScriptApp.getService().getUrl() + '?modulo=dicionario&config=solicitacoes';
  acEnviarEmail_(acConfig_().emailSolicitacoes, 'Solicitação de acesso: ' + sol.nome + ' (' + sol.modulos + ')',
    `<div style="font-family:Arial,sans-serif;font-size:14px;color:#0f172a">
      <h2 style="font-size:17px">Nova solicitação de acesso</h2>
      <table cellpadding="5" style="border-collapse:collapse">
        <tr><td><b>Nome</b></td><td>${e(sol.nome)}</td></tr><tr><td><b>E-mail</b></td><td>${e(sol.email)}</td></tr>
        <tr><td><b>Área</b></td><td>${e(sol.area)}</td></tr><tr><td><b>Módulos</b></td><td>${e(sol.modulos)}</td></tr>
        <tr><td><b>Reports/áreas</b></td><td>${e(sol.escopos.replace(/AREA:|REPORT:/g, '')) || '—'}</td></tr>
        <tr><td><b>Papel</b></td><td>${sol.papel === 'ENVIO' ? 'Envio (Report Owner)' : 'Consulta'}</td></tr>
        <tr><td><b>Justificativa</b></td><td>${e(sol.justificativa)}</td></tr></table>
      <p><a href="${e(url)}" style="background:#2563eb;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Analisar no app</a></p>
      ${sol.modulos.indexOf('Workgroup') > -1 ? '<p style="color:#64748b">O acesso ao Workgroup é concedido nas Configurações do Workgroup (cadastro de membros).</p>' : ''}
    </div>`);
}

/* ============================== ADMINISTRAÇÃO ============================== */

/** Tudo o que a área de Configurações usa. Somente Admin. */
function apiDDAdminObterAcessos() {
  ddExigirPerfil_(['ADMIN']);
  return {
    usuarios: acLer_(DD_ACESSO.USUARIOS),
    acessos: acLer_(DD_ACESSO.ACESSOS),
    solicitacoes: acLer_(DD_ACESSO.SOLICITACOES).slice().sort((a, b) => String(b.dataHora).localeCompare(String(a.dataHora))),
    config: acConfig_(),
    donoEmail: AuthService.obterEmailDonoDoApp(),
    versaoCache: CacheManager.obterVersaoAtual(DD_CONFIG.VERSION_KEY)
  };
}

/** Escopos válidos de concessão: pastas de área (e subáreas) e códigos de regulatório. */
function acEscoposValidos_() {
  const areas = {}, cods = {};
  ddLerComCache_(DD_CONFIG.SHEETS.REGS).forEach(r => {
    cods[String(r.cod)] = true;
    const partes = ddcPastaReg(r).split('/');
    for (let i = 1; i < partes.length; i++) areas[partes.slice(0, i).join('/').toLowerCase()] = partes.slice(0, i).join('/');
  });
  return { areas, cods };
}

/**
 * Cria ou atualiza usuários e SUBSTITUI as concessões de cada um. Somente Admin.
 * Usado para salvar um usuário, incluir vários de uma vez, copiar acessos e mudar perfil em massa.
 * @param {Array<{email, nome, perfil, ativo, abas?: Array<string>, acessos: Array<{escopoTipo, escopo, papel}>}>} lista
 *        abas: abas liberadas (todas = vazio na planilha); omitida, mantém a do cadastro
 * @param {{manterAcessos: boolean}} [opcoes] manterAcessos: só atualiza perfil/nome/ativo
 */
function apiDDAdminSalvarUsuarios(lista, opcoes) {
  const ctx = ddExigirPerfil_(['ADMIN']);
  opcoes = opcoes || {};
  if (!Array.isArray(lista) || !lista.length) throw new Error('Nenhum usuário para salvar.');
  if (lista.length > 500) throw new Error('Máximo de 500 usuários por vez.');
  const validos = acEscoposValidos_();
  const limpos = lista.map(u => {
    const email = acEmail_(u.email);
    if (!email) throw new Error('E-mail inválido: ' + u.email);
    const acessos = (Array.isArray(u.acessos) ? u.acessos : []).map(a => {
      const tipo = a.escopoTipo === 'REPORT' ? 'REPORT' : 'AREA';
      let escopo = tipo === 'REPORT' ? String(a.escopo || '') : ddcLimparPasta(a.escopo);
      if (tipo === 'REPORT' && !validos.cods[escopo]) throw new Error('Regulatório inexistente na concessão: ' + escopo);
      if (tipo === 'AREA') {
        if (!validos.areas[escopo.toLowerCase()]) throw new Error('Área inexistente na concessão: ' + escopo);
        escopo = validos.areas[escopo.toLowerCase()];
      }
      return { escopoTipo: tipo, escopo, papel: enum_(a.papel, DD_ACESSO.PAPEIS, 'CONSULTA') };
    });
    return { email, nome: texto_(u.nome, 120), perfil: enum_(String(u.perfil || '').toUpperCase(), DD_ACESSO.PERFIS, 'USUARIO'),
      ativo: u.ativo === 'Não' ? 'Não' : 'Sim', acessos, abas: acNormalizarAbas_(u.abas) };
  });
  return acComLock_(() => {
    const agora = acAgora_();
    const usuarios = acLer_(DD_ACESSO.USUARIOS);
    limpos.forEach(u => {
      const atual = usuarios.find(x => String(x.email).toLowerCase() === u.email);
      // abas não informada (copiar/conceder): mantém a do cadastro; usuário novo vê todas
      const abas = u.abas !== undefined ? u.abas : (atual ? String(atual.abas || '') : '');
      if (atual) Object.assign(atual, { nome: u.nome || atual.nome, perfil: u.perfil, ativo: u.ativo, abas, atualizadoEm: agora, atualizadoPor: ctx.email });
      else usuarios.push({ email: u.email, nome: u.nome, perfil: u.perfil, ativo: u.ativo, abas, criadoEm: agora, criadoPor: ctx.email, atualizadoEm: agora, atualizadoPor: ctx.email });
    });
    let versao = acGravarTudo_(DD_ACESSO.USUARIOS, usuarios);
    if (!opcoes.manterAcessos) {
      const emails = {};
      limpos.forEach(u => { emails[u.email] = true; });
      let seq = Date.now();
      const acessos = acLer_(DD_ACESSO.ACESSOS).filter(a => !emails[String(a.email).toLowerCase()]);
      limpos.forEach(u => u.acessos.forEach(a => acessos.push(Object.assign({ id: 'AC-' + (seq++).toString(36), email: u.email }, a))));
      versao = acGravarTudo_(DD_ACESSO.ACESSOS, acessos);
    }
    return Object.assign(apiDDAdminObterAcessosSemCheck_(), { ok: true, versaoCache: versao, salvos: limpos.length });
  });
}

function apiDDAdminObterAcessosSemCheck_() {
  return {
    usuarios: acLer_(DD_ACESSO.USUARIOS), acessos: acLer_(DD_ACESSO.ACESSOS),
    solicitacoes: acLer_(DD_ACESSO.SOLICITACOES).slice().sort((a, b) => String(b.dataHora).localeCompare(String(a.dataHora))),
    config: acConfig_(), donoEmail: AuthService.obterEmailDonoDoApp()
  };
}

/** Remove usuários e as concessões deles. Somente Admin. O dono do app continua Admin mesmo sem cadastro. */
function apiDDAdminRemoverUsuarios(emails) {
  ddExigirPerfil_(['ADMIN']);
  const alvo = {};
  (Array.isArray(emails) ? emails : []).forEach(e => { const x = acEmail_(e); if (x) alvo[x] = true; });
  if (!Object.keys(alvo).length) throw new Error('Nenhum usuário para remover.');
  return acComLock_(() => {
    acGravarTudo_(DD_ACESSO.USUARIOS, acLer_(DD_ACESSO.USUARIOS).filter(u => !alvo[String(u.email).toLowerCase()]));
    const versao = acGravarTudo_(DD_ACESSO.ACESSOS, acLer_(DD_ACESSO.ACESSOS).filter(a => !alvo[String(a.email).toLowerCase()]));
    return Object.assign(apiDDAdminObterAcessosSemCheck_(), { ok: true, versaoCache: versao });
  });
}

/**
 * Aprova ou recusa uma solicitação (a concessão em si é salva antes por apiDDAdminSalvarUsuarios).
 * Recusa exige motivo. Avisa o solicitante por e-mail. Somente Admin.
 */
function apiDDAdminAnalisarSolicitacao(id, decisao, motivo) {
  const ctx = ddExigirPerfil_(['ADMIN']);
  const status = decisao === 'Aprovada' ? 'Aprovada' : decisao === 'Recusada' ? 'Recusada' : '';
  if (!status) throw new Error('Decisão inválida.');
  motivo = texto_(motivo, 500);
  if (status === 'Recusada' && motivo.length < 3) throw new Error('Informe o motivo da recusa.');
  return acComLock_(() => {
    const lista = acLer_(DD_ACESSO.SOLICITACOES);
    const sol = lista.find(s => s.id === String(id));
    if (!sol) throw new Error('Solicitação não encontrada.');
    if (sol.status !== 'Pendente') throw new Error('Esta solicitação já foi analisada.');
    Object.assign(sol, { status, motivo, analisadoPor: ctx.email, analisadoEm: acAgora_() });
    const versao = acGravarTudo_(DD_ACESSO.SOLICITACOES, lista);
    const url = ScriptApp.getService().getUrl();
    const e = valEscHtml_;
    acEnviarEmail_(sol.email, status === 'Aprovada' ? 'Seu acesso foi aprovado' : 'Sua solicitação de acesso foi recusada',
      `<div style="font-family:Arial,sans-serif;font-size:14px;color:#0f172a">
        <p>Olá, ${e(sol.nome)}.</p>
        ${status === 'Aprovada' ? `<p>Sua solicitação de acesso (${e(sol.modulos)}) foi <b>aprovada</b>.</p>
          <p><a href="${e(url)}" style="background:#2563eb;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Abrir o app</a></p>`
          : `<p>Sua solicitação de acesso (${e(sol.modulos)}) foi <b>recusada</b>.</p><p>Motivo: ${e(motivo)}</p>`}
        ${motivo && status === 'Aprovada' ? '<p>Observação: ' + e(motivo) + '</p>' : ''}
      </div>`);
    return Object.assign(apiDDAdminObterAcessosSemCheck_(), { ok: true, versaoCache: versao });
  });
}

/** Configurações gerais (e-mail que recebe as solicitações e pasta raiz no Drive). Somente Admin. */
function apiDDAdminSalvarConfig(cfg) {
  ddExigirPerfil_(['ADMIN']);
  cfg = cfg || {};
  const email = acEmail_(cfg.emailSolicitacoes);
  if (!email) throw new Error('Informe um e-mail válido para receber as solicitações.');
  const raiz = String(cfg.driveRaizId || '').trim();
  const idRaiz = (/[-\w]{15,}/.exec(raiz.replace(/^.*\/folders\//, '')) || [''])[0];
  if (!idRaiz) throw new Error('Informe a pasta raiz do Drive (link ou ID).');
  try { DriveApp.getFolderById(idRaiz).getName(); } catch (e) { throw new Error('Não consegui abrir a pasta raiz do Drive com a conta do app: ' + e.message); }
  return acComLock_(() => {
    const versao = acGravarTudo_(DD_ACESSO.CONFIG, [{ chave: 'emailSolicitacoes', valor: email }, { chave: 'driveRaizId', valor: idRaiz }]);
    return Object.assign(apiDDAdminObterAcessosSemCheck_(), { ok: true, versaoCache: versao });
  });
}
