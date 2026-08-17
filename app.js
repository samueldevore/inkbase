const API="https://api.lorcast.com/v0";
const CATALOG_CACHE_KEY="inkbase_catalog_v2";
const CATALOG_CACHE_MAX_AGE=24*60*60*1000;

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function fetchJson(url,timeout=20000){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeout);
  try{
    const res=await fetch(url,{signal:controller.signal,headers:{"Accept":"application/json"}});
    if(!res.ok)throw new Error(`HTTP ${res.status}`);
    return await res.json();
  }finally{
    clearTimeout(timer);
  }
}

function save(){
  try{
    localStorage.setItem("inkbase_collection",JSON.stringify(collection));
    localStorage.setItem("inkbase_trades",JSON.stringify(trades));
    localStorage.setItem("inkbase_decks",JSON.stringify(decks));
    localStorage.setItem("inkbase_import_queue",JSON.stringify(importQueue));
  }catch(err){
    console.warn("Inkbase could not save local data:",err);
  }
}

function cardAction(button,message){
  if(!button){
    toast(message);
    return;
  }
  const old=button.textContent;
  button.textContent=message;
  button.disabled=true;
  setTimeout(()=>{
    button.textContent=old;
    button.disabled=false;
  },900);
}
let all=[];
let collection=JSON.parse(localStorage.getItem("inkbase_collection")||"{}");
let trades=JSON.parse(localStorage.getItem("inkbase_trades")||"{}");
let decks=JSON.parse(localStorage.getItem("inkbase_decks")||"{}");
let importQueue=JSON.parse(localStorage.getItem("inkbase_import_queue")||"{}");
let searchIndex=[];
let searchTimer=null;
let searchFrame=null;

const grid=document.getElementById("grid"),statusEl=document.getElementById("status");
const q=document.getElementById("search"),ink=document.getElementById("ink"),rarity=document.getElementById("rarity"),type=document.getElementById("type"),setSel=document.getElementById("set");

function esc(s){return String(s??"").replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[m]))}
function img(c){return c?.image_uris?.digital?.normal||c?.image_uris?.digital?.large||""}
function priceInfo(c){
 const normal=c?.prices?.usd;
 const foil=c?.prices?.usd_foil;
 const enchanted=c?.rarity==="Enchanted";
 if(enchanted && foil!==null && foil!==undefined && foil!=="") return {value:Number(foil),foil:true};
 if(normal!==null && normal!==undefined && normal!=="") return {value:Number(normal),foil:false};
 if(foil!==null && foil!==undefined && foil!=="") return {value:Number(foil),foil:true};
 return null;
}
function price(c){const p=priceInfo(c);return p?p.value:null}
function priceLabel(c){const p=priceInfo(c);return p?money(p.value)+(p.foil?" • foil":""):"N/A"}
function priceUpdatedText(){const t=Number(localStorage.getItem("inkbase_catalog_fetched_at")||0);if(!t)return "Price update time unavailable";const m=Math.max(0,Math.floor((Date.now()-t)/60000));if(m<1)return "Updated just now";if(m===1)return "Updated 1 min ago";if(m<60)return `Updated ${m} mins ago`;const h=Math.floor(m/60);if(h===1)return "Updated 1 hour ago";if(h<24)return `Updated ${h} hours ago`;const d=Math.floor(h/24);return d===1?"Updated yesterday":`Updated ${d} days ago`}
function money(n){return "$"+Number(n||0).toFixed(2)}

