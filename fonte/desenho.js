/* Desenho técnico: um modelo 3D simples (prismas e cilindros) projetado em SVG.
   Medidas do modelo: x largura, y altura, z profundidade; o lado de fora da porta é +z.
   As peças do lado de dentro são desenhadas giradas (de frente para quem olha), na posição real de montagem. */
var Desenho = (function () {
  'use strict';
  var G = Math.PI / 180, id = 0, s = Math.sin, c = Math.cos;
  // direita: mostra o lado direito da peça (+x); senão, o esquerdo
  function emPe(a, f, direita) {
    a *= G; f *= G; var k = direita ? 1 : -1;
    return { x: [c(a), k * s(a) * s(f), k * s(a) * c(f)], y: [0, -c(f), s(f)], z: [-k * s(a), c(a) * s(f), c(a) * c(f)], luz: [.3 * k, .72, .6] };
  }
  function deitada(a, f) {
    a *= G; f *= G;
    return { x: [c(a), s(a) * s(f), s(a) * c(f)], y: [s(a), -c(a) * s(f), -c(a) * c(f)], z: [0, -c(f), s(f)], luz: [.12, -.5, .86] };
  }
  function rr(x, y, w, h, r) {
    if (!r) return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
    var p = [];
    [[x + w - r, y + r, -90], [x + w - r, y + h - r, 0], [x + r, y + h - r, 90], [x + r, y + r, 180]].forEach(function (q) {
      for (var i = 0; i <= 6; i++) p.push([q[0] + r * Math.cos((q[2] + i * 15) * G), q[1] + r * Math.sin((q[2] + i * 15) * G)]);
    });
    return p;
  }
  function circ(u, v, r) { var p = []; for (var i = 0; i < 24; i++) p.push([u + r * Math.cos(i * 15 * G), v + r * Math.sin(i * 15 * G)]); return p; }
  var EIXO = { z: function (u, v, w) { return [u, v, w]; }, y: function (u, v, w) { return [v, w, u]; }, x: function (u, v, w) { return [w, u, v]; } };

  // Construtor de uma peça: acumula faces (por material e luz) e linhas, já projetadas
  function Peca(cam, ox, oy, dz) {
    var out = [], cx = [1e9, 1e9, -1e9, -1e9], defs = '';
    function P(p) {
      var z = p[2] + dz, q = [0, 1].map(function (k) { return cam.x[k] * p[0] + cam.y[k] * p[1] + cam.z[k] * z; });
      q[0] += ox; q[1] += oy;
      cx[0] = Math.min(cx[0], q[0]); cx[1] = Math.min(cx[1], q[1]); cx[2] = Math.max(cx[2], q[0]); cx[3] = Math.max(cx[3], q[1]);
      return q[0].toFixed(1) + ' ' + q[1].toFixed(1);
    }
    function prof(n) { return cam.x[2] * n[0] + cam.y[2] * n[1] + cam.z[2] * n[2]; }
    function tom(n) { var l = cam.luz, m = Math.hypot(n[0], n[1], n[2]) || 1; return Math.max(0, Math.min(4, Math.round((l[0] * n[0] + l[1] * n[1] + l[2] * n[2]) / m * 3.6 + .9))); }
    function cam3(pts, fecha) { return 'M' + pts.map(P).join('L') + (fecha ? 'Z' : ''); }
    function face(d, mat, t, vazada) { out.push('<path class="f ' + mat + t + '"' + (vazada ? ' fill-rule="evenodd"' : '') + ' d="' + d + '"/>'); }
    function linha(d, c) { out.push('<path class="l ' + (c || '') + '" d="' + d + '"/>'); }
    function lados(poly, E, w0, w1, dentro, mat) {
      var n = poly.length, vis = [], nor = [], porTom = {}, ls = '', topo = prof(E(0, 0, 1)) > 0 ? w0 : w1;
      poly.forEach(function (p, i) {
        var q = poly[(i + 1) % n], du = q[0] - p[0], dv = q[1] - p[1], k = dentro ? -1 : 1, m = Math.hypot(du, dv);
        nor[i] = [dv * k / (m || 1), -du * k / (m || 1)]; var v3 = E(nor[i][0], nor[i][1], 0);
        vis[i] = m > 1e-6 && prof(v3) > 1e-4;
        if (vis[i]) {
          var t = tom(v3);
          porTom[t] = (porTom[t] || '') + cam3([E(p[0], p[1], w0), E(q[0], q[1], w0), E(q[0], q[1], w1), E(p[0], p[1], w1)], true);
          ls += cam3([E(p[0], p[1], topo), E(q[0], q[1], topo)]);
        }
      });
      poly.forEach(function (p, i) {
        var a = (i + n - 1) % n, quina = nor[a][0] * nor[i][0] + nor[a][1] * nor[i][1] < .9;
        if (vis[a] !== vis[i] || (vis[i] && quina)) ls += cam3([E(p[0], p[1], w0), E(p[0], p[1], w1)]);
      });
      Object.keys(porTom).forEach(function (t) { face(porTom[t], mat, t); });
      if (ls) linha(ls, 'l' + mat);
    }
    function extrude(poly, eixo, w0, w1, mat, furos) {
      var E = EIXO[eixo], frente = prof(E(0, 0, 1)) > 0, w = frente ? w1 : w0;
      (furos || []).forEach(function (h) {
        var k = 'c' + (++id), d = cam3(h.map(function (p) { return E(p[0], p[1], w); }), true);
        defs += '<clipPath id="' + k + '"><path d="' + d + '"/></clipPath>';
        out.push('<g clip-path="url(#' + k + ')">'); lados(h, E, w0, w1, true, mat); out.push('</g>');
      });
      lados(poly, E, w0, w1, false, mat);
      var d = [poly].concat(furos || []).map(function (q) { return cam3(q.map(function (p) { return E(p[0], p[1], w); }), true); }).join('');
      face(d, mat, tom(E(0, 0, frente ? 1 : -1)), true); linha(d, 'l' + mat);
    }
    var b = {
      box: function (x, y, z, w, h, d, r, mat, furos) { extrude(rr(x, y, w, h, r), 'z', z, z + d, mat || 'a', furos); return b; },
      poli: function (pts, z, d, mat) { extrude(pts, 'z', z, z + d, mat || 'a'); return b; },
      cz: function (x, y, z, r, d, mat) { extrude(circ(x, y, r), 'z', z, z + d, mat || 'a'); return b; },
      cy: function (x, z, y, r, h, mat) { extrude(circ(z, x, r), 'y', y, y + h, mat || 'a'); return b; },
      cx: function (y, z, x, r, w, mat) { extrude(circ(y, z, r), 'x', x, x + w, mat || 'a'); return b; },
      disco: function (x, y, z, r, cls) { out.push('<path class="' + (cls || 'furo') + '" d="' + cam3(circ(x, y, r).map(function (p) { return [p[0], p[1], z]; }), true) + '"/>'); return b; },
      chapa: function (x, y, z, w, h, r, cls) { out.push('<path class="' + (cls || 'furo') + '" d="' + cam3(rr(x, y, w, h, r).map(function (p) { return [p[0], p[1], z]; }), true) + '"/>'); return b; },
      traco: function (pts, cls) { linha(cam3(pts), cls || 'fina'); return b; },
      tubo: function (pts, w) { var d = cam3(pts); out.push('<path class="tubo-fora" style="stroke-width:' + w + '" d="' + d + '"/><path class="tubo-dentro" style="stroke-width:' + (w - 2.6) + '" d="' + d + '"/>'); return b; },
      txt: function (x, y, z, tam, t, claro) {
        var o = P([x, y, z]).split(' ');
        out.push('<text class="t' + (claro ? ' claro' : '') + '" font-size="' + tam + '" text-anchor="middle" transform="matrix(' + [cam.x[0], cam.x[1], -cam.y[0], -cam.y[1]].map(function (n) { return n.toFixed(4); }).join(' ') + ' ' + o.join(' ') + ')">' + t + '</text>'); return b;
      },
      // Disco rente à superfície, com um contorno só
      rente: function (x, y, z, r) { var d = cam3(circ(x, y, r).map(function (p) { return [p[0], p[1], z]; }), true); face(d, 'v', 0); linha(d, 'fina'); return b; },
      // Contorno raso na face de baixo do painel; pts em x e z
      baixo: function (pts, y, risco) {
        function p(q) { return q.map(function (k) { return [k[0], y, k[1]]; }); }
        var d = cam3(p(pts), true); face(d, 'v', 0); linha(d, 'fina'); linha(cam3(p(risco)), 'fina'); return b;
      },
      // Área de clique invisível, sempre com 46 px na tela
      alvo: function (x, y, z) { out.push('<path class="alvo" d="M' + P([x, y, z]) + 'h0"/>'); return b; },
      quad: function (pts) { out.push('<path class="furo" d="' + cam3(pts, true) + '"/>'); return b; },
      fim: function () { return { svg: out.join(''), defs: defs, cx: cx }; }
    };
    return b;
  }

  function serpentina(b, x, y, z, n, w, h) {
    var p = []; for (var i = 0; i < n; i++) p.push([x + i * w, y + (i % 2 ? h : 0), z], [x + (i + 1) * w, y + (i % 2 ? h : 0), z]);
    b.traco(p, 'media');
  }
  function volta(x, y, z, w, h, r) { var p = rr(x, y, w, h, r).map(function (q) { return [q[0], q[1], z]; }); return p.concat([p[0]]); }
  // Corpo dos dois painéis: 1 de largura para 4 de altura, com a moldura chanfrada
  function corpo(b) { b.box(-40, -160, 0, 80, 320, 10, 13, 'a').box(-37.5, -157.5, 10, 75, 315, 3, 11, 'a'); }
  // Maçaneta reta, larga e chata; k = -1 sai para a esquerda, 1 para a direita
  function macaneta(b, k, y) {
    var x0 = k < 0 ? -158 : -30;
    b.cz(0, y + 4, 0, 14, 18, 'a').box(x0, y - 19, 18, 188, 38, 9, 7, 'a').box(x0 + 2, y - 17, 27, 184, 34, 2, 6, 'a');
    b.traco([[-k * -31, y + 17, 29], [-k * -28, y + 9, 29], [-k * -27, y, 29], [-k * -28, y - 9, 29], [-k * -31, y - 17, 29]]);
  }
  var ALGARISMOS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];

  /* Conjuntos na ordem das fases. Cada peça: nome, camada (ordem de pintura), z encaixada, afastamento quando a fazer, desenho, desenho da miniatura (opcional).
     A ordem das peças é a ordem dos itens da fase no JSON. */
  var CONJUNTOS = [
    { nome: 'Painel externo', simbolo: 2, pecas: [
      ['Moldura externa', 0, 0, 0, function (b) { corpo(b); }],
      ['Roseta', 2, 14, 10, function (b) { b.cz(0, -20, 0, 21, 4, 'a').cz(0, -20, 4, 17, 2, 'a'); }],
      ['Maçaneta externa', 3, 20, 20, function (b) { macaneta(b, -1, -35); }],
      ['Vidro frontal', 1, 13, 14, function (b) { b.box(-34, -154, 0, 68, 308, 1.5, 9, 'v'); }],
      ['Quadro do leitor', 4, 49, 16, function (b) { b.box(-20, -51.5, 0, 42, 33, 2, 6, 'v'); }],
      ['Leitor de digital', 5, 51, 42, function (b) { b.cz(1, -35, 0, 13.5, 2, 'a').cz(1, -35, 2, 10.5, .6, 'v'); }],
      ['Teclado touch', 2, 14.6, 40, function (b, feita) {
        if (!feita) b.box(-28, 50, -2, 56, 74, 2, 5, 'v');
        ALGARISMOS.forEach(function (t, i) { b.txt(-17 + 17 * (i % 3), [109.5, 95.5, 73.5, 59.5][Math.floor(i / 3)] - (t === '*' ? 4 : 0), 0, t === '*' ? 16 : 11.5, t, true); });
        b.traco(volta(-8, 85.6, 0, 9, 6, 1), 'fio'); ondas(b, -1, 88.6, 0, [4.6, 7.8], 'fio');
      }]
    ] },
    { nome: 'Máquina de embutir', simbolo: 1, pecas: [
      ['Eixo quadrado', 4, 0, 0, function (b) { b.box(-4, -24, 8, 8, 8, 62, 0, 'n'); }, function (b) { b.box(-4, -4, 0, 8, 8, 70, 0, 'n'); }],
      ['Caixa da máquina', 1, 0, 0, function (b) {
        b.box(-34, -104, -8, 66, 150, 16, 3, 'a', [rr(-5, -25, 10, 10, 0)]).disco(0, -62, 8, 7).traco(volta(-28, 8, 8, 54, 32, 2));
        [[-28, -98], [26, -98], [-28, 0], [26, 0]].forEach(function (p) { b.disco(p[0], p[1], 8, 2.2); });
      }],
      ['Motor e trinco', 2, 0, 0, function (b) {
        b.cy(-8, 0, 46, 5, 4, 'n').cy(-8, 0, 50, 11, 36, 'a').cy(-8, 0, 86, 4, 5, 'n');
        b.poli([[36, -30], [56, -30], [64, -20], [64, -8], [36, -8]], -6, 12, 'n').traco([[56, -30, 6], [56, -8, 6]]);
      }],
      ['Chapa-testa', 3, 0, 0, function (b) {
        b.box(32, -128, -13, 4, 200, 26, 0, 'a');
        [[62], [-118]].forEach(function (y) { b.traco(circ(y[0], 0, 4).concat([circ(y[0], 0, 4)[0]]).map(function (p) { return [36, p[0], p[1]]; })); });
        b.traco([[36, -32, -8], [36, -32, 8], [36, -6, 8], [36, -6, -8], [36, -32, -8]]).box(36, -72, -6, 12, 26, 12, 0, 'n');
      }],
      ['Cabo das pilhas', 5, 0, 0, function (b) {
        var p = [], i; for (i = 0; i <= 16; i++) p.push([-20 + 7 * Math.sin(i / 16 * 6.2), 66 + 5 * Math.sin(i / 16 * 3.1), -28 + 86 * i / 16]);
        b.tubo(p, 6).box(-27, 60, 58, 14, 12, 10, 1, 'n');
      }],
      ['Bateria recarregável', 1, 0, 0, function (b) {
        b.box(-25, -130, 0, 50, 106, 3, 4, 'a');
        [-11, 11].forEach(function (x) { b.cy(x, 13, -124, 9.6, 5, 'n').cy(x, 13, -119, 9.6, 60, 'a').cy(x, 13, -59, 3.4, 3, 'n'); });
        b.box(-21, -50, 3, 42, 21, 3, 1, 'a').box(-17, -45, 6, 11, 11, 3, 1, 'n').box(3, -46, 6, 13, 6, 3, 1, 'n').box(3, -37, 6, 7, 5, 3, 1, 'n');
      }, null, 'bateria'],
      ['Contratesta', 0, 0, 0, function (b) {
        b.box(84, -92, -13, 4, 128, 26, 0, 'a');
        [[-36, 32], [-76, 30]].forEach(function (f) { b.quad([[88, f[0], -7], [88, f[0] + f[1], -7], [88, f[0] + f[1], 7], [88, f[0], 7]]); });
        [26, -84].forEach(function (y) { var q = circ(y, 0, 3.4).map(function (p) { return [88, p[0], p[1]]; }); b.traco(q.concat([q[0]])); });
      }]
    ] },
    { nome: 'Controlador', simbolo: 1, pecas: [
      ['Cabo USB', 4, 3, 8, function (b) {
        var p = [], i, t; for (i = 0; i <= 18; i++) { t = i / 18; p.push([-Math.sin(t * 3.1) * 16, -52 - 60 * t, 6]); }
        b.tubo(p, 7).box(-9, -52, 1, 18, 22, 11, 2, 'a').box(-6, -30, 3, 12, 9, 6, 1, 'n').traco([[-4, -47, 12], [-4, -36, 12]]).traco([[0, -47, 12], [0, -36, 12]]).traco([[4, -47, 12], [4, -36, 12]]);
      }],
      ['Módulo ESP32', 3, 4, 26, function (b) {
        b.box(-23, 68, 0, 46, 62, 3, 2, 'a').box(-20, 71, 3, 40, 42, 6, 2, 'n').txt(0, 88, 9, 12, 'ESP32');
        serpentina(b, -17, 117, 3, 7, 4.9, 9);
      }],
      ['Placa DevKit', 1, 0, 0, function (b) {
        b.box(-32, -20, 0, 64, 154, 4, 5, 'a');
        for (var i = 0; i < 15; i++) b.disco(-27.5, -8 + 9.4 * i, 4, 1.9, 'ilha').disco(27.5, -8 + 9.4 * i, 4, 1.9, 'ilha');
        b.box(-9, -22, 4, 18, 14, 6, 1, 'n').box(-20, -8, 4, 10, 10, 4, 1, 'n').box(10, -8, 4, 10, 10, 4, 1, 'n').disco(-15, -3, 8, 2.6).disco(15, -3, 8, 2.6);
        b.box(-17, 22, 4, 16, 16, 3, 1, 'n').box(6, 24, 4, 11, 9, 3, 1, 'n').box(-14, 48, 4, 26, 9, 3, 1, 'n');
      }],
      ['Barras de pinos', 0, -8, -20, function (b) {
        [24, -31].forEach(function (x) { for (var i = 0; i < 15; i++) b.traco([[x + 3.5, -8 + 9.4 * i, 0], [x + 3.5, -8 + 9.4 * i, -12]], 'media'); b.box(x, -13, 0, 7, 142, 6, 1, 'n'); });
      }]
    ] },
    { nome: 'Placa de circuito', simbolo: 2, pecas: [
      ['Trilhas', 1, 4, 10, function (b) {
        [[[-22, 128], [-22, 138], [18, 138]], [[-22, 60], [-30, 60], [-30, 18], [-24, 10]], [[22, 74], [30, 74], [30, 22], [24, 12]], [[-18, -52], [-26, -60], [-26, -112]], [[8, -52], [8, -84], [22, -92], [22, -124]], [[-8, -64], [-8, -104]]].forEach(function (p) { b.traco(p.map(function (q) { return [q[0], q[1], 0]; }), 'trilha'); });
      }],
      ['Conectores', 3, 4, 18, function (b) { b.box(-26, -136, 0, 22, 14, 11, 1, 'n', [rr(-23, -133, 16, 8, 1)]).box(4, -136, 0, 22, 14, 11, 1, 'n', [rr(7, -133, 16, 8, 1)]); }],
      ['Soquete do ESP32', 2, 4, 18, function (b) { [18, -26].forEach(function (x) { b.box(x, 26, 0, 8, 106, 10, 1, 'n'); for (var i = 0; i < 10; i++) b.chapa(x + 2.5, 30 + 10 * i, 10, 3, 4, 0); }); }],
      ['Placa', 0, 0, 0, function (b) { b.box(-34, -148, 0, 68, 296, 4, 6, 'a', [circ(0, -20, 18)]); }],
      ['Furos e ilhas', 1, 4, 5, function (b) { [[-27, 141], [27, 141], [-27, -141], [27, -141]].forEach(function (p) { b.disco(p[0], p[1], 0, 4.6, 'ilha').disco(p[0], p[1], 0, 2.2); }); [[18, 138], [-24, 10], [24, 12], [-26, -112], [22, -124], [-8, -104]].forEach(function (p) { b.disco(p[0], p[1], 0, 2.6, 'ilha'); }); },
        function (b) { [[0, 0], [14, 0], [0, 16], [14, 16]].forEach(function (p) { b.disco(p[0], p[1], 0, 5.4, 'ilha').disco(p[0], p[1], 0, 2.6); }); }],
      ['Marcações', 1, 4, 5, function (b) { b.traco(volta(-31, 20, 0, 62, 118, 0), 'tracejada').traco(volta(-28, -138, 0, 56, 19, 0), 'tracejada').traco(circ(0, -20, 22).concat([[22, -20]]).map(function (p) { return [p[0], p[1], 0]; }), 'tracejada'); }],
      ['Componentes', 3, 4, 18, function (b) { b.cz(-14, -78, 0, 7, 15, 'a').cz(15, -72, 0, 5.5, 12, 'a').box(-12, -110, 0, 18, 12, 5, 1, 'n').box(-6, 60, 0, 12, 14, 4, 1, 'n').box(-5, 100, 0, 10, 8, 4, 1, 'n'); }]
    ] },
    { nome: 'Base externa', simbolo: 1, pecas: [
      ['Parafusos passantes', 3, 4, 14, function (b) { [128, -132].forEach(function (y) { b.cz(0, y, 0, 3, 40, 'n').cz(0, y, 40, 6.5, 5, 'n').traco([[-4, y - 2, 45], [4, y + 2, 45]], 'media'); }); }, function (b) { b.cz(0, 0, 0, 3, 40, 'n').cz(0, 0, 40, 6.5, 5, 'n').traco([[-4, -2, 45], [4, 2, 45]], 'media'); }],
      ['Base externa', 1, 0, 0, function (b) {
        b.box(-38, -157, 0, 76, 314, 7, 12, 'a', [circ(0, -20, 15), rr(-24, 58, 12, 18, 5)]);
        [128, -132].forEach(function (y) { b.disco(0, y, 7, 4.5); });
        b.traco(volta(-32, -151, 7, 64, 302, 8));
      }],
      ['Vedação', 0, -4, -20, function (b) { b.box(-37, -156, 0, 74, 312, 3, 11, 'n', [rr(-31, -150, 62, 300, 7)]); }]
    ] },
    { nome: 'Painel interno', simbolo: 4, pecas: [
      ['Base interna', 0, 0, 0, function (b) {
        b.box(-38, -157, 0, 76, 314, 7, 12, 'a', [circ(0, -20, 15), rr(12, 58, 12, 18, 5)]);
        [128, -132].forEach(function (y) { b.disco(0, y, 7, 4.5); });
        b.traco(volta(-32, -151, 7, 64, 302, 8));
      }, null, 'base'],
      ['Berço das pilhas', 1, 0, 0, function (b) { b.box(-36, 24, 0, 72, 128, 3, 5, 'n').box(-36, 24, 3, 72, 128, 13, 5, 'a', [rr(-33.5, 60, 67, 66, 2)]); }, null, 'pilhas'],
      ['Pilhas', 2, 3, 20, function (b) {
        [-25, -8.4, 8.4, 25].forEach(function (x, i) {
          b.cy(x, 8, 64, 7.8, 41, 'a').cy(x, 8, 105, 7.8, 13, 'n').cy(x, 8, 118, 2.8, 3, 'n');
        });
      }, null, 'pilhas'],
      ['Corpo interno', 0, 0, 0, function (b) { corpo(b); b.traco([[-37.5, 22, 13], [37.5, 22, 13]]); }],
      ['Tampa das pilhas', 1, 13, 14, function (b) { b.box(-35.5, 23, 0, 71, 132, 2, 9, 'a').txt(0, 51, 2, 9.5, 'OPEN').traco([[-10, 41, 2], [0, 47, 2], [10, 41, 2], [-10, 41, 2]], 'media'); }],
      ['Roseta interna', 2, 13, 8, function (b) { b.cz(0, -18, 0, 20, 4, 'a').cz(0, -18, 4, 16, 2, 'a'); }],
      ['Maçaneta interna', 3, 19, 18, function (b) { macaneta(b, 1, -27); }],
      ['Quadro liso', 4, 48, 16, function (b) { b.box(-22, -43.5, 0, 42, 33, 2, 6, 'v'); }],
      ['Botão de privacidade', 2, 13, 0, function (b) { b.alvo(0, -115, 0).rente(0, -115, 0, 6); }]
    ] }
  ];

  // Elementos extras de peças que já existem: seguem o estado e a seleção da peça dona
  var EXTRAS = {
    usb: { fase: 1, peca: 5, desenho: function (b, o) { var x = o.meio ? 0 : 9; b.alvo(x, -160, 5).baixo(rr(x - 7, 2.7, 14, 4.6, 2.2), -160, [[x - 3.6, 5], [x + 3.6, 5]]); } },
    furo: { fase: 1, peca: 1, desenho: function (b) { b.baixo(circ(-11, 5, 3.8), -160, [[-13.2, 5], [-8.8, 5]]); } },
    chave: { fase: 1, peca: 1, desenho: function (b) {
      var p = [[-13, -186], [-13, -170], [-11, -167], [-9, -170], [-9, -173], [-7.6, -174.5], [-9, -176], [-7.6, -178], [-9, -180], [-9, -186]];
      for (var i = 0; i <= 14; i++) { var a = (75 - i * 23.6) * G; p.push([-11 + 8.5 * Math.cos(a), -194 + 8.5 * Math.sin(a)]); }
      b.traco([[-11, -160, 5], [-11, -167, 5]]).poli(p, 4.4, 1.2, 'n').disco(-11, -197, 5.6, 2.4).alvo(-11, -190, 5);
    } },
    cartao: { fase: 0, peca: 6, desenho: function (b) {
      b.box(-27, 70, 128, 54, 34, 1.2, 4, 'n').alvo(0, 87, 129);
      ondas(b, -5, 87, 129.2, [5, 10, 15], 'media');
    } }
  };
  function ondas(b, x, y, z, raios, cls) {
    raios.forEach(function (r) { var p = []; for (var i = -4; i <= 4; i++) p.push([x + r * Math.cos(i * 11 * G), y + r * Math.sin(i * 11 * G), z]); b.traco(p, cls); });
  }

  // Uma peça pronta para o SVG, conforme o estado. dz soma ao z do modelo; colada ignora o afastamento
  function peca(cam, f, i, estado, o) {
    var m = CONJUNTOS[f] && CONJUNTOS[f].pecas[i]; if (!m) return null;
    o = o || {};
    var solta = estado !== 'feito' && !o.colada, b = Peca(cam, o.x || 0, o.y || 0, (o.dz || 0) + (o.extra ? 0 : m[2] + (solta ? m[3] : 0)));
    if (o.extra) EXTRAS[o.extra].desenho(b, o); else (o.mini && m[5] || m[4])(b, estado === 'feito'); var r = b.fim(), q = r.cx, k, t;
    if (estado === 'andamento') {
      k = 'c' + (++id); var meio = (q[1] + q[3]) / 2;
      t = '<clipPath id="' + k + '"><rect x="' + (q[0] - 4) + '" y="' + meio + '" width="' + (q[2] - q[0] + 8) + '" height="' + (q[3] - meio + 4) + '"/></clipPath>' + r.defs +
        '<g class="contorno">' + r.svg + '</g><g class="solido" clip-path="url(#' + k + ')">' + r.svg + '</g><path class="nivel-meio" d="M' + (q[0] - 7) + ' ' + meio + 'H' + (q[2] + 7) + '"/>';
    } else t = r.defs + '<g class="' + (estado === 'feito' ? 'solido' : 'contorno') + '">' + r.svg + '</g>';
    return { svg: t, cx: q, camada: m[1], nome: m[0] };
  }

  /* Vista explodida, na ordem de montagem de fora para dentro: painel externo, controlador, placa, base externa,
     porta com a máquina, base interna, pilhas e painel interno. "de" é a ligação da linha de chamada; "ate", o botão. */
  var LARGA = {
    cam: emPe(42, 15, true), L: 1110, A: 648, chamada: 14.9,
    lugar: { 0: [196, 424], 2: [322, 388], 3: [424, 359], 4: [522, 331], 1: [652, 294], base: [790, 254], pilhas: [872, 231], bateria: [872, 231], 5: [972, 202] },
    chamadas: { 0: { de: [0, 146, 13], ate: [186, 118], acima: true }, 3: { de: [0, 142, 4], ate: [430, 118], acima: true }, 2: { de: [20, -14, 4], ate: [328, 538] }, 4: { de: [0, -146, 7], ate: [512, 514] }, 1: { de: [0, -96, 8], ate: [690, 520] }, 5: { de: [30, -164, 0], ate: [952, 446] } },
    notas: [[624, 478, 'Porta'], [868, 428, 'Vista de dentro'], [870, 233, 'ou'], [38, 632, 'Chave'], [107, 632, 'USB-C'], [1058, 424, 'USB-C']],
    detalhes: [{ lado: 'fora', c: [70, 556], r: 54, de: [0, [-30, -158, 6]] }, { lado: 'dentro', c: [1058, 356], r: 48, de: [5, [36, -156, 6]] }],
    extras: { 0: ['chave', 'cartao'] }
  };
  var ALTA = {
    cam: deitada(55, 40), L: 532, A: 1262, chamada: 0,
    lugar: { 0: [190, 182], 2: [174, 358], 3: [190, 492], 4: [190, 628], 1: [200, 780], base: [190, 924], pilhas: [190, 1028], bateria: [190, 1028], 5: [190, 1148] },
    chamadas: { 0: { de: [30, 138, 13] }, 2: { de: [28, 100, 4] }, 3: { de: [28, 126, 4] }, 4: { de: [28, 126, 7] }, 1: { de: [36, 60, 0] }, 5: { de: [30, 110, 13] } },
    notas: [[34, 284, 'Chave'], [114, 284, 'USB-C'], [114, 1252, 'USB-C']], detalhes: [], extras: { 0: ['furo', 'usb', 'chave', 'cartao'], 5: ['usb'] },
    guias: ['M66 246L88 270', 'M60 1208L88 1238']
  };
  var MONTADA = {
    frente: { cam: emPe(17, 7, false), caixa: [-176, -172, 252, 372], pecas: [[4, 1, 0], [0, 0, 7], [0, 3, 7], [0, 6, 7], [0, 1, 7], [0, 2, 7], [0, 4, 7], [0, 5, 7]], detalhe: { lado: 'fora', c: [-112, 82], r: 54, de: 'M-64 98L-6 160' }, notas: [[-112, 164, 'Chave'], [-112, 192, 'USB-C']] },
    verso: { cam: emPe(17, 7, true), caixa: [-84, -172, 252, 372], pecas: [[5, 0, 0], [5, 3, 7], [5, 4, 7], [5, 8, 7], [5, 5, 7], [5, 6, 7], [5, 7, 7]], detalhe: { lado: 'dentro', c: [112, 84], r: 50, de: 'M64 98L6 160' }, notas: [[112, 164, 'USB-C']] }
  };
  // Detalhe ampliado da borda de baixo, vista por baixo: é onde ficam o furo da chave e as portas USB-C
  var BAIXO = { cam: emPe(28, -50, true), escala: 2.2, z: 7, fora: { pecas: [[4, 1, 0], [0, 0, 7], [0, 3, 7]], extras: ['furo', 'usb'] }, dentro: { pecas: [[5, 0, 0], [5, 3, 7]], extras: ['usb'] } };
  function porta(v) {
    var b = Peca(v.cam, v.lugar[1][0], v.lugar[1][1], 0);
    b.box(-84, -140, -19, 104, 268, 38, 0, 'a', [circ(0, -20, 11)]); var r = b.fim(); return r.defs + '<g class="contorno porta">' + r.svg + '</g>';
  }
  return { mini: emPe(26, 12, true), extras: EXTRAS, baixo: BAIXO, larga: LARGA, alta: ALTA, montada: MONTADA, peca: peca, porta: porta, conjuntos: CONJUNTOS };
})();
