# DESIGN.md · Zapet

> Se este arquivo e o código discordarem, o código vale até a pessoa decidir. Anote o conflito em "Perguntas em aberto".
> Fonte das decisões de produto: [SPEC.md](SPEC.md) (IDs `D-xx`).

## Produto
Zapet é uma API de instâncias de WhatsApp para quem constrói apps com IA (Lovable, Bolt, Cursor, Claude Code). Tem três superfícies:
- **Painel** (`app.zapet.com.br`): usado **no computador**, geralmente ao lado do Lovable ou do Cursor (desktop de 1280 px como referência, deve funcionar a partir de 1024 px). Tarefa principal: **enviar a 1ª mensagem em menos de 5 minutos** (D-70), depois acompanhar instâncias, webhooks e Inbox.
- **Link de conexão** (`conectar.zapet.com.br`): aberto **no celular** do cliente final (390 px), que só escaneia o QR e vê "conectado". É a única tela que o cliente final da agência vê.
- **Site + doc** (`zapet.com.br`, `docs.zapet.com.br`): desktop e celular. O site vende, a doc ensina humanos e agentes de IA.

## Público e voz
- **Quem:** vibecoders iniciantes (sabem pouco de API e programam "conversando" com a IA) e freelancers e agências pequenas que constroem para clientes.
- **Voz: "amigo que entende de tech".** Calor sem bobeira. Usa "você", frases curtas e verbos de ação. Explica o termo técnico na primeira vez que aparece ("webhook, o endereço do seu app que recebe as mensagens"). Sem gíria forçada, sem trocadilho de pet nos textos da interface. Erros dizem o que aconteceu e o que fazer em seguida.
  - ✅ "Pronto! Seu WhatsApp está conectado. Agora é só mandar a primeira mensagem."
  - ✅ "O WhatsApp encerrou a sessão deste número. Você pode reconectar ou usar outro número, sem custo." (D-34)
  - ❌ "Au au! 🐾 Mensagem entregue!" · ❌ "Erro 409: instance state conflict."
- **Idioma:** interface e doc em **pt-BR**. Código, nomes de campos e `code` de erro em inglês (D-17).
- **Formatos:** datas `09/12/2026`, horas `14h30`, dinheiro `R$ 37` / `R$ 39,90`, telefone exibido como `+55 11 99999-9999`.

## Clima
**Palavras:** acolhedor, nítido/preciso, rápido/leve.
**Nunca parecer:** dashboard SaaS genérico (cards cinza, gráficos de enfeite, template de admin) · infantil/brinquedo (mascote fofo demais, cores de app de criança) · painel técnico intimidador (estilo AWS/Evolution Manager, siglas, JSON cru na cara, menus densos).

**Princípio central:** *ferramenta séria, companheiro caloroso.* A interface é sóbria e precisa. O calor vem do mascote e das palavras, não de enfeite.

**Direção visual escolhida: C "Companheiro"** (2026-12-09): painéis brancos flutuando sobre um canvas cinza **neutro** (nunca bege), preto forte, botões e navegação em **pílula** (como no Grok Bot), sombras quase imperceptíveis nos painéis. O mascote **não** é o sistema de status das instâncias.

## Marca
- **Nome:** Zapet ("zap" + "pet").
- **Mascote:** um **cachorro vira-lata caramelo brasileiro**, em **sticker 3D** (render 3D suave, borda branca de adesivo, fundo transparente), gerado no image-gen do ChatGPT. Forma simples, **dois olhos** e orelhinhas caídas, sem boca. É sempre **imagem** (PNG/WebP), nunca desenhado em CSS. Ele aparece em quase todos os momentos da jornada (D-31) e **"espia" a interface pelas bordas de cards e modais** (como no agentes.chat): onboarding, estados vazios, carregamento, sucesso, erros amigáveis e avisos de cobrança.
  - **Poses (as 6 existentes em `design/mascote/`, D-111):** comemorando (sucesso, 1ª mensagem) · curioso (dúvida, suporte) · dormindo (desconectada, vazio) · esperando (carregando) · espiando (bordas de cards e modais) · preocupado (erro, cobrança).
  - **Nome do mascote: Zapinho** (D-111).
- **Cores:**
  - **Valores em [design/tokens.css](design/tokens.css)**, guia visual em [design/guide-foundations.html](design/guide-foundations.html).
  - **Primário: preto** `#121212` (no escuro inverte para off-white `#F2F2F0` com texto preto).
  - **Neutros sem bege:** canvas `#F1F1EF`, painéis `#FFFFFF`.
  - **Caramelo não é cor de interface:** é do mascote. Na UI aparece só no momento de celebração (1ª mensagem enviada), com `accent-bg` + `accent-strong`.
  - **Exceção: o site (zapet.com.br) usa o caramelo como cor de marca** (tokens `--site-*`, 2026-12-10). Ali ele aparece em blocos, faixas e na pílula do título. O painel continua sóbrio.
  - **Status:** verde/âmbar/vermelho só para status, sempre ponto + texto.
- **Tipografia:** **Figtree** (interface e títulos, 800 nos títulos) + **JetBrains Mono** (código, IDs, keys).
- **Logo:** wordmark "zapet" em Figtree 800, minúsculo, + o sticker do Zapinho como símbolo (favicon, avatar de redes) (D-111).
- **Sistema de design no código:** nenhum (projeto novo).

## Referências
- **agentes.chat:** pegar o **mascote "espiando" a interface** pelas bordas dos cards e a **UI sóbria sobre um mundo lúdico** (cards limpos, botões pretos, sans + mono). Evitar o **céu pixelado com dithering** no fundo, a **paleta azul + pêssego** e o **app escuro estilo Slack** como interface principal.
- **Grok Bot (x.ai):** pegar o **mascote mínimo** (forma + cor sólida + dois olhos), o **ponto de status vivo** (verde = ativo) e a **página branca, preto forte e muito respiro**. Evitar a **frieza monocromática** (precisa de calor: caramelo + off-white quente) e os **painéis lilás**.

