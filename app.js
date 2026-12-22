"use strict";
const $ = (s) => document.querySelector(s);
const SVG = "http://www.w3.org/2000/svg";
let chave, catalogo;
const imagens = new Map();           // arquivo -> Promise<URL>
const vista = { zoom: 1, x: 0.5, y: 0.5 };  // centro em fração da imagem: vale para todos
const quadros = [];
let talhao = null;                   // null = fazenda toda

const baixar = async (nome) => {
  const r = await fetch("dados/" + nome, { cache: "no-store" });
  if (!r.ok) throw new Error("Não foi possível baixar " + nome);
  return r;
};

async function decifrar(nome) {
  const pacote = new Uint8Array(await (await baixar(nome)).arrayBuffer());
  return crypto.subtle.decrypt({ name: "AES-GCM", iv: pacote.slice(0, 12) }, chave, pacote.slice(12));
}

/* aberta com dois cliques (file://), o navegador não deixa ler os mapas: avisa em vez de falhar */
const COMO_ARQUIVO = "Esta página não abre direto do arquivo. No QGIS, use o botão " +
  "Testar no navegador, ou abra o link publicado. A senha não foi testada.";
if (location.protocol === "file:") $("#aviso").textContent = COMO_ARQUIVO;

$("#entrada").addEventListener("submit", async (e) => {
  e.preventDefault();
  const aviso = $("#aviso");
  if (location.protocol === "file:") {
    aviso.textContent = COMO_ARQUIVO;
    return;
  }
  aviso.textContent = "Abrindo…";
  try {
    const info = await (await baixar("chave.json")).json();
    const sal = Uint8Array.from(atob(info.sal), (c) => c.charCodeAt(0));
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode($("#senha").value), "PBKDF2", false, ["deriveKey"]);
    chave = await crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: sal, iterations: info.iteracoes, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    catalogo = JSON.parse(new TextDecoder().decode(await decifrar("catalogo.bin")));
  } catch (erro) {
    aviso.textContent = erro.name === "OperationError" ? "Senha incorreta." : "Não foi possível abrir: " + erro.message;
    return;
  }
  $("#entrada").hidden = true;
  $("#painel").hidden = false;
  $("#fazenda").textContent = catalogo.fazenda;
  document.title = catalogo.fazenda;
  const lista = $("#talhao");
  lista.length = 0;
  lista.add(new Option("Fazenda toda", ""));
  catalogo.talhoes.forEach((t, i) => lista.add(new Option(t.nome, i)));
  lista.parentElement.hidden = !catalogo.talhoes.length;
  mostrar(Math.min(2, catalogo.itens.length) || 1);
});

const tipos = () => [...new Set(catalogo.itens.map((i) => i.tipo))];
const doTipo = (t) => catalogo.itens.filter((i) => i.tipo === t)
  .sort((a, b) => b.ordem.localeCompare(a.ordem) || a.grupo.localeCompare(b.grupo));

function elemento(nome, classe, pai) {
  const e = document.createElement(nome);
  if (classe) e.className = classe;
  if (pai) pai.appendChild(e);
  return e;
}

function desenhar(svg, desenho) {
  for (const l of desenho.linhas) {
    const p = document.createElementNS(SVG, "path");
    p.setAttribute("d", l.d);
    p.style.stroke = l.cor;
    svg.appendChild(p);
  }
  for (const [x, y, texto] of desenho.textos) {
    const t = document.createElementNS(SVG, "text");
    t.setAttribute("x", x);
    t.setAttribute("y", y);
    t.textContent = texto;
    svg.appendChild(t);
  }
}