function levenshtein(a,b){
 if(a===b)return 0;
 if(!a)return b.length;if(!b)return a.length;
 if(Math.abs(a.length-b.length)>3)return 4;
 let prev=Array.from({length:b.length+1},(_,i)=>i);
 for(let i=0;i<a.length;i++){
  const cur=[i+1];
  for(let j=0;j<b.length;j++)cur.push(Math.min(cur[j]+1,prev[j+1]+1,prev[j]+(a[i]===b[j]?0:1)));
  prev=cur;
 }
 return prev[b.length];
}
function buildSearchIndex(){
 searchIndex=all.map(c=>{
  const name=[c.name,c.version].filter(Boolean).join(" ").toLowerCase();
  const text=[c.name,c.version,c.text,c.flavor_text,(c.classifications||[]).join(" "),c.collector_number,c.set?.name,c.set?.code].filter(Boolean).join(" ").toLowerCase();
  return {c,name,text,tokens:name.split(/[^a-z0-9]+/).filter(Boolean)};
 });
}
function fuzzyWord(queryWord,word){
 if(Math.abs(queryWord.length-word.length)>3)return false;
 if(word.includes(queryWord)||queryWord.includes(word))return true;
 const max=Math.max(2,Math.floor(queryWord.length*.32));
 return levenshtein(queryWord,word)<=max;
}
function searchScore(entry,query){
 const qWords=query.toLowerCase().split(/\s+/).filter(Boolean);
 if(!qWords.length)return 1;
 if(entry.text.includes(query.toLowerCase()))return 1;
 let score=0;
 for(const qw of qWords){
  if(entry.name.includes(qw)){score+=1;continue}
  let hit=false;
  for(const word of entry.tokens){
   if(fuzzyWord(qw,word)){hit=true;break}
  }
  score+=hit?.82:0;
 }
 return score/qWords.length;
}
function normalizeRarity(r){
  return r==="Super_rare"?"Super Rare":String(r??"");
}

function matchesFilters(c){
 return (ink.value==="All inks"||c.ink===ink.value) &&
  (rarity.value==="All rarities"||normalizeRarity(c.rarity)===rarity.value) &&
  (type.value==="All types"||(c.type||[]).includes(type.value)) &&
  (setSel.value==="All"||(c.set?.code||c.set?.id)===setSel.value);
}
function getSearchResults(query){
 const q=query.trim().toLowerCase();
 if(!q)return searchIndex.filter(x=>matchesFilters(x.c)).map(x=>x.c);
 const exact=[], fuzzy=[];
 for(const entry of searchIndex){
  if(!matchesFilters(entry.c))continue;
  if(entry.text.includes(q))exact.push(entry);
  else {
   const s=searchScore(entry,q);
   if(s>=.82)fuzzy.push({entry,score:s});
  }
 }
 if(exact.length)return exact.map(x=>x.c);
 fuzzy.sort((a,b)=>b.score-a.score);
 return fuzzy.map(x=>x.entry.c);
}
function scheduleRender(){
 clearTimeout(searchTimer);
 if(searchFrame)cancelAnimationFrame(searchFrame);
 searchTimer=setTimeout(()=>{
  searchFrame=requestAnimationFrame(()=>render());
 },140);
}
function render(){
 const query=q.value;
 const list=getSearchResults(query);
 statusEl.textContent=`Showing ${list.length.toLocaleString()} of ${all.length.toLocaleString()} cards`;
 grid.innerHTML=list.map(c=>`<article class="card">
 <img src="${img(c)}" alt="${esc(c.name)}" loading="lazy" onclick="showCard('${c.id}')">
 <div class="body"><div class="name">${esc(c.name)}${c.version?" — "+esc(c.version):""}</div>
 <div class="meta">${esc(c.ink||"No ink")} • ${esc((c.type||[]).join(", "))} • ${esc(normalizeRarity(c.rarity))}</div>
 <div class="price">TCGplayer <span>${priceLabel(c)}</span></div>
 <div class="card-actions">
 <button class="add collection" onclick="addToCollection('${c.id}',this)">Add to collection</button>
 <button class="add" onclick="addToDeck('${c.id}',this)">Add to deck</button>
 <button class="add trade" onclick="addToTrade('${c.id}',this)">Add to trades</button>
 </div></div></article>`).join("")||"<p>No cards match. Try a shorter or slightly different search.</p>";
}