### Folhas de referência aprovadas (2026-12-09)
Imagens geradas a partir deste brief e aprovadas pelo fundador. Elas servem de **referência de clima, mascote e composição**. Os valores exatos (cores, fontes, espaçamentos) valem só depois de definidos nos fundamentos.
- [01 · Fundamentos da marca](design/referencias/01-fundamentos-da-marca.webp): essência, clima, paleta proposta, tipografia, voz, mascote.
- [02 · Mascote e linguagem visual](design/referencias/02-mascote-e-linguagem-visual.webp): anatomia do mascote, as 7 poses, como ele espia a interface, regras visuais, movimento.
- [03 · Aplicação em produto](design/referencias/03-aplicacao-em-produto.webp): painel claro e escuro, link de conexão mobile, padrões de interface.

**Não seguir destas imagens (conflitam com a spec ou com decisões posteriores):**
- **Paleta bege/creme e caramelo espalhado:** substituídos pela direção C (neutros sem bege).
- **Mascote em vetor chapado:** agora é sticker 3D.
- **Logo do WhatsApp** nos cards, botões e instâncias: proibido pelo D-60. Use um ícone neutro (celular, balão de conversa) ou o próprio mascote.
- **Payload de exemplo** (`"from"`, `"message"`): não é o contrato do Zapet. Use o evento `message.received` com o objeto `chat` `{chat_id, type, phone, name}` (D-19, D-24).
- **Link de conexão** mostrando "Conectado" e o botão "Conectar WhatsApp" ao mesmo tempo: os estados dessa tela serão definidos no design dela.

## Restrições
- **Plataformas:** painel desktop-first (1280 px, funciona a partir de 1024 px). Link de conexão mobile-first (390 px). Site e doc responsivos.
- **Temas:** **claro e escuro desde o início.** O escuro é um tema derivado dos mesmos tokens (preto quente/grafite, não azul-marinho), não um "app escuro estilo Slack". Os dois passam no WCAG AA.
- **Acessibilidade:** WCAG 2.2 AA, foco visível em tudo, alvos de toque ≥ 44 px no link de conexão, status nunca indicado só por cor (ponto + texto). *(confirmado, D-111)*
- **Movimento:** **mascote vivo, UI contida.** O mascote pisca, abana o rabo ao conectar e pula na 1ª mensagem. Transições da interface de 150–200 ms. Com `prefers-reduced-motion`, todas as animações do mascote viram poses estáticas.
- **Ícones:** um único conjunto de ícones de traço: **Lucide** *(confirmado, D-111)*.
- **Código na tela:** sempre em blocos com botão "Copiar" e abas por linguagem (curl, JS, Python). O JSON cru só aparece quando a pessoa pede ("ver payload").

