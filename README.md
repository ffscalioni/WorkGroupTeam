# Workspace Team Hub v4.0 (Enterprise Modular Edition)

Aplicativo Web Serverless para gestão visual de **Times Configuráveis, Objetivos Estratégicos, Projetos/Iniciativas, Tarefas com Dependências, Agendamento Futuro e Rotinas Recorrentes com Checklists**.

## Arquitetura do Projeto (`src/`)
- **Backend (`.gs`):**
  - `Config.gs`: Variáveis globais de sistema, nomes de abas, TTL de cache e tamanho de página.
  - `Utils.gs`: Classe utilitária com parsers bidirecionais (Planilha Amigável <-> Objetos JS).
  - `CacheManager.gs`: Motor de Cache em Memória RAM do Servidor (`CacheService`) paginado em chunks de 50 itens.
  - `SheetRepo.gs`: Repositório de leitura/escrita em lote no Google Sheets com proteção de concorrência (`LockService`).
  - `AuthService.gs`: Controle de acesso e filtro de visibilidade (`PUBLICO`, `TIME`, `RESTRITO`).
  - `NotificationService.gs`: Alertas automáticos por e-mail com trava de cota diária (`MailApp`).
  - `Controllers.gs`: Endpoints expostos para chamadas assíncronas (`google.script.run`) sem refresh.
  - `Triggers.gs`: Rotinas agendadas (Time-Driven) para aquecimento do cache e gatilho `onEdit`.
  - `Main.gs`: Ponto de entrada (`doGet`), helper `include()` e menu na planilha.
- **Frontend (`.html`):**
  - `AppShell.html`, `Styles.html`, `View_Kanban.html`, `View_Rotinas.html`, `View_Hierarquia.html`, `View_Relatorios.html`, `View_Config.html`, `Modal_Tarefa.html`, `Modal_CommandPalette.html`, `ClientCore_JS.html`.

## Página inicial e acesso
- **Roteamento (`acRotear_` em `src/AcessoDicionario.gs`):** quem tem acesso aos dois módulos vê a página de escolha; quem tem acesso a um só entra direto nele; quem não tem acesso (ou abre `?modulo=` de um módulo que não tem) vê o formulário **Solicitar acesso**. O Workgroup usa `DB_Membros`; o Dicionário usa o próprio cadastro (`DD_Usuarios`). O dono do Web App é sempre Administrador.
- **Solicitação de acesso:** grava em `DD_Solicitacoes` e manda e-mail para o endereço configurado (padrão: fabricio.scalionidesousa.contractor@bbva.com) com o botão "Analisar no app", que abre Configurações › Solicitações. Uma solicitação pendente por pessoa; quem já pediu vê o status. Aprovação e recusa (com motivo) avisam o solicitante por e-mail.

## Dicionário de Dados — perfis e Configurações
- **Perfis:** **Administrador** (vê e envia tudo e é o único com ⚙️ Configurações), **Gestor** (vê todos os regulatórios e edita o conteúdo; registra envio só se tiver o papel Envio) e **Usuário** (vê só o que foi concedido).
- **Concessões** (`DD_Acessos`): por **área** (pasta do Drive; vale para tudo abaixo dela, inclusive reports criados depois) ou por **report**, com o papel **Consulta** ou **Envio (Report Owner)**. Concessões só somam acesso.
- **⚙️ Configurações** (ícone no cabeçalho, com o número de solicitações pendentes):
  - **Usuários:** busca e filtros, painel lateral com a árvore de áreas e reports (marcar = conceder; papel ao lado; ramos com algo marcado abrem sozinhos; rodapé com o acesso efetivo), "+ Adicionar usuários" (vários e-mails de uma vez), "Copiar acessos de…" e ações em massa (conceder, alterar perfil, remover).
  - **Solicitações:** "Aprovar…" abre o painel já preenchido com o pedido; "Recusar" pede o motivo.
  - **Geral:** e-mail que recebe as solicitações, pasta raiz do Drive compartilhado, botão "Verificar e criar as pastas de todos os reports", pasta de cada report e feriados nacionais considerados.