function addToCollection(id,button){collection[id]=(collection[id]||0)+1;save();renderCollection();cardAction(button,"Added to collection!") }
function removeCollection(id){if(!collection[id])return;collection[id]--;if(collection[id]<=0)delete collection[id];save();renderCollection()}
function renderCollection(){
 const el=document.getElementById("collection-list");if(!el)return;
 const ids=Object.keys(collection);
 let total=0;
 ids.forEach(id=>{const c=all.find(x=>x.id===id);const p=price(c);if(p!==null)total+=p*collection[id]});
 const totalEl=document.getElementById("collection-total");if(totalEl)totalEl.textContent=money(total);
 el.innerHTML=ids.length?ids.map(id=>{const c=all.find(x=>x.id===id);const p=price(c);return `<article class="collection-item"><img src="${img(c)}" loading="lazy"><div class="body"><div class="name">${esc(c?.name||"Card")}</div><div class="meta">${collection[id]} owned${p!==null?" • "+priceLabel(c)+" each":""}</div><button class="add collection" onclick="removeCollection('${id}')">Remove one</button></div></article>`}).join(""):'<p class="empty">You haven\'t added any cards to your collection yet.</p>';
}

function addToTrade(id,button){trades[id]=(trades[id]||0)+1;save();renderTrades();cardAction(button,"Added to trades!") }
function removeTrade(id){if(!trades[id])return;trades[id]--;if(trades[id]<=0)delete trades[id];save();renderTrades()}
function renderTrades(){
 const el=document.getElementById("trades-list");if(!el)return;
 const ids=Object.keys(trades);
 el.innerHTML=ids.length?ids.map(id=>{const c=all.find(x=>x.id===id);return `<article class="trade-card"><img src="${img(c)}"><div class="body"><div class="name">${esc(c?.name||"Card")}</div><div class="qty">${trades[id]} available for trade</div><div class="small-actions"><button onclick="removeTrade('${id}')">Remove</button><button onclick="addToTrade('${id}')">+1</button></div></div></article>`}).join(""):'<p class="empty">Your trade binder is empty.</p>';
}

function createDeck(){
 const input=document.getElementById("new-deck-name"),name=input.value.trim();
 if(!name)return alert("Give your deck a name.");
 const id=Date.now().toString();
 decks[id]={name,cards:{}};
 save();input.value="";renderDecks();toast("Deck created");
}
function deleteDeck(id){if(!confirm("Delete this deck?"))return;delete decks[id];save();renderDecks()}
function addToDeck(id,button){
 const ids=Object.keys(decks);
 if(!ids.length){alert("Create a deck in the Decks tab first.");showTab("decks");return}
 const choices=ids.map((x,i)=>`${i+1}. ${decks[x].name}`).join("\n");
 const n=prompt("Choose a deck by number:\n\n"+choices);
 const idx=parseInt(n,10)-1;if(idx<0||idx>=ids.length)return;
 const d=decks[ids[idx]];
 d.cards[id]=(d.cards[id]||0)+1;
 save();renderDecks();cardAction(button,`Added to ${d.name}!`);
}
function removeFromDeck(deckId,cardId){
 const d=decks[deckId];if(!d||!d.cards[cardId])return;
 d.cards[cardId]--;if(d.cards[cardId]<=0)delete d.cards[cardId];
 save();renderDecks();
}
function renderDecks(){
 const el=document.getElementById("decks-list");if(!el)return;
 const ids=Object.keys(decks);
 el.innerHTML=ids.length?ids.map(id=>{
  const d=decks[id], cards=Object.entries(d.cards), n=cards.reduce((a,[,b])=>a+b,0);
  return `<div class="deck-card"><div class="deck-card-head"><h3>${esc(d.name)}</h3><div class="deck-buttons"><button onclick="renameDeck('${id}')">Rename</button><button onclick="deleteDeck('${id}')">Delete</button></div></div>
  <div class="deck-summary">${n} cards</div>
  <div class="deck-cards">${cards.map(([cid,qty])=>{const c=all.find(x=>x.id===cid);return `<div class="deck-mini"><img src="${img(c)}" loading="lazy"><div class="qty">${qty}× ${esc(c?.name||"Card")}</div><button class="remove-mini" onclick="removeFromDeck('${id}','${cid}')">−1</button></div>`}).join("")}</div></div>`
 }).join(""):'<p class="empty">You haven\'t created any decks yet.</p>';
}
function renameDeck(id){const n=prompt("New deck name:",decks[id]?.name||"");if(!n?.trim())return;decks[id].name=n.trim();save();renderDecks()}