## Registro de decisões
- 2026-12-09 — Voz "amigo que entende de tech" — o leigo precisa de calor e de explicação, o pagante de confiança.
- 2026-12-09 — Mascote: vira-lata caramelo brasileiro, vetor chapado, forma + olhos — único no mercado, acolhedor e nítido em qualquer tamanho.
- 2026-12-09 — Primário preto + acento caramelo, verde só para status — sobriedade de dev-tool sem a frieza monocromática, e distância do verde de "disparador".
- 2026-12-09 — Claro e escuro desde o início — o painel fica ao lado de IDEs que muitos usam no escuro.
- 2026-12-09 — Mascote animado, interface contida — combina com "rápido/leve".
- 2026-12-09 — DESIGN.md aprovado + 3 folhas de referência aprovadas e guardadas em `design/referencias/` — referência visual comum para humanos e agentes.
- 2026-12-09 — 1ª versão dos fundamentos rejeitada — bege/creme demais (cara de folheto), caramelo espalhado como tinta, genérica.
- 2026-12-09 — Escolhida a direção C "Companheiro" sem o mascote como status — painéis flutuantes sobre cinza neutro e pílulas pretas dão personalidade sem enfeite; o status continua ponto + texto.
- 2026-12-09 — Mascote passa de vetor chapado para **sticker 3D** (substitui a decisão anterior) — mais presença e calor; gerado no ChatGPT.
- 2026-12-09 — Fonte Figtree + JetBrains Mono; caramelo restrito ao mascote e ao momento de celebração.
- 2026-12-09 — Fundamentos da direção C aprovados ([design/tokens.css](design/tokens.css), [design/guide-foundations.html](design/guide-foundations.html)).
- 2026-12-09 — Componentes lote 1 aprovados em [design/guide-components.html](design/guide-components.html) (botão, campo, status, navegação, painel, checklist, código, linha de instância).
- 2026-12-09 — Mascote aprovado: 6 poses em sticker 3D em `design/mascote/` (espiando, comemorando, curioso, esperando, preocupado, dormindo); folha original em `design/mascote/folha-poses.webp`.
- 2026-12-09 — Componentes lote 2 aprovados (menu, modal de confirmação, toast, cartão de QR, estado vazio). CSS das peças extraído para [design/components.css](design/components.css), usado pelo guia e pelas telas.
- 2026-12-09 — Tela Início desenhada em [design/telas/inicio.html](design/telas/inicio.html) (6 quadros + 3 folhas de estado).
- 2026-12-09 — Passo 4 do checklist ("Conectar número real") fica **liberado**; a ordem é só sugerida — não travar quem quer pagar logo.
- 2026-12-09 — Visão do dia (depois do onboarding): 3 métricas (enviadas, recebidas, webhooks com falha) + instâncias (5, as que pedem ação primeiro) + eventos recentes ao vivo; sem gráficos.
- 2026-12-09 — Seletor **Teste | Produção** fixo na barra lateral; no modo teste, faixa âmbar no topo ("nada aqui envia mensagens reais").
- 2026-12-09 — O passo atual do checklist abre no próprio card com o conteúdo da ferramenta escolhida (ex.: prompt pronto para Lovable, em inglês) — a pessoa não sai do Início para concluir.
- 2026-12-09 — Celebração da 1ª mensagem: o cabeçalho da página vira caramelo com o mascote comemorando por alguns segundos e depois volta ao normal.
- 2026-12-09 — Faixa de aviso: uma por vez, a mais grave ganha (erro > atenção > offline > teste). Problema de uma instância fica na linha dela, nunca na faixa.
- 2026-12-09 — Tela Início e lote 3 do sistema (faixa de aviso, seletor de modo, métrica, linha de evento) aprovados.
- 2026-12-09 — Tela Playground desenhada em [design/telas/playground.html](design/telas/playground.html) (5 quadros + 3 folhas). Layout: formulário e código à esquerda, conversa e resposta da API à direita.
- 2026-12-09 — Playground é item próprio no menu, logo abaixo de Início.
- 2026-12-09 — Destinatário padrão do playground: o WhatsApp da própria pessoa (pedido no onboarding, D-30). No modo teste a entrega é simulada.
- 2026-12-09 — 5 tipos visíveis (texto, imagem, documento, áudio, botões) + "Mais tipos" com os outros 7 (D-22).
- 2026-12-09 — Envio em produção sem modal: o botão vira "Enviar de verdade" e o código mostra a key zp_live_ mascarada.
- 2026-12-09 — Bolhas: enviada preta, recebida cinza, status por ícone (relógio, ✓, ✓✓ entregue, ✓✓ lida), nunca o azul do WhatsApp. Mensagem duplicada em 10 s (D-47) é aviso, não erro.
- 2026-12-09 — Moldura das telas (barra lateral, cabeçalho, quadros) extraída para design/telas/shell.css e shell.js. Lote 4 do sistema (seletor, área de texto, chips, bolha, resposta da API).
- 2026-12-09 — Tela Playground e lote 4 aprovados.
- 2026-12-09 — Link de conexão desenhado em [design/telas/conexao.html](design/telas/conexao.html): página pública (5 quadros + folha) e modal do painel.
- 2026-12-09 — O link vale 24 h e serve para uma conexão; gerar de novo invalida o anterior. Expirado ou cancelado: a página manda pedir um novo para quem enviou.
- 2026-12-09 — Aberto no celular, a página usa código de pareamento de 8 caracteres no lugar do QR (depende de o WhatsMiau suportar; se não, "Abra no computador").
- 2026-12-09 — A página mostra a organização de quem convidou ("Agência Pixel pediu para conectar"), não o Zapet, porque o cliente final confia em quem conhece.
- 2026-12-09 — O QR renova a cada 20 s e para depois de 5 renovações sem leitura, pedindo um clique. Link já usado mostra "já conectado", nunca um QR novo.
- 2026-12-09 — No painel, o modal mostra o status do link ao vivo (não aberto → aberto → conectado); gerar novo e cancelar ficam em "Mais opções".
- 2026-12-09 — Lote 5 do sistema (código de pareamento, passos numerados).
- 2026-12-09 — Link de conexão e lote 5 aprovados.
- 2026-12-09 — Tela Webhooks desenhada em [design/telas/webhooks.html](design/telas/webhooks.html) (5 quadros + 3 folhas): endpoint no topo, lista de entregas e detalhe com abas Payload, Resposta do seu app e Tentativas.
- 2026-12-09 — 1 endpoint por modo (teste e produção) no MVP; vários endpoints com filtro de eventos ficam para depois.
- 2026-12-09 — Rotacionar o segredo mantém o antigo válido por 24 h (o Zapet manda as duas assinaturas nesse período).
- 2026-12-09 — Log de entregas guardado por 30 dias, igual em todos os planos.
- 2026-12-09 — Cada falha explica a causa em português (500, timeout de 8 s, 401 de assinatura, 404) e o que fazer; "Reenviar" cria uma entrega nova ligada à original.
- 2026-12-09 — Sem servidor, o inspetor ao vivo mostra os eventos na própria tela (só enquanto a aba está aberta); editar a URL manda um evento de teste antes de salvar.
- 2026-12-09 — Lote 6 do sistema (linha de evento selecionada, abas claras, interruptor, linha do tempo de tentativas).
- 2026-12-09 — Tela Webhooks e lote 6 aprovados.
- 2026-12-09 — Checkout do trial refeito: cabeçalho da página mantido e, abaixo dele, um card só (no lugar das duas caixas) com wizard de 4 passos: Plano → Seus dados (forma de pagamento, nome, CPF/CNPJ) → Pagamento (cartão ou Pix) → Revisar (resumo com "alterar" e o valor escrito antes do botão). Desenho em [design/telas/checkout.html](design/telas/checkout.html).
- 2026-12-09 — Pix no trial via Pix Automático (autorização recorrente, nada cobrado hoje). Plano B, se o AbacatePay não suportar: Pix paga o 1º mês na hora, sem trial, e o seletor avisa antes.
- 2026-12-09 — Durante o trial só 1 instância funciona, em qualquer plano; as demais liberam na 1ª cobrança.
- 2026-12-09 — CPF/CNPJ obrigatório no checkout (NF sob demanda e anti-abuso). Trial é um por CPF, cartão ou WhatsApp; quem já usou vê "Assinar direto" com o reembolso de 7 dias do CDC.
- 2026-12-09 — Depois de confirmar, o card fecha e cai na tela de Instâncias, com a nova instância no estado neutro de conectar (QR + link de conexão). O trial só aparece em Conta (card de assinatura); nas telas de trabalho, apenas um toast passageiro.
- 2026-12-09 — Lote 7 do sistema (opção em cartão, resumo de valores, trilha de decisões) adicionado como proposta. A trilha substitui barras de progresso em wizards: mostra o que já foi escolhido e deixa voltar com um clique.
- 2026-12-09 — Checkout do trial e lote 7 aprovados. O destino do checkout é o quadro 02 da tela de Instâncias.