- Todos os dados do Dicionário (inventário, campos, checks, lineage, validações, issues e envios) são filtrados no servidor pelo acesso de quem chama.

## Dicionário de Dados — aba "📬 Envios"
- **Monitor:** tabela agrupada por área com indicadores clicáveis. Situação com cor, ícone e texto:
  - ○ **Não iniciado** (cinza): nenhum envio registrado; o monitor começa a contar no primeiro envio.
  - ◷ **No prazo** (amarelo): janela aberta e sem envio da data-base cobrada ("Faltam N dias úteis", "Vence hoje").
  - ✓ **Enviado** (verde): a data-base cobrada já foi enviada; enviado depois do prazo leva a marca "⚑ N d.u. de atraso".
  - ! **Atrasado** (vermelho): passou do prazo sem envio.
  - ⟳ **Por evento**: sem contagem de prazo.
- **Prazo:** a data-base cobrada é o último período encerrado (ex.: 3040, mensal, em dezembro cobra novembro até o 9º dia útil de dezembro). Dias úteis com os feriados nacionais (inclui Carnaval, Sexta-feira Santa e Corpus Christi). A regra vem dos campos "Regra do prazo" do inventário; vazios, ela é interpretada do texto do prazo ("Até 9º dia útil do mês seguinte", "Até o dia 18 do mês subsequente", "60 dias"...). O formulário do regulatório mostra a prévia.
- **Popup do report:** prazo, responsáveis, ciclo atual e histórico dos envios (data-base, data, no prazo ou com atraso, quem registrou, links do arquivo, das evidências e da pasta).
- **Registrar envio** (papel Envio): report, data-base (a esperada vem preenchida), arquivo enviado e evidências (do computador, em partes de 5 MB, ou copiados de um link do Drive), data/hora do envio ao regulador, observação e confirmação. Data-base já enviada só como **retificação**.
- **Pastas no Drive compartilhado:** `<área>/<subárea>/CADOC/<número>/<data-base>/` (evidências em `Evidências/`), criadas se não existirem. A pasta de cada report vem do campo "Pasta no Drive" do inventário; vazio, é deduzida da área (ex.: Risco Crédito → Riscos, Contabilidade → Finance/Contabil, ALM → Finance/ALM).
- **Código compartilhado:** as regras de pasta, papel, prazo e dias úteis ficam no bloco `DD_COMUM` de `Dicionario.html`; o `build.js` copia esse bloco para o backend, então a tela e o servidor calculam igual.
- **Permissões novas no Apps Script:** e-mail (`MailApp`) e chamadas externas (`UrlFetchApp`, para o upload resumível no Drive).