function exportTrades(){
 const ids=Object.keys(trades);if(!ids.length)return alert("Your trade binder is empty.");
 const cards=ids.map(id=>{const c=all.find(x=>x.id===id);return {name:c?.name||"Unknown",version:c?.version||"",quantity:trades[id],image:img(c),set:c?.set?.name||""}});
 const page=`<!doctype html><html><head><meta charset="utf-8"><title>Inkbase Trade Binder</title><style>body{font-family:Arial;background:#101016;color:#eee;padding:30px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:18px}.card{background:#191922;padding:10px;border-radius:12px}.card img{width:100%;border-radius:8px}.name{font-weight:800;margin-top:8px}.qty{color:#aaa;font-size:13px;margin-top:5px}</style></head><body><h1>Inkbase Trade Binder</h1><div class="grid">${cards.map(c=>`<div class="card"><img src="${c.image}"><div class="name">${esc(c.name)}${c.version?" — "+esc(c.version):""}</div><div class="qty">${c.quantity} available${c.set?" • "+esc(c.set):""}</div></div>`).join("")}</div></body></html>`;
 const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([page],{type:"text/html"}));a.download="inkbase-trade-binder.html";a.click();
}
async function copyTradeShare(){
 const ids=Object.keys(trades);if(!ids.length)return alert("Your trade binder is empty.");
 const payload=btoa(unescape(encodeURIComponent(JSON.stringify({version:1,cards:ids.map(id=>({id,quantity:trades[id]}))}))));
 try{await navigator.clipboard.writeText(payload);alert("Trade share data copied.")}catch{prompt("Copy this trade share data:",payload)}
}

function showCard(id){
 const c=all.find(x=>x.id===id);if(!c)return;
 const types=Array.isArray(c.type)?c.type.join(' • '):(c.type||'');
 const classifications=Array.isArray(c.classifications)?c.classifications.join(' • '):(c.classifications||'');
 const illustrators=Array.isArray(c.illustrators)?c.illustrators.join(', '):(c.illustrators||'');
 const abilities=Array.isArray(c.abilities)?c.abilities:[];
 const rarity=normalizeRarity(c.rarity||'');
 document.getElementById('detail').innerHTML=`
 <div class="detail detail-redesign">
   <div class="detail-art"><img src="${img(c)}" alt="${esc(c.name)}"></div>
   <div class="detail-info">
     <div class="detail-kicker">${esc(c.set?.name||'Lorcana Card')}${c.set?.code?` <span>• ${esc(c.set.code)}</span>`:''}</div>
     <h2>${esc(c.name)}${c.version?` <span>— ${esc(c.version)}</span>`:''}</h2>
     <div class="detail-tags">${c.ink?`<span class="detail-tag">${esc(c.ink)}</span>`:''}${rarity?`<span class="detail-tag">${esc(rarity)}</span>`:''}${types?`<span class="detail-tag">${esc(types)}</span>`:''}</div>
     <div class="detail-price"><div><span>TCGplayer Market Price</span><small>${priceUpdatedText()}</small></div><strong>${esc(priceLabel(c))}</strong></div>
     <div class="detail-grid">
       ${c.cost!=null?`<div><small>Cost</small><strong>${c.cost}</strong></div>`:''}
       ${c.strength!=null?`<div><small>Strength</small><strong>${c.strength}</strong></div>`:''}
       ${c.willpower!=null?`<div><small>Willpower</small><strong>${c.willpower}</strong></div>`:''}
       ${c.lore!=null?`<div><small>Lore</small><strong>${c.lore}</strong></div>`:''}
       ${c.collector_number!=null?`<div><small>Card No.</small><strong>${esc(c.collector_number)}</strong></div>`:''}
       ${rarity?`<div><small>Rarity</small><strong>${esc(rarity)}</strong></div>`:''}
     </div>
     ${c.text?`<div class="detail-section card-text"><h3>Card Text</h3><p>${esc(c.text)}</p></div>`:''}
     ${abilities.length?`<div class="detail-section"><h3>Abilities</h3>${abilities.map(a=>`<div class="ability">${a.name?`<strong>${esc(a.name)}</strong>`:''}${a.effect?`<p>${esc(a.effect)}</p>`:''}</div>`).join('')}</div>`:''}
     ${classifications?`<div class="detail-section"><h3>Classifications</h3><p>${esc(classifications)}</p></div>`:''}
     ${c.flavor_text?`<div class="detail-section flavor"><h3>Flavor Text</h3><p>${esc(c.flavor_text)}</p></div>`:''}
     <div class="detail-meta"><span>Set: <b>${esc(c.set?.name||'—')}</b></span><span>Artist: <b>${esc(illustrators||'—')}</b></span></div>
     <div class="detail-actions"><button class="create-btn" onclick="addToCollection('${c.id}');hideModal()">＋ Add to Collection</button><button class="secondary-btn" onclick="addToDeck('${c.id}');hideModal()">＋ Add to Deck</button><button class="secondary-btn" onclick="addToTrade('${c.id}');hideModal()">＋ Add to Trades</button></div>
   </div>
 </div>`;
 document.getElementById('modal').classList.remove('hidden');
}
function hideModal(){document.getElementById("modal").classList.add("hidden")}
function showTab(name){
 document.querySelectorAll(".view").forEach(v=>v.classList.add("hidden"));
 document.getElementById(name).classList.remove("hidden");
 document.querySelectorAll(".tab").forEach(b=>b.classList.remove("active"));
 const btn=[...document.querySelectorAll(".tab")].find(b=>b.textContent.toLowerCase()===name);
 if(btn)btn.classList.add("active");
 if(name==="collection")renderCollection();
 if(name==="decks")renderDecks();
 if(name==="trades")renderTrades();
  if(name==="import")renderImportQueue();
}
function toast(message){const x=document.createElement("div");x.textContent=message;x.style="position:fixed;right:20px;bottom:20px;background:#24242f;border:1px solid #3a3a48;color:#fff;padding:12px 16px;border-radius:10px;z-index:99";document.body.appendChild(x);setTimeout(()=>x.remove(),1800)}