function criarQuadro(inicial) {
  const raiz = elemento("section", "quadro", $("#grade"));
  const barra = elemento("div", "barra", raiz);
  const tipo = elemento("select", "", barra);
  tipo.setAttribute("aria-label", "Tipo de mapa");
  const data = elemento("select", "", barra);
  data.setAttribute("aria-label", "Data ou safra");
  for (const t of tipos()) tipo.add(new Option(t, t));
  const mapa = elemento("div", "mapa", raiz);
  const cena = elemento("div", "cena", mapa);
  cena.style.width = catalogo.largura + "px";
  cena.style.height = catalogo.altura + "px";
  const img = elemento("img", "", cena);
  img.width = catalogo.largura;
  img.height = catalogo.altura;
  img.alt = "";
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("width", catalogo.largura);
  svg.setAttribute("height", catalogo.altura);
  cena.appendChild(svg);
  const legenda = elemento("div", "legenda", mapa);
  legenda.addEventListener("pointerdown", (e) => e.stopPropagation());  // não arrasta o mapa
  legenda.addEventListener("wheel", (e) => e.stopPropagation());
  const titulo = elemento("button", "titulo", legenda);
  titulo.type = "button";
  const linhas = elemento("div", "linhas", legenda);
  const espera = elemento("div", "carregando", mapa);
  const q = { raiz, tipo, data, mapa, cena, img, svg, legenda, linhas, titulo, espera, item: null,
    minimizada: null };            // null = a página decide pelo tamanho do quadro
  titulo.addEventListener("click", () => {
    q.minimizada = !legenda.classList.contains("oculta");
    recolher(q);
  });

  const listar = () => {
    data.length = 0;
    for (const i of doTipo(tipo.value)) {
      const nome = i.grupo === "Produtividade" ? "Safra " + i.rotulo : i.rotulo + " · " + i.grupo;
      data.add(new Option(nome, catalogo.itens.indexOf(i)));
    }
  };
  tipo.addEventListener("change", () => { listar(); trocar(q); });
  data.addEventListener("change", () => trocar(q));
  tipo.value = inicial.tipo;
  listar();
  data.value = catalogo.itens.indexOf(inicial);
  movimentar(q);
  quadros.push(q);
  trocar(q);
}

async function trocar(q) {
  const item = catalogo.itens[q.data.value];
  q.item = item;
  q.svg.replaceChildren();
  if (item.vetores) desenhar(q.svg, item.vetores);
  desenhar(q.svg, catalogo.sobrepostas);
  recortar(q);
  q.linhas.replaceChildren();
  q.legenda.hidden = !(item.legenda || item.tipo === "NDVI");
  q.legenda.classList.toggle("nota", !item.legenda);
  if (item.legenda) {
    for (const [rotulo, cor] of item.legenda) {
      const linha = elemento("div", "", q.linhas);
      elemento("i", "", linha).style.background = cor;
      linha.appendChild(document.createTextNode(rotulo));
    }
  } else if (item.tipo === "NDVI") {
    elemento("div", "", q.linhas).textContent = "Cores próprias de cada talhão";
  }
  recolher(q);
  aplicar();
  q.img.style.visibility = "hidden";
  q.espera.textContent = "Carregando…";
  q.espera.hidden = false;
  if (!imagens.has(item.arquivo)) {
    imagens.set(item.arquivo, decifrar(item.arquivo)
      .then((b) => URL.createObjectURL(new Blob([b], { type: "image/webp" }))));
  }
  try {
    const url = await imagens.get(item.arquivo);
    if (q.item !== item) return;   // trocou de novo enquanto baixava
    q.img.src = url;
    q.img.style.visibility = "visible";
    q.espera.hidden = true;
  } catch (erro) {
    imagens.delete(item.arquivo);
    q.espera.textContent = "Falhou. Escolha de novo.";
  }
}

/* a escolha da pessoa vale; sem escolha, quadro pequeno começa com a legenda minimizada */
function recolher(q) {
  const pequeno = q.mapa.clientWidth < 500 || q.mapa.clientHeight < 450;
  const oculta = q.minimizada ?? (pequeno && !!(q.item && q.item.legenda));
  q.legenda.classList.toggle("oculta", oculta);
  q.titulo.textContent = "Legenda " + (oculta ? "▲" : "▼");
  q.titulo.setAttribute("aria-expanded", String(!oculta));
}

/* com um talhão escolhido, cada mapa mostra só o que está dentro dele */
function recortar(q) {
  q.cena.style.clipPath = talhao ? `path(evenodd, "${talhao.d}")` : "";
}

function enquadrar() {
  const q = quadros[0];
  Object.assign(vista, { zoom: 1, x: 0.5, y: 0.5 });
  if (talhao && q && ajuste(q)) {
    const [x0, y0, x1, y1] = talhao.caixa;
    const escala = 0.9 * Math.min(q.mapa.clientWidth / (x1 - x0), q.mapa.clientHeight / (y1 - y0));
    vista.zoom = limitar(escala / ajuste(q), 1, ZOOM_MAXIMO);
    vista.x = (x0 + x1) / 2 / catalogo.largura;
    vista.y = (y0 + y1) / 2 / catalogo.altura;
  }
  aplicar();
}

const ajuste = (q) => Math.min(q.mapa.clientWidth / catalogo.largura, q.mapa.clientHeight / catalogo.altura);