## Perguntas em aberto
- No escuro, o balão enviado e o recebido ficam próximos em cor; reavaliar com uso real (ver entrada do tema escuro).

- 2026-12-09 — Tela Instâncias: lista à esquerda + instância selecionada à direita, mesmo padrão dos webhooks, para o painel ter um jeito só de navegar.
- 2026-12-09 — Projetos como filtro no topo + etiqueta na linha, não agrupamento: quem tem 1 projeto nem percebe; quem tem vários filtra.
- 2026-12-09 — Com 1 instância só (primeira vez), não há lista: a conexão ocupa o painel inteiro. É o destino do checkout.
- 2026-12-09 — Criar acima da franquia mostra o valor antes e o botão diz quanto custa ("Criar por + R$ 39,90/mês"); o plano maior só aparece quando sai mais barato (D-10).
- 2026-12-09 — Desconectar mantém vaga, Inbox e configurações; excluir libera a vaga, apaga a Inbox em 7 dias (dá para desfazer até lá) e pede o nome da instância.
- 2026-12-09 — Conta suspensa (D5): instâncias aparecem como "Desligada", com faixa de pagamento no topo; D2 é só faixa, números seguem conectados.
- 2026-12-09 — Tela Instâncias aprovada.
- 2026-12-09 — Mudar de plano é uma tela só para subir e descer, no formato do checkout (cabeçalho + card com wizard). Descer: Plano → Instâncias (só se sobrar) → Revisar; subir: Plano → Revisar.
- 2026-12-09 — Downgrade vale no próximo ciclo e não cobra nada hoje: a pessoa já pagou o mês, e evita cobrança variável no gateway. Fica agendado em Conta, com "Cancelar mudança".
- 2026-12-09 — Downgrade que sai mais caro (D-45): a diferença aparece em vermelho e por escrito; a ação principal é ficar no plano atual e "Mudar mesmo assim" é secundária. O aviso já aparece no passo 1.
- 2026-12-09 — Remover instâncias no downgrade: desconectadas e paradas vêm marcadas, lista da menos usada para a mais usada; a remoção acontece na data da mudança e segue a regra de excluir.
- 2026-12-09 — Lote 8 do sistema (caixa de marcar, lista de escolha, antes × depois) adicionado como proposta.
- 2026-12-09 — Mudar de plano e lote 8 aprovados.
- 2026-12-09 — Suspensão: uma faixa por etapa da régua 2/5/30, com o tom subindo (amarela no D0–D1, vermelha do D2 em diante) e sempre dizendo a próxima data em que algo para.
- 2026-12-09 — Faixa fechável só no D0–D1 (volta no dia seguinte); do D2 em diante é fixa, porque algo já parou.
- 2026-12-09 — Pagar fatura é uma página só em Conta, com o pagamento preenchido e "Trocar"/"Pix" ao lado; sem wizard.
- 2026-12-09 — Pagou depois do D5: a API volta, mas cada instância fica "Aguardando QR" com "Reconectar"; a tela mostra o contador de reconectadas.
- 2026-12-09 — Página pública do link de conexão durante a suspensão: mensagem neutra, sem falar de pagamento.
- 2026-12-09 — Lote 9 do sistema (faixa fechável) adicionado como proposta.
- 2026-12-09 — Suspensão e lote 9 aprovados. Todos os fluxos-chave de UX da spec estão desenhados.
- 2026-12-09 — Conta: cabeçalho e um card com abas (Assinatura, Faturas, Perfil, Dados), conteúdo numa coluna centrada de 760px.
- 2026-12-09 — Reembolso por botão na linha da fatura, só enquanto vale (1ª cobrança, até 7 dias, D-38); a validação continua no servidor.
- 2026-12-09 — Nota fiscal só pelo suporte: nenhuma tela menciona NF (nem botão, nem coluna, nem aviso). Faturas mostram só data, descrição, valor e status; Perfil guarda "Dados de cobrança".
- 2026-12-09 — Excluir conta só sem assinatura ativa; apaga em 7 dias com desfazer e pede o e-mail. Faturas e notas ficam guardadas.
- 2026-12-09 — Afiliados (D-65) fora da Conta; viram uma tela própria "Indicações" depois de validar o split no AbacatePay.
- 2026-12-09 — Tela de Conta aprovada (sem NF).
- 2026-12-09 — API keys: lista agrupada por projeto, filtrada pelo modo Teste/Produção do menu; avisos na própria linha (sem uso há 60 dias, usada do navegador, rotação, via MCP, revogada).
- 2026-12-09 — A key aparece inteira só na criação (guardada como hash, D-57); fechar pede "Já copiei". Quem perdeu usa "Trocar key".
- 2026-12-09 — Trocar key mantém a antiga valendo por 24 h, com contagem na linha; "Revogar agora" para na hora e pede o nome se a key foi usada nas últimas 24 h.
- 2026-12-09 — Atalhos de ferramenta (Lovable, Cursor, Claude Code) só na key de teste da primeira vez; depois ficam no Início e nos prompts prontos.
- 2026-12-09 — Tela de API keys aprovada.
- 2026-12-09 — Inbox é consulta, não atendimento: não responde pela Inbox; "Abrir no Playground" leva o destinatário preenchido. Três colunas: conversas, conversa, contato.
- 2026-12-09 — Inbox num lugar só, com filtro de instância ("Todas as instâncias" por padrão) e etiqueta da instância em cada conversa; "Só individuais" ligado por padrão.
- 2026-12-09 — "Ver na API" mostra o JSON da listagem de mensagens da conversa; as ações de ver e de LGPD (exportar, apagar dados do contato) ficam na coluna do contato.
- 2026-12-09 — Mídia vencida vira "Mídia expirada · guardamos 30 dias" e o texto fica; o fim do histórico avisa que o mais antigo foi para o webhook (D-20).
- 2026-12-09 — Tela da Inbox aprovada. Todas as telas do painel desenhadas.
- 2026-12-09 — Incidente geral (D-75): faixa de atenção no topo, acima de trial/cobrança e abaixo de erro da conta; diz "não é o seu código". No Playground, 503 provider_unavailable com retry_after e hint.