## Dicionário de Dados — arquivos de apoio (Configurações › Arquivos de apoio)
- **Para que servem:** dados de referência que as regras de data quality consultam por **etiqueta** (ex.: COSIF, CADASTRO, PTAX). No texto do check, cite a etiqueta ("igual ao saldo da conta no arquivo COSIF"); o Gemini Nano recebe as colunas e **2 linhas de exemplo** de cada arquivo de apoio (os citados no check primeiro) e o **1º elemento do XML** validado, para achar a coluna-chave e derivar a chave (ex.: `sub(Contrt, 3, len(Contrt) - 5)` = NUMERO). Os dados ficam no navegador: o Gemini Nano roda no próprio Chrome. **Janela auxiliar:** o Apps Script abre a tela num iframe de outro domínio e o Chrome bloqueia o Gemini Nano ali (Permissions-Policy `language-model`); por isso "Gerar regras com Gemini Nano" abre uma pequena janela (pop-up, precisa estar permitido para o site), de nível superior e da mesma origem, onde o Gemini roda. No 1º uso, o botão "Ativar o Gemini Nano" dessa janela inicia o download do modelo (exigência do Chrome); a janela fecha sozinha no fim.
- **Funções nas regras:** `apoio('ETIQUETA', 'colunaChave', valor, 'colunaRetorno')` (1º valor encontrado), `existeApoio('ETIQUETA', 'coluna', valor)`, `somaApoio('ETIQUETA', 'colunaSoma', 'colunaFiltro', valor)` (sem filtro, soma tudo), `contaApoio(...)` e `valoresApoio(...)`. Nome de coluna sem diferenciar maiúsculas; números no formato brasileiro (1.234,56) são reconhecidos. Somar dois arquivos: `somaApoio('A', ...) + somaApoio('B', ...)`.
- **Período:** cada etiqueta tem uma **coluna de período** (sugerida automaticamente; aceita AAAA-MM, AAAA-MM-DD, DD/MM/AAAA, MM/AAAA, AAAAMM, AAAAMMDD e data do Excel). Na validação só entram as linhas da data-base do XML validado. Sem dados dessa data-base, a regra termina como ERRO com o motivo. A coluna de período pode ser **trocada na tabela de Configurações** (seletor na coluna Período), sem subir o arquivo de novo: os períodos são recalculados no navegador (`apiDDApoioAlterarPeriodo`, só Admin).
- **Formatos:** texto delimitado (.csv, .txt, .tsv; separador e codificação automáticos ou escolhidos; linha do cabeçalho), JSON (lista de registros ou JSON por linha; objetos aninhados viram "a.b"), XML (um elemento por registro, com os atributos do pai e da raiz) e Excel .xlsx/.xlsm (escolha da aba). O arquivo é lido no navegador, sem biblioteca externa.
- **Versões:** subir de novo a mesma etiqueta permite **sobrepor só os períodos do arquivo novo** (mantém os demais) ou **substituir tudo**. A versão anterior vai para a lixeira do Drive.
- **Onde ficam:** catálogo na aba `DD_Apoio` (RAM do servidor + planilha); dados normalizados e compactados (gzip) na pasta `_Dicionário - Arquivos de apoio` dentro da pasta raiz do Drive compartilhado; versões de até 2 MB compactados também na RAM do servidor; cada navegador guarda a versão vigente no IndexedDB e só baixa de novo quando muda (download em partes de 5 MB).
- **Endpoints** (`src/ArquivosApoio.gs`): `apiDDApoioListar` e `apiDDApoioBaixarParte` (qualquer usuário do Dicionário); `apiDDApoioIniciarUpload`, `apiDDApoioRegistrar` e `apiDDApoioExcluir` (somente Admin).

