// Gera ../index.html a partir de ../roadmap.json e dos arquivos desta pasta. Uso: node fonte/montar.mjs
import { readFileSync, writeFileSync } from 'node:fs';
const ler = p => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n').trim();
const dados = ler('../roadmap.json');
JSON.parse(dados); // para aqui se o JSON estiver inválido
const partes = {
  TEMA: ler('tema.js'), TOKENS: ler('tokens.css'), CSS: ler('estilo.css'),
  DADOS: dados.replace(/<\//g, '<\\/'), DESENHO: ler('desenho.js'), APP: ler('app.js'),
};
const html = ler('pagina.html').replace(/\{\{(\w+)\}\}/g, (_, k) => partes[k]);
writeFileSync(new URL('../index.html', import.meta.url), html + '\n');
console.log('index.html gerado');
