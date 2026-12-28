# Identidade do GazzolaLab

Vale para a página de progresso e para o simulador: os dois usam os mesmos tokens. A composição descrita aqui é a da página.

- **Impressão:** bom jogo de engenharia feito por gente adulta. Sem mascote, confete, emoji, brilho neon ou gradiente chamativo.
- **Peça central:** desenho técnico de uma fechadura eletrônica em vista explodida, que se completa conforme o projeto avança.
- **Letra:** Archivo em largura normal (SIL OFL 1.1), embutida. Pesos 400, 500 e 600; 700 só no nome, no nível e nos pontos. Números tabulares.
- **Cores:** combinação "Marinho". Azul-marinho discreto sobre neutros levemente quentes no claro e cinza-escuro neutro no escuro. É a única cor de destaque: ação principal, progresso, links e estados ativos.
- **Executar, parar e erro:** verde e vermelho só no simulador e só com esse sentido, sempre com ícone ou texto junto.
- **Tema:** segue o aparelho; um botão troca e a escolha fica gravada.
- **Movimento:** discreto, e parado para quem pede menos movimento.

## Composição da página

- **Largura:** a tela toda, com margem de 16 a 40 px. O espaço extra vira mais colunas de cartões e desenho maior, não linhas esticadas. Texto corrido tem largura limitada.
- **Celular primeiro:** o desenho tem versão vertical própria, não uma miniatura. Filtros e próximas missões rolam de lado.
- **Ordem:** cabeçalho, placar, filtros, desenho com o painel de missões, insígnias, "Sem previsão" recolhido e rodapé.
- **Desenho:** uma fechadura digital de embutir em vista explodida, na ordem real de montagem. Cada conjunto é uma fase e cada peça é uma missão. É uma metáfora, e a legenda diz isso. Linhas de chamada ligam cada conjunto ao botão da fase, com a contagem.
- **Montada:** frente e verso aparecem junto do desenho, no mesmo traço e com o mesmo estado das peças.
- **Painel:** mostra as missões da fase escolhida em cartões com a miniatura da peça. O cartão escolhido abre a ficha: estado, esforço, origem, pontos, peça e fase. Com filtro, o painel lista todas as fases.
- **Toque e foco:** alvos de pelo menos 44 px e foco sempre visível.

## Estados

Forma e texto, nunca só cor.

| Estado | Ícone | Peça no desenho |
|---|---|---|
| Feito | cheio com visto | sólida e encaixada |
| Em andamento | meio cheio | preenchida pela metade |
| A fazer | contorno | só o contorno, afastada do conjunto |
| Sem previsão | contorno tracejado | fora do desenho |

Use "a fazer", nunca "bloqueado": a ordem é planejada, não obrigatória. Sem item em andamento, as próximas missões ocupam o lugar da missão atual.

## A fechadura

O modelo é 3D, em `fonte/desenho.js`, e projetado em SVG. Sem marca nem nome de fabricante.

- **Painéis:** 1 de largura para 4 de altura, cantos arredondados e moldura chanfrada, sobre uma base um pouco recuada.
- **Maçanetas:** retas, largas e chatas, com cerca de 2,3 vezes a largura do painel. São a assinatura da peça: aparecem sempre inteiras. Por fora saem para a esquerda; por dentro, para a direita.
- **Lado de fora:** vidro liso com teclado touch 3x4, só algarismos, e leitor de digital na ponta da maçaneta.
- **Lado de dentro:** tampa deslizante das pilhas na metade de cima e botão de privacidade embaixo: um disco pequeno, centralizado e rente à superfície, a 86% da altura, com um só contorno fino. Nada mais aparece nessa parte do painel. A área de clique dele é invisível e tem pelo menos 44 px.
- **Interior:** máquina, motor, eixo, placa e pilhas são uma representação típica.

| Fase | Conjunto | Peças, na ordem dos itens |
|---|---|---|
| Base | Painel externo | moldura, roseta, maçaneta, vidro, quadro do leitor, leitor de digital, teclado touch |
| Fechadura completa | Máquina de embutir | eixo quadrado, caixa, motor e trinco, chapa-testa, cabo das pilhas, bateria recarregável, contratesta |
| Placa real | Controlador | cabo USB, módulo ESP32, placa DevKit, barras de pinos |
| Placa de circuito (PCB) | Placa de circuito | trilhas, conectores, soquete, placa, furos e ilhas, marcações, componentes |
| Do projeto à peça | Base externa | parafusos passantes, base, vedação |
| Funções dos planos pagos | Painel interno | base, berço, pilhas, corpo, tampa das pilhas, roseta, maçaneta, quadro liso, botão de privacidade |