## Dicionário de Dados — aba "🧪 Validar arquivo"
Valida um arquivo regulatório XML contra os data quality checks **dos campos CDE** do reporte escolhido. O resultado segue o formato do relatório do script `dq_cadoc3040.py`: indicadores, perímetro, conformidade por dimensão, cobertura por campo CDE, resultado por verificação (com as ocorrências) e DQs não executados com o motivo.
- **O XML não sai do navegador:** é lido em partes de 4 MB (`File.slice`), então arquivos grandes não travam a tela. Ao servidor vão só as regras e o resumo do resultado.
- **Regra executável de cada check, nesta ordem:** 1) coluna `regraExec` de `DD_Quality_Checks` (salva na base); 2) **regra padrão do reporte** (gabarito revisado no código; hoje existe para o 3040 e reproduz as verificações do `dq_cadoc3040.py` que dá para fazer só com o XML); 3) regra escrita pelo **Gemini Nano do Chrome** a partir do texto do check (Prompt API, guardada no navegador até alguém salvá-la na base); 4) regra **automática** deduzida do texto do check. Checks que dependem de outra fonte (Cadastro Central, tabelas consolidadas, data-base anterior, COSIF, PTAX, Change...) aparecem como "não executados", com a categoria e o motivo.
- **Checks com a mesma regra** viram uma verificação só, com todos os DQs cobertos (como no relatório do Python).
- **Status:** FALHA = prioridade Alta com ocorrências; ALERTA = prioridade Média/Baixa com ocorrências; N/A = nenhum registro aplicável; NÃO EXECUTADA = sem regra executável.
- **Formato da regra (JSON, versão 2):** `{"v":2,"nome":"...","escopo":"Op","filtro":"qtd('Inf') == 0","teste":"preenchido(ProvConsttd)","chave":"IPOC","encontrado":"ProvConsttd","esperado":"valor"}`. Em vez de `teste`: `unico` (valor que não pode repetir) ou `grupo: {por, conta}` com `$n` no teste. Não executável: `{"v":2,"manual":true,"categoria":"Fonte externa","motivo":"..."}`. As expressões aceitam atributos (`Tp`, `Cli.Tp`, `raiz.CNPJ`, `ContInstFinRes4966.VlrContBr`), operadores (`== != < <= > >= && || ! in [..] + - * / ? :`), variáveis (`$dtBase`, `$fimMes`, `$mesAtual`, `$hoje`, `$arquivo`) e funções (`preenchido`, `regex`, `data`, `dias`, `cpf`, `cnpj`, `zeros`, `qtd`, `valor`, `valores`, `anexo` etc.). São interpretadas por um leitor próprio, sem `eval`. A versão 1 (`{"tipo":"dominio","elemento":"Cli","atributo":"TpCtrl","valores":["01","02"]}`) continua aceita.
- **Estrutura:** confere a codificação, o elemento raiz, a abertura e o fechamento das tags, o `TotalCli` contra a quantidade de `<Cli>` (verificação INT-01) e a data-base.
- **Ocorrências** (até 50 por verificação na tela e 10 no PDF) aparecem com CPF/CNPJ mascarados.
- **Ativar / inativar e alterar** (popup do campo › Data quality checks, Gestor/Admin): **⏸️ Inativar** grava `ativo = NAO` na aba `DD_Quality_Checks` e o check deixa de ser executado e de aparecer no resultado (nem gera issue); **▶️ Ativar** volta a executá-lo. **✏️ Alterar** muda tipo, prioridade e descrição; se a descrição mudar, a regra executável gravada é limpa para ser gerada de novo.
- **Clique numa linha do relatório** (ou num código de DQ na cobertura e nos não executados) para abrir o data quality check: descrição, campo, dimensão, prioridade, regra usada, resultado e ocorrências.
- **Dimensões de qualidade:** a lista Tipo/dimensão do check traz as 12 dimensões da Resolução Conjunta nº 18/2025 (acessibilidade, acurácia, adaptabilidade, clareza, comparabilidade, completude, confiabilidade, consistência, integridade, rastreabilidade, relevância e tempestividade; constante `DDC_DIMENSOES_RC18` no bloco DD_COMUM). O gráfico "Conformidade por dimensão" (tela e PDF) mostra sempre as 12 — sem DQ ou sem execução ficam vazias — e, depois, os tipos antigos fora do RC18.
- **O PDF tem os mesmos gráficos da tela:** cartões coloridos de indicadores, barra de status dos DQs, selos da estrutura e barras de conformidade por dimensão.
- **Origem de cada regra:** o relatório mostra "Regra: Base (gravada na planilha)" ou "Padrão do reporte / Gemini Nano / Automática (não gravada na planilha)". O botão **💾 Salvar regras na base** grava na coluna `regraExec` as regras que hoje vêm do padrão, do Gemini ou da regra automática. Ordem: base › padrão executável › Gemini › padrão não executável (fonte externa) › automática.
- **3040 com o CONTRATOS_EM_SER:** com a etiqueta `CONTRATOS_EM_SER` cadastrada (coluna de período = DATA-BASE), o padrão do 3040 confere DQ-344 (DtContr = DATA-MN), DQ-346 (DtVencOp = DATA-LQ), DQ-349/DQ-209 (VlrContr = VALOR-ME × PTAX de compra), DQ-429 (perda) e DQ-467 (DetCli no CNPJ), só nas operações ativas. O contrato é localizado pela coluna NUMERO (Contrt = ACC/ACE + NUMERO + ano). Sem o arquivo de apoio, o padrão também executa só com o XML: DQ-376 (Contrt com 1–40 posições, sem preenchimento; a estabilidade entre data-bases não), DQ-403/404 (saldo devedor = soma dos `Venc`, presente nas ativas e sem negativos; a conciliação COSIF segue no DQ-230), DQ-405 (`Venc` com atributos v20…v330) e DQ-218 (vértice do vencimento final e da próxima parcela contado do último dia do mês, função `vertice(dias)`). **Regra gravada inválida** (ex.: `unico` com condição, que marcava todos os registros como repetidos) é ignorada com aviso no topo da lista e no relatório; o servidor e a tela recusam gravar `unico` com condição, e `esperado` com `=` aceita até 1000 caracteres (antes era cortado em 200 e quebrava a regra). Novas funções de regra: `dataIso(x)` e `ptax(moeda, 'compra'|'venda')` — a PTAX de fechamento do último dia útil da data-base vem do BCB (Olinda) pelo servidor (`apiDDPtax`, guardada 6 h na RAM).
- **PDF:** o conversor do Drive ignora fundo em `div`/`span` e em tabelas aninhadas; as cores do PDF ficam em células de tabelas de primeiro nível (`bgcolor`) e na cor do texto.
- **Reabrir uma validação:** clique numa linha de "Validações registradas" para carregar na tela o resultado completo (indicadores, gráficos, tabelas, ocorrências e detalhe dos checks). Ao registrar, o resultado é guardado compactado no Drive (coluna `resultadoId` de `DD_Validacoes`, criada sozinha) e na RAM do servidor; endpoint `apiDDObterValidacao`. Validações registradas antes desta versão só têm o PDF.
- **Registrar validação** gera um PDF no Drive, na pasta "DD - Validações de Arquivos Regulatórios" (criada no 1º uso, ID em `DD_VAL_PASTA_ID` nas Script Properties), grava uma linha na aba `DD_Validacoes` e abre um **issue de data quality** por verificação com falha (FALHA, ALERTA ou ERRO) na aba `DD_Issues` da planilha do Dicionário.
- **Endpoints** (`src/ValidacaoArquivo.gs`): `apiDDSalvarRegraCheck` e `apiDDSalvarRegrasEmLote` (Gestor/Admin), `apiDDListarValidacoes`, `apiDDRegistrarValidacao`, `apiDDListarIssues` e `apiDDTratarIssue` (qualquer membro; reabrir um issue tratado só Gestor/Admin).

