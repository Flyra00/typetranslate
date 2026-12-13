let WORDS = [];
let total = 25, queue = [], idx = 0, typed = "";
let startedAt = null, correctWords = 0, correctChars = 0, totalChars = 0;
let missed = [], finished = false, hintMode = "gada";

const el = id => document.getElementById(id);
const streamEl = el("stream"), inputEl = el("hidden-input");

function shuffle(a){for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;}

function start(){
  queue = shuffle([...WORDS]).slice(0, total);
  idx = 0; typed = ""; startedAt = null;
  correctWords = 0; correctChars = 0; totalChars = 0;
  missed = []; finished = false;
  el("game").style.display = "block";
  el("result").style.display = "none";
  renderStream();
  updateStats();
  inputEl.focus();
}

function renderStream(){
  streamEl.innerHTML = queue.map((w,i) =>
    `<span class="word" data-i="${i}"><span class="id">${w[0]}</span>` +
    `<span class="typed"></span><span class="answer">${hintMode==="ada"?w[2][0]:""}</span></span>`
  ).join("");
  renderCurrent();
}

function wordEl(i){ return streamEl.children[i]; }

function renderCurrent(){
  queue.forEach((w,i)=>{
    const we = wordEl(i);
    we.classList.toggle("active", i === idx && !finished);
  });
  if(finished || idx >= queue.length) return;
  const answers = queue[idx][2];
  const best = answers.reduce((a,b)=> Math.abs(b.length-typed.length) < Math.abs(a.length-typed.length) ? b : a);
  let html = "";
  for(let i=0;i<typed.length;i++){
    const ok = best[i] && typed[i] === best[i];
    html += `<span class="${ok?"ok":"bad"}">${typed[i]}</span>`;
  }
  html += `<span class="caret"></span>`;
  wordEl(idx).querySelector(".typed").innerHTML = html;
}

function commitWord(){
  const w = queue[idx];
  const answers = w[2];
  const ok = answers.includes(typed);
  const we = wordEl(idx);
  we.classList.remove("active");
  we.classList.add(ok ? "done-ok" : "done-bad");
  we.querySelector(".typed").innerHTML =
    [...typed].map((c,i)=>`<span class="${ok?"ok":"bad"}">${c}</span>`).join("") || "&nbsp;";
  if(!ok){
    we.querySelector(".answer").textContent = answers[0];
    missed.push(w);
  }
  totalChars += typed.length;
  if(ok){ correctWords++; correctChars += typed.length; }
  idx++; typed = "";
  if(idx >= queue.length){ finish(); }
  else { renderCurrent(); updateStats(); }
}

function updateStats(){
  const mins = startedAt ? (Date.now()-startedAt)/60000 : 0;
  el("stat-wpm").textContent = mins > 0.01 ? Math.round((correctChars/5)/mins) : "–";
  el("stat-acc").textContent = totalChars ? Math.round(correctChars/totalChars*100)+"%" : "–";
  el("stat-count").textContent = `${Math.min(idx,total)}/${total}`;
}

function finish(){
  finished = true;
  const mins = startedAt ? (Date.now()-startedAt)/60000 : 0;
  el("res-wpm").textContent = mins > 0 ? Math.round((correctChars/5)/mins) : 0;
  el("res-acc").textContent = totalChars ? Math.round(correctChars/totalChars*100)+"%" : "0%";
  el("res-correct").textContent = `${correctWords}/${total}`;
  el("missed").innerHTML = missed.length
    ? "yang perlu diulang:<br>" + missed.map(w=>`<b>${w[0]}</b> → <span class="en">${w[2].join(" / ")}</span>`).join("<br>")
    : "sempurna, semua benar.";
  el("game").style.display = "none";
  el("result").style.display = "block";
}

document.addEventListener("keydown", e => {
  if(finished){
    if(e.key === "Enter"){ e.preventDefault(); start(); }
    return;
  }
  if(e.key === "Tab"){ e.preventDefault(); start(); return; }
  if(e.key === "Backspace"){
    e.preventDefault();
    typed = typed.slice(0,-1);
    renderCurrent();
    return;
  }
  if(e.key === " " || e.key === "Enter"){
    e.preventDefault();
    if(typed.length === 0) return;
    if(!startedAt) startedAt = Date.now();
    commitWord();
    return;
  }
  if(e.key.length === 1 && /[a-zA-Z'-]/.test(e.key)){
    if(!startedAt) startedAt = Date.now();
    typed += e.key.toLowerCase();
    renderCurrent();
    updateStats();
  }
});

el("modes").addEventListener("click", e => {
  const btn = e.target.closest("button");
  if(!btn) return;
  document.querySelectorAll("#modes button").forEach(b=>b.classList.remove("active"));
  btn.classList.add("active");
  total = parseInt(btn.dataset.count, 10);
  start();
});
el("btn-again").addEventListener("click", start);
document.addEventListener("click", () => inputEl.focus());

const load = d => { WORDS = d.map(w => [w.id, w.pos, w.en]); start(); };
if(window.VOCAB){ load(window.VOCAB); }
else { fetch("data/vocab.json").then(r=>r.json()).then(load); }

el("hint-modes").addEventListener("click", e => {
  const btn = e.target.closest("button");
  if(!btn) return;
  document.querySelectorAll("#hint-modes button").forEach(b=>b.classList.remove("active"));
  btn.classList.add("active");
  hintMode = btn.dataset.hint;
  start();
});