async function loadFullCatalog(){
  statusEl.textContent="Loading the card catalog…";
  grid.innerHTML='<p class="empty">Connecting to Lorcast…</p>';

  // Use a 24-hour browser cache so Inkbase does not hammer Lorcast on every load.
  try{
    const cached=JSON.parse(localStorage.getItem(CATALOG_CACHE_KEY)||"null");
    if(cached?.timestamp && Array.isArray(cached.cards) &&
       Date.now()-cached.timestamp<CATALOG_CACHE_MAX_AGE){
      all=cached.cards;
      if(cached.fetchedAt)localStorage.setItem("inkbase_catalog_fetched_at",String(cached.fetchedAt));
      buildSearchIndex();
      populateSetFilter(all);
      statusEl.textContent=`Showing ${all.length.toLocaleString()} cards`;
      render();
      return;
    }
  }catch(err){
    console.warn("Ignoring invalid Inkbase catalog cache:",err);
  }

  try{
    const setData=await fetchJson(`${API}/sets`);
    const sets=Array.isArray(setData?.results)?setData.results:[];

    if(!sets.length)throw new Error("Lorcast returned no sets.");

    // Lorcast asks clients to leave roughly 50–100ms between API requests.
    const cards=[];
    const failed=[];

    for(let i=0;i<sets.length;i++){
      const set=sets[i];
      statusEl.textContent=`Loading set ${i+1} of ${sets.length}: ${set.name}…`;

      try{
        const data=await fetchJson(`${API}/sets/${encodeURIComponent(set.code)}/cards`);
        if(Array.isArray(data))cards.push(...data);
        else if(Array.isArray(data?.results))cards.push(...data.results);
      }catch(err){
        console.warn(`Could not load set ${set.code}:`,err);
        failed.push(set.name);
      }

      if(i<sets.length-1)await sleep(100);
    }

    // Keep only English cards and remove accidental duplicate IDs.
    const seen=new Set();
    all=cards.filter(c=>{
      if(!c?.id || (c.lang && c.lang!=="en") || seen.has(c.id))return false;
      seen.add(c.id);
      return true;
    });

    if(!all.length)throw new Error("Lorcast returned no cards.");

    try{
      localStorage.setItem(CATALOG_CACHE_KEY,JSON.stringify({
        timestamp:Date.now(),
        fetchedAt:Date.now(),
        cards:all
      }));
    }catch(err){
      // A large catalog can exceed localStorage on some browsers; the app still works.
      console.warn("Catalog cache could not be saved:",err);
    }

    buildSearchIndex();
    populateSetFilter(all);
    render();

    statusEl.textContent=failed.length
      ? `Showing ${all.length.toLocaleString()} cards • ${failed.length} set(s) failed to load`
      : `Showing ${all.length.toLocaleString()} cards`;
  }catch(err){
    console.error("Inkbase catalog load failed:",err);
    all=[];
    searchIndex=[];
    statusEl.textContent="Could not load the card catalog.";
    grid.innerHTML=`<div class="empty">
      <p><strong>Inkbase couldn't connect to Lorcast.</strong></p>
      <p>${esc(err?.message||"Unknown error")}</p>
      <button class="create-btn" onclick="loadFullCatalog()">Try Again</button>
    </div>`;
  }
}