### 2026-12-09 — Telas alinhadas às decisões D-76 a D-93
- Barra lateral: seletor de projeto no topo (D-80; "Todos os projetos" quando a tela agrega) e item "Ajuda". Instância nova cai em "Meu projeto", nunca "sem projeto".
- Faixa de teste: "só o seu WhatsApp do cadastro recebe de verdade" (D-82). Playground: hint do campo Para no mesmo tom.
- Início: 5º passo "Levar seu app para produção" (D-81) com prompt de troca dos secrets, key de produção e cópia do webhook; só conclui na 1ª chamada zp_live_. Progresso passa a aceitar N passos (components.css). Prompt do Lovable via Supabase Edge Function com verify_jwt=false (D-93.1). Instâncias de teste "1 de 5" (D-93.17). Celebração diz que a mensagem chegou de verdade.
- Playground: 503 e 429 em problem+json completo, texto em `detail`, header Retry-After (D-93.3); novos estados "Na fila (202 queued)" e "Falhou depois da fila" (D-78).
- Webhooks: URLs da Edge Function; URL lovable.app recusada com motivo e prompt; backlog pausado guardado por 72 h com escolha ao reativar (D-93.9).
- Inbox: `chat_…` no lugar do JID (D-93.2).
- API keys: aviso "usada do navegador" virou bloqueio `browser_requests_blocked` com contagem e prompt (D-79).
- Preço da Agência sumiu das telas: "preço sob medida" / "vale conversar" + Falar com vendas (D-85).
- Extra pago antes de criar, até 5 sem análise; botão "Pagar R$ 35,91 e criar" (D-86).
- Checkout: checkbox de aceite (clickwrap) citando WhatsApp Web não oficial (D-93.16).
- Instâncias: toggle "Envio pelo MCP" por instância, 50/dia, só contatos que já falaram (D-77).
- Suspensão: faixa do kill-switch, vermelha, neutra, com "Falar com o suporte" (D-87).

### 2026-12-10 — Entrada (login, link mágico, 1º acesso)
- Uma tela só para entrar e criar conta (Google + link mágico, sem senha). Por quê: dois caminhos confundem quem não lembra se já tem conta.
- 1º acesso em 2 passos: perguntas + aceite dos termos, depois WhatsApp com código de 6 dígitos (vale 10 min, 5 tentativas, reenvio após 60 s). Por quê: D-32, D-82 e D-93.16; o aceite antes do sandbox cobre também quem entra pelo Google.
- O nome da organização nasce do nome da pessoa e se edita em Conta; não há 3ª pergunta. Por quê: menos atrito até a 1ª mensagem (D-70).
- Quem chega por convite pula as perguntas e o WhatsApp fica opcional. Por quê: a conta e o sandbox já são da organização.
- Número já usado em outra conta: bloqueia sem revelar de quem é e manda para o suporte. Por quê: sinal antiabuso do trial.
- Link mágico expirado ou já usado: página inteira com o e-mail preenchido e "Mandar outro link".
- Sistema: a caixa de código (`.pair`) ganhou o modo de digitação `.pair.in` com casa em foco, erro e desligado. Afeta só a Entrada; as telas que exibem o código de pareamento ficam iguais.
- Ativo de terceiro: a marca do Google no botão usa as cores exigidas pelo Google, fora dos tokens (exceção registrada).
- Arquivo: `design/telas/entrada.html`, com 9 quadros e 2 folhas de estado.

### 2026-12-10 — Requisições removida (D-93.18)
- A tela de log de requisições foi desenhada e descartada no mesmo dia, junto com o item no menu. Por quê: para o vibecoder, uma lista de chamadas HTTP atrapalha mais do que ajuda. O debug fica no `hint` do erro, no prompt de erro do Playground e no suporte com IA, que busca pelo `request_id`.

### 2026-12-10 — Suporte com IA (D-35 a D-41)
- O painel fica encaixado à direita, aberto pelo item "Ajuda" do menu e pelos atalhos "Perguntar ao suporte" nos erros e banners. Não há bolinha flutuante. Por quê: a bolinha cobre os botões do Playground e da Inbox, e o "Ajuda" deixa de precisar de uma página própria.
- A IA mostra o dado real da conta num **cartão de diagnóstico** (só leitura) e propõe ações num **cartão de ação**. Só o clique da pessoa executa (D-40). Ações reversíveis usam o cartão simples; as críticas (reembolso, cancelamento, desconexão) têm borda de alerta, o aviso "não dá para desfazer" e o valor escrito no botão.
- Estados do cartão de ação: proposto, confirmando, feito (vira recibo com o resultado do servidor), recusado (motivo traduzido e caminho), expirado (10 min ou a conversa andou). Quando o disjuntor ou o limite de pedidos dispara, a ação vira ticket, sem cara de erro.
- Ticket: o resumo vem pronto e editável, com a lista do que vai junto e "nunca o conteúdo das suas mensagens". O 👎 oferece o ticket, sem abrir sozinho. Com a IA fora do ar, o painel vira o formulário de ticket, com links para a doc e o status.
- Reembolso e cancelamento só pelo dono da conta.
- A IA busca pelo `request_id` colado, no lugar da tela de Requisições que foi removida.
- Sistema: novas peças em components.css: `.sup` (painel: cabeçalho, chip de contexto, mensagens ancoradas no fim, campo de mensagem), `.ai` (resposta da IA com avatar do mascote), `.diag`, `.actc` (variantes `crit`, `done`, `no`, `exp`) e `.sug`. Usadas só no suporte; o item 10 (landing, modo vendedor) reaproveita o mesmo painel.
- Arquivo: `design/telas/suporte.html`, com 6 quadros e 2 folhas.

