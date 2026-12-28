# GazzolaLab: mapa e progresso

Página pública com o andamento do GazzolaLab, um simulador de circuitos aberto. Ela mostra uma fechadura eletrônica em vista explodida: cada peça representa uma missão e fica sólida quando a missão é concluída.

Endereço: https://gazzolatech.github.io/velxio/

## Atualizar o progresso

1. Edite `roadmap.json`. O `estado` de cada item é `feito`, `andamento`, `fazer` ou `sem_previsao`. Atualize também a data em `atualizado`.
2. Rode, com o Node.js instalado:

   ```
   node fonte/montar.mjs
   ```

3. Envie `roadmap.json` e `index.html`.

Pontos, nível, insígnias e contagens são calculados pela página. Não edite `index.html` à mão.

## Acrescentar um item

As peças seguem a ordem dos itens de cada fase. Um item novo aparece na lista, mas só ganha peça no desenho depois de desenhada em `CONJUNTOS`, no arquivo `fonte/desenho.js`. Uma fase nova também precisa de um conjunto ali.

## Arquivos

- `index.html`: página pronta, em um arquivo só, sem dependências externas.
- `roadmap.json`: fases, itens e textos.
- `IDENTIDADE.md`: cores, letra e regras da tela.
- `fonte/`: página, estilos, desenho, comportamento e o script que monta tudo.

A fonte Archivo está embutida sob a licença SIL Open Font License 1.1.