function aplicar() {
  for (const q of quadros) {
    const s = ajuste(q) * vista.zoom;
    if (!s) continue;
    const dx = q.mapa.clientWidth / 2 - vista.x * catalogo.largura * s;
    const dy = q.mapa.clientHeight / 2 - vista.y * catalogo.altura * s;
    q.cena.style.transform = `translate(${dx}px, ${dy}px) scale(${s})`;
    q.svg.style.fontSize = 11 / s + "px";      // nomes sempre do mesmo tamanho na tela
    for (const t of q.svg.querySelectorAll("text")) t.style.strokeWidth = 3 / s + "px";
  }
}

const ZOOM_MAXIMO = 40;
const limitar = (v, a, b) => Math.min(b, Math.max(a, v));

/* aproxima mantendo parado o ponto (px, py) do quadro q */
function aproximar(q, fator, px, py) {
  const s = ajuste(q) * vista.zoom;
  const novo = limitar(vista.zoom * fator, 1, ZOOM_MAXIMO);
  const s2 = ajuste(q) * novo;
  const ox = px - q.mapa.clientWidth / 2, oy = py - q.mapa.clientHeight / 2;
  vista.x = limitar(vista.x + ox / catalogo.largura * (1 / s - 1 / s2), 0, 1);
  vista.y = limitar(vista.y + oy / catalogo.altura * (1 / s - 1 / s2), 0, 1);
  vista.zoom = novo;
  aplicar();
}

function movimentar(q) {
  const dedos = new Map();
  const local = (e) => {
    const r = q.mapa.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  q.mapa.addEventListener("wheel", (e) => {
    e.preventDefault();
    const p = local(e);
    aproximar(q, Math.exp(-e.deltaY * 0.0015), p.x, p.y);
  }, { passive: false });
  q.mapa.addEventListener("pointerdown", (e) => {
    q.mapa.setPointerCapture(e.pointerId);
    dedos.set(e.pointerId, local(e));
  });
  q.mapa.addEventListener("pointermove", (e) => {
    const antes = dedos.get(e.pointerId);
    if (!antes) return;
    const agora = local(e);
    const outro = [...dedos].find(([id]) => id !== e.pointerId);
    dedos.set(e.pointerId, agora);
    if (outro) {                                   // pinça com dois dedos
      const [, o] = outro;
      const d0 = Math.hypot(antes.x - o.x, antes.y - o.y);
      const d1 = Math.hypot(agora.x - o.x, agora.y - o.y);
      if (d0 > 0) aproximar(q, d1 / d0, (agora.x + o.x) / 2, (agora.y + o.y) / 2);
      return;
    }
    const s = ajuste(q) * vista.zoom;
    vista.x = limitar(vista.x - (agora.x - antes.x) / (catalogo.largura * s), 0, 1);
    vista.y = limitar(vista.y - (agora.y - antes.y) / (catalogo.altura * s), 0, 1);
    aplicar();
  });
  for (const fim of ["pointerup", "pointercancel"]) {
    q.mapa.addEventListener(fim, (e) => dedos.delete(e.pointerId));
  }
}

/* primeira escolha de cada quadro: tipos diferentes, na data mais recente */
function sugestao(n) {
  const t = tipos()[n % tipos().length];
  const lista = doTipo(t);
  return lista[Math.floor(n / tipos().length) % lista.length];
}

function mostrar(n) {
  $("#grade").dataset.n = n;
  while (quadros.length > n) quadros.pop().raiz.remove();
  while (quadros.length < n) criarQuadro(sugestao(quadros.length));
  for (const b of document.querySelectorAll("#quantos button")) {
    b.setAttribute("aria-pressed", String(Number(b.dataset.n) === n));
  }
  requestAnimationFrame(() => {
    quadros.forEach(recolher);       // o tamanho dos quadros mudou
    (talhao ? enquadrar : aplicar)();
  });
}

for (const b of document.querySelectorAll("#quantos button")) {
  b.addEventListener("click", () => mostrar(Number(b.dataset.n)));
}
const centro = (fator) => {
  const q = quadros[0];
  aproximar(q, fator, q.mapa.clientWidth / 2, q.mapa.clientHeight / 2);
};
$("#mais").addEventListener("click", () => centro(1.5));
$("#menos").addEventListener("click", () => centro(1 / 1.5));
$("#tudo").addEventListener("click", enquadrar);
$("#talhao").addEventListener("change", (e) => {
  talhao = e.target.value === "" ? null : catalogo.talhoes[e.target.value];
  quadros.forEach(recortar);
  enquadrar();
});
new ResizeObserver(aplicar).observe($("#grade"));