### 2026-12-10 — Ferramentas de IA: MCP e CLI (D-27, D-28, D-77)
- Aba nova "Ferramentas de IA" dentro de API keys, ao lado de "Keys". Por quê: as duas respondem "como o meu código e a minha IA chegam no Zapet". O passo de MCP no Início leva para essa aba.
- Sem key colada: **o MCP autoriza por OAuth** numa página do Zapet e **o CLI por código** (`npx zapet login`, como o `stripe login`), com o aviso "não autorize se o código for diferente". A key continua aceita no MCP para automação, só na doc. Por quê: a key não vai parar no prompt nem no arquivo de configuração (D-52).
- Na autorização, o modo teste vem marcado. Produção avisa que mexe em instâncias reais e que o envio pelo MCP segue desligado por instância (D-77). Cada autorização vale para um projeto.
- A página mostra "a sua IA pode / não pode" antes do clique (não lê conversas, não cria instância paga além do plano, não vê keys).
- Lista de conectadas: aparelho, modo, último uso e "ouvindo agora" para o `zapet listen`. Desconectar corta o acesso na hora. O dono vê as ferramentas de todos os membros.
- Ajustes em outras telas: API keys ganhou as abas; o exemplo de key "Claude Code · MCP" virou "n8n · automação de lembretes", porque Cursor e Claude não usam mais key. A moldura fora do painel (`.auth`, `.acard`, `.mascot`) saiu da Entrada e foi para shell.css, para ser reaproveitada.
- Arquivo: `design/telas/ferramentas.html`, com 6 quadros e 2 folhas.

### 2026-12-10 — Configurações da instância (D-18, D-20, D-77, item 283 do SPEC)
- O detalhe da instância ganhou as abas **Visão geral | Configurações**. Configurações tem quatro grupos: Identificação, Conversas (Inbox), Envio pelo MCP e, por último, Exportar e excluir. Por quê: um lugar só para o que muda o comportamento da instância. O switch do MCP saiu da folha solta e veio para cá.
- **Só relay:** desligar a Inbox abre um modal que pergunta o que fazer com o que já está guardado (deixar expirar ou apagar agora), sem padrão escondido. Apagar agora pede o nome. Na lista, a instância ganha a etiqueta "só relay". Na Inbox, o vazio explica e leva às configurações.
- **Excluídas recentemente** fica em Instâncias, com o link no rodapé da lista, e não em Conta. Mostra o prazo de cada uma ("apaga hoje às 23h59" em vermelho) e o que volta ao restaurar. Restaurar sem vaga livre cobra a extra antes (D-86).
- **Instância não muda de projeto** no MVP: a key é do projeto, então mover quebraria o código. O botão "Mover de projeto" saiu.
- A instância de teste tem as mesmas configurações, sem Exportar, e é excluída na hora.
- Arquivo: `design/telas/instancias.html`, quadros 06 a 08 e a folha S3.

### 2026-12-10 — Menu do avatar e Notificações (D-83)
- **Menu do avatar:** abre pelo card do rodapé da barra lateral. Em cima ficam nome e e-mail; depois Conta e faturas, Perfil e Notificações; no meio, o tema (claro, escuro ou sistema); embaixo, Ajuda e suporte (abre o painel), Documentação, Status do serviço e, por último, Sair. Sair não pede confirmação. Quem pertence a mais de uma organização troca por ali. Um ponto vermelho no avatar e na linha Conta avisa de fatura em aberto. "Membros" não aparece no beta (D-68).
- **Notificações é uma aba própria em Conta**, e não um bloco de Perfil. Por quê: os switches salvam na hora, e Perfil é um formulário com botão Salvar.
- Os três avisos da D-83 têm switch. Trial, recibo e cobrança que falhou são sempre enviados e aparecem travados, com o motivo. Só instâncias de produção geram aviso. Com tudo desligado, a página avisa o que a pessoa deixa de saber.
- **Descadastro pelo e-mail:** uma página sem login, com Desfazer.
- Peças novas em shell.css: o ponto de alerta do avatar (`.avt.dot`), o card aberto (`.who.o`) e o menu `.amenu`. `side()` ganhou as opções `dot` e `open`.
- Arquivo: `design/telas/conta.html`, quadros 06 a 10 e a folha S3.

### 2026-12-10 — Erros, sessão expirada e celular (item 7)
- **404 e 500 dentro do painel mantêm a barra lateral.** Fora do painel, usam a moldura da Entrada. O 500 diz que a falha é nossa, mostra o `req_` com botão de copiar e leva esse código para o suporte. Na 2ª falha seguida, o suporte vira a ação principal.
- **404 específicos:**
  - instância excluída leva a Excluídas recentemente enquanto der para restaurar;
  - o nome de outra organização só aparece para quem é membro dela; para os demais, vale o 404 comum.
- **Painel inteiro fora:** uma página estática que separa o painel da API ("seu app não depende desta página") e tenta de novo sozinha.
- **Sessão expirada vira modal por cima da tela**, com Google ou link mágico, preservando o que foi digitado e voltando ao mesmo lugar. A faixa da Entrada (S1) continua valendo para quem abre o painel já sem sessão.
- **Celular (375px):** uma página só, sem barra lateral, com:
  - **saúde:** "Tudo no ar" ou "1 número caiu";
  - **faixa de fatura,** quando houver;
  - **lista de instâncias de produção,** com reconectar por código na linha que caiu.

  Pagar a fatura usa "Copiar código Pix" como ação principal, com o QR atrás de "Mostrar QR", o cartão salvo como alternativa e confirmação automática. Qualquer outra página cai em "é no computador", com o link por e-mail. O avatar abre uma folha com ajuda, status, tema e sair.