- **Ordem de montagem:** painel externo, controlador, placa de circuito, base externa, porta com a máquina, base interna, pilhas ou bateria e painel interno. A porta é só um traço leve e não representa missão.
- **Vista de dentro:** as peças do lado de dentro aparecem giradas, de frente para quem olha, na posição real de montagem.
- **Bateria recarregável:** fica ao lado do berço das 4 pilhas, como alternativa para o mesmo compartimento.
- **Borda de baixo:** por fora, furo da chave e porta USB-C lado a lado; por dentro, só a porta USB-C, centralizada. Nunca na frente. As portas fazem parte da peça da bateria recarregável; o furo e a chave, da caixa da máquina, com o mesmo estado e a mesma seleção. Onde a vista não mostra a face de baixo, um detalhe ampliado em círculo mostra os dois, com os rótulos "Chave" e "USB-C".
- **NFC:** símbolo de cartão com ondas entre o 5 e o 8, e um cartão aproximado do painel na vista explodida. Fazem parte do teclado touch.
- **Ilustrativo:** os componentes serão definidos na fase de hardware, e a legenda diz isso.
- **Contraste:** linhas e faces que comunicam estado têm pelo menos 3:1; textos do desenho, 4,5:1, nos dois temas.

## Pontos, nível e insígnias

- **Pontos por esforço:** P vale 1, M vale 3 e G vale 8. A regra aparece na tela.
- **Ganhos:** só itens feitos. O total não inclui "Sem previsão".
- **Nível:** 1 mais o número de fases completas.
- **Insígnias:** uma por fase, ganha só com 100%. As outras ficam apagadas, com a contagem.
- Tudo é calculado de `roadmap.json`. Nenhum número é escrito à mão.

## Tokens

| Token | Uso | Claro | Escuro |
|---|---|---|---|
| `--gl-fundo` | página | `#F7F4EE` | `#212121` |
| `--gl-malha` | quadriculado do simulador | `#ECE7DD` | `#2A2A2A` |
| `--gl-superficie` | botões neutros, painéis | `#FEFDFA` | `#2B2B2B` |
| `--gl-superficie-2` | trilho das barras* | `#E6E1D7` | `#3A3A3A` |
| `--gl-borda` | divisórias e contorno discreto | `#DCD7CC` | `#424242` |
| `--gl-borda-forte` | ícones de estado e contorno sob o ponteiro* | `#85827B` | `#929292` |
| `--gl-texto` | texto principal | `#24262C` | `#E8E5E0` |
| `--gl-texto-2` | texto secundário | `#62615F` | `#ABA8A3` |
| `--gl-destaque` | ação principal | `#2B4068` | `#4A68A2` |
| `--gl-destaque-hover` | ação principal sob o ponteiro* | `#1F3050` | `#3E598D` |
| `--gl-destaque-suave` | fundo do que está ativo | `#E8E9ED` | `#383A3F` |
| `--gl-sobre-destaque` | texto sobre o destaque | `#FFFFFF` | `#FFFFFF` |
| `--gl-destaque-texto` | links, progresso, foco e contorno do ativo | `#2B4068` | `#8FA9DC` |
| `--gl-ativo-texto` | texto sobre o fundo ativo | `#2B4068` | `#B4C6EA` |
| `--gl-executar` | simulador: executar | `#2F7A46` | `#6DBB83` |
| `--gl-parar` | simulador: parar | `#B2362F` | `#EE8078` |
| `--gl-erro` | simulador: erro | `#B2362F` | `#EE8078` |

\* Derivado da família; os demais são os valores da combinação escolhida.

Sem cor: `--gl-raio` (4px) e `--gl-fonte`.

No CSS, o escuro fica em dois blocos iguais: um segue o aparelho, o outro a escolha gravada. Mude sempre os dois, em `fonte/tokens.css`.
