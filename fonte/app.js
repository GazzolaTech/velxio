(function () {
  'use strict';
  var d = JSON.parse(document.getElementById('dados').textContent), $ = function (i) { return document.getElementById(i); };
  var NS = 'http://www.w3.org/2000/svg', PONTOS = { P: 1, M: 3, G: 8 };
  function el(tag, classe, texto) { var n = document.createElement(tag); if (classe) n.className = classe; if (texto != null) n.textContent = texto; return n; }
  function sv(tag, at) { var n = document.createElementNS(NS, tag); for (var k in at) n.setAttribute(k, at[k]); return n; }
  function icone(e) { var s = sv('svg', { 'class': 'i ' + e, 'aria-hidden': 'true' }); s.append(sv('use', { href: '#e-' + e })); return s; }
  function pl(n, um, varios) { return n + ' ' + (n === 1 ? um : varios); }
  function pts(n) { return pl(n, 'ponto', 'pontos'); }
  function soma(l) { return l.reduce(function (a, i) { return a + PONTOS[i.esforco]; }, 0); }
  function com(l, e) { return l.filter(function (i) { return i.estado === e; }); }

  // Contas, todas a partir do JSON
  var fases = [], fora = [], todos = [];
  d.fases.forEach(function (f, n) {
    var previstos = f.itens.filter(function (i) { return i.estado !== 'sem_previsao'; });
    f.itens.forEach(function (i, k) { var m = { i: i, f: f, n: n, k: k }; todos.push(m); });
    if (!previstos.length) { fora.push({ f: f, n: n }); return; }
    var ok = com(previstos, 'feito');
    fases.push({ f: f, n: n, total: previstos.length, ok: ok.length, pt: soma(previstos), ptOk: soma(ok), estado: ok.length === previstos.length ? 'feito' : ok.length || com(previstos, 'andamento').length ? 'andamento' : 'fazer' });
  });
  var total = fases.reduce(function (a, f) { return a + f.pt; }, 0), ganhos = fases.reduce(function (a, f) { return a + f.ptOk; }, 0);
  var fechadas = fases.filter(function (f) { return f.estado === 'feito'; }).length, atual = fases.filter(function (f) { return f.estado !== 'feito'; })[0];
  var naFila = todos.filter(function (m) { return fases.some(function (f) { return f.n === m.n; }); });
  var fazendo = naFila.filter(function (m) { return m.i.estado === 'andamento'; }), proximas = naFila.filter(function (m) { return m.i.estado === 'fazer'; }).slice(0, 3);

  // Tema
  var raiz = document.documentElement, aparelho = matchMedia('(prefers-color-scheme: dark)');
  var SOL = 'M8 12a4 4 0 1 0 8 0a4 4 0 1 0 -8 0M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4 -1.4M17.7 6.3l1.4 -1.4', LUA = 'M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11z';
  function temaAtual() { return raiz.getAttribute('data-theme') || (aparelho.matches ? 'dark' : 'light'); }
  function mostrarTema() {
    var esc = temaAtual() === 'dark', r = 'Mudar para o tema ' + (esc ? 'claro' : 'escuro'), cor = function (n) { return getComputedStyle(raiz).getPropertyValue('--gl-' + n).trim(); };
    $('tema').setAttribute('aria-label', r); $('tema').title = r; $('tema-desenho').setAttribute('d', esc ? SOL : LUA);
    document.querySelector('meta[name="theme-color"]').content = cor('superficie');
    $('icone').href = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="' + cor('destaque') + '"/><path d="M5.5 7V5.5a2.5 2.5 0 0 1 5 0V7M4 7h8v5H4z" fill="none" stroke="' + cor('sobre-destaque') + '" stroke-width="1.4"/></svg>');
  }
  $('tema').addEventListener('click', function () { var t = temaAtual() === 'dark' ? 'light' : 'dark'; raiz.setAttribute('data-theme', t); try { localStorage.setItem('gazzolalab-tema', t); } catch (e) {} mostrarTema(); });
  aparelho.addEventListener('change', mostrarTema); mostrarTema();

  // Cabeçalho e rodapé
  $('nome').textContent = d.nome; $('resumo').textContent = d.resumo;
  $('data').dateTime = d.atualizado; $('data').textContent = d.atualizado.split('-').reverse().join('/');
  $('l-codigo').href = d.links.codigo; $('l-original').href = d.links.original; $('l-licenca').href = d.links.licenca;
  $('aviso').textContent = d.aviso; $('base').textContent = d.base;

  // Placar
  $('nivel').textContent = 1 + fechadas; $('ganhos').textContent = ganhos; $('de-total').textContent = 'de ' + total + ' pontos';
  fases.forEach(function (f) { var s = el('span'), i = el('i'); s.style.flex = f.pt + ' 1 0'; i.style.width = f.ptOk / f.pt * 100 + '%'; s.append(i); $('barra').append(s); });
  $('falta').textContent = atual ? 'Falta' + (atual.pt - atual.ptOk === 1 ? ' ' : 'm ') + pts(atual.pt - atual.ptOk) + ' para fechar ' + atual.f.titulo + ' e chegar ao nível ' + (fechadas + 2) + '.' : 'Todas as fases concluídas.';
  function atalho(m) {
    var b = el('button', 'atalho'); b.type = 'button';
    b.append(icone(m.i.estado), el('span', 'nome', m.i.nome), el('span', 'v', pts(PONTOS[m.i.esforco])));
    b.addEventListener('click', function () { limpar(); escolherMissao(m, true); });
    return b;
  }
  fazendo.forEach(function (m) { $('atual').append(atalho(m)); });
  // Sem missão em andamento, as próximas ocupam o lugar dela
  if (!fazendo.length) { $('agora').hidden = true; $('sem-atual').hidden = false; $('placar').classList.add('sem-atual'); }
  proximas.forEach(function (m) { var l = el('li'); l.append(atalho(m)); $('proximas').append(l); });

  if (!proximas.length) $('proximas').append(el('li', '', 'Nenhuma a fazer.'));

  // Miniaturas
  function mini(f, i, estado) {
    var r = Desenho.peca(Desenho.mini, f, i, estado, { colada: true, mini: true }); if (!r) return null;
    var c = r.cx, s = sv('svg', { viewBox: [c[0] - 4, c[1] - 4, c[2] - c[0] + 8, c[3] - c[1] + 8].join(' '), 'aria-hidden': 'true' }); s.innerHTML = r.svg; return s;
  }
  [['feito', 'Feita: sólida, no lugar'], ['andamento', 'Em andamento: preenchida pela metade'], ['fazer', 'A fazer: só o contorno, afastada']].forEach(function (x) { var li = el('li'); li.append(mini(0, 4, x[0]), x[1]); $('legenda').append(li); });

  // Desenho: refeito quando a tela muda de formato
  var largo = matchMedia('(min-width: 700px)'), pecasVivas = [], conjVivos = [], sel = { fase: atual ? fases.indexOf(atual) : 0, missao: null, todas: false };
  sel.missao = fazendo[0] || proximas[0] || naFila[0];
  function missaoDe(k, i) { return naFila.filter(function (t) { return t.n === fases[k].n && t.k === i; })[0]; }
  function viva(m, r, montada) {
    var n = sv('g', { 'class': 'pc' }), tt = sv('title');
    n.innerHTML = r.svg; tt.textContent = m.i.nome + ' (' + d.estados[m.i.estado].toLowerCase() + ')'; n.prepend(tt);
    n.addEventListener('click', function () { escolherMissao(m, true); });
    pecasVivas.push({ no: n, m: m, cx: r.cx, montada: montada }); return n;
  }
  // Portas USB-C, furo, chave e cartão: mesma missão, estado e seleção da peça dona
  function extra(nome, cam, o) {
    var u = Desenho.extras[nome], m = missaoDe(u.fase, u.peca); if (!m) return '';
    o.extra = nome; return viva(m, Desenho.peca(cam, u.fase, u.peca, m.i.estado, o), true);
  }
  var nDetalhe = 0;
  function detalhe(x) {
    var B = Desenho.baixo, c = B.cam, g = sv('g', { 'class': 'detalhe' }), k = 'detalhe-' + (++nDetalhe), cp = sv('clipPath', { id: k }), z = 5 + B.z;
    var p = [0, 1].map(function (e) { return -160 * c.y[e] + z * c.z[e]; }), corte = sv('g', { 'clip-path': 'url(#' + k + ')' }), dentro = sv('g', { transform: 'translate(' + x.c.join(' ') + ') scale(' + B.escala + ') translate(' + -p[0] + ' ' + -p[1] + ')' });
    cp.append(sv('circle', { cx: x.c[0], cy: x.c[1], r: x.r }));
    B[x.lado].pecas.forEach(function (q) { var m = missaoDe(q[0], q[1]); if (m) dentro.append(viva(m, Desenho.peca(c, q[0], q[1], m.i.estado, { dz: q[2], colada: true }), true)); });
    B[x.lado].extras.forEach(function (n) { dentro.append(extra(n, c, { dz: B.z, meio: x.lado === 'dentro' })); });
    corte.append(dentro);
    g.append(cp, sv('circle', { 'class': 'lente', cx: x.c[0], cy: x.c[1], r: x.r }), corte, sv('circle', { 'class': 'aro', cx: x.c[0], cy: x.c[1], r: x.r })); return g;
  }
  function desenhar() {
    var L = largo.matches, v = L ? Desenho.larga : Desenho.alta, cam = v.cam, svg = sv('svg', { viewBox: '0 0 ' + v.L + ' ' + v.A, 'aria-hidden': 'true' });
    var caixa = $('desenho'); caixa.textContent = ''; pecasVivas = []; conjVivos = [];
    function P(o, p) { return [0, 1].map(function (e) { return o[e] + cam.x[e] * p[0] + cam.y[e] * p[1] + cam.z[e] * p[2]; }); }
    // Eixos de montagem, do painel externo ao interno
    [[0, -20], [0, 128], [0, -132]].forEach(function (c) { svg.append(sv('path', { 'class': 'eixo', d: 'M' + P(v.lugar[0], [c[0], c[1], 0]).join(' ') + 'L' + P(v.lugar[5], [c[0], c[1], 0]).join(' ') })); });
    var guias = sv('g'), grupos = fases.map(function () { return []; });
    // De dentro para fora: o que está na frente é pintado por último
    [['5', 5], ['pilhas', 5], ['bateria', 1], ['base', 5], ['1', 1], ['4', 4], ['3', 3], ['2', 2], ['0', 0]].forEach(function (x) {
      var k = x[1], o = v.lugar[x[0]], g = sv('g', { 'class': 'conj' }); if (!fases[k]) return;
      if (x[0] === '1') { var pt = sv('g'); pt.innerHTML = Desenho.porta(v); svg.append(pt); }
      Desenho.conjuntos[k].pecas.map(function (p, i) { return { p: p, i: i, m: missaoDe(k, i) }; })
        .filter(function (q) { return q.m && (q.p[6] || String(k)) === x[0]; })
        .sort(function (a, b) { return a.p[1] - b.p[1]; })
        .forEach(function (q) { g.append(viva(q.m, Desenho.peca(cam, k, q.i, q.m.i.estado, { x: o[0], y: o[1] }))); });
      svg.append(g); grupos[k].push(g);
      (v.extras[x[0]] || []).forEach(function (n) { svg.append(extra(n, cam, { x: o[0], y: o[1], meio: k === 5 })); });
    });
    fases.forEach(function (f, k) {
      var h = v.chamadas[k]; if (!h) return;
      var b = el('button', 'chamada'); b.type = 'button';
      var c = el('span', 'conta'); c.append(icone(f.estado), f.ok + ' de ' + f.total); c.append(el('span', 'sr', ' feitas'));
      b.append(el('span', 'nome', f.f.titulo), c);
      b.addEventListener('click', function () { escolherFase(k, true); });
      var a = P(v.lugar[k], h.de), fim;
      if (L) {
        fim = h.ate; b.style.width = v.chamada + '%'; b.style.left = fim[0] / v.L * 100 - v.chamada / 2 + '%';
        if (h.acima) b.style.bottom = (1 - fim[1] / v.A) * 100 + '%'; else b.style.top = fim[1] / v.A * 100 + '%';
      } else { fim = [364, a[1]]; b.style.left = '68.4%'; b.style.right = '8px'; b.style.top = a[1] / v.A * 100 + '%'; b.style.transform = 'translateY(-50%)'; }
      var gl = sv('path', { 'class': 'guia', d: 'M' + a.join(' ') + 'L' + (L ? [fim[0], a[1] + (fim[1] - a[1]) * .55].join(' ') + 'L' : '') + fim.join(' ') }), gp = sv('circle', { 'class': 'guia-ponto', cx: a[0], cy: a[1], r: 5 });
      guias.append(gl, gp); caixa.append(b); conjVivos.push({ g: grupos[k], b: b, gl: gl, gp: gp, k: k });
    });
    (v.guias || []).forEach(function (q) { svg.append(sv('path', { 'class': 'guia', d: q })); });
    v.detalhes.forEach(function (x) {
      var a = P(v.lugar[x.de[0]], x.de[1]), dx = a[0] - x.c[0], dy = a[1] - x.c[1], h = Math.hypot(dx, dy);
      svg.append(sv('path', { 'class': 'guia', d: 'M' + a.join(' ') + 'L' + [x.c[0] + dx / h * x.r, x.c[1] + dy / h * x.r].join(' ') }), detalhe(x));
    });
    v.notas.forEach(function (n) { var t = sv('text', { 'class': 'nota', x: n[0], y: n[1] }); t.textContent = n[2]; svg.append(t); });
    svg.append(guias);
    var bal = sv('g', { 'class': 'balao', 'pointer-events': 'none' }); bal.append(sv('circle', { r: 14 }), sv('text', { y: 5.4 })); svg.append(bal); svg.balao = bal;
    caixa.prepend(svg); caixa.svg = svg;
    ['frente', 'verso'].forEach(function (lado) {
      var mo = Desenho.montada[lado], s = sv('svg', { viewBox: mo.caixa.join(' '), 'aria-hidden': 'true' });
      mo.pecas.forEach(function (x) { var m = missaoDe(x[0], x[1]); if (m) s.append(viva(m, Desenho.peca(mo.cam, x[0], x[1], m.i.estado, { dz: x[2], colada: true }), true)); });
      s.append(sv('path', { 'class': 'guia', d: mo.detalhe.de }), detalhe(mo.detalhe));
      mo.notas.forEach(function (n) { var t = sv('text', { 'class': 'nota', x: n[0], y: n[1] }); t.textContent = n[2]; s.append(t); });
      $('montada-' + lado).textContent = ''; $('montada-' + lado).append(s);
    });
    pintar();
  }
  function pintar() {
    var bal = $('desenho').svg.balao, achou = false;
    conjVivos.forEach(function (c) {
      var on = !sel.todas && c.k === sel.fase; c.b.setAttribute('aria-pressed', String(on));
      c.g.concat(c.gl, c.gp).forEach(function (n) { n.classList.toggle('sel', on); });
    });
    pecasVivas.forEach(function (p) {
      var on = p.m === sel.missao; p.no.classList.toggle('sel', on); p.no.classList.toggle('apagada', !passa(p.m.i));
      if (on && !p.montada && passa(p.m.i)) { achou = true; bal.setAttribute('transform', 'translate(' + Math.max(16, p.cx[0] - 7) + ' ' + Math.max(16, p.cx[1] - 3) + ')'); bal.lastChild.textContent = p.m.k + 1; }
    });
    bal.style.display = achou ? '' : 'none';
  }

  // Cartões (a ficha abre no próprio cartão)
  var cartoes = [];
  function cartao(m) {
    var i = m.i, k = fases.findIndex(function (f) { return f.n === m.n; }), li = el('li', 'cartao ' + i.estado), corpo = el('div', 'corpo'), h = el('h4'), b = el('button', '', i.nome), s = el('div', 'sel-linha'), e = el('span', 'estado'), dl = el('dl');
    b.type = 'button'; b.setAttribute('aria-expanded', 'false');
    if (k >= 0) h.append(el('span', 'num', (m.k + 1) + '. '));
    h.append(b); e.append(icone(i.estado), d.estados[i.estado]);
    var p = PONTOS[i.esforco]; s.append(e, el('span', 'pts', pts(p)));
    corpo.append(h, el('p', 'desc', i.desc), s);
    var pc = k >= 0 && Desenho.conjuntos[k] && Desenho.conjuntos[k].pecas[m.k];
    [['Estado', d.estados[i.estado]], ['Esforço', i.esforco + ', ' + d.esforcos[i.esforco]], ['Origem', d.origens[i.origem]], ['Pontos', k < 0 ? p + ', fora do total' : i.estado === 'feito' ? pl(p, 'ganho', 'ganhos') : p + ' ao concluir'], pc ? ['Peça no desenho', pc[0]] : null, ['Fase', m.f.titulo]].forEach(function (x) {
      if (!x) return; var v = el('div'); v.append(el('dt', '', x[0]), el('dd', '', x[1])); dl.append(v);
    });
    if (pc) { var q = el('div', 'mini'); q.append(mini(k, m.k, i.estado)); li.append(q); }
    li.append(corpo, dl);
    b.addEventListener('click', function () { if (sel.missao === m) { sel.missao = null; marcar(); } else escolherMissao(m); });
    cartoes.push({ no: li, b: b, m: m }); return li;
  }
  function marcar() { cartoes.forEach(function (c) { var on = c.m === sel.missao; c.no.classList.toggle('sel', on); c.b.setAttribute('aria-expanded', String(on)); }); pintar(); }

  var grupos = fases.map(function (f) {
    var g = el('section', 'grupo'), h = el('h3'), ul = el('ul', 'cartoes'), n = el('span');
    h.append(f.f.titulo + ' ', n); g.append(h, ul); $('grupos').append(g);
    todos.forEach(function (m) { if (m.n === f.n) ul.append(cartao(m)); });
    return { g: g, h: h, n: n };
  });
  var nada = el('p', 'nada'); $('grupos').append(nada);
  fora.forEach(function (x) { $('fora-titulo').textContent = x.f.titulo; $('fora-resumo').textContent = x.f.resumo; todos.forEach(function (m) { if (m.n === x.n) $('fora-itens').append(cartao(m)); }); });
  if (!fora.length) $('fora').hidden = true;
  var nFora = todos.length - naFila.length;

  // Regra dos pontos
  $('regra').append('Pontos por esforço: ');
  Object.keys(PONTOS).forEach(function (k, n) { $('regra').append(n ? '; ' : '', el('b', '', k), ' (' + d.esforcos[k] + ') vale ' + PONTOS[k]); });
  $('regra').append('. Só o que está feito soma. Cada fase completa sobe um nível. A ordem é a planejada, não obrigatória.');

  // Insígnias
  $('n-insignias').textContent = fechadas + ' de ' + fases.length;
  fases.forEach(function (f, k) {
    var ok = f.estado === 'feito', li = el('li', ok ? 'ganha' : ''), m = el('span', 'medalha');
    m.append(mini(k, (Desenho.conjuntos[k] || { simbolo: 0 }).simbolo, ok ? 'feito' : 'fazer')); li.append(m, el('span', '', f.f.titulo), el('span', 'conta', ok ? 'Ganha' : f.ok + ' de ' + f.total)); $('insignias').append(li);
  });

  // Filtros: "ou" dentro do grupo, "e" entre os grupos
  var ativos = { estado: new Set(), origem: new Set() }, foraAberta = false, filtrava = false;
  function passa(i) { return ['estado', 'origem'].every(function (g) { return !ativos[g].size || ativos[g].has(i[g]); }); }
  function filtrando() { return ativos.estado.size + ativos.origem.size > 0; }
  function atualizar() {
    var q = filtrando(), vistos = 0, naFilaVistos = 0, nosGrupos = 0, porFase = fases.map(function () { return 0; });
    cartoes.forEach(function (c) {
      var ok = passa(c.m.i), k = fases.findIndex(function (f) { return f.n === c.m.n; }); c.no.hidden = !ok;
      if (ok) { vistos++; if (k >= 0) { porFase[k]++; naFilaVistos++; } }
    });
    grupos.forEach(function (g, k) {
      var mostra = (sel.todas || k === sel.fase) && porFase[k] > 0; g.g.hidden = !mostra; g.h.classList.toggle('sr', !sel.todas); if (mostra) nosGrupos += porFase[k];
      g.n.textContent = q ? pl(porFase[k], 'missão', 'missões') + ' no filtro' : fases[k].ok + ' de ' + fases[k].total + ' feitas';
    });
    // Em "todas", as contas são só do que está listado
    var f = fases[sel.fase], lista = (sel.todas ? naFila.filter(function (m) { return passa(m.i); }) : naFila.filter(function (m) { return m.n === f.n; })).map(function (m) { return m.i; });
    var feitas = com(lista, 'feito'), ok = feitas.length, tot = lista.length, pOk = soma(feitas), pTot = soma(lista);
    $('p-sobre').textContent = sel.todas ? 'Todos os conjuntos' : 'Fase ' + (sel.fase + 1) + ' de ' + fases.length + ', conjunto: ' + (Desenho.conjuntos[sel.fase] || { nome: 'sem desenho' }).nome.toLowerCase();
    $('p-titulo').textContent = sel.todas ? (q ? 'Missões no filtro' : 'Todas as missões') : f.f.titulo;
    $('p-resumo').textContent = sel.todas ? '' : f.f.resumo; $('p-resumo').hidden = sel.todas;
    $('p-conta').textContent = ok + ' de ' + tot + ' feitas, ' + pOk + ' de ' + pts(pTot);
    $('p-conta').parentNode.hidden = !tot;
    $('p-trilho').textContent = ''; var i = el('i'); i.style.width = (pTot ? pOk / pTot : 0) * 100 + '%'; $('p-trilho').append(i);
    $('alcance').textContent = sel.todas ? 'Ver só a fase ' + f.f.titulo : q ? 'Ver o filtro em todas as fases' : 'Ver as ' + naFila.length + ' missões de todas as fases';
    nada.hidden = nosGrupos > 0;
    nada.textContent = !vistos ? 'Nenhuma missão corresponde a esses filtros.' : naFilaVistos ? 'Nada desta fase corresponde ao filtro. Há ' + pl(naFilaVistos, 'missão', 'missões') + ' em outras fases.' : pl(vistos, 'item corresponde', 'itens correspondem') + ' ao filtro, na lista Sem previsão, abaixo.';
    $('fora-conta').textContent = q ? (vistos - naFilaVistos) + ' de ' + nFora + ' no filtro' : pl(nFora, 'item', 'itens') + ', fora dos pontos';
    if (q && !filtrava) foraAberta = $('fora').open;
    if (q) $('fora').open = vistos > naFilaVistos; else if (filtrava) $('fora').open = foraAberta;
    filtrava = q;
    $('situacao').textContent = q ? 'Mostrando ' + vistos + ' de ' + todos.length + ' itens' : todos.length + ' itens'; $('limpar').hidden = !q;
    marcar();
  }
  function limpar() { ativos.estado.clear(); ativos.origem.clear(); document.querySelectorAll('.opcao').forEach(function (b) { b.setAttribute('aria-pressed', 'false'); }); }
  function montar(g, nomes) {
    Object.keys(nomes).forEach(function (k) {
      var b = el('button', 'opcao'); b.type = 'button'; b.dataset.valor = k; b.setAttribute('aria-pressed', 'false');
      if (g === 'estado') b.append(icone(k));
      b.append(el('span', '', nomes[k]), el('span', 'n', todos.filter(function (m) { return m.i[g] === k; }).length));
      b.addEventListener('click', function () { var on = !ativos[g].has(k); ativos[g][on ? 'add' : 'delete'](k); b.setAttribute('aria-pressed', String(on)); sel.todas = filtrando(); atualizar(); });
      $('f-' + g).append(b);
    });
  }
  montar('estado', d.estados); montar('origem', d.origens);
  $('limpar').addEventListener('click', function () { limpar(); sel.todas = false; atualizar(); document.querySelector('.opcao').focus({ preventScroll: true }); });
  $('alcance').addEventListener('click', function () { sel.todas = !sel.todas; atualizar(); });

  // Seleção
  function revelar(n) {
    var r = n.getBoundingClientRect();
    if (r.top < 0 || r.bottom > innerHeight) n.scrollIntoView({ block: r.height > innerHeight * .8 ? 'start' : 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  function escolherFase(k, vai) {
    sel.fase = k; sel.todas = false;
    var da = naFila.filter(function (m) { return m.n === fases[k].n && passa(m.i); });
    if (!sel.missao || sel.missao.n !== fases[k].n) sel.missao = da.filter(function (m) { return m.i.estado === 'andamento'; })[0] || da.filter(function (m) { return m.i.estado === 'fazer'; })[0] || da[0] || null;
    atualizar(); $('aviso-ficha').textContent = 'Fase ' + fases[k].f.titulo + ', ' + fases[k].ok + ' de ' + fases[k].total + ' feitas.';
    if (vai && !matchMedia('(min-width: 1100px)').matches) { $('painel').focus({ preventScroll: true }); $('painel').scrollIntoView({ block: 'start' }); }
  }
  function escolherMissao(m, vai) {
    var k = fases.findIndex(function (f) { return f.n === m.n; }); sel.missao = m; if (k >= 0) sel.fase = k; if (vai) sel.todas = false;
    atualizar();
    $('aviso-ficha').textContent = m.i.nome + ': ' + d.estados[m.i.estado] + ', ' + pts(PONTOS[m.i.esforco]) + '.';
    if (vai) { var c = cartoes.filter(function (x) { return x.m === m; })[0]; if (!c.no.hidden) { c.b.focus({ preventScroll: true }); revelar(c.no); } }
  }

  $('app').hidden = false;
  // Em telas largas, o resultado do filtro fica junto dos cartões
  var ampla = matchMedia('(min-width: 1100px)'), sit = document.querySelector('.situacao'), casa = sit.parentNode;
  function acomodar() { if (ampla.matches) $('painel').prepend(sit); else casa.append(sit); }
  acomodar(); ampla.addEventListener('change', acomodar);
  desenhar(); atualizar(); largo.addEventListener('change', desenhar);
})();