- Arquivos: `design/telas/erros.html` (6 quadros e 1 folha) e `design/telas/celular.html` (4 quadros e 1 folha).

### 2026-12-10 — E-mails (D-08, D-30, D-42, D-43, D-83)
- **Molde único:** marca, título que é a notícia, um parágrafo, um botão, o link em texto e o rodapé com o motivo do envio. Avisos têm "desligar este aviso"; e-mails de pagamento não. Nenhum fala de nota fiscal.
- **Remetente:** Zapet `<avisos@zapet.com.br>`. A resposta vai para o suporte e vira ticket (D-39), então não existe "não responda".
- **Mascote só nos e-mails bons** (boas-vindas, recibo, exportação pronta). Fica de fora no link mágico e nas cobranças.
- **A régua de cobrança sobe o tom:** D0 em cinza ("tudo segue funcionando"), D2, D5 e D25 em vermelho. Cada e-mail diz o que parou, o que está guardado e o próximo prazo. O fim do teste com cobrança recusada usa o texto do D2 (D-43).
- **"Pagar" abre a fatura sem login** (`pagar.zapet.com.br/f/…`): mostra só o valor e o Pix copia e cola. Cartão exige entrar na conta. Uma fatura já paga diz isso, sem dados da conta.
- **A exportação exige login para baixar**, porque o arquivo tem conversas de clientes.
- **Vários números caídos juntos geram um e-mail só.**
- **As versões de WhatsApp** do trial e da cobrança foram escritas na mesma folha, com o link inteiro, sem encurtador.
- **Exceção documentada:** as simulações de cliente de e-mail em modo escuro e do fundo do WhatsApp usam cores fixas, porque representam apps de terceiros.
- Arquivo: `design/telas/emails.html`, com 7 quadros e 1 folha.

### 2026-12-10 — Tema escuro das telas principais (item 9)
- **O escuro não é uma cópia.** `tema-escuro.html` abre as telas claras de verdade com `?theme=dark&board=N`, num quadro por tela principal. Os parâmetros ficam no `shell.js`. Por quê: assim o escuro nunca fica defasado do claro.
- **Tokens novos** (`tokens.css`), para as peças que mudam de papel no escuro:
  - `--color-bubble-out` e `--color-on-bubble-out`: o balão enviado fica cinza `#2e2e2c` no escuro, em vez de branco que ofusca; no claro, nada muda;
  - `--color-on-status`: o ícone sobre verde ou vermelho forte fica escuro no tema escuro, onde branco não tinha contraste;
  - `--color-on-danger-action` e `--color-danger-action-hover`: o hover do botão de perigo escurece em vez de clarear, mantendo o texto branco legível;
  - `--color-qr-bg` e `--color-qr-fg`: o QR é sempre escuro sobre branco nos dois temas.
- **Cores fixas trocadas por tokens:** os `#fff` e `#111` soltos em components.css e no QR do shell.js foram trocados pelos tokens acima. A aparência do tema claro não mudou.
- **Padrão "Sistema"** para quem chega. A escolha fica salva na conta e é aplicada antes da primeira pintura, sem piscar. As telas sem conta logada (Entrada, autorização, link de conexão, erros e pagamento) seguem o sistema.
- **Ponto de atenção:** no escuro, o balão enviado (`fill-2`) e o recebido (`fill-1`) ficam próximos em cor. Quem separa os dois é o alinhamento. Se em uso real confundir, a alternativa é um tom quente (`accent-bg`) no enviado.
- Arquivo: `design/telas/tema-escuro.html`, com 12 quadros e 2 folhas.

### 2026-12-10 — Site: landing, lista de espera e preços (item 10)
- **Landing (`site.html`):** está na fase lista de espera (D-66). O formulário fica no topo e é repetido no fim da página. A demonstração mostra o caminho em três partes: prompt no Lovable, mensagem chegando no celular e webhook voltando para o app. Sem logo do WhatsApp e sem promessa de disparo em massa (D-64); a FAQ diz isso abertamente.
- **Formulário da lista:**
  - só o e-mail é obrigatório;
  - "o que vai construir" e "com qual ferramenta" são chips opcionais, que segmentam o convite do beta e preenchem o 1º acesso;
  - o aceite de e-mail começa desmarcado e é obrigatório (LGPD);
  - quem já está na lista vê a data em que entrou, e não um erro;
  - o antirrobô só aparece quando a verificação invisível desconfia.
- **Chat vendedor:** é o painel do suporte sem ferramentas de conta (D-41). Explica, recomenda o plano com um card de recomendação e coleta o lead de agência para o fundador. Se perguntarem diretamente se é a API oficial, **responde com honestidade** e aponta para os termos. O site não fala do assunto (D-60). Com a IA fora do ar, vira um formulário de e-mail.
- **Botão principal por fase:** "Entrar na lista" na lista de espera, depois "Pedir convite" e "Entrar" no beta, depois "Começar teste grátis" no lançamento aberto. É a mesma página nas três fases.
- **Preços (`precos.html`):**
  - tabela da D-09, com o Agência "a partir de R$ 17 por número, preço combinado";
  - os extras de agência aparecem com o selo **"em breve"** no beta (D-68), em vez de ficarem escondidos;
  - o **recomendador "Quantos números você vai conectar?"** soma plano e extras e destaca o total mais barato. Exemplos: com 2 números, Solo + 1 extra; com 4, Builder + 1 extra (R$ 110,10 a menos que o Constructor); a partir de 7, Constructor; com 50 ou mais, Agência pelo chat.
- **Peças novas (`shell.css`, seção Site):** `.snav`, `.hero`, `.wl`/`.wlok`, `.show`/`.mini-ph`, `.tile`, `.band`, `.faq`, `.sfoot`, `.askb`, `.recc`, `.plans`/`.plan`, `.reco`/`.stepper`, `.cmp` e `.sph` (celular). A seção do site se chama `.ssec`, porque `.sec` já é o botão secundário.