function populateSetFilter(cards){
  const sets=new Map();
  cards.forEach(c=>{
    if(c?.set?.code)sets.set(c.set.code,c.set.name||c.set.code);
  });

  const current=setSel.value;
  setSel.innerHTML='<option value="All">All sets</option>'+
    [...sets.entries()]
      .sort((a,b)=>String(a[1]).localeCompare(String(b[1])))
      .map(([code,name])=>`<option value="${esc(code)}">${esc(name)}</option>`)
      .join("");

  if([...sets.keys()].includes(current))setSel.value=current;
}


function importCardName(c){
  return `${c.name||""}${c.version?" — "+c.version:""}`.trim();
}
function normText(s){
  return String(s||"").toLowerCase().replace(/[’']/g,"'").replace(/[^a-z0-9]+/g," ").replace(/\s+/g," ").trim();
}
function tokenSet(s){return new Set(normText(s).split(" ").filter(x=>x.length>1));}
function nameSimilarity(name,text){
  const a=tokenSet(name), b=tokenSet(text); if(!a.size||!b.size)return 0;
  let hit=0; for(const t of a)if(b.has(t))hit++;
  return hit/a.size;
}
function findImportMatches(ocrText,limit=10){
  const raw=normText(ocrText); if(!raw||!all.length)return [];
  const words=raw.split(" ").filter(Boolean);
  const candidates=[];
  // Match both the entire OCR text and short sliding windows. This lets one photo
  // contain several cards without requiring the OCR engine to understand card boundaries.
  const windows=[raw];
  for(let n=2;n<=6;n++){
    for(let i=0;i+n<=words.length;i++) windows.push(words.slice(i,i+n).join(" "));
  }
  const best=new Map();
  for(const c of all){
    const names=[c.name,c.version?`${c.name} ${c.version}`:c.name].filter(Boolean);
    let score=0;
    for(const n of names){
      score=Math.max(score,nameSimilarity(n,raw));
      for(const w of windows) score=Math.max(score,nameSimilarity(n,w));
    }
    // Exact substring is a strong signal.
    const nn=normText(c.name);
    if(nn.length>3 && raw.includes(nn))score=Math.max(score,.98);
    if(score>=.66)best.set(c.id,{card:c,score});
  }
  return [...best.values()].sort((a,b)=>b.score-a.score).slice(0,limit);
}
function renderImportQueue(){
  const el=document.getElementById("import-results"), count=document.getElementById("import-count");
  if(!el||!count)return;
  const ids=Object.keys(importQueue);
  const total=ids.reduce((n,id)=>n+Number(importQueue[id]||0),0);
  count.textContent=total?`${total} card${total===1?"":"s"} ready to import.`:"No cards detected yet.";
  if(!ids.length){el.innerHTML='<p class="empty">Upload a photo to start.</p>';return;}
  el.innerHTML=ids.map(id=>{
    const c=all.find(x=>x.id===id); if(!c)return "";
    const qty=importQueue[id];
    return `<article class="import-card"><img src="${img(c)}" alt="${esc(c.name)}"><div class="import-card-body"><div class="name">${esc(importCardName(c))}</div><div class="meta">${esc(c.set?.name||"")} • ${esc(c.rarity||"")}</div><div class="import-qty"><button onclick="changeImportQty('${id}',-1)">−</button><strong>${qty}</strong><button onclick="changeImportQty('${id}',1)">+</button><button class="remove-import" onclick="removeImportCard('${id}')">Remove</button></div></div></article>`;
  }).join("");
}
function addImportMatch(id,qty=1){importQueue[id]=(importQueue[id]||0)+qty;save();renderImportQueue();}
function changeImportQty(id,delta){if(!importQueue[id])return;importQueue[id]+=delta;if(importQueue[id]<=0)delete importQueue[id];save();renderImportQueue();}
function removeImportCard(id){delete importQueue[id];save();renderImportQueue();}
function clearImportQueue(){importQueue={};save();renderImportQueue();}
function confirmImport(){
  const ids=Object.keys(importQueue); if(!ids.length){toast("Nothing to import yet.");return;}
  ids.forEach(id=>{collection[id]=(collection[id]||0)+Number(importQueue[id]||0);});
  importQueue={}; save(); renderCollection(); renderImportQueue(); toast("Cards added to your collection!");
}
async function processImportFile(file,index,total){
  const progress=document.getElementById("import-progress");
  progress.classList.remove("hidden");
  progress.innerHTML=`<strong>Reading photo ${index+1} of ${total}…</strong><span>Preparing OCR</span>`;
  try{
    if(!window.Tesseract)throw new Error("OCR library did not load. Check your internet connection and try again.");
    const worker=await Tesseract.createWorker("eng",1,{logger:m=>{
      if(m.status)progress.innerHTML=`<strong>Reading photo ${index+1} of ${total}…</strong><span>${esc(m.status)}${m.progress?` ${Math.round(m.progress*100)}%`:""}</span>`;
    }});
    const result=await worker.recognize(file);
    await worker.terminate();
    const matches=findImportMatches(result.data?.text||"");
    if(!matches.length){
      progress.innerHTML+=`<span class="import-warning">No confident card name was found in this photo. Try a clearer, closer photo.</span>`;
      return;
    }
    // Add the strongest match automatically; show alternatives in a confirmation list.
    const best=matches[0];
    addImportMatch(best.card.id,1);
    progress.innerHTML=`<strong>Found ${esc(importCardName(best.card))}</strong><span>${Math.round(best.score*100)}% name match. Review the queue below before importing.</span>`;
    if(matches.length>1){
      const alt=matches.slice(1,5).filter(x=>x.score>=.72);
      if(alt.length){
        progress.innerHTML+=`<span class="import-alt">Other possible matches: ${alt.map(x=>esc(importCardName(x.card))).join(" • ")}</span>`;
      }
    }
  }catch(err){
    console.error("Import OCR failed",err);
    progress.innerHTML=`<strong>Couldn't read photo ${index+1}.</strong><span>${esc(err.message||"Unknown OCR error")}</span>`;
  }
}
async function handleImportFiles(files){
  if(!files?.length)return;
  const images=[...files].filter(f=>f.type.startsWith("image/"));
  if(!images.length){toast("Please choose an image file.");return;}
  for(let i=0;i<images.length;i++)await processImportFile(images[i],i,images.length);
  document.getElementById("import-files").value="";
}
function setupImport(){
  const input=document.getElementById("import-files"), drop=document.getElementById("import-dropzone");
  if(!input||!drop)return;
  input.addEventListener("change",e=>handleImportFiles(e.target.files));
  ["dragenter","dragover"].forEach(type=>drop.addEventListener(type,e=>{e.preventDefault();drop.classList.add("dragging");}));
  ["dragleave","drop"].forEach(type=>drop.addEventListener(type,e=>{e.preventDefault();drop.classList.remove("dragging");}));
  drop.addEventListener("drop",e=>handleImportFiles(e.dataTransfer.files));
  renderImportQueue();
}

q.addEventListener("input",scheduleRender);
[ink,rarity,type,setSel].forEach(x=>x.addEventListener("change",render));
document.getElementById("modal").addEventListener("click",e=>{if(e.target.id==="modal")hideModal()});
save();renderCollection();renderDecks();renderTrades();setupImport();loadFullCatalog();