## Dicionário de Dados — aba "🚩 Issues de data quality"
- Um issue por verificação com falha em cada validação registrada, com os DQs, o critério, as falhas e as ocorrências (mascaradas).
- **Agrupado por reporte e por análise** (data e hora da validação, arquivo, data-base, quem validou e o PDF). Indicadores de pendentes, tratados e análises com pendência; a aba mostra o número de pendentes.
- **Tratar:** clique no issue, registre a **justificativa** e a **ação** e marque como tratado (as duas são obrigatórias). Dá para salvar antes de marcar. Fica gravado quem tratou e quando.
- **Issues tratados** aparecem numa lista própria; Gestor ou Admin pode reabrir um issue.
- Mesmo padrão do Hub: a tela muda na hora e grava em segundo plano (1º RAM do servidor, 2º planilha); edição manual na aba `DD_Issues` recarrega a RAM pelo gatilho onEdit.
- **Permissão nova:** o projeto passa a usar o Drive (`DriveApp`). Na 1ª execução depois da atualização, o Apps Script pede para autorizar o acesso ao Drive.

## Como Subir para o Google Apps Script via VS Code
1. Instale as dependências: `npm install`
2. Faça login no Google Clasp: `npx clasp login`
3. Configure o arquivo `.clasp.json` com o seu `scriptId` apontando para `"rootDir": "./src"`
4. Envie os arquivos: `npm run push`