### 2026-12-10 — Site refeito na direção C, "bento editorial" (substitui o visual da entrada anterior)
- **Por quê:** a primeira versão foi rejeitada. Ela não tinha cor, o hero tinha botões demais e havia três grades de cards seguidas, sem diferença entre as seções. Desenhei três direções (A, caramelo com faixas; B, escuro de dev; C, bento editorial) e você escolheu a C.
- **Paleta do site:** os tokens `--site-*` em `tokens.css`, com versão escura, valem só para o site:
  - `--site-caramel #e39a4c` e `--site-caramel-soft`;
  - `--site-ink` para blocos e faixas escuras;
  - `--site-tile` para blocos neutros.
- **Landing (`site.html`):**
  - **Hero:** título gigante com o mascote dentro de uma pílula caramelo e **só o campo de e-mail**, com o aceite.
  - **Bento colorido no lugar das grades de cards:**
    - bloco preto com "Como funciona" e o prompt;
    - bloco caramelo com o link de conexão;
    - blocos caramelo-claro e neutros com MCP, webhook, preço e "tudo em todos os planos".
  - **Faixa preta "Para quem é":** um seletor entre vibecoder, freelancer e agência, com uma frase de uso. É uma descrição, não um depoimento: nada de depoimento inventado.
  - **Fechamento:** perguntas frequentes em duas colunas e faixa caramelo com o e-mail de novo.
- **Perguntas de segmentação:** saíram do hero. Aparecem na confirmação "Você está na lista!" como passo opcional, depois que o e-mail já foi salvo.
- **Preços (`precos.html`), no mesmo estilo:**
  - o título tem a pílula com o mascote;
  - o recomendador fica numa faixa caramelo-claro;
  - o plano recomendado vira um bloco preto com botão caramelo;
  - os outros planos, a tabela e as perguntas ficam em blocos neutros.
- **Peças novas (`shell.css`):** `.shero`, `.pill2`, `.bento`/`.bk` (variantes `ink`, `car`, `soft`, `w2`, `h2`), `.swho`/`.seg3`, `.sfaq`, `.sclose`, além das variantes do celular em `.sph.site`.

### 2026-12-10 — Site vira uma página só; sucesso da lista não mexe no hero
- **Preços dentro da landing:** `precos.html` deixou de existir. A ordem da página ficou assim:
  1. hero;
  2. bento;
  3. "Para quem é";
  4. perguntas frequentes;
  5. **preços**: recomendador, planos e comparativo;
  6. **perguntas de cobrança**;
  7. fechamento caramelo;
  8. rodapé.
- **Navegação:** "Preços" no menu e "Ver planos ↓" no bento rolam até a seção.
- **Por quê:** uma página só, sem pular para outra antes de decidir.
- **Sucesso da lista:**
  - Ao enviar, só o campo vira a mensagem "Pronto, você está na lista!": 60 px, mesmo tamanho, fundo caramelo-claro, com o mascote comemorando.
  - A linha do aceite vira o lembrete do bônus de Fundador.
  - **Por quê:** nada no hero sai do lugar.
- **Perguntas de segmentação:** saíram de vez. A entrada anterior dizia que elas ficavam na confirmação; essa decisão foi substituída. Ficam como open question, caso a gente queira mandá-las depois por e-mail.
- **Peças:**
  - `.wl .row.ok`;
  - `.sprice` (com `.lede2` e `.cmph`);
  - `.plist`, que passou para o `shell.css`.

### 2026-12-10 — Agência sem preço no site (correção)
- O card, a tabela, o recomendador e o chat vendedor mostravam "a partir de R$ 17". Agora mostram "Sob medida · preço combinado por volume".
- **Por quê:** a D-85 proíbe preço da Agência em qualquer tela.

### 2026-12-10 — Rodada de fechamento (D-95 a D-113)
- **Marca:** o mascote chama Zapinho. O logo é o wordmark mais o sticker. As poses ficam nas 6 existentes. Lucide e WCAG 2.2 AA confirmados.
- **Sem bônus de Fundador (D-98):** a mensagem de sucesso da lista e o fechamento do site agora dizem "chamamos a lista em turmas". O estado "cupom" saiu do checkout.
- **Avisos só por e-mail (D-95):** as versões de WhatsApp em `emails.html` ficam marcadas "fora do MVP".
- **Pix pela Woovi (D-106):** a pergunta do Pix Automático foi resolvida. O plano B do checkout (Pix sem trial) deixa de valer, porque o Pix tem o mesmo trial do cartão.
- **Código de pareamento (D-107):** confirmado na doc do WhatsMiau; o link de conexão fica como desenhado.

### 2026-12-10 — Alinhamento com a doc dos fornecedores (D-114 a D-122)
- **Checkout (D-114, D-116):** o cartão agora diz "Visa ou Mastercard" e "Validamos com R$ 1,00, estornado na hora", também no subtítulo do passo 3. A promessa do passo 4 tirou o WhatsApp dos avisos (D-95). Na folha S1 entrou "Passo 2 · Pix Automático", com CEP e número: a Woovi exige endereço, e o resto do endereço vem do CEP.
- **Link de conexão (D-119):** o QR continua trocando, mas a nota não cita mais `instance.qr_updated`, porque o evento saiu da API.
- **Webhooks (D-119):** a linha de exemplo `call.received` virou `group.participants_changed`.

### 2026-12-10 — Código de pareamento sem contador (D-128)
- **Link de conexão, celular:** o "vale por 2:41" saiu. A validade não está na doc do WhatsMiau, então o código se renova sozinho a cada 60 s enquanto a página está aberta, e embaixo fica o link "Gerar outro código". Sai das perguntas em aberto.
